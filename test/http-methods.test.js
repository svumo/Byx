"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), http = require("http");
const { onlyMethod, needPost, createRoutes, answerError, answerShort } = require("../server/http-kit");

const rec = () => { const r = { code: 0, body: null }; return { r, send: (res, code, body) => { r.code = code; r.body = body; } }; };

test("onlyMethod: the right method passes silently; a wrong one is answered 405 with the method named", () => {
  const { r, send } = rec();
  assert.equal(onlyMethod({ method: "GET" }, {}, "GET", send), true); assert.equal(r.code, 0);
  assert.equal(onlyMethod({ method: "POST" }, {}, "GET", send), false); assert.equal(r.code, 405); assert.deepEqual(r.body, { ok: false, error: "GET only" });
  assert.equal(onlyMethod({ method: "GET" }, {}, "POST", send), false); assert.deepEqual(r.body, { ok: false, error: "POST only" });
});

test("needPost: POST and writeAllowed, in that order: 405 before 403, and writeAllowed is not asked about a GET", () => {
  const { r, send } = rec(); let asked = 0;
  const allow = (v) => () => { asked++; return v; };
  assert.equal(needPost({ method: "GET" }, {}, allow(true), send), false); assert.equal(r.code, 405); assert.equal(asked, 0);
  assert.equal(needPost({ method: "POST" }, {}, allow(false), send), false); assert.equal(r.code, 403); assert.deepEqual(r.body, { ok: false, error: "forbidden" });
  r.code = 0; assert.equal(needPost({ method: "POST" }, {}, allow(true), send), true); assert.equal(r.code, 0);
});

test("the default sender is the real sendJson: a real response gets status, JSON body and no-store", () => {
  const h = {}; const res = { setHeader: (k, v) => { h[k] = v; }, end: (b) => { res.sent = b; } };
  assert.equal(onlyMethod({ method: "PUT" }, res, "GET"), false);
  assert.equal(res.statusCode, 405); assert.equal(res.sent, JSON.stringify({ ok: false, error: "GET only" })); assert.equal(h["Cache-Control"], "no-store");
});

// ---- createRoutes
const call = async (api, method, p) => { const res = { code: 0, body: null }; const handled = await api.handle({ method }, res, new URL("http://x" + p)); return { handled, res }; };
function router(extra = {}) {
  const log = [];
  const send = (res, code, body) => { res.code = code; res.body = body; };
  const writeAllowed = (req, type) => { log.push("writeAllowed" + (type ? " " + type : "")); return !extra.deny; };
  const api = createRoutes({ send, writeAllowed, loginOf: (req) => (req.headers && req.headers.login) || "", deviceScope: () => extra.scope || "", read: async (req, o) => ({ read: o }), onError: extra.onError });
  api.get("/a", { readOnly: "same" }, (c) => { log.push("get /a"); c.res.code = 200; });
  api.post("/a", (c) => { log.push("post /a"); c.res.code = 200; });
  api.get("/only-get", { readOnly: "same" }, (c) => { c.res.code = 200; });
  api.post(/^\/item\/(\d+)\/run$/, (c) => { log.push("run " + c.match[1]); c.res.code = 200; });
  api.get("/boom", { readOnly: "same" }, () => { throw Object.assign(new Error("kaboom"), { code: "x" }); });
  return { api, log };
}

test("router: a path nobody lists is not handled (the caller answers 404)", async () => {
  const { api } = router(); const r = await call(api, "GET", "/nope"); assert.equal(r.handled, false); assert.equal(r.res.code, 0);
});

test("router: the method picks the handler; POST routes ask writeAllowed first; a regex route passes its match", async () => {
  const { api, log } = router();
  await call(api, "GET", "/a"); await call(api, "POST", "/a"); await call(api, "POST", "/item/42/run");
  assert.deepEqual(log, ["get /a", "writeAllowed", "post /a", "writeAllowed", "run 42"]);
});

test("router: a wrong method is a 405 that names the methods the path has; writeAllowed and the handler are not run", async () => {
  const { api, log } = router();
  let r = await call(api, "POST", "/only-get"); assert.equal(r.res.code, 405); assert.deepEqual(r.res.body, { ok: false, error: "GET only" });
  r = await call(api, "PUT", "/a"); assert.equal(r.res.code, 405); assert.deepEqual(r.res.body, { ok: false, error: "GET or POST only" });
  r = await call(api, "GET", "/item/1/run"); assert.equal(r.res.code, 405); assert.deepEqual(r.res.body, { ok: false, error: "POST only" });
  assert.deepEqual(log, []);
});

test("router: when writeAllowed says no, the handler does not run and the answer is 403 forbidden", async () => {
  const { api, log } = router({ deny: true }); const r = await call(api, "POST", "/a");
  assert.equal(r.handled, true); assert.equal(r.res.code, 403); assert.deepEqual(r.res.body, { ok: false, error: "forbidden" }); assert.deepEqual(log, ["writeAllowed"]);
});

test("router: a handler that throws goes to onError; with no onError it is thrown on", async () => {
  const seen = []; const { api } = router({ onError: (c, e) => { seen.push(e.message); c.res.code = 500; } });
  const r = await call(api, "GET", "/boom"); assert.equal(r.handled, true); assert.deepEqual(seen, ["kaboom"]); assert.equal(r.res.code, 500);
  const bare = createRoutes({ send: () => {} }); bare.get("/boom", { readOnly: "same" }, () => { throw new Error("raw"); });
  await assert.rejects(() => call(bare, "GET", "/boom"), /raw/);
});

test("routes: a mapping that throws itself is answered 500 and says nothing of the error; the real one is logged", async (t) => {
  const logged = []; t.mock.method(console, "error", (m) => logged.push(String(m)));
  const { api } = router({ onError: (c, e) => c.send(409, "current" in e ? e.current : e.message) });      // "in" on a thrown string throws
  api.get("/text", { readOnly: "same" }, () => { throw "just text"; }); api.get("/sent", { readOnly: "same" }, (c) => { c.res.headersSent = true; c.res.end = () => { c.res.ended = true; }; throw "just text"; });
  const r = await call(api, "GET", "/text"); assert.equal(r.handled, true); assert.deepEqual([r.res.code, r.res.body], [500, { ok: false, error: "internal error" }]); assert.match(logged[0], /just text/);
  const late = await call(api, "GET", "/sent"); assert.equal(late.res.ended, true, "an answer already on its way is ended"); assert.notEqual(late.res.code, 500);
});

test("routes: a mapping that fails later, or that answers with a status that is no error's, is answered 500 too", { timeout: 300000 }, async (t) => {
  const logged = []; t.mock.method(console, "error", (m) => logged.push(String(m)));
  const api = createRoutes({ onError: async (c, e) => { await null; if (e.late) throw new Error("late"); return c.send(e.status, { ok: false, error: e.message }); } });      // the real sendJson, on a real server
  const cases = { "/late": { late: true }, "/s100": { status: 100 }, "/s103": { status: 103 }, "/s204": { status: 204 }, "/s200": { status: 200 }, "/s399": { status: 399 }, "/s600": { status: 600 }, "/s1": { status: 1 }, "/snan": { status: "x" }, "/snone": {}, "/s400": { status: 400 }, "/s599": { status: 599 } };
  for (const [p, more] of Object.entries(cases)) api.get(p, { readOnly: "same" }, () => { throw Object.assign(new Error("said " + p), more); });
  let thrown = null; const server = http.createServer((req, res) => { api.handle(req, res, new URL("http://x" + req.url)).catch((e) => { thrown = e; res.destroy(); }); }); await new Promise((r) => server.listen(0, "127.0.0.1", r)); t.after(() => { server.closeAllConnections(); server.close(); });
  for (const p of Object.keys(cases)) {
    const r = await fetch("http://127.0.0.1:" + server.address().port + p, { signal: AbortSignal.timeout(60000) }).catch((e) => assert.fail(p + " was not answered: " + e.message)), kept = p === "/s400" || p === "/s599";
    assert.deepEqual([r.status, (await r.json()).error], kept ? [cases[p].status, "said " + p] : [500, "internal error"], p);
  }
  assert.equal(thrown, null); assert.ok(logged.some((m) => m.includes("said /s100")), "the real error is logged");
});

test("routes: the first matching method decides even when two patterns have the path, and 405 names every method once", async () => {
  const { api, log } = router(); api.post(/^\/on.*$/, (c) => { log.push("second"); c.res.code = 201; });
  assert.equal((await call(api, "GET", "/only-get")).res.code, 200); assert.equal((await call(api, "POST", "/only-get")).res.code, 201);
  const r = await call(api, "DELETE", "/only-get"); assert.equal(r.res.code, 405); assert.equal(r.res.body.error, "GET or POST only");
});

test("routes: a GET must say what a Read only device gets, or the table is not built", () => {
  const { api } = router(), h = () => {};
  for (const opts of [undefined, {}, { readOnly: undefined }, { readOnly: true }, { readOnly: "all" }]) assert.throws(() => api.get("/new", opts, h), /GET \/new: say what a Read only device gets/, JSON.stringify(opts));
  assert.throws(() => api.get("/new", h), /needs a handler/, "the old two-argument form");
  assert.throws(() => api.get("/new", { readOnly: "same" }), /needs a handler/); assert.throws(() => api.post("/new", {}), /needs a handler/);
  assert.throws(() => api.post("/new", { readOnly: "same" }, h), /POST's readOnly is a function/);
  assert.throws(() => api.get("/a", { readOnly: "same" }, h), /GET \/a: registered twice/); assert.throws(() => api.post(/^\/item\/(\d+)\/run$/, h), /registered twice/);
  assert.throws(() => createRoutes({}).post("/new", h), /needs the table's writeAllowed/, "a POST cannot be registered without the write check");
  assert.equal(api.list().some((r) => r.pattern === "/new"), false);
});

test("routes: a Read only device gets the route's own view and never its handler; a full device and the console get the handler", async () => {
  for (const [scope, want] of [["read", "view"], ["full", "all"], ["", "all"]]) {
    const { api, log } = router({ scope });
    api.get("/view", { readOnly: (c) => c.send(200, "view") }, (c) => { log.push("handler"); return c.send(200, "all"); });
    api.get("/same", { readOnly: "same" }, (c) => c.send(200, "all"));
    api.post("/p", { readOnly: (c) => c.send(403, "view") }, (c) => c.send(200, "all"));
    assert.equal((await call(api, "GET", "/view")).res.body, want, scope); assert.deepEqual(log, want === "view" ? [] : ["handler"]);
    assert.equal((await call(api, "GET", "/same")).res.body, "all"); assert.equal((await call(api, "POST", "/p")).res.body, want); assert.deepEqual(log.slice(-1), ["writeAllowed"], "a POST's own answer comes after the write check");
  }
  const { api } = router({ scope: "read", onError: (c, e) => c.send(500, e.message) }); api.get("/bad", { readOnly: () => { throw new Error("in the view"); } }, () => {});
  assert.equal((await call(api, "GET", "/bad")).res.body, "in the view", "a view that throws goes through the same mapping");
});

test("routes: the context reads the body with its own limit, knows the login and the scope, and a type is what writeAllowed is asked for", async () => {
  const { api, log } = router({ scope: "full" }); let got;
  api.post("/ctx", { type: /^x\/y$/ }, async (c) => { got = [await c.body(), await c.body(9, "raw"), c.login, c.scope, c.match, c.url.search]; });
  await api.handle({ method: "POST", headers: { login: "me" } }, {}, new URL("http://x/ctx?q=1"));
  assert.deepEqual(got, [{ read: { limit: 65536, as: "json" } }, { read: { limit: 9, as: "raw" } }, "me", "full", ["/ctx"], "?q=1"]); assert.deepEqual(log, ["writeAllowed /^x\\/y$/"]);
  let login; const plain = createRoutes({ send() {} }); plain.get("/l", { readOnly: "same" }, (c) => { login = [c.login, c.scope]; });
  await plain.handle({ method: "GET", headers: { "tailscale-user-login": "Me@Example.com" } }, {}, new URL("http://x/l")); assert.deepEqual(login, ["me@example.com", ""]);
  await plain.handle({ method: "GET", headers: {} }, {}, new URL("http://x/l")); assert.deepEqual(login, ["", ""]);
});

test("routes: wrongMethod answers a wrong method itself; with() changes the mapping for its own routes and can hand on to the one it replaces", async () => {
  const { api } = router({ onError: (c, e) => c.send(500, "table " + e.message) });
  api.get("/own", { readOnly: "same", wrongMethod: (c) => c.send(405, "own " + c.match[0]) }, (c) => c.send(200, "ok"));
  assert.equal((await call(api, "POST", "/own")).res.body, "own /own"); assert.equal((await call(api, "GET", "/own")).res.body, "ok");
  const mine = api.with({ onError: (c, e, otherwise) => (e.message === "mine" ? c.send(418, "mine") : otherwise()) });
  mine.get("/mine", { readOnly: "same" }, () => { throw new Error("mine"); }); mine.get("/other", { readOnly: "same" }, async () => { throw new Error("other"); });
  assert.equal((await call(api, "GET", "/mine")).res.code, 418); assert.equal((await call(api, "GET", "/other")).res.body, "table other"); assert.equal((await call(api, "GET", "/boom")).res.body, "table kaboom");
  assert.deepEqual(api.list().slice(-2), [{ method: "GET", pattern: "/mine", readOnly: "same" }, { method: "GET", pattern: "/other", readOnly: "same" }], "one table, in order");
  const bare = createRoutes({ send() {} }).with({ onError: (c, e, otherwise) => otherwise() }); bare.get("/x", { readOnly: "same" }, () => { throw new Error("raw"); });
  await assert.rejects(() => call(bare, "GET", "/x"), /raw/, "nothing to hand on to: thrown on");
});

test("the two shared error mappings", () => {
  const by = (map, e) => { let got; map({ send: (s, o) => { got = [s, o.error.length > 60 ? o.error.length : o.error]; } }, e); return got; };
  const E = (m, code) => Object.assign(new Error(m), code ? { code } : {}), long = "x".repeat(500);
  assert.deepEqual([E("too large", "too_large"), E("bad json", "bad_json"), E("bad scope"), E("mode must be on"), E("disk"), E(long), "text"].map((e) => by(answerError, e)), [[413, "too large"], [400, "bad json"], [400, "bad scope"], [400, "mode must be on"], [500, "disk"], [500, 200], [500, "text"]]);
  const short = answerShort("mine");
  assert.deepEqual([E("too large", "too_large"), E("bad json", "bad_json"), E("bad scope"), E("no", "mine"), E(long)].map((e) => by(short, e)), [[400, "too large"], [400, "bad json"], [500, "bad scope"], [400, "no"], [500, 160]]);
});
