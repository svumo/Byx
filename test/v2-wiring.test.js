// v2 wiring, no server process: createV2 on its own. Covers the HTTP handler's validation and write guard,
// v2_sync, and a new terminal chat getting its attachments. (The attach notes for earlier chats went with the earlier chats; the terminal ones are in v2-termattach.test.js.)
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { EventEmitter } = require("events");
const { createV2 } = require("../v2");

function rig(t, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "v2w-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const proj = path.join(dir, "byx"), other = path.join(dir, "other");
  const bc = [];
  const v2 = createV2({
    dataDir: path.join(dir, "data"), home: dir, projScan: () => [{ name: "byx", path: proj }],
    bcast: (o) => bc.push(o),
    sendJson: (res, code, o) => { res.code = code; res.body = o; return res; }, writeAllowed: (req) => req.headers["x-byx"] === "1",
    log: () => {}, ...extra,
  });
  const call = (method, url, body, headers = { "x-byx": "1" }) => new Promise((resolve) => {
    const req = new EventEmitter(); req.method = method; req.headers = headers; req.destroy = () => {};
    const res = {}; const u = new URL(url, "http://x");
    Promise.resolve(v2.handleApi(req, res, u)).then(() => resolve(res));
    process.nextTick(() => { if (body !== undefined) req.emit("data", typeof body === "string" ? body : JSON.stringify(body)); req.emit("end"); });
  });
  return { dir, proj, other, v2, bc, call };
}

test("the HTTP handler validates input, needs writeAllowed for every POST, and rejects wrong methods", async (t) => {
  const r = rig(t);
  assert.equal((await r.call("POST", "/api/v2/attachments", { scope: "everywhere", type: "skill", id: "a", mode: "on" }, {})).code, 403, "no x-byx header");
  assert.equal((await r.call("POST", "/api/v2/settings", { theme: "light" }, {})).code, 403);
  for (const bad of [{ scope: "nonsense", type: "skill", id: "a", mode: "on" }, { scope: "everywhere", type: "x", id: "a", mode: "on" }, { scope: "everywhere", type: "skill", id: "", mode: "on" }, { scope: "everywhere", type: "skill", id: "a", mode: "maybe" }, { scope: "everywhere", items: [{ type: "skill" }] }, { scope: "everywhere", items: "no" }]) {
    const res = await r.call("POST", "/api/v2/attachments", bad); assert.equal(res.code, 400, JSON.stringify(bad)); assert.equal(res.body.ok, false);
  }
  assert.equal((await r.call("POST", "/api/v2/attachments", "{not json")).code, 400);
  assert.equal((await r.call("POST", "/api/v2/attachments", "x".repeat(70000))).code, 413, "oversized body: 413 (was 400, and the socket was destroyed on a real server)");
  assert.equal((await r.call("PUT", "/api/v2/attachments", {})).code, 405); assert.equal((await r.call("POST", "/api/v2/skills", {})).code, 405);
  assert.equal((await r.call("GET", "/api/v2/nope")).code, 404);
  assert.deepEqual(r.v2._store.get(), {}, "nothing was stored by any rejected request");
});

test("v2_sync replies with this person's settings and the notes still waiting (none without terminals)", async (t) => {
  const r = rig(t);
  await r.call("POST", "/api/v2/settings", { accent: "#0f7a70" }, { "x-byx": "1", "tailscale-user-login": "me@example.com" });
  await r.call("POST", "/api/v2/attachments", { scope: "everywhere", type: "skill", id: "a", mode: "on" });
  const out = []; const handled = r.v2.handleWs({ type: "v2_sync" }, { reply: (o) => out.push(o), login: "me@example.com" });
  assert.equal(handled, true); assert.deepEqual(out.map((o) => o.type), ["v2_settings", "attach_pending"]);
  assert.equal(out[0].settings.accent, "#0f7a70");
  assert.deepEqual(out[1].pending, [], "no chat is running, so nothing is waiting");
  assert.equal(r.v2.handleWs({ type: "v2_other" }, { reply() {}, login: "" }), false, "unknown v2_ messages fall through");
});

test("a new terminal chat gets the project's attachments in front of its first message, and its own ticks are saved under chat:<terminal id>", async (t) => {
  const submitted = [], T = new Map();
  const terminals = {
    get: (id) => T.get(id) || null, list: () => [...T.values()].map((x) => terminals.info(x)),
    info: (x) => ({ id: x.id, name: x.name, cwd: x.cwd, status: "idle", model: x.model, permissionMode: x.permissionMode, account: x.account, pid: 7, source: "ui", createdAt: 1, lastActiveAt: null, turns: 0, sid: "s", exitCode: null, live: true }),
    create: (c) => { const x = { id: "t" + (T.size + 1), ...c, p: { pid: 7 }, pid: 7, status: "idle", subs: new Set(), eventsFile: null, transcript: null, buf: "", outTotal: 0, turns: 0, sid: "s" }; T.set(x.id, x); return x; },
    waitReady: async () => {}, submit: async (id, text) => { submitted.push([id, text]); }, accounts: async () => [],
  };
  const r = rig(t, { terminals, termAccounts: ["default"], defaultAccount: () => "default" });
  await r.call("POST", "/api/v2/attachments", { scope: "project:byx", type: "skill", id: "ui-check", mode: "on" });
  const out = []; assert.equal(r.v2.handleWs({ type: "v2_term_create", project: "byx", account: "default", text: "go", attach: [{ type: "memory", id: "notes", mode: "on" }] }, { reply: (o) => out.push(o), login: "me" }), true);
  const end = Date.now() + 2000; while (!submitted.length && Date.now() < end) await new Promise((x) => setTimeout(x, 10));
  assert.equal(out[0].type, "v2_term_created"); assert.equal(out[0].terminal.id, "t1");
  assert.match(submitted[0][1], /^\[byx\] Attached to this chat\. skills: ui-check; memory: notes\.[^\n]*\n\ngo$/i);
  const got = await r.call("GET", "/api/v2/attachments?chat=t1");
  assert.deepEqual(got.body.data["chat:t1"], [{ type: "memory", id: "notes", mode: "on" }]);
  r.v2.stop();
});
