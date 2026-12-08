"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { onlyMethod, needPost, createRoutes } = require("../server/http-kit");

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
  const needPost = (req, res) => { log.push("needPost"); if (extra.deny) { res.code = 403; res.body = { ok: false, error: "forbidden" }; return false; } return true; };
  const api = createRoutes({ send, needPost, onError: extra.onError });
  api.get("/a", (req, res) => { log.push("get /a"); res.code = 200; });
  api.post("/a", (req, res) => { log.push("post /a"); res.code = 200; });
  api.get("/only-get", (req, res) => { res.code = 200; });
  api.post(/^\/item\/(\d+)\/run$/, (req, res, url, m) => { log.push("run " + m[1]); res.code = 200; });
  api.get("/boom", () => { throw Object.assign(new Error("kaboom"), { code: "x" }); });
  return { api, log };
}

test("router: a path nobody lists is not handled (the caller answers 404)", async () => {
  const { api } = router(); const r = await call(api, "GET", "/nope"); assert.equal(r.handled, false); assert.equal(r.res.code, 0);
  assert.equal(api.matches("/a"), true); assert.equal(api.matches("/item/7/run"), true); assert.equal(api.matches("/nope"), false);
});

test("router: the method picks the handler; POST routes run needPost first; a regex route passes its match", async () => {
  const { api, log } = router();
  await call(api, "GET", "/a"); await call(api, "POST", "/a"); await call(api, "POST", "/item/42/run");
  assert.deepEqual(log, ["get /a", "needPost", "post /a", "needPost", "run 42"]);
});

test("router: a wrong method is a 405 that names the methods the path has; needPost and the handler are not run", async () => {
  const { api, log } = router();
  let r = await call(api, "POST", "/only-get"); assert.equal(r.res.code, 405); assert.deepEqual(r.res.body, { ok: false, error: "GET only" });
  r = await call(api, "PUT", "/a"); assert.equal(r.res.code, 405); assert.deepEqual(r.res.body, { ok: false, error: "GET or POST only" });
  r = await call(api, "GET", "/item/1/run"); assert.equal(r.res.code, 405); assert.deepEqual(r.res.body, { ok: false, error: "POST only" });
  assert.deepEqual(log, []);
});

test("router: when needPost says no, the handler does not run and the answer is needPost's own", async () => {
  const { api, log } = router({ deny: true }); const r = await call(api, "POST", "/a");
  assert.equal(r.handled, true); assert.equal(r.res.code, 403); assert.deepEqual(log, ["needPost"]);
});

test("router: a handler that throws goes to onError; with no onError it is thrown on", async () => {
  const seen = []; const { api } = router({ onError: (res, e) => { seen.push(e.message); res.code = 500; } });
  const r = await call(api, "GET", "/boom"); assert.equal(r.handled, true); assert.deepEqual(seen, ["kaboom"]); assert.equal(r.res.code, 500);
  const bare = createRoutes({ send: () => {} }); bare.get("/boom", () => { throw new Error("raw"); });
  await assert.rejects(() => call(bare, "GET", "/boom"), /raw/);
});
