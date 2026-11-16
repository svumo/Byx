// v2 wiring, no server process: createV2 on its own. Covers the HTTP handler's validation and write guard, the usage endpoint and refresh,
// v2_sync, and a new terminal chat getting its attachments. (The attach notes for pi chats went with the pi chats; the terminal ones are in v2-termattach.test.js.)
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { EventEmitter } = require("events");
const { createV2 } = require("../v2");
const { usageRig } = require("./helpers/usage-rig");

function rig(t, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "v2w-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const proj = path.join(dir, "pi-web"), other = path.join(dir, "other");
  const bc = [];
  const v2 = createV2({
    dataDir: path.join(dir, "data"), home: dir, projScan: () => [{ name: "pi-web", path: proj }],
    bcast: (o) => bc.push(o),
    sendJson: (res, code, o) => { res.code = code; res.body = o; return res; }, writeAllowed: (req) => req.headers["x-pi-web"] === "1",
    log: () => {}, ...extra,
  });
  const call = (method, url, body, headers = { "x-pi-web": "1" }) => new Promise((resolve) => {
    const req = new EventEmitter(); req.method = method; req.headers = headers; req.destroy = () => {};
    const res = {}; const u = new URL(url, "http://x");
    Promise.resolve(v2.handleApi(req, res, u)).then(() => resolve(res));
    process.nextTick(() => { if (body !== undefined) req.emit("data", typeof body === "string" ? body : JSON.stringify(body)); req.emit("end"); });
  });
  return { dir, proj, other, v2, bc, call };
}

test("the HTTP handler validates input, needs writeAllowed for every POST, and rejects wrong methods", async (t) => {
  const r = rig(t);
  assert.equal((await r.call("POST", "/api/v2/attachments", { scope: "everywhere", type: "skill", id: "a", mode: "on" }, {})).code, 403, "no x-pi-web header");
  assert.equal((await r.call("POST", "/api/v2/settings", { theme: "light" }, {})).code, 403);
  for (const bad of [{ scope: "nonsense", type: "skill", id: "a", mode: "on" }, { scope: "everywhere", type: "x", id: "a", mode: "on" }, { scope: "everywhere", type: "skill", id: "", mode: "on" }, { scope: "everywhere", type: "skill", id: "a", mode: "maybe" }, { scope: "everywhere", items: [{ type: "skill" }] }, { scope: "everywhere", items: "no" }]) {
    const res = await r.call("POST", "/api/v2/attachments", bad); assert.equal(res.code, 400, JSON.stringify(bad)); assert.equal(res.body.ok, false);
  }
  assert.equal((await r.call("POST", "/api/v2/attachments", "{not json")).code, 400);
  assert.equal((await r.call("POST", "/api/v2/attachments", "x".repeat(70000))).code, 413, "oversized body: 413 (was 400, and the socket was destroyed on a real server)");
  assert.equal((await r.call("PUT", "/api/v2/attachments", {})).code, 405); assert.equal((await r.call("POST", "/api/v2/skills", {})).code, 405); assert.equal((await r.call("POST", "/api/v2/usage", {})).code, 405);
  assert.equal((await r.call("GET", "/api/v2/nope")).code, 404);
  assert.deepEqual(r.v2._store.get(), {}, "nothing was stored by any rejected request");
});

test("usage endpoint: empty and stale with no usage service, with a swap suggestion once the service has numbers", async (t) => {
  const r = rig(t);
  let res = await r.call("GET", "/api/v2/usage?current=spare"); assert.deepEqual(res.body, { ok: true, accounts: [], at: 0, stale: true, suggestion: null });
  const R = usageRig(t, { spare: { five: 95 }, work: { five: 20 }, personal: { five: 50 } });
  const rr = rig(t, { usage: R.svc });
  await R.svc.poll();
  res = await rr.call("GET", "/api/v2/usage?current=spare"); assert.equal(res.body.stale, false); assert.equal(res.body.suggestion.to, "work"); assert.equal(res.body.accounts.length, 3);
  assert.deepEqual(rr.bc.filter((m) => m.type === "usage_all").map((m) => m.accounts.map((a) => a.id)), [["spare", "work", "personal"]], "a successful poll is pushed to every client");
  assert.equal((await rr.call("GET", "/api/v2/usage")).body.suggestion, null);
});

test("usage_refresh: forces a poll and broadcasts usage_all; a second one within 15 s only re-sends the cached state with a note", async (t) => {
  const R = usageRig(t, { spare: { five: 10 }, work: { five: 20 }, personal: { five: 30 } });
  const r = rig(t, { usage: R.svc });
  const out = []; const ask = () => new Promise((res) => { assert.equal(r.v2.handleWs({ type: "usage_refresh" }, { reply: (o) => { out.push(o); res(o); }, login: "me" }), true); });
  const a = await ask();
  assert.deepEqual([a.type, a.refreshed], ["usage_refresh_result", true]); assert.equal(R.calls.length, 3); assert.equal(r.bc.filter((m) => m.type === "usage_all").length, 1);
  assert.equal(r.bc.find((m) => m.type === "usage_all").note, undefined);
  R.clock.t += 3000; const b = await ask();
  assert.equal(b.refreshed, false); assert.match(b.note, /refresh again in 12 s/); assert.equal(R.calls.length, 3, "no second poll");
  const sent = r.bc.filter((m) => m.type === "usage_all"); assert.equal(sent.length, 2); assert.equal(sent[1].note, b.note); assert.equal(sent[1].accounts.length, 3);
  const bare = rig(t); const o2 = await new Promise((res) => bare.v2.handleWs({ type: "usage_refresh" }, { reply: res, login: "me" }));
  assert.equal(o2.refreshed, false, "with no usage service there is nothing to refresh, and it says so");
});

test("v2_sync replies with usage, this person's settings and the notes still waiting (none without terminals)", async (t) => {
  const r = rig(t);
  await r.call("POST", "/api/v2/settings", { accent: "#0f7a70" }, { "x-pi-web": "1", "tailscale-user-login": "me@x.com" });
  await r.call("POST", "/api/v2/attachments", { scope: "everywhere", type: "skill", id: "a", mode: "on" });
  const out = []; const handled = r.v2.handleWs({ type: "v2_sync" }, { reply: (o) => out.push(o), login: "me@x.com" });
  assert.equal(handled, true); assert.deepEqual(out.map((o) => o.type), ["usage_all", "v2_settings", "attach_pending"]);
  assert.equal(out[1].settings.accent, "#0f7a70");
  assert.deepEqual(out[2].pending, [], "no chat is running, so nothing is waiting");
  assert.equal(r.v2.handleWs({ type: "v2_other" }, { reply() {}, login: "" }), false, "unknown v2_ messages fall through");
});

test("usage_refresh with force and an account skips the 15 s limit; without an account it is ignored", async (t) => {
  const R = usageRig(t, { spare: { five: 10 }, work: { five: 20 }, personal: { five: 30 } });
  const r = rig(t, { usage: R.svc });
  const ask = (m) => new Promise((res) => { assert.equal(r.v2.handleWs({ type: "usage_refresh", ...m }, { reply: res, login: "me" }), true); });
  assert.equal((await ask({})).refreshed, true); R.clock.t += 3000;
  assert.equal((await ask({ force: true })).refreshed, false, "force alone does nothing");
  assert.equal((await ask({ force: true, account: "spare" })).refreshed, true); assert.equal(R.calls.length, 6);
});

test("V2.stop() drops its usage listener, and start() puts it back", async (t) => {
  const R = usageRig(t, { spare: { five: 10 }, work: { five: 20 }, personal: { five: 30 } });
  const r = rig(t, { usage: R.svc });
  const n = () => r.bc.filter((m) => m.type === "usage_all").length;
  await R.svc.poll(); assert.equal(n(), 1);
  r.v2.stop(); await R.svc.poll(); assert.equal(n(), 1, "a stopped V2 no longer broadcasts");
  r.v2.start(); await R.svc.poll(); assert.equal(n(), 2); r.v2.stop();
});

test("a new terminal chat gets the project's attachments in front of its first message, and its own ticks are saved under chat:<terminal id>", async (t) => {
  const submitted = [], T = new Map();
  const terminals = {
    get: (id) => T.get(id) || null, list: () => [...T.values()].map((x) => terminals.info(x)),
    info: (x) => ({ id: x.id, name: x.name, cwd: x.cwd, status: "idle", model: x.model, permissionMode: x.permissionMode, account: x.account, pid: 7, source: "ui", createdAt: 1, lastActiveAt: null, turns: 0, sid: "s", exitCode: null, live: true }),
    create: (c) => { const x = { id: "t" + (T.size + 1), ...c, p: { pid: 7 }, pid: 7, status: "idle", subs: new Set(), eventsFile: null, transcript: null, buf: "", outTotal: 0, turns: 0, sid: "s" }; T.set(x.id, x); return x; },
    waitReady: async () => {}, submit: async (id, text) => { submitted.push([id, text]); }, accounts: async () => [],
  };
  const r = rig(t, { terminals, termAccounts: ["spare"], defaultAccount: () => "spare" });
  await r.call("POST", "/api/v2/attachments", { scope: "project:pi-web", type: "skill", id: "ui-check", mode: "on" });
  const out = []; assert.equal(r.v2.handleWs({ type: "v2_term_create", project: "pi-web", account: "spare", text: "go", attach: [{ type: "memory", id: "notes", mode: "on" }] }, { reply: (o) => out.push(o), login: "me" }), true);
  const end = Date.now() + 2000; while (!submitted.length && Date.now() < end) await new Promise((x) => setTimeout(x, 10));
  assert.equal(out[0].type, "v2_term_created"); assert.equal(out[0].terminal.id, "t1");
  assert.match(submitted[0][1], /^\[pi-web\] Attached to this chat\. skills: ui-check; memory: notes\.[^\n]*\n\ngo$/);
  const got = await r.call("GET", "/api/v2/attachments?chat=t1");
  assert.deepEqual(got.body.data["chat:t1"], [{ type: "memory", id: "notes", mode: "on" }]);
  r.v2.stop();
});
