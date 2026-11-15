// Security screen backend (v2/security.js) and the revoke-all in stepup.js that the panic switch uses.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { EventEmitter } = require("events");
const { createSecurity, CHECKLIST } = require("../v2/security");
const { createStepUp, b32encode, hotp } = require("../stepup");
const { startServer, request, wsCollect } = require("./helpers/server");

const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "sec-")); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
function rig(t, o = {}) {
  const dir = tmp(t); let clock = o.start || Date.UTC(2026, 10, 15, 12, 0, 0);
  const calls = [];
  const stepUp = o.stepUp === undefined ? { enabled: () => true, valid: () => true, expiryOf: () => clock + 4 * 3600e3, methods: () => ({ totp: true, passkey: true }) } : o.stepUp;
  const S = createSecurity({ dataDir: dir, stepUp, sendJson: (res, code, b) => { res.code = code; res.body = b; return res; }, needPost: (req, res) => { if (req.method !== "POST") { res.code = 405; res.body = { ok: false }; return false; } if (req.headers["x-pi-web"] !== "1") { res.code = 403; res.body = { ok: false }; return false; } return true; },
    readJson: (req) => new Promise((resolve, reject) => { let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => { try { resolve(JSON.parse(b || "{}")); } catch { reject(new Error("bad json")); } }); }),
    loginOf: () => "me@x.com", panic: o.panic === undefined ? async () => { calls.push("panic"); return ["Every unlocked device was locked", "2 chat processes stopped"]; } : o.panic, log: () => {}, now: () => clock, aboutFile: path.join(dir, "deployed.json"), uptime: () => (o.uptime == null ? 90 : o.uptime) });
  const call = (method, p, body, headers = { "x-pi-web": "1" }) => new Promise((resolve) => { const req = new EventEmitter(); req.method = method; req.headers = headers; req.destroy = () => {}; const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; } }; Promise.resolve(S.handleApi(req, res, new URL(p, "http://x"))).then(() => resolve(res)); process.nextTick(() => { if (body !== undefined) req.emit("data", JSON.stringify(body)); req.emit("end"); }); });
  return { dir, S, call, calls, tick: (ms) => { clock += ms; }, file: path.join(dir, "audit.jsonl") };
}

test("GET: unlock state, audit (newest first), what was decided today, and the panic checklist", async (t) => {
  const r = rig(t);
  r.S.record({ kind: "decision", what: "Approved Test and merge to main", who: "you", res: "ok" }); r.tick(60000);
  r.S.record({ kind: "unlock", what: "Unlocked with passkey iPhone", who: "me@x.com", res: "ok" }); r.tick(60000);
  r.S.record({ kind: "decision", what: "Rejected Fix usage meter", who: "you", res: "rejected" });
  const g = await r.call("GET", "/api/v2/security"); assert.equal(g.code, 200);
  assert.deepEqual(g.body.unlock, { enabled: true, unlocked: true, until: Date.UTC(2026, 10, 15, 12, 2, 0) + 4 * 3600e3, methods: { totp: true, passkey: true } });
  assert.deepEqual(g.body.audit.map((e) => e.what), ["Rejected Fix usage meter", "Unlocked with passkey iPhone", "Approved Test and merge to main"]);
  assert.deepEqual(g.body.handled.map((e) => e.res), ["rejected", "ok"], "only decisions and quick-change results count as handled"); assert.equal(g.body.checklist.length, CHECKLIST.length); assert.equal(g.body.panicReady, true);
  assert.equal((await r.call("POST", "/api/v2/security")).code, 405);
  const yesterday = rig(t, { start: Date.UTC(2026, 10, 15, 12, 0, 0) }); yesterday.S.record({ kind: "decision", what: "old", res: "ok" }); yesterday.tick(36 * 3600e3); assert.deepEqual((await yesterday.call("GET", "/api/v2/security")).body.handled, [], "Handled today does not include yesterday");
});

test("about: what is running = the deploy marker plus when this process started; a missing or broken marker is null, never an error", async (t) => {
  const r = rig(t, { uptime: 90 }), t0 = Date.UTC(2026, 10, 15, 12, 0, 0);
  let g = await r.call("GET", "/api/v2/security"); assert.equal(g.code, 200);
  assert.deepEqual(g.body.about, { deployed: null, startedAt: t0 - 90000 }, "no marker yet");
  fs.writeFileSync(path.join(r.dir, "deployed.json"), JSON.stringify({ commit: "3c2c5c3abcdef0123456789abcdef0123456789a", subject: "Test placeholder", at: t0 - 60000, restarted: true }));
  g = await r.call("GET", "/api/v2/security"); assert.deepEqual(g.body.about.deployed, { commit: "3c2c5c3abcdef0123456789abcdef0123456789a", subject: "Test placeholder", at: t0 - 60000, restarted: true });
  fs.writeFileSync(path.join(r.dir, "deployed.json"), JSON.stringify({ commit: "zz<xyz>9f", subject: "x".repeat(500), at: "soon", restarted: false }));
  g = await r.call("GET", "/api/v2/security"); const d = g.body.about.deployed;
  assert.equal(d.commit, "9f", "only hex survives"); assert.equal(d.subject.length, 140); assert.equal(d.at, null); assert.equal(d.restarted, false);
  fs.writeFileSync(path.join(r.dir, "deployed.json"), "{not json"); g = await r.call("GET", "/api/v2/security"); assert.equal(g.code, 200); assert.equal(g.body.about.deployed, null);
});

test("the audit file survives a restart, a torn line is skipped, text is one short line, and the log is capped", async (t) => {
  const r = rig(t); r.S.record({ kind: "x".repeat(50), what: "line one\nline two\u0000 <b>x</b> " + "y".repeat(300), who: "w".repeat(200), res: "weird" });
  const e = r.S.list()[0]; assert.ok(!/[\n\u0000]/.test(e.what)); assert.ok(e.what.length <= 140); assert.ok(e.who.length <= 80); assert.equal(e.res, "info"); assert.ok(e.kind.length <= 20);
  assert.equal(r.S.record({ what: "" }), null);
  fs.appendFileSync(r.file, '{"at":1,"what":"ok line","res":"ok"}\n{torn');
  const again = createSecurity({ dataDir: r.dir, stepUp: null, sendJson() {}, needPost() {}, readJson() {}, now: () => 5 });
  assert.ok(again.list().some((x) => x.what === "ok line")); assert.ok(again.list().length >= 2);
  for (let i = 0; i < 2105; i++) again.record({ what: "n" + i });
  assert.ok(again.list().length <= 2100); assert.equal(createSecurity({ dataDir: r.dir, stepUp: null, sendJson() {}, needPost() {}, readJson() {} }).list().length <= 2100, true);
});

test("observe: quick-change results and task approvals are logged; everything else is ignored", (t) => {
  const r = rig(t), c = (code, ship, ev = "", reason = null) => ({ type: "quick_update", event: ev, code, change: { project: "pi-web", ship, reason } });
  r.S.observe(c("shipping", { by: "me@x.com" })); r.S.observe(c("deployed", { pr: { number: 14 } })); r.S.observe(c("merged", { pr: { number: 15 } })); r.S.observe(c("ship_failed", { pr: { number: 16 } }, "", "CI is red")); r.S.observe(c("ready", { pr: { number: 17 } })); r.S.observe(c("", null, "Edited 2 files"));
  // The audit matches on the code, never on the words people read: the old display texts mean nothing without their code, and a code works whatever the text says.
  r.S.observe(c("", { pr: { number: 18 } }, "Shipping")); r.S.observe(c("", { pr: { number: 18 } }, "Merged")); r.S.observe(c("", { pr: { number: 18 } }, "Ship failed: x")); r.S.observe(c("already_in_main", { pr: { number: 19 } }, "Already in main"));
  r.S.observe({ type: "task_update", task: { title: "Deploy to my-server" }, event: { type: "answered", text: "Approved" } }); r.S.observe({ type: "task_update", task: { title: "Fix meter" }, event: { type: "answered", text: "Rejected" } });
  r.S.observe({ type: "task_update", task: { title: "Run it" }, event: { type: "answered", text: "Permission: deny" } }); r.S.observe({ type: "task_update", task: { title: "Chosen" }, event: { type: "answered", text: "Chosen: pi-web" } });
  r.S.observe({ type: "sessions" }); r.S.observe(null); r.S.observe("x");
  assert.deepEqual(r.S.list().map((e) => [e.res, e.what]), [["info", "Quick change on pi-web is shipping"], ["ok", "PR #14 squash-merged to main and deployed"], ["ok", "PR #15 squash-merged to main"], ["failed", "Quick change on pi-web stopped: CI is red"], ["info", "PR #17 is ready, not merged"], ["ok", "Approved Deploy to my-server"], ["rejected", "Rejected Fix meter"], ["rejected", "Command permission for Run it: deny"]]);
});

test("observeEvent: typed step-up and gate events; the same blocked caller is written once a minute; text lines mean nothing", (t) => {
  const r = rig(t);
  r.S.observeEvent({ type: "unlocked", ident: "me@x.com|100.1.1.1", method: "passkey", name: "iPhone" }); r.S.observeEvent({ type: "unlocked", ident: "me@x.com|100.1.1.1", method: "code", name: "" });
  r.S.observeEvent({ type: "lockout", ident: "evil@x.com|1.2.3.4" }); r.S.observeEvent({ type: "global_lockout" });
  r.S.observeEvent({ type: "blocked", who: "evil@x.com", why: "identity" }); r.S.observeEvent({ type: "blocked", who: "evil@x.com", why: "identity" }); r.tick(61000); r.S.observeEvent({ type: "blocked", who: "evil@x.com", why: "identity" });
  r.S.observeEvent({ type: "blocked", who: "evil@x.com", why: "stepup" });
  // log text and malformed input are ignored: the regex seam is gone
  r.S.observeEvent({ type: "nothing" }); r.S.observeEvent(null); r.S.observeEvent("step-up: unlocked me@x.com|100.1.1.1 (passkey iPhone)"); r.S.observeEvent({ what: "step-up: unlocked x" });
  const l = r.S.list(); assert.deepEqual(l.map((e) => e.res), ["ok", "ok", "blocked", "blocked", "blocked", "blocked", "blocked"]);
  assert.match(l[0].what, /^Unlocked with passkey iPhone for \d+ hours$/); assert.equal(l[0].who, "me@x.com"); assert.match(l[1].what, /with a code/); assert.equal(l[4].what, "Sign-in from an unknown device or login"); assert.equal(l[4].who, "evil@x.com");
  assert.match(l[6].what, /second factor/, "the same caller refused for another reason is its own line");
  const w = rig(t); for (const why of ["csrf", "origin", "path", "token", "stepup", "identity"]) w.S.observeEvent({ type: "blocked", who: "me@x.com", why });
  assert.equal(new Set(w.S.list().map((e) => e.what)).size, 6, "each reason has its own text");
  assert.match(w.S.list()[0].what, /same-origin/); assert.match(w.S.list()[1].what, /Origin/); assert.match(w.S.list()[2].what, /socket path/);
  assert.equal(typeof r.S.observeLog, "undefined");
});

test("observeEvent: enrolling an authenticator, pending secrets, passkey add and remove, revoke-all are audited, and the first code of a new secret is NOT an unlock", (t) => {
  const r = rig(t);
  r.S.observeEvent({ type: "totp_enrolled", ident: "me@x.com|100.1.1.1", replaced: false }); r.S.observeEvent({ type: "totp_enrolled", ident: "me@x.com|100.1.1.1", replaced: true });
  r.S.observeEvent({ type: "pending_secret", action: "reset", ident: "me@x.com|100.1.1.1" }); r.S.observeEvent({ type: "pending_secret", action: "cancel", ident: "me@x.com|100.1.1.1" });
  r.S.observeEvent({ type: "passkey_registered", ident: "me@x.com|100.1.1.1", name: "Laptop <b>", count: 2 }); r.S.observeEvent({ type: "passkey_removed", ident: "me@x.com|100.1.1.1", count: 1 }); r.S.observeEvent({ type: "revoke_all" });
  const l = r.S.list(); assert.equal(l.length, 7);
  assert.ok(l.every((e) => e.kind !== "unlock" || e.what === "All unlock cookies were revoked"), "only the revoke is an unlock-kind line");
  assert.ok(!l.some((e) => /^Unlocked/.test(e.what)), "no 'Unlocked' line for enrolling");
  assert.match(l[0].what, /turned on/); assert.match(l[1].what, /replaced/); assert.match(l[2].what, /not active until/); assert.match(l[3].what, /cancelled/); assert.match(l[4].what, /^Passkey added: Laptop <b> \(2 in total\)$/); assert.match(l[5].what, /1 left/);
});

test("lock: needs the write guard, clears the step-up cookie, and says so in the log", async (t) => {
  const r = rig(t);
  assert.equal((await r.call("POST", "/api/v2/security/lock", {}, {})).code, 403); assert.equal(r.S.list().length, 0);
  const x = await r.call("POST", "/api/v2/security/lock", {}); assert.equal(x.code, 200); assert.match(x.headers["Set-Cookie"], /^pi_step=; .*Max-Age=0$/); assert.ok(!/Secure/.test(x.headers["Set-Cookie"]));
  const s = await r.call("POST", "/api/v2/security/lock", {}, { "x-pi-web": "1", "x-forwarded-proto": "https" }); assert.match(s.headers["Set-Cookie"], /; Secure$/);
  assert.equal(r.S.list()[0].what, "Locked this browser");
});

test("panic: needs the write guard AND the typed words; runs once, logs each action, clears the cookie; 501 when not wired; a failure is reported and logged", async (t) => {
  const r = rig(t);
  assert.equal((await r.call("POST", "/api/v2/security/panic", { confirm: "cut off access" }, {})).code, 403);
  for (const body of [{}, { confirm: "yes" }, { confirm: "cut off" }, { confirm: 1 }]) { const x = await r.call("POST", "/api/v2/security/panic", body); assert.equal(x.code, 400, JSON.stringify(body)); assert.equal(x.body.code, "confirm_required"); }
  assert.deepEqual(r.calls, [], "nothing ran without the words");
  const ok = await r.call("POST", "/api/v2/security/panic", { confirm: " Cut Off Access " }); assert.equal(ok.code, 200); assert.deepEqual(r.calls, ["panic"]);
  assert.deepEqual(ok.body.actions, ["Every unlocked device was locked", "2 chat processes stopped"]); assert.equal(ok.body.checklist.length, CHECKLIST.length); assert.match(ok.headers["Set-Cookie"], /Max-Age=0/);
  assert.deepEqual(r.S.list().map((e) => e.what), ["Panic switch pressed: access cut off", "Every unlocked device was locked", "2 chat processes stopped"]);
  const none = rig(t, { panic: null }); assert.equal((await none.call("POST", "/api/v2/security/panic", { confirm: "cut off access" })).code, 501); assert.equal((await none.call("GET", "/api/v2/security")).body.panicReady, false);
  const bad = rig(t, { panic: async () => { throw new Error("boom"); } }); const f = await bad.call("POST", "/api/v2/security/panic", { confirm: "cut off access" }); assert.equal(f.code, 500); assert.ok(bad.S.list().some((e) => e.res === "failed" && /boom/.test(e.what)));
});

test("stepUp.revokeAll: cookies issued before it stop working, cookies issued after it work, and it survives a restart", (t) => {
  const dir = tmp(t); const file = path.join(dir, "totp"); fs.writeFileSync(file, b32encode(Buffer.from("panic-test-secret-01")) + "\n");
  let clock = 1_800_000_000_000; const mk = () => createStepUp({ file, now: () => clock, ttlMs: 3600e3, passkeys: { enabled: () => false, material: () => "" } });
  const S = mk(), req = (cookie) => ({ headers: { cookie, "tailscale-user-login": "me@x.com", "x-forwarded-for": "100.1.1.1" } });
  const cookieOf = () => /pi_step=[^;]+/.exec(S.issue(req(""), false))[0];
  const old = cookieOf(); assert.equal(S.valid(req(old)), true); assert.equal(S.expiryOf(req(old)), clock + 3600e3); assert.equal(S.expiryOf(req("")), 0);
  clock += 1000; S.revokeAll(); assert.equal(S.valid(req(old)), false, "an old cookie is dead");
  clock += 1000; const fresh = cookieOf(); assert.equal(S.valid(req(fresh)), true, "a cookie issued after the revoke works");
  assert.equal(mk().valid(req(old)), false, "the revoke is remembered across a restart"); assert.equal(mk().valid(req(fresh)), true);
});

// Replaces the old check that read server.js as text: the real server, a real unlock, then the audit log and the panic switch through HTTP.
test("server end to end: a refused login and an unlock reach the audit log, and the panic switch locks, stops and closes", async (t) => {
  const SECRET = Buffer.from("sec-e2e-secret-012345");
  const s = await startServer(t, { prefix: "piweb-sec-", setup(home) { fs.writeFileSync(path.join(home, "totp"), b32encode(SECRET) + "\n"); } });
  const FORM = { "content-type": "application/x-www-form-urlencoded" };
  assert.equal((await request(s.port, "GET", "/api/projects", { "tailscale-user-login": "evil@x.com", "x-forwarded-for": "100.9.9.9" })).status, 403, "an unknown login is refused");
  const unlock = await s.req("POST", "/unlock", FORM, "code=" + hotp(SECRET, Math.floor(Date.now() / 30000)));
  assert.equal(unlock.status, 303); const cookie = String(unlock.headers["set-cookie"]).split(";")[0];
  const J = { cookie, "content-type": "application/json", "x-pi-web": "1", "sec-fetch-site": "same-origin" };

  const sec = await s.req("GET", "/api/v2/security", { cookie }); assert.equal(sec.status, 200);
  const what = sec.json.audit.map((e) => e.what + " | " + e.who);
  assert.ok(what.some((w) => /^Sign-in from an unknown device or login \| evil@x.com$/.test(w)), "the refused login is in the audit log: " + what.join("; "));
  assert.ok(what.some((w) => /^Unlocked with a code for \d+ hours \| me@x.com$/.test(w)), "the unlock is in the audit log: " + what.join("; "));

  const { ws } = await wsCollect(s.port, { cookie }); const closed = new Promise((res) => ws.on("close", (code) => res(code)));
  const pn = await s.req("POST", "/api/v2/security/panic", J, JSON.stringify({ confirm: "cut off access" }));
  assert.equal(pn.status, 200, pn.body);
  for (const re of [/Every unlocked device was locked/, /chat process/, /terminal/, /Workflow runs/, /1 open connection closed/]) assert.ok(pn.json.actions.some((a) => re.test(a)), String(re) + " in " + pn.json.actions.join("; "));
  assert.equal(await closed, 1008, "the open socket was closed by the panic switch");
  assert.equal((await s.req("GET", "/api/stepup", { cookie })).json.unlocked, false, "the cookie that was unlocked a moment ago is dead");
  assert.equal((await s.req("GET", "/api/projects", { cookie })).status, 401);
});
