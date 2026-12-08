// Security screen backend (v2/security.js) and the revoke-all in stepup.js that the panic switch uses.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { EventEmitter } = require("events");
const { createSecurity, createRefusalLimiter, CHECKLIST } = require("../v2/security");
const { createLocalAuth, SECRET_HEADER } = require("../server/local-auth");
const { createGate } = require("../server/gate");
const { createStepUp, b32encode, hotp } = require("../server/stepup");
const { startServer, request, wsCollect } = require("./helpers/server");

const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "sec-")); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
function rig(t, o = {}) {
  const dir = tmp(t); let clock = o.start || Date.UTC(2026, 10, 15, 12, 0, 0);
  const calls = [];
  const stepUp = o.stepUp === undefined ? { enabled: () => true, valid: () => true, expiryOf: () => clock + 4 * 3600e3, methods: () => ({ totp: true, passkey: true }), confirm: (req, code) => (code === "246810" ? { ok: true } : { ok: false, reason: "bad" }) } : o.stepUp;
  const S = createSecurity({ dataDir: dir, stepUp, sendJson: (res, code, b) => { res.code = code; res.body = b; return res; }, needPost: (req, res) => { if (req.method !== "POST") { res.code = 405; res.body = { ok: false }; return false; } if (req.headers["x-byx"] !== "1") { res.code = 403; res.body = { ok: false }; return false; } return true; },
    readJson: (req) => new Promise((resolve, reject) => { let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => { try { resolve(JSON.parse(b || "{}")); } catch { reject(new Error("bad json")); } }); }),
    loginOf: () => "me@example.com", panic: o.panic === undefined ? async () => { calls.push("panic"); return ["Every unlocked device was locked", "2 chat processes stopped"]; } : o.panic, log: () => {}, now: () => clock, aboutFile: path.join(dir, "deployed.json"), uptime: () => (o.uptime == null ? 90 : o.uptime), setTimer: o.setTimer });
  const call = (method, p, body, headers = { "x-byx": "1" }) => new Promise((resolve) => { const req = new EventEmitter(); req.method = method; req.headers = headers; req.destroy = () => {}; const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; } }; Promise.resolve(S.handleApi(req, res, new URL(p, "http://x"))).then(() => resolve(res)); process.nextTick(() => { if (body !== undefined) req.emit("data", JSON.stringify(body)); req.emit("end"); }); });
  return { dir, S, call, calls, tick: (ms) => { clock += ms; }, file: path.join(dir, "audit.jsonl") };
}

test("GET: unlock state, audit (newest first), what was decided today, and the panic checklist", async (t) => {
  const r = rig(t);
  r.S.record({ kind: "setup", what: "Passkey added: Test", who: "you", res: "ok" }); r.tick(60000);
  r.S.record({ kind: "unlock", what: "Unlocked with passkey iPhone", who: "me@example.com", res: "ok" }); r.tick(60000);
  r.S.record({ kind: "access", what: "Sign-in from an unknown device or login", who: "evil@example.com", res: "blocked" });
  const g = await r.call("GET", "/api/v2/security"); assert.equal(g.code, 200);
  assert.deepEqual(g.body.unlock, { enabled: true, unlocked: true, until: Date.UTC(2026, 10, 15, 12, 2, 0) + 4 * 3600e3, methods: { totp: true, passkey: true } });
  assert.deepEqual(g.body.audit.map((e) => e.what), ["Sign-in from an unknown device or login", "Unlocked with passkey iPhone", "Passkey added: Test"]);
  assert.equal(g.body.handled, undefined, "no quick-change or task decisions are kept"); assert.equal(g.body.checklist.length, CHECKLIST.length); assert.equal(g.body.panicReady, true);
  assert.equal((await r.call("POST", "/api/v2/security")).code, 405);
});

test("about: when this process started, and nothing about a deploy", async (t) => {
  const r = rig(t, { uptime: 90 }), t0 = Date.UTC(2026, 10, 15, 12, 0, 0);
  const g = await r.call("GET", "/api/v2/security"); assert.equal(g.code, 200);
  assert.deepEqual(g.body.about, { startedAt: t0 - 90000 });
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


test("observeEvent: typed step-up and gate events; the same blocked caller is written once a minute; text lines mean nothing", (t) => {
  const r = rig(t);
  r.S.observeEvent({ type: "unlocked", ident: "me@example.com|100.1.1.1", method: "passkey", name: "iPhone" }); r.S.observeEvent({ type: "unlocked", ident: "me@example.com|100.1.1.1", method: "code", name: "" });
  r.S.observeEvent({ type: "lockout", ident: "evil@example.com|1.2.3.4" }); r.S.observeEvent({ type: "global_lockout" });
  r.S.observeEvent({ type: "blocked", who: "evil@example.com", why: "identity" }); r.S.observeEvent({ type: "blocked", who: "evil@example.com", why: "identity" }); r.tick(61000); r.S.observeEvent({ type: "blocked", who: "evil@example.com", why: "identity" });
  r.S.observeEvent({ type: "blocked", who: "evil@example.com", why: "stepup" });
  // log text and malformed input are ignored: the regex seam is gone
  r.S.observeEvent({ type: "nothing" }); r.S.observeEvent(null); r.S.observeEvent("step-up: unlocked me@example.com|100.1.1.1 (passkey iPhone)"); r.S.observeEvent({ what: "step-up: unlocked x" });
  const l = r.S.list(); assert.deepEqual(l.map((e) => e.res), ["ok", "ok", "blocked", "blocked", "blocked", "blocked", "blocked", "blocked"]);
  assert.match(l[0].what, /^Unlocked with passkey iPhone for \d+ hours$/); assert.equal(l[0].who, "me@example.com"); assert.match(l[1].what, /with a code/); assert.equal(l[4].what, "Sign-in from an unknown device or login"); assert.equal(l[4].who, "evil@example.com");
  assert.equal(l[5].what, "Sign-in from an unknown device or login (refused 1 more time since 12:00:00 UTC)", "the one held back is counted when its minute is over"); assert.equal(l[6].what, l[4].what);
  assert.match(l[7].what, /second factor/, "the same caller refused for another reason is its own line");
  const w = rig(t); for (const why of ["csrf", "origin", "path", "token", "stepup", "identity"]) w.S.observeEvent({ type: "blocked", who: "me@example.com", why });
  assert.equal(new Set(w.S.list().map((e) => e.what)).size, 6, "each reason has its own text");
  assert.match(w.S.list()[0].what, /same-origin/); assert.match(w.S.list()[1].what, /Origin/); assert.match(w.S.list()[2].what, /socket path/);
  assert.equal(typeof r.S.observeLog, "undefined");
});

// A fake timer: what the limiter asked to run, run by the test when it moves the clock.
const fakeTimers = () => { const q = []; return { q, setTimer: (fn, ms) => { q.push({ fn, ms }); return q.length; }, fire: () => { const due = q.splice(0); for (const x of due) x.fn(); return due.length; } }; };

test("refusal limiter: one line per caller and reason a minute, the rest counted and written when the minute is over (even with nothing after it)", (t) => {
  const r = rig(t), tm = fakeTimers(), S = createSecurity({ dataDir: r.dir, stepUp: null, sendJson() {}, needPost() {}, readJson() {}, now: () => clock, setTimer: tm.setTimer });
  let clock = Date.UTC(2026, 10, 15, 12, 0, 30);
  for (let i = 0; i < 1235; i++) S.observeEvent({ type: "blocked", who: "127.0.0.1", why: "origin" });
  assert.equal(S.list().length, 1, "1,235 refusals, one line"); assert.equal(tm.q.length, 1, "one timer, not one per refusal"); assert.equal(tm.q[0].ms, 60000);
  clock += 30000; assert.equal(tm.fire(), 1); assert.equal(S.list().length, 1, "a timer that fires early writes nothing yet"); assert.equal(tm.q.length, 1, "and waits again for the rest of the minute");
  assert.equal(tm.q[0].ms, 30000); clock += 30000; tm.fire();
  const l = S.list(); assert.equal(l.length, 2); assert.equal(l[1].what, "Connection refused: not from one of our pages (wrong or missing Origin) (refused 1,234 more times since 12:00:30 UTC)");
  assert.equal(l[1].who, "127.0.0.1"); assert.equal(l[1].res, "blocked"); assert.equal(l[1].kind, "access"); assert.equal(tm.q.length, 0, "nothing held back, no timer");
  S.observeEvent({ type: "blocked", who: "127.0.0.1", why: "origin" }); assert.equal(S.list().length, 3, "the next minute starts with a line of its own");
  assert.equal(tm.q.length, 0, "a window with nothing held back needs no timer"); clock += 61000; S.observeEvent({ type: "blocked", who: "127.0.0.1", why: "origin" });
  assert.equal(S.list().length, 4, "and ends without a count line when nothing was held back");
  S.observeEvent({ type: "blocked", who: "127.0.0.1", why: "no such reason" }); S.observeEvent({ type: "blocked", who: "127.0.0.1", why: "identity" });
  assert.equal(S.list().length, 5, "an unknown reason counts as identity (one window, not one per made-up reason)");
});

test("refusal limiter: callers that name themselves cannot flood it; past 20 callers per reason they share one window", () => {
  let clock = 0; const tm = fakeTimers(), out = [];
  const L = createRefusalLimiter({ now: () => clock, setTimer: tm.setTimer, onSummary: (s) => out.push(s) });
  const written = []; for (let i = 0; i < 5000; i++) { const w = L.admit("caller" + i + "@example.com", "identity"); if (w !== null) written.push(w); }
  assert.equal(written.length, 21); assert.equal(written[20], "several callers: caller20@example.com"); assert.equal(L.open(), 21, "memory stays small too");
  assert.equal(L.admit("caller0@example.com", "identity"), null, "a caller with its own window is still counted there");
  assert.equal(L.admit("caller0@example.com", "csrf"), "caller0@example.com", "another reason has its own windows");
  clock = 60000; tm.fire(); assert.deepEqual(out, [{ who: "caller0@example.com", why: "identity", n: 1, since: 0 }, { who: "several callers: caller20@example.com, caller21@example.com, caller22@example.com", why: "identity", n: 4979, since: 0 }]);
  assert.equal(L.open(), 0);
  assert.equal(L.admit("several callers", "identity"), "several callers", "a caller that claims the shared window's name gets a window of its own, not the shared one");
  const bad = createRefusalLimiter({ now: () => clock, setTimer: (fn) => { bad.fn = fn; }, onSummary: () => { throw new Error("sink broke"); } });
  bad.admit("a", "x"); bad.admit("a", "x"); clock += 60000; assert.doesNotThrow(() => bad.fn(), "a broken sink never breaks a request");
});

test("the desktop local door: a process hammering it gets the same bare 403 every time, and the audit log one line plus a count", (t) => {
  const r = rig(t), tm = fakeTimers(); let clock = Date.UTC(2026, 10, 15, 12, 0, 0);
  const S = createSecurity({ dataDir: r.dir, stepUp: null, sendJson() {}, needPost() {}, readJson() {}, auditOnly: true, now: () => clock, setTimer: tm.setTimer });
  const local = createLocalAuth({ secret: "ab".repeat(32), port: () => 47123, origins: ["tauri://localhost"], now: () => clock });
  const gate = createGate({ local }); gate.audit.attach((e) => S.observeEvent(e));
  const req = { method: "GET", url: "/", headers: { host: "127.0.0.1:47123", origin: "tauri://localhost", [SECRET_HEADER]: "wrong".repeat(8) }, socket: { remoteAddress: "127.0.0.1" } };
  for (let i = 0; i < 1000; i++) {
    const d = gate.checkHttp(req); assert.deepEqual(d, { type: "deny", status: 403 });
    const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b; } }; gate.reply(res, d);
    if (i === 999) { assert.equal(res.statusCode, 403); assert.equal(res.body, undefined); assert.deepEqual(res.headers, {}); }
  }
  assert.equal(fs.readFileSync(r.file, "utf8").trim().split("\n").length, 1);
  clock += 60000; tm.fire();
  const lines = fs.readFileSync(r.file, "utf8").trim().split("\n").map((x) => JSON.parse(x));
  assert.equal(lines.length, 2); assert.ok(!JSON.stringify(lines).includes("wrongwrong"), "never the secret it sent");
  assert.deepEqual(lines.map((l) => [l.kind, l.what, l.who, l.res]), [
    ["access", "Local door refused: missing or wrong launch secret", "127.0.0.1", "blocked"],
    ["access", "Local door refused: missing or wrong launch secret (refused 999 more times since 12:00:00 UTC)", "127.0.0.1", "blocked"],
  ], "local-door wording, never 'Sign-in from an unknown device or login'");
  // The other local-door reasons each have their own wording too.
  const say = { remote: "Local door refused: not from this computer", proxy: "Local door refused: the request came through a proxy", host: "Local door refused: wrong Host (not this engine's loopback address)" };
  const tries = { remote: { ...req, socket: { remoteAddress: "10.0.0.9" } }, proxy: { ...req, headers: { ...req.headers, "x-forwarded-for": "10.0.0.9" } }, host: { ...req, headers: { ...req.headers, host: "localhost:47123" } } };
  for (const [why, r2] of Object.entries(tries)) { gate.checkHttp(r2); const l = fs.readFileSync(r.file, "utf8").trim().split("\n").map((x) => JSON.parse(x)).at(-1); assert.equal(l.what, say[why], why); }
});

test("refusal limiter: a caller the gate vouches for (own) always keeps its own window, however many invented callers fill the reason first", () => {
  let clock = 0; const tm = fakeTimers(), out = [];
  const L = createRefusalLimiter({ now: () => clock, setTimer: tm.setTimer, onSummary: (s) => out.push(s) });
  for (let i = 0; i < 500; i++) L.admit("made-up" + i + "@example.com", "stepup");
  assert.equal(L.admit("me@example.com", "stepup", true), "me@example.com", "a verified login is named on its own line, not 'several callers'");
  assert.equal(L.admit("me@example.com", "stepup", true), null, "and counted in its own window after that");
  assert.equal(L.admit("other@example.com", "stepup", false), null, "an unknown caller still goes to the shared window");
  for (let i = 0; i < 30; i++) assert.equal(L.admit("real" + i + "@example.com", "stepup", true), "real" + i + "@example.com", "own windows are never capped into the shared one");
  clock = 60000; tm.fire();
  assert.deepEqual(out.find((s) => s.who === "me@example.com"), { who: "me@example.com", why: "stepup", n: 1, since: 0 });
});

test("observeEvent: a verified caller's refusals keep their own line; unknown ones share the window past 20 callers", (t) => {
  const r = rig(t, { setTimer: () => 1 });
  for (let i = 0; i < 25; i++) r.S.observeEvent({ type: "blocked", who: "x" + i + "@example.com", why: "identity" });
  r.S.observeEvent({ type: "blocked", who: "me@example.com", why: "identity", verified: true });
  const l = r.S.list(); assert.equal(l.at(-1).who, "me@example.com"); assert.equal(l.filter((e) => /^several callers/.test(e.who)).length, 1);
  r.S.observeEvent({ type: "blocked", who: "127.0.0.1", why: "secret", verified: true }); assert.equal(r.S.list().at(-1).what, "Local door refused: missing or wrong launch secret");
});

test("refusal limiter: stop() (flush everything) leaves no timer armed", () => {
  let clock = 0; const armed = [], cleared = [];
  const L = createRefusalLimiter({ now: () => clock, setTimer: (fn, ms) => { armed.push({ fn, ms }); return armed.length; }, clearTimer: (h) => cleared.push(h), onSummary: () => {} });
  L.admit("a", "x"); L.admit("a", "x"); assert.equal(armed.length, 1);
  clock = 5000; L.flush(true); assert.deepEqual(cleared, [1], "the armed timer is cleared once nothing is held back"); assert.equal(L.open(), 0);
  L.flush(true); assert.deepEqual(cleared, [1], "and nothing more to clear after that");
});

test("refusal limiter: the timer follows the earliest window that holds something back; stop writes every count at once", (t) => {
  let clock = 0; const armed = [], cleared = [], out = [];
  const L = createRefusalLimiter({ now: () => clock, setTimer: (fn, ms) => { armed.push({ fn, ms }); return armed.length; }, clearTimer: (h) => cleared.push(h), onSummary: (s) => out.push(s.who) });
  L.admit("a", "x"); clock = 10000; L.admit("b", "x"); L.admit("b", "x");
  assert.deepEqual(armed.map((x) => x.ms), [60000], "b's minute ends at 70 s"); clock = 20000; L.admit("a", "x");
  assert.deepEqual(cleared, [1]); assert.deepEqual(armed.map((x) => x.ms), [60000, 40000], "a's ends sooner (60 s), so the timer moves to it");
  clock = 60000; armed[1].fn(); assert.deepEqual(out, ["a"]); assert.equal(armed.at(-1).ms, 10000, "then waits for b");
  const r = rig(t, { setTimer: () => 1 }); r.S.observeEvent({ type: "blocked", who: "127.0.0.1", why: "secret" }); r.S.observeEvent({ type: "blocked", who: "127.0.0.1", why: "secret" });
  r.S.stop(); assert.equal(r.S.list().length, 2); assert.match(r.S.list()[1].what, /refused 1 more time/);
  r.S.observeEvent({ type: "blocked", who: "127.0.0.1", why: "constructor" }); assert.equal(r.S.list()[2].what, "Sign-in from an unknown device or login", "a reason that is only a name on Object is not a reason");
});

test("the audit file is cut back while the process runs, the oldest refusals going first", (t) => {
  const k = rig(t); k.S.record({ kind: "unlock", what: "Unlocked with a code", who: "me@example.com", res: "ok" });
  for (let i = 0; i < 2200; i++) k.S.record({ kind: "access", what: "refused " + i, who: "127.0.0.1", res: "blocked" });
  const kept = fs.readFileSync(k.file, "utf8").trim().split("\n").map((x) => JSON.parse(x));
  assert.equal(kept[0].what, "Unlocked with a code", "a flood of refusals cannot push an unlock out"); assert.ok(kept.length <= 2100); assert.equal(kept.at(-1).what, "refused 2199");
  assert.ok(!fs.existsSync(k.file + ".tmp"), "the file beside it is gone once renamed");
});

test("the audit file is never left cut by a failed rewrite: the old file stays whole", (t) => {
  const k = rig(t); for (let i = 0; i < 2100; i++) k.S.record({ what: "n" + i });
  const before = fs.readFileSync(k.file, "utf8"); assert.equal(before.trim().split("\n").length, 2100);
  fs.mkdirSync(k.file + ".tmp");          // the file beside it cannot be written, so the cut's rewrite fails part way
  fs.writeFileSync(path.join(k.file + ".tmp", "x"), "keep");
  k.S.record({ what: "n2100" });
  assert.equal(fs.readFileSync(k.file, "utf8"), before, "audit.jsonl keeps its old content, every line whole");
});

test("the audit file is cut back while the process runs, not only at the next start", (t) => {
  const r = rig(t); for (let i = 0; i < 2101; i++) r.S.record({ what: "n" + i });
  const lines = fs.readFileSync(r.file, "utf8").trim().split("\n");
  assert.equal(lines.length, 2000); assert.equal(JSON.parse(lines[1999]).what, "n2100"); assert.equal(JSON.parse(lines[0]).what, "n101");
  r.S.record({ what: "next" }); assert.equal(fs.readFileSync(r.file, "utf8").trim().split("\n").length, 2001, "and appended to after that");
});

test("observeEvent: enrolling an authenticator, pending secrets, passkey add and remove, revoke-all are audited, and the first code of a new secret is NOT an unlock", (t) => {
  const r = rig(t);
  r.S.observeEvent({ type: "totp_enrolled", ident: "me@example.com|100.1.1.1", replaced: false }); r.S.observeEvent({ type: "totp_enrolled", ident: "me@example.com|100.1.1.1", replaced: true });
  r.S.observeEvent({ type: "pending_secret", action: "reset", ident: "me@example.com|100.1.1.1" }); r.S.observeEvent({ type: "pending_secret", action: "cancel", ident: "me@example.com|100.1.1.1" });
  r.S.observeEvent({ type: "passkey_registered", ident: "me@example.com|100.1.1.1", name: "Laptop <b>", count: 2 }); r.S.observeEvent({ type: "passkey_removed", ident: "me@example.com|100.1.1.1", count: 1 }); r.S.observeEvent({ type: "revoke_all" });
  const l = r.S.list(); assert.equal(l.length, 7);
  assert.ok(l.every((e) => e.kind !== "unlock" || e.what === "All unlock cookies were revoked"), "only the revoke is an unlock-kind line");
  assert.ok(!l.some((e) => /^Unlocked/.test(e.what)), "no 'Unlocked' line for enrolling");
  assert.match(l[0].what, /turned on/); assert.match(l[1].what, /replaced/); assert.match(l[2].what, /not active until/); assert.match(l[3].what, /cancelled/); assert.match(l[4].what, /^Passkey added: Laptop <b> \(2 in total\)$/); assert.match(l[5].what, /1 left/);
});

test("lock: needs the write guard, clears the step-up cookie, and says so in the log", async (t) => {
  const r = rig(t);
  assert.equal((await r.call("POST", "/api/v2/security/lock", {}, {})).code, 403); assert.equal(r.S.list().length, 0);
  const x = await r.call("POST", "/api/v2/security/lock", {}); assert.equal(x.code, 200); assert.match(x.headers["Set-Cookie"], /^byx_step=; .*Max-Age=0$/); assert.ok(!/Secure/.test(x.headers["Set-Cookie"]));
  const s = await r.call("POST", "/api/v2/security/lock", {}, { "x-byx": "1", "x-forwarded-proto": "https" }); assert.match(s.headers["Set-Cookie"], /; Secure$/);
  assert.equal(r.S.list()[0].what, "Locked this browser");
});

test("panic: needs the write guard AND the typed words; runs once, logs each action, clears the cookie; 501 when not wired; a failure is reported and logged", async (t) => {
  const r = rig(t);
  assert.equal((await r.call("POST", "/api/v2/security/panic", { confirm: "cut off access", code: "246810" }, {})).code, 403);
  for (const body of [{}, { confirm: "yes" }, { confirm: "cut off" }, { confirm: 1 }]) { const x = await r.call("POST", "/api/v2/security/panic", body); assert.equal(x.code, 400, JSON.stringify(body)); assert.equal(x.body.code, "confirm_required"); }
  assert.deepEqual(r.calls, [], "nothing ran without the words");
  for (const body of [{ confirm: "cut off access" }, { confirm: "cut off access", code: "000000" }]) { const x = await r.call("POST", "/api/v2/security/panic", body); assert.equal(x.code, 403, "the words alone are not enough: a fresh code too (SG-5)"); assert.equal(x.body.code, "fresh_code_required"); }
  assert.deepEqual(r.calls, [], "nothing ran without a fresh code");
  const ok = await r.call("POST", "/api/v2/security/panic", { confirm: " Cut Off Access ", code: "246810" }); assert.equal(ok.code, 200); assert.deepEqual(r.calls, ["panic"]);
  assert.deepEqual(ok.body.actions, ["Every unlocked device was locked", "2 chat processes stopped"]); assert.equal(ok.body.checklist.length, CHECKLIST.length); assert.match(ok.headers["Set-Cookie"], /Max-Age=0/);
  assert.deepEqual(r.S.list().map((e) => e.what).slice(2), ["Panic switch pressed: access cut off", "Every unlocked device was locked", "2 chat processes stopped"]);
  assert.deepEqual(r.S.list().slice(0, 2).map((e) => e.what), ["Panic switch refused: wrong code", "Panic switch refused: wrong code"], "a refused attempt is logged too");
  const none = rig(t, { panic: null }); assert.equal((await none.call("POST", "/api/v2/security/panic", { confirm: "cut off access", code: "246810" })).code, 501); assert.equal((await none.call("GET", "/api/v2/security")).body.panicReady, false);
  const bad = rig(t, { panic: async () => { throw new Error("boom"); } }); const f = await bad.call("POST", "/api/v2/security/panic", { confirm: "cut off access", code: "246810" }); assert.equal(f.code, 500); assert.ok(bad.S.list().some((e) => e.res === "failed" && /boom/.test(e.what)));
});

test("stepUp.revokeAll: cookies issued before it stop working, cookies issued after it work, and it survives a restart", (t) => {
  const dir = tmp(t); const file = path.join(dir, "totp"); fs.writeFileSync(file, b32encode(Buffer.from("panic-test-secret-01")) + "\n");
  let clock = 1_800_000_000_000; const mk = () => createStepUp({ file, now: () => clock, ttlMs: 3600e3, passkeys: { enabled: () => false, material: () => "" } });
  const S = mk(), req = (cookie) => ({ headers: { cookie, "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.1.1.1" } });
  const cookieOf = () => /byx_step=[^;]+/.exec(S.issue(req(""), false))[0];
  const old = cookieOf(); assert.equal(S.valid(req(old)), true); assert.equal(S.expiryOf(req(old)), clock + 3600e3); assert.equal(S.expiryOf(req("")), 0);
  clock += 1000; S.revokeAll(); assert.equal(S.valid(req(old)), false, "an old cookie is dead");
  clock += 1000; const fresh = cookieOf(); assert.equal(S.valid(req(fresh)), true, "a cookie issued after the revoke works");
  assert.equal(mk().valid(req(old)), false, "the revoke is remembered across a restart"); assert.equal(mk().valid(req(fresh)), true);
});

// Replaces the old check that read server.js as text: the real server, a real unlock, then the audit log and the panic switch through HTTP.
test("server end to end: a refused login and an unlock reach the audit log, and the panic switch locks, stops and closes", async (t) => {
  const SECRET = Buffer.from("sec-e2e-secret-012345");
  const s = await startServer(t, { prefix: "byx-sec-", factor: false, setup(home) { fs.writeFileSync(path.join(home, "totp"), b32encode(SECRET) + "\n"); } });
  const FORM = { "content-type": "application/x-www-form-urlencoded" };
  assert.equal((await request(s.port, "GET", "/api/projects", { "tailscale-user-login": "evil@example.com", "x-forwarded-for": "100.9.9.9" })).status, 403, "an unknown login is refused");
  const step = Math.floor(Date.now() / 30000);      // once: a 30 s boundary during the test must not change which code counts as the one already used
  const unlock = await s.req("POST", "/unlock", FORM, "code=" + hotp(SECRET, step));
  assert.equal(unlock.status, 303); const cookie = String(unlock.headers["set-cookie"]).split(";")[0];
  const csrf = (await s.req("GET", "/api/stepup", { cookie })).json.csrf;
  const J = { cookie, "content-type": "application/json", "x-byx": "1", "x-csrf-token": csrf, "sec-fetch-site": "same-origin" };

  const sec = await s.req("GET", "/api/v2/security", { cookie }); assert.equal(sec.status, 200);
  const what = sec.json.audit.map((e) => e.what + " | " + e.who);
  assert.ok(what.some((w) => /^Sign-in from an unknown device or login \| evil@example.com$/.test(w)), "the refused login is in the audit log: " + what.join("; "));
  assert.ok(what.some((w) => /^Unlocked with a code for \d+ hours \| me@example.com$/.test(w)), "the unlock is in the audit log: " + what.join("; "));

  const { ws } = await wsCollect(s.port, { cookie }); const closed = new Promise((res) => ws.on("close", (code) => res(code)));
  const stale = await s.req("POST", "/api/v2/security/panic", J, JSON.stringify({ confirm: "cut off access", code: hotp(SECRET, step) }));
  assert.equal(stale.status, 403, "the code that unlocked this browser cannot also press the panic switch");
  assert.equal(stale.json.code, "fresh_code_required");
  const pn = await s.req("POST", "/api/v2/security/panic", J, JSON.stringify({ confirm: "cut off access", code: hotp(SECRET, step + 1) }));
  assert.equal(pn.status, 200, pn.body);
  for (const re of [/Every unlocked device was locked/, /terminal/, /1 open connection closed/]) assert.ok(pn.json.actions.some((a) => re.test(a)), String(re) + " in " + pn.json.actions.join("; "));
  assert.equal(await closed, 1008, "the open socket was closed by the panic switch");
  assert.equal((await s.req("GET", "/api/stepup", { cookie })).json.unlocked, false, "the cookie that was unlocked a moment ago is dead");
  assert.equal((await s.req("GET", "/api/projects", { cookie })).status, 401);
});
