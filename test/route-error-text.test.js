"use strict";
// Accounts, other providers and Share my setup answer an error that is not one of their own refusals with a fixed sentence: the file system's own words have a path in them. The real error is
// logged. The same for the console, a device with Full control and a Read only one.
const test = require("node:test"), assert = require("node:assert/strict");
const { createRoutes, answerError } = require("../server/http-kit");
const { accountRoutes, loginRoutes, chromeBrowserRoutes, chromeProfileRoutes } = require("../v2/account-store"), { customProviderRoutes } = require("../v2/custom-providers"), { sharedSetupRoutes } = require("../v2/shared-setup");

const disk = () => Object.assign(new Error("EACCES: permission denied, open '/srv/kept/folder/file.json'"), { code: "EACCES", path: "/srv/kept/folder/file.json" });
const fsBad = () => { const e = disk(); e.message = "bad thing, must be /srv/kept/folder"; return e; };      // words the table's usual mapping would take for a refusal
const own = (code, text) => Object.assign(new Error(text), { code });
async function ask(routes, method, p, { scope = "", body = {} } = {}) {
  let out = null; const api = createRoutes({ send: (res, status, o) => { out = { status, ...o }; }, writeAllowed: () => true, deviceScope: () => scope, read: async () => { if (body instanceof Error) throw body; return body; }, onError: answerError }); routes(api);
  await api.handle({ method, headers: {} }, {}, new URL("http://x" + p)); return out;
}
/** Everything a module can call throws this. */
const failing = (e) => new Proxy({}, { get: () => () => { throw e(); } });
const MODULES = { "/api/v2/logins": [(m) => loginRoutes({ accountStore: m }), "could not read the accounts", ["add", "adopt", "rename", "remove"], "could not change the accounts"],
  "/api/v2/custom-providers": [(m) => customProviderRoutes(m), "could not read the providers", ["save", "remove", "test"], "could not save that provider"],
  "/api/v2/shared": [(m) => sharedSetupRoutes(m), "could not read the shared setup", ["set", "recheck", "instructions", "import", "merge"], "could not change the shared setup"] };

test("an unexpected error is a fixed sentence, on reading and on every change, for every scope; the real one is logged", async (t) => {
  const logged = []; t.mock.method(console, "error", (m) => logged.push(String(m)));
  for (const [p, [make, readText, ops, changeText]] of Object.entries(MODULES)) for (const e of [disk, fsBad, () => new Error("plain /srv/kept/x"), () => "text /srv/kept/x"]) {
    for (const scope of ["", "full", "read"]) { logged.length = 0; assert.deepEqual(await ask(make(failing(e)), "GET", p, { scope }), { status: 500, ok: false, error: readText }, p + " " + scope); assert.match(logged.join(), /srv\/kept/); }
    for (const op of ops) { logged.length = 0; const r = await ask(make(failing(e)), "POST", p, { body: { op } }); assert.deepEqual([r.status, r.error, r.code], [400, changeText, undefined], p + " " + op); assert.match(logged.join(), /srv\/kept/); }
  }
  const accounts = { publicList: () => { throw disk(); } };
  for (const scope of ["", "read"]) assert.deepEqual(await ask(accountRoutes({ accounts }), "GET", "/api/v2/accounts", { scope }), { status: 500, ok: false, error: "could not read the accounts" });
  assert.deepEqual(await ask(chromeBrowserRoutes({ chromeBrowsers: failing(disk) }), "POST", "/api/v2/logins/chrome-browsers"), { status: 500, ok: false, error: "could not read the accounts" });
  const chrome = (list, profiles) => chromeProfileRoutes({ accountStore: list, chromeSetup: { offered: true, profiles, open: failing(disk) } }), one = { list: () => [{ id: "a", kind: "claude" }] };
  for (const [list, op] of [[failing(disk), "list"], [one, "list"], [one, "open"]]) assert.deepEqual(await ask(chrome(list, failing(disk)), "POST", "/api/v2/logins/chrome-profile", { body: { op, id: "a" } }), { status: 500, ok: false, error: "could not read the accounts" }, op);
});

test("the modules' own refusals and a refused body are said as before, and not logged", async (t) => {
  const logged = []; t.mock.method(console, "error", (m) => logged.push(String(m)));
  for (const [p, code, status] of [["/api/v2/logins", "bad", 400], ["/api/v2/logins", "fixed", 400], ["/api/v2/logins", "busy", 400], ["/api/v2/logins", "missing", 404], ["/api/v2/custom-providers", "bad", 400], ["/api/v2/custom-providers", "missing", 404],
    ["/api/v2/shared", "bad", 400], ["/api/v2/shared", "off", 400], ["/api/v2/shared", "failed", 400], ["/api/v2/shared", "missing", 404], ["/api/v2/shared", "exists", 409]]) {
    const [make, , ops] = MODULES[p]; for (const op of ops) { const r = await ask(make(failing(() => own(code, "a sentence of its own"))), "POST", p, { body: { op } }); assert.deepEqual([r.status, r.error], [status, "a sentence of its own"], p + " " + op + " " + code); }
  }
  for (const [p, [make]] of Object.entries(MODULES)) {
    assert.deepEqual(await ask(make(failing(disk)), "POST", p, { body: own("too_large", "too large") }), { status: 413, ok: false, error: "too large" }, p); assert.deepEqual(await ask(make(failing(disk)), "POST", p, { body: own("bad_json", "bad json") }), { status: 400, ok: false, error: "bad json" }, p);
    assert.equal((await ask(make(failing(disk)), "POST", p, { body: { op: "nope" } })).status, 400);
  }
  assert.deepEqual(logged, []);
});
