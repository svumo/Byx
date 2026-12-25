"use strict";
// Every route under /api/v2/, read from the one table v2/index.js makes with everything wired in: each GET says what a Read only paired device gets, that agrees with what the
// gate refuses, and it is what is answered. A new route belongs in ROUTES below; a GET that says nothing stops the start (server/http-kit.js createRoutes, test/http-methods.test.js).
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { Readable } = require("node:stream");
const { createV2 } = require("../v2");
const { DEVICE_NEVER } = require("../server/gate");
const { createCredentialStore } = require("../server/credentials");
const { createSetupMcp } = require("../v2/setup-mcp");

// [method, a path of that route, what a Read only device gets], in the table's order. "same": the same answer as everyone. "refused": nothing (the gate). "view": an answer of its own.
// Before you write "same" for a new GET: it goes, whole, to a device the person allowed only to look.
const ROUTES = [
  ["GET", "/api/v2/security", "refused"], ["GET", "/api/v2/security/link-requests", "refused"], ["POST", "/api/v2/security/devices/approve-options"],
  ["POST", "/api/v2/security/devices/approve"], ["POST", "/api/v2/security/devices/deny"], ["POST", "/api/v2/security/devices/revoke"], ["POST", "/api/v2/security/lock"],
  ["POST", "/api/v2/security/panic"], ["GET", "/api/v2/claude-memory", "same"], ["GET", "/api/v2/claude-memory/notes", "same"], ["GET", "/api/v2/claude-memory/note", "same"],
  ["GET", "/api/v2/claude-memory/history", "same"], ["GET", "/api/v2/claude-memory/search", "same"], ["POST", "/api/v2/claude-memory/note"], ["POST", "/api/v2/claude-memory/create"],
  ["GET", "/api/v2/synced", "refused"], ["POST", "/api/v2/synced/accept"], ["GET", "/api/v2/synced/record", "refused"], ["GET", "/api/v2/synced/image", "refused"],
  ["POST", "/api/v2/synced/delete"], ["POST", "/api/v2/synced/delete-device"], ["POST", "/api/v2/synced/continue"], ["GET", "/api/v2/sync-out", "same"], ["POST", "/api/v2/sync-out"],
  ["GET", "/api/v2/bypass", "same"], ["POST", "/api/v2/bypass"], ["GET", "/api/v2/flows", "same"], ["GET", "/api/v2/flows/run", "same"], ["POST", "/api/v2/flows"],
  ["GET", "/api/v2/term/t1/file", "same"], ["GET", "/api/v2/push/key", "same"], ["GET", "/api/v2/push/status", "same"], ["POST", "/api/v2/push/subscribe"],
  ["POST", "/api/v2/push/unsubscribe"], ["POST", "/api/v2/push/test"], ["GET", "/api/v2/term", "same"], ["GET", "/api/v2/term-images/t1-1700000000000-0a1b2c.png", "same"],
  ["GET", "/api/v2/term/t1/transcript", "same"], ["POST", "/api/v2/term-files/remove"], ["POST", "/api/v2/term-files"], ["GET", "/api/v2/skills", "same"], ["GET", "/api/v2/setup", "view"],
  ["POST", "/api/v2/setup", "view"], ["GET", "/api/v2/server-usage", "same"], ["GET", "/api/v2/accounts", "same"], ["GET", "/api/v2/attachments", "same"], ["POST", "/api/v2/attachments"],
  ["GET", "/api/v2/credentials", "view"], ["GET", "/api/v2/credentials/status", "same"], ["POST", "/api/v2/credentials"], ["GET", "/api/v2/mcp", "same"], ["GET", "/api/v2/setup/mcp", "view"],
  ["POST", "/api/v2/setup/mcp"], ["GET", "/api/v2/custom-providers", "same"], ["POST", "/api/v2/custom-providers"], ["GET", "/api/v2/clis", "same"], ["GET", "/api/v2/logins", "same"],
  ["POST", "/api/v2/logins"], ["POST", "/api/v2/logins/chrome-profile"], ["POST", "/api/v2/logins/chrome-browsers"], ["GET", "/api/v2/shared", "same"], ["POST", "/api/v2/shared"], ["GET", "/api/v2/setup/adopt", "view"], ["GET", "/api/v2/setup/item", "view"],
  ["POST", "/api/v2/setup/adopt"], ["GET", "/api/v2/earlier-chats", "same"], ["GET", "/api/v2/earlier-chats/a%20b", "same"], ["GET", "/api/v2/changelog", "same"],
  ["GET", "/api/v2/setup/memory", "view"], ["POST", "/api/v2/setup/memory", "view"], ["GET", "/api/v2/settings", "same"], ["POST", "/api/v2/settings"], ["GET", "/api/v2/prompts", "same"],
  ["POST", "/api/v2/prompts"],
];

function rig(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "v2r-")), dataDir = path.join(dir, "data");
  const v2 = createV2({ dataDir, home: dir, projScan: () => [], bcast() {}, sendJson: (res, code, o) => { res.code = code; res.body = o; },
    writeAllowed: (req, type) => req.headers["x-byx"] === "1" && (!type || type.test(req.headers["content-type"] || "")), deviceScope: (req) => req.headers["x-device"] || "",
    terminals: { list: () => [], get: () => null, subscribe: () => () => {} }, termAccounts: () => ["default"],
    credentials: createCredentialStore({ file: path.join(dir, "credentials.json") }), setupMcp: createSetupMcp({ home: dir, dataDir, mcpFile: () => path.join(dir, "mcp.json") }),
    customProviders: { presets: () => [], list: () => [] }, clis: { status: async () => ({ clis: [] }) }, accountStore: { list: () => [], tools: () => ({}) }, chromeBrowsers: { check: async () => [], stop() {} }, chromeSetup: { offered: false, open: { stop() {} } },
    sharedSetup: { dir: () => "", view: () => ({}), state: () => ({}) }, synced: { list: () => [] }, syncOut: { out: {}, recordOf: () => null }, pushSender: () => {} });
  t.after(() => { v2.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const call = async (method, p, { headers = { "x-byx": "1" }, body = "" } = {}) => { const res = { statusCode: 200, setHeader() {}, end(b) { if (this.code === undefined) { this.code = this.statusCode; this.body = b; } } }; await v2.handleApi(Object.assign(Readable.from(body ? [Buffer.from(body)] : []), { method, headers }), res, new URL(p, "http://x")); return res; };
  return { dir, v2, call };
}
const fits = (r, p) => (r.pattern instanceof RegExp ? r.pattern.test(p) : r.pattern === p);
const says = (r) => (typeof r.readOnly === "function" ? "view" : r.readOnly);

test("every route is in the list above, in the table's order, and every GET says what a Read only device gets", (t) => {
  const all = rig(t).v2.routes();
  for (const r of all) if (r.method === "GET") assert.ok(["same", "refused", "view"].includes(says(r)), "GET " + r.pattern + " says nothing about a Read only device");
  assert.deepEqual(all.map((r, i) => [r.method, ROUTES[i] && fits(r, ROUTES[i][1]) ? ROUTES[i][1] : String(r.pattern), says(r)].filter(Boolean)), ROUTES);
});

test("a path belongs to one pattern per method, so the order of the table decides no answer", (t) => {
  const all = rig(t).v2.routes();
  for (const [method, p] of ROUTES) assert.equal(all.filter((r) => r.method === method && fits(r, p)).length, 1, method + " " + p);
  for (const [, p] of ROUTES) assert.equal(new Set(all.filter((r) => fits(r, p)).map((r) => String(r.pattern))).size, 1, "one pattern has " + p);
});

test("refused is said exactly where the gate refuses a device's token", () => {
  for (const [method, p, readOnly] of ROUTES) if (method === "GET") assert.equal(readOnly === "refused", DEVICE_NEVER.test(p), p);
});

test("a view of its own is what a Read only device is sent, and it names nothing; a device with Full control and the console get the whole answer", async (t) => {
  const r = rig(t), own = ROUTES.filter(([method, , readOnly]) => method === "GET" && readOnly === "view").map(([, p]) => p);
  assert.ok(own.length >= 6);
  for (const p of own) {
    const read = await r.call("GET", p, { headers: { "x-device": "read" } }), text = JSON.stringify(read.body);
    assert.equal(read.code, 200, p); assert.equal(read.body.access, "read", p); assert.equal(read.body.device, true, p);
    assert.ok(!text.includes(JSON.stringify(r.dir).slice(1, -1)), "no folder of this machine in " + p); assert.ok(!("servers" in read.body || "items" in read.body || "history" in read.body || "inventory" in read.body), "no list in " + p);
    for (const headers of [{}, { "x-device": "full" }]) assert.notEqual(((await r.call("GET", p, { headers })).body || {}).access, "read", p);
  }
});

test("the precedence of the refusals: an unknown path is 404 for every method, a known one with a wrong method 405 before the write check, then 403, then the body", async (t) => {
  const r = rig(t), METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
  for (const method of METHODS) for (const p of ["/api/v2/", "/api/v2/nope", "/api/v2/security/nope", "/api/v2/push/nope", "/api/v2/term/t1/nope", "/api/v2/claude-memory/", "/api/v2/skills/"]) {
    const x = await r.call(method, p, { headers: {} }); assert.deepEqual([x.code, x.body], [404, { ok: false, error: "not found" }], method + " " + p);
  }
  for (const p of new Set(ROUTES.map(([, path_]) => path_))) {
    const has = ROUTES.filter((x) => x[1] === p).map((x) => x[0]);
    for (const method of METHODS.filter((m) => !has.includes(m))) { const x = await r.call(method, p, { headers: {} }); assert.equal(x.code, 405, method + " " + p); if (!/\/term\/t1\/file$/.test(p)) assert.deepEqual(x.body, { ok: false, error: has.join(" or ") + " only" }, method + " " + p); }
    if (has.includes("POST")) { const x = await r.call("POST", p, { headers: {}, body: "{not json" }); assert.deepEqual([x.code, x.body], [403, { ok: false, error: "forbidden" }], "POST " + p + " without the write check"); }
  }
  assert.equal((await r.call("POST", "/api/v2/settings", { body: "{not json" })).code, 400);
  assert.equal((await r.call("POST", "/api/v2/term-files?chat=new&name=a.txt", { headers: { "x-byx": "1", "content-type": "application/json" } })).code, 403, "an upload asks for its own content type");
});

test("the desktop profile has the audit log only under /api/v2/security and no push", (t) => {
  const env = { BYX_PROFILE: "desktop", BYX_DATA: path.join(os.tmpdir(), "v2r-desktop") }, was = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env); t.after(() => { for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  const got = rig(t).v2.routes().map((r) => String(r.pattern)).filter((p) => /security|push/.test(p));
  assert.deepEqual(got, ["/api/v2/security"]);
});

// ---- one table, the modules' own error mappings
const { routesOf } = require("./helpers/routes");
const ask = async (handle, method, p, body = {}) => { const res = { statusCode: 200, setHeader() {}, end(b) { this.raw = String(b); } }; await handle(Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method, headers: {} }), res, new URL(p, "http://x")); return { status: res.statusCode, body: JSON.parse(res.raw) }; };

test("the terminal bridge answers its own errors with their code and hands every other one on to the table's mapping", async () => {
  const { createHttp } = require("../src/terminals/bridge/http.ts");
  class BridgeError extends Error { constructor(code, m) { super(m); this.code = code; } }
  let e; const d = { dataDir: os.tmpdir(), files: { remove: () => { throw e; } }, summaries: () => [], accountRows: () => [], modeList: () => [], snapshot: () => { throw e; }, BridgeError };
  const handle = routesOf(createHttp(d).routes), get = () => ask(handle, "GET", "/api/v2/term/t1/transcript");
  e = new BridgeError("busy", "it is working"); assert.deepEqual(await get(), { status: 409, body: { ok: false, error: "it is working", code: "busy" } });
  e = new BridgeError("odd", "x"); assert.equal((await get()).status, 500);
  e = new Error("bad limit"); assert.deepEqual(await get(), { status: 400, body: { ok: false, error: "bad limit" } });
  e = new Error("disk"); assert.deepEqual(await get(), { status: 500, body: { ok: false, error: "disk" } });
  assert.deepEqual(await ask(handle, "POST", "/api/v2/term-files/remove", { id: "x" }), { status: 500, body: { ok: false, error: "disk" } });
});

test("an internal error's own text is not sent by a change to the logins, a custom provider or the shared setup, nor by memory or workflows", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "v2r-err-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const SECRET = "cannot open /srv/private/list.json", boom = () => { throw new Error(SECRET); }, coded = () => { throw Object.assign(new Error(SECRET), { code: "ENOENT" }); };
  const memory = require("../v2/claude-memory").createClaudeMemory({ dir, git: false }); memory.store.available = boom; memory.store.create = coded;
  const flows = require("../v2/flows").createFlows({ dataDir: dir, accounts: require("../server/accounts"), lookup: () => null, allowBypass: () => false, worktreeRoot: dir }); flows._store.settings.get = boom; t.after(() => flows.stop());
  const { loginRoutes } = require("../v2/account-store"), { customProviderRoutes } = require("../v2/custom-providers"), { sharedSetupRoutes } = require("../v2/shared-setup");
  for (const [routes, method, p, body, status, error] of [
    [loginRoutes({ accountStore: { add: boom } }), "POST", "/api/v2/logins", { op: "add" }, 400, "could not change the accounts"],
    [customProviderRoutes({ saveProviderChecked: boom }), "POST", "/api/v2/custom-providers", { op: "save" }, 400, "could not save that provider"],
    [sharedSetupRoutes({ set: boom }), "POST", "/api/v2/shared", { op: "set" }, 400, "could not change the shared setup"],
    [sharedSetupRoutes({ set: coded }), "POST", "/api/v2/shared", { op: "set" }, 400, "could not change the shared setup"],
    [memory.routes, "GET", "/api/v2/claude-memory", {}, 500, "internal error"], [memory.routes, "POST", "/api/v2/claude-memory/create", {}, 500, "internal error"],
    [flows.routes, "GET", "/api/v2/flows", {}, 500, "that did not work"],
  ]) { const r = await ask(routesOf(routes), method, p, body); assert.deepEqual([r.status, r.body], [status, { ok: false, error }], method + " " + p); }
});
