"use strict";
// src/http/router.ts (the ordered route table server.js answers from) and src/http/version.ts (the front-end version, worked out once at startup).
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { createRouter } = require("../src/http/router.ts");
const { frontVersion } = require("../src/http/version.ts");

const ROOT = path.join(__dirname, "..");
const resOf = () => { const res = { statusCode: 200, ended: false, body: undefined, end(b) { res.ended = true; res.body = b; } }; return res; };
const send = (res, code, body) => { res.statusCode = code; res.json = body; res.end(JSON.stringify(body)); };
const go = (route, method, p) => { const res = resOf(); const took = route({ method }, res, new URL("http://x" + p)); return { took, res }; };

function table(extra = {}) {
  const seen = [];
  const h = (name) => (req, res) => { seen.push(name); res.end(name); };
  const route = createRouter([
    { path: "/ver", readOnly: "same", handler: h("ver") },
    { prefix: "/api/v2/", readOnly: "by-route", handler: h("v2") },
    { path: "/list", methods: ["GET"], wrongMethod: "empty", readOnly: "same", handler: h("list") },
    { path: "/new", write: true, handler: h("new") },
    { prefix: "/api/t", readOnly: "same", handler: h("t") },
    { path: "/srv", methods: ["GET"], wrongMethod: "next", readOnly: "same", handler: h("srv") },
    { path: "/detail", methods: ["GET"], readOnly: "same", handler: h("detail") },
    { path: "/both", methods: ["GET", "POST"], readOnly: "same", handler: h("both") },
    { match: /^\/v2\/?$/, readOnly: "same", handler: h("redirect") },
    ...(extra.noCatchAll ? [] : [{ prefix: "/", readOnly: "same", handler: h("static") }]),
  ], { send, needPost: (req, res) => { seen.push("needPost"); if (req.method !== "POST") { send(res, 405, { ok: false, error: "POST only" }); return false; } if (extra.deny) { send(res, 403, { ok: false, error: "forbidden" }); return false; } return true; } });
  return { route, seen };
}

test("router: the first entry that matches answers, in the order listed; exact paths, prefixes and patterns", () => {
  const { route, seen } = table();
  for (const p of ["/ver", "/api/v2/x", "/api/v2/", "/api/tx", "/api/t/new", "/v2", "/v2/", "/v2/index.html", "/ver/x", "/"]) go(route, "GET", p);
  assert.deepEqual(seen, ["ver", "v2", "v2", "t", "t", "redirect", "redirect", "static", "static", "static"]);
  assert.equal(route.entries.length, 10); assert.ok(Object.isFrozen(route.entries) && Object.isFrozen(route.entries[0]), "the table cannot be changed once built");
});

test("router: an entry with no methods takes every method", () => {
  const { route, seen } = table();
  for (const m of ["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"]) go(route, m, "/ver");
  assert.equal(seen.length, 7); assert.ok(seen.every((x) => x === "ver"));
});

test("router: a wrong method is a JSON 405 naming the methods (http-kit onlyMethod's answer), an empty 405, or the next entry, as the entry says", () => {
  const { route, seen } = table();
  let r = go(route, "POST", "/detail"); assert.equal(r.res.statusCode, 405); assert.deepEqual(r.res.json, { ok: false, error: "GET only" });
  r = go(route, "HEAD", "/detail"); assert.equal(r.res.statusCode, 405, "HEAD is not GET");
  r = go(route, "PUT", "/both"); assert.deepEqual(r.res.json, { ok: false, error: "GET or POST only" });
  r = go(route, "POST", "/list"); assert.equal(r.res.statusCode, 405); assert.equal(r.res.body, undefined, "no body"); assert.equal(r.res.ended, true);
  assert.deepEqual(seen, [], "no handler ran");
  r = go(route, "POST", "/srv"); assert.equal(r.took, true); assert.deepEqual(seen, ["static"], "passed on to the next entry that matches");
  const bare = table({ noCatchAll: true }); assert.equal(go(bare.route, "POST", "/srv").took, false, "nothing else matched: the caller answers");
});

test("router: a write entry runs needPost first and stops when it says no", () => {
  let { route, seen } = table();
  let r = go(route, "GET", "/new"); assert.equal(r.res.statusCode, 405); assert.deepEqual(r.res.json, { ok: false, error: "POST only" }); assert.deepEqual(seen, ["needPost"]);
  go(route, "POST", "/new"); assert.deepEqual(seen, ["needPost", "needPost", "new"]);
  ({ route, seen } = table({ deny: true }));
  r = go(route, "POST", "/new"); assert.equal(r.res.statusCode, 403); assert.deepEqual(seen, ["needPost"]);
});

test("router: a path that nothing matches is not taken", () => {
  const { route } = table({ noCatchAll: true }); assert.equal(go(route, "GET", "/nope").took, false);
});

test("router: a readOnly answer of its own is what a Read only device's GET gets, and nobody else's", () => {
  const seen = [], h = (name) => () => seen.push(name), scope = { v: "" };
  const route = createRouter([{ prefix: "/a", readOnly: h("less"), handler: h("whole") }], { send, deviceScope: () => scope.v });
  for (const [method, v] of [["GET", ""], ["GET", "full"], ["GET", "read"], ["POST", "read"]]) { scope.v = v; go(route, method, "/a/b"); }
  assert.deepEqual(seen, ["whole", "whole", "less", "whole"]);
});

test("router: a malformed table stops at startup", () => {
  const h = () => {};
  for (const [bad, why] of [
    [{ handler: h }, /exactly one of path, prefix or match/], [{ path: "/a", prefix: "/a", handler: h }, /exactly one/], [{ path: "a", handler: h }, /start with \//],
    [{ prefix: "a", handler: h }, /start with \//], [{ match: "/a", handler: h }, /RegExp/], [{ path: "/a" }, /handler/], [{ path: "/a", methods: ["get"], handler: h }, /upper-case/],
    [{ path: "/a", methods: [], handler: h }, /upper-case/], [{ path: "/a", wrongMethod: "next", handler: h }, /wrongMethod needs methods/], [{ path: "/a", methods: ["GET"], wrongMethod: "skip", handler: h }, /json, empty or next/],
    [{ path: "/a", write: true, methods: ["POST"], handler: h }, /leave methods out/],
    [{ path: "/a", handler: h }, /what a Read only device gets/], [{ path: "/a", methods: ["GET", "POST"], handler: h }, /what a Read only device gets/], [{ prefix: "/a", readOnly: "all", handler: h }, /what a Read only device gets/],
    [{ path: "/a", readOnly: h, handler: h }, /needs the router's deviceScope/],
    [{ path: "/a", write: true, readOnly: "same", handler: h }, /no other entry does/], [{ path: "/a", methods: ["POST"], readOnly: "same", handler: h }, /no other entry does/],
  ]) assert.throws(() => createRouter([bad], { send, needPost: () => true }), why, JSON.stringify(bad));
  assert.throws(() => createRouter([{ path: "/a", write: true, handler: h }], { send }), /needPost/);
});

test("server.js answers HTTP from one route table, in the order the gate needs, and has no if-chain of paths left", () => {
  const src = fs.readFileSync(path.join(ROOT, "server", "server.js"), "utf8"), code = src.replace(/\/\/[^\n]*/g, "");
  const handler = /http\.createServer\(\(req, res\) => \{([\s\S]*?)\n\}\);/.exec(code)[1];
  const order = ["applySecurityHeaders(req, res)", "GATE.checkHttp(req)", "GATE.reply(res, gate)", "GATE.serve(req, res, gate)", 'gate.route === "browser-agent"', "ROUTES(req, res, gate.url)"].map((s) => handler.indexOf(s));
  assert.ok(order.every((i, k) => i >= 0 && (k === 0 || i > order[k - 1])), "headers, gate check, gate pages, browser agent, then the table: " + order);
  assert.ok(!/url\.pathname ===|pathname\.startsWith/.test(handler), "the request handler tests no paths itself");
  const t = /const ROUTES = createRouter\(\[([\s\S]*?)\n\], \{/.exec(code)[1];
  const keys = [...t.matchAll(/^ {2}\{ (path|prefix|match): ("[^"]*"|\/[^,]*\/),/gm)].map((m) => m[2]);
  assert.deepEqual(keys, ['"/ver"', '"/api/hello"', '"/api/v2/"', '"/api/projects"', '"/api/projects/discover"', '"/api/projects/new"', '"/api/projects/folders"', '"/api/projects/folders"', '"/api/library"', '"/api/library/item"', '"/api/terminals"', '"/api/servers"', '"/api/servers/detail"', '"/api/servers/add"', '"/api/servers/check"', "/^\\/v2\\/?$/", '"/"'], "the order of the table");
  const says = [...t.matchAll(/^ {2}(?:\.\.\.\(DESKTOP \? \[)?\{ (?:path|prefix|match): ("[^"]*"|\/[^,]*\/),([^\n]*?) handler:/gm)].map((m) => [m[1], (/readOnly: (?:"([^"]+)"|\(req, res)/.exec(m[2]) || []).map((x, i) => (i ? x || "its own" : x))[1], /write: true/.test(m[2])]);
  assert.deepEqual(says.filter((x) => x[1] === "by-route").map((x) => x[0]), ['"/api/v2/"'], "the one prefix whose routes each say it in their own table");
  assert.deepEqual(says.filter((x) => x[1] === "its own").map((x) => x[0]), ['"/api/projects"', '"/api/projects/discover"', '"/api/projects/folders"', '"/api/library"', '"/api/library/item"', '"/api/terminals"'], "what a Read only device gets an answer of its own for");
  assert.ok(says.length > keys.length && says.every(([, readOnly, write]) => (write ? readOnly === undefined : !!readOnly)), JSON.stringify(says));
  assert.ok(!/(path|prefix):\s*[^"\s]/.test(t), "every path in the table is a string literal (the release gate reads them from the source)");
});

test("server.js: one shutdown handler per signal, and the singletons are not used before they are built", () => {
  const code = fs.readFileSync(path.join(ROOT, "server", "server.js"), "utf8").replace(/\/\/[^\n]*/g, "");
  assert.equal((code.match(/"SIGINT"/g) || []).length, 1, "SIGINT is handled once"); assert.equal((code.match(/process\.on\("exit"/g) || []).length, 1, "one exit handler");
  assert.ok(!/V2\.record/.test(code), "the audit tap goes through built.v2, not a variable assigned further down");
  for (const name of ["V2", "SHARED", "TERMS", "ACCOUNT_STORE", "LIVEBROWSER", "OUTSIDE", "CUSTOM"]) {
    const at = code.indexOf("const " + name + " ="); assert.ok(at > 0, name);
    const early = [...code.slice(0, at).matchAll(new RegExp("\\b" + name + "\\b", "g"))].map((m) => code.slice(Math.max(0, m.index - 40), m.index + 20));
    assert.deepEqual(early, [], name + " is named before it is built");
  }
});

test("server.js: the front-end version is worked out once at startup; nothing polls public/", () => {
  const code = fs.readFileSync(path.join(ROOT, "server", "server.js"), "utf8").replace(/\/\/[^\n]*/g, "");
  assert.ok(!/setInterval/.test(code), "no timer in server.js"); assert.ok(!/mtimeMs/.test(code), "no file times read");
  assert.match(code, /const VERSION = frontVersion\(PUB\)/); assert.match(code, /type: "ver", v: VERSION/);
});

test("frontVersion: digits only; the same build gives the same value; the page, a fixed-name file or an asset name changes it; no build is a fixed value", (t) => {
  const pub = fs.mkdtempSync(path.join(os.tmpdir(), "byx-ver-")); t.after(() => fs.rmSync(pub, { recursive: true, force: true }));
  const none = frontVersion(pub); assert.match(none, /^\d+$/); assert.equal(frontVersion(path.join(pub, "missing")), none);
  const v2 = path.join(pub, "v2"); fs.mkdirSync(path.join(v2, "assets"), { recursive: true });
  fs.writeFileSync(path.join(v2, "index.html"), '<script src="/v2/assets/index-a.js"></script>'); fs.writeFileSync(path.join(v2, "assets", "index-a.js"), "1"); fs.writeFileSync(path.join(v2, "sw.js"), "sw1");
  const a = frontVersion(pub); assert.match(a, /^\d+$/); assert.notEqual(a, none); assert.equal(frontVersion(pub), a, "stable");
  fs.writeFileSync(path.join(v2, "assets", "index-a.js"), "2"); assert.equal(frontVersion(pub), a, "an asset's content is in its name, so only the name counts");
  const old = Date.now() / 1000 - 3600; fs.utimesSync(path.join(v2, "index.html"), old, old); assert.equal(frontVersion(pub), a, "file times do not count");
  fs.writeFileSync(path.join(v2, "sw.js"), "sw2"); const b = frontVersion(pub); assert.notEqual(b, a, "a fixed-name file's content counts");
  fs.renameSync(path.join(v2, "assets", "index-a.js"), path.join(v2, "assets", "index-b.js")); const c = frontVersion(pub); assert.notEqual(c, b, "a new asset name");
  fs.writeFileSync(path.join(v2, "index.html"), '<script src="/v2/assets/index-b.js"></script>'); assert.notEqual(frontVersion(pub), c, "the page");
});
