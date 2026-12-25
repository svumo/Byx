"use strict";
// Every route under /api/v2/, read from the one table v2/index.js makes with everything wired in: each GET says what a Read only paired device gets, that agrees with what the
// gate refuses, and it is what is answered. A new route belongs in ROUTES (helpers/v2-table.js); a GET that says nothing stops the start (server/http-kit.js createRoutes, test/http-methods.test.js).
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), { Readable } = require("node:stream");
const { DEVICE_NEVER } = require("../server/gate");
const { ROUTES, rig, fits, says } = require("./helpers/v2-table");

test("every route is in the list of helpers/v2-table.js, in the table's order, and every GET says what a Read only device gets", (t) => {
  const all = rig(t).v2.routes();
  for (const r of all) if (r.method === "GET") assert.ok(["same", "refused", "view", "less"].includes(says(r)), "GET " + r.pattern + " says nothing about a Read only device");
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
    assert.ok(!text.includes(JSON.stringify(r.dir).slice(1, -1)), "no folder of this machine in " + p); 
    for (const k of ["servers", "items", "history", "inventory", "hubs", "notes", "hits", "found", "text"]) assert.ok(Object.values(read.body[k] || {}).every((x) => typeof x === "boolean"), "no " + k + " in " + p);      // an empty list (for an older console) and on/off switches are fine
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
