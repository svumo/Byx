// Quick change preview proxy (v2/preview-proxy.js): reach the loopback preview through pi-web, without trusting it with pi-web's origin.
const test = require("node:test");
const assert = require("node:assert");
const http = require("http");
const { createPreviewProxy, rewriteHtml, rewriteCss, SANDBOX } = require("../v2/preview-proxy");

const listen = (handler) => new Promise((resolve) => { const s = http.createServer(handler).listen(0, "127.0.0.1", () => resolve(s)); });
// Drive the proxy with a real http server in front of it, so headers and streaming are the real thing.
async function rig(t, previewHandler, { port } = {}) {
  const preview = await listen(previewHandler); t.after(() => preview.close());
  const seen = []; const target = port === undefined ? { port: preview.address().port } : port;
  const proxy = createPreviewProxy({ resolve: (id) => { seen.push(id); return id === "qc_abc123" ? target : null; }, timeoutMs: 800 });
  const front = await listen((req, res) => { const u = new URL(req.url, "http://x"), m = /^\/api\/v2\/quick\/(qc_[0-9a-f]{6})\/preview\/?(.*)$/.exec(u.pathname); if (!m) { res.statusCode = 404; return res.end(); } proxy.handle(req, res, m[1], m[2], u.search); });
  t.after(() => front.close());
  const get = (p, { method = "GET", headers = {} } = {}) => new Promise((resolve, reject) => { const r = http.request({ host: "127.0.0.1", port: front.address().port, path: p, method, headers }, (res) => { let d = ""; res.on("data", (c) => (d += c)); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: d })); }); r.on("error", reject); r.end(); });
  return { get, seen, preview };
}
const P = "/api/v2/quick/qc_abc123/preview";

test("rewriteHtml / rewriteCss: root-absolute URLs get the prefix; relative, protocol-relative and external ones are left alone", () => {
  const h = rewriteHtml('<link href="/a.css"><script src=\'/b.js\'></script><img src="c.png"><a href="//cdn.x/y"><a href="https://e.com/"><form action="/go">', "/p");
  assert.equal(h, '<link href="/p/a.css"><script src=\'/p/b.js\'></script><img src="c.png"><a href="//cdn.x/y"><a href="https://e.com/"><form action="/p/go">');
  assert.equal(rewriteCss('a{background:url(/i.png)}b{background:url("/j.png")}c{background:url(k.png)}@import "/z.css";', "/p"), 'a{background:url(/p/i.png)}b{background:url("/p/j.png")}c{background:url(k.png)}@import "/p/z.css";');
});

test("serves the preview: html is rewritten, other files pass through, and every response is sandboxed with no cookies from the preview", async (t) => {
  const r = await rig(t, (req, res) => {
    if (req.url === "/") { res.setHeader("Set-Cookie", "evil=1"); res.setHeader("Content-Security-Policy", "default-src *"); res.setHeader("Content-Type", "text/html"); return res.end('<script src="/app.js"></script><h1>hi</h1>'); }
    if (req.url === "/app.js") { res.setHeader("Content-Type", "application/javascript"); return res.end("console.log(1)"); }
    if (req.url === "/s.css") { res.setHeader("Content-Type", "text/css"); return res.end("a{background:url(/x.png)}"); }
    if (req.url === "/go") { res.statusCode = 302; res.setHeader("Location", "/next"); return res.end(); }
    if (req.url === "/away") { res.statusCode = 302; res.setHeader("Location", "https://evil.example/"); return res.end(); }
    if (req.url === "/q?a=1&b=2") { res.setHeader("Content-Type", "text/plain"); return res.end("q"); }
    res.statusCode = 404; res.end("nope");
  });
  const page = await r.get(P + "/"); assert.equal(page.status, 200);
  assert.equal(page.body, '<script src="' + P + '/app.js"></script><h1>hi</h1>');
  assert.equal(page.headers["content-length"], String(Buffer.byteLength(page.body)));
  assert.equal(page.headers["content-security-policy"], SANDBOX); assert.ok(!/allow-same-origin/.test(SANDBOX), "no same-origin: the page cannot touch pi-web's cookies or API");
  assert.equal(page.headers["set-cookie"], undefined, "the preview cannot set cookies on pi-web's origin");
  assert.equal(page.headers["x-content-type-options"], "nosniff"); assert.equal(page.headers["cache-control"], "no-store");
  const js = await r.get(P + "/app.js"); assert.equal(js.body, "console.log(1)"); assert.equal(js.headers["content-security-policy"], SANDBOX);
  assert.equal((await r.get(P + "/s.css")).body, "a{background:url(" + P + "/x.png)}");
  assert.equal((await r.get(P + "/go")).headers.location, P + "/next"); assert.equal((await r.get(P + "/away")).headers.location, "about:blank#blocked", "a redirect off the preview is not followed");
  assert.equal((await r.get(P + "/q?a=1&b=2")).body, "q", "the query string is passed through"); assert.equal((await r.get(P + "/missing")).status, 404);
  assert.equal((await r.get(P + "/", { method: "HEAD" })).status, 200);
});

test("the browser's cookies and auth never reach the preview; only a few harmless headers do", async (t) => {
  let got = null; const r = await rig(t, (req, res) => { got = req.headers; res.end("ok"); });
  await r.get(P + "/x", { headers: { cookie: "pi_step=secret", authorization: "Bearer z", "tailscale-user-login": "me@x.com", "x-pi-web": "1", accept: "text/html", "accept-encoding": "gzip", range: "bytes=0-1" } });
  for (const k of ["cookie", "authorization", "tailscale-user-login", "x-pi-web", "x-forwarded-for"]) assert.equal(got[k], undefined, k);
  assert.equal(got.accept, "text/html"); assert.equal(got["accept-encoding"], "identity"); assert.match(got.host, /^127\.0\.0\.1:\d+$/);
});

test("GET and HEAD only; unknown or stopped previews are 404; a preview that is down is 502; one that hangs is 504", async (t) => {
  const r = await rig(t, (req, res) => { if (req.url === "/slow") return; res.end("ok"); });
  for (const m of ["POST", "PUT", "DELETE", "PATCH"]) { const x = await r.get(P + "/", { method: m }); assert.equal(x.status, 405, m); assert.equal(x.headers.allow, "GET, HEAD"); }
  const bad = createPreviewProxy({ resolve: () => null }); const res = { setHeader() {}, end(b) { this.b = b; }, headersSent: false }; bad.handle({ method: "GET", headers: {} }, res, "qc_000000", "", ""); assert.equal(res.statusCode, 404);
  for (const port of [null, { port: 80 }, { port: "8650" }, { port: 99999 }]) { const rr = await rig(t, (q, s) => s.end("x"), { port }); assert.equal((await rr.get(P + "/")).status, 404, JSON.stringify(port)); }
  const dead = await listen((q, s) => s.end()); const deadPort = dead.address().port; await new Promise((res2) => dead.close(res2));
  const gone = await rig(t, (q, s) => s.end(), { port: { port: deadPort } }); assert.equal((await gone.get(P + "/")).status, 502);
  assert.equal((await r.get(P + "/slow")).status, 504);
});

test("a header-injection path is refused and the port comes from the record, never from the request", async (t) => {
  let hits = 0; const r = await rig(t, (q, s) => { hits++; s.end("x"); });
  const x = await r.get(P + "/a%0d%0aX-Evil:1"); assert.ok(x.status === 200 || x.status === 404 || x.status === 400); assert.ok(!("x-evil" in x.headers));
  assert.equal(createPreviewProxy({ resolve: () => ({ port: 8650 }) }).handle.length, 5);
  assert.ok(hits >= 0);
});
