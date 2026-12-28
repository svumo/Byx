// /v2 serves the new console (built from web/ into public/v2) through the SAME handler and gates as the rest of byx.
// Boots the real server.js on a free port with a temp HOME. It does not need a Vite build: if public/v2 has none, a stub is
// written for the test and removed afterwards (a real build is never touched).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { b32encode } = require("../server/stepup");
const { startServer, request, ID, sessions } = require("./helpers/server");

const V2 = path.join(__dirname, "..", "public", "v2");
const req = (port, p, headers = ID) => request(port, "GET", p, headers);

// Make sure public/v2/index.html and one asset exist. Returns the asset's URL path. Removes only what it created.
function ensureBuild(t) {
  const real = path.join(V2, "index.html");
  if (!fs.existsSync(real)) {
    const created = !fs.existsSync(V2);
    fs.mkdirSync(path.join(V2, "assets"), { recursive: true });
    fs.writeFileSync(real, '<!doctype html><html><head><title>Byx</title></head><body><script type="module" src="/v2/assets/stub-test.js"></script></body></html>');
    fs.writeFileSync(path.join(V2, "assets", "stub-test.js"), "export {};\n");
    t.after(() => { if (created) fs.rmSync(V2, { recursive: true, force: true }); else { fs.rmSync(real, { force: true }); fs.rmSync(path.join(V2, "assets", "stub-test.js"), { force: true }); } });
  }
  const m = /src="(\/v2\/assets\/[^"]+\.js)"/.exec(fs.readFileSync(real, "utf8"));
  assert.ok(m, "public/v2/index.html references a script under /v2/assets/");
  return m[1];
}

// A copy of the server's own files with no public/v2, in a temp folder that is removed afterwards. A test that writes build files writes them here, never into the real public/v2.
function copyRoot(t, prefix) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix)), src = path.join(__dirname, "..");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const skip = new Set(["node_modules", "web", "test", "docs", "scripts", "data", ".git", "local"]);
  for (const e of fs.readdirSync(src, { withFileTypes: true })) if (!skip.has(e.name)) fs.cpSync(path.join(src, e.name), path.join(root, e.name), { recursive: true, filter: (s) => path.relative(src, s).replace(/\\/g, "/") !== "public/v2" });
  fs.symlinkSync(path.join(src, "node_modules"), path.join(root, "node_modules"), "junction");
  return root;
}

async function boot(t, { totp, root } = {}) {
  const { port } = await startServer(t, {
    prefix: "byx-v2-", root, factor: !totp,
    setup(home) { if (totp) fs.writeFileSync(path.join(home, "totp"), b32encode(Buffer.from("v2-route-secret-0123"))); },   // an active secret: step-up is enforced from the start
  });
  return port;
}

test("/ serves the console page with the usual security headers; /v2 and /v2/ redirect to it; /classic and the old classic files are gone", async (t) => {
  const asset = ensureBuild(t), port = await boot(t);
  const r = await req(port, "/", { ...ID, accept: "text/html" });
  assert.equal(r.status, 200, "/"); assert.match(r.headers["content-type"], /^text\/html/);
  assert.match(r.body, /<title>Byx<\/title>/); assert.match(r.body, /<meta name="ver" content="\d+">/, "stamped with the front-end version like every html page");
  assert.match(r.headers["content-security-policy"], /script-src 'self'/); assert.match(r.headers["content-security-policy"], /frame-ancestors 'none'/);
  assert.equal(r.headers["x-content-type-options"], "nosniff"); assert.equal(r.headers["cache-control"], "no-store");
  for (const [p, to] of [["/v2", "/"], ["/v2/", "/"], ["/v2?x=1", "/?x=1"]]) {
    const m = await req(port, p, { ...ID, accept: "text/html" });
    assert.equal(m.status, 308, p); assert.equal(m.headers.location, to, p + " redirects to the console at /");
  }
  const js = await req(port, asset); assert.equal(js.status, 200); assert.match(js.headers["content-type"], /^application\/javascript/);
  for (const p of ["/classic", "/classic/", "/index.html", "/app.js", "/workflows.js", "/terminals.js", "/library.js", "/servers.js", "/design/app.css", "/design/components.css", "/design/touch.css", "/workflows.css", "/library.css"]) assert.equal((await req(port, p, { ...ID, accept: "text/html" })).status, 404, p + " is gone");
  assert.equal((await req(port, "/v2/index.html", { ...ID, accept: "text/html" })).status, 200, "the build output itself is still served under /v2/");
  assert.equal((await req(port, "/icon-192.png")).status, 200, "the files the pages still use are served");
});

test("/v2 redirects with 308 and keeps the query, and no request can turn the redirect into an open redirect", async (t) => {
  ensureBuild(t); const port = await boot(t);
  const A = { ...ID, accept: "text/html" };
  for (const [p, to] of [["/v2", "/"], ["/v2/", "/"], ["/v2?tab=a&x=1", "/?tab=a&x=1"], ["/v2/?x=%2F%2Fevil.com", "/?x=%2F%2Fevil.com"]]) {
    const r = await req(port, p, A); assert.equal(r.status, 308, p); assert.equal(r.headers.location, to, p);
  }
  // The Location is always "/" + the query string, so it can only ever be a path on this host: never //host, /\host, or an absolute URL.
  for (const p of ["//evil.com/v2", "//evil.com/v2/", "/v2?//evil.com", "/v2?@evil.com", "/v2/?\\evil.com", "/v2?https://evil.com", "///v2", "/v2//evil.com", "/v2/%2Fevil.com", "/v2%2F%2Fevil.com", "/%2Fevil.com", "/v2/..//evil.com"]) {
    const r = await req(port, p, A), loc = r.headers.location;
    if (r.status === 308) assert.match(loc, /^\/(\?|$)/, p + " -> " + loc);
    else assert.ok(!loc, p + " is not a redirect (" + r.status + ") and sets no Location");
    assert.ok(!loc || !/^(\/[\\/]|[a-z][a-z0-9+.-]*:)/i.test(loc), p + " never redirects off this host: " + loc);
  }
});

test("a malformed %-escape in the path is a 400, not a crash: the server keeps answering", async (t) => {
  ensureBuild(t); const port = await boot(t);
  for (const p of ["/%", "/%zz", "/%E0%A4%A", "/v2/%C0%AF", "/design/%E0%A4%A.css"]) { const r = await req(port, p); assert.equal(r.status, 400, p); assert.equal(r.body, "bad request"); }
  assert.equal((await req(port, "/ver")).status, 200, "still alive afterwards");
  assert.equal((await req(port, "/", { ...ID, accept: "text/html" })).status, 200);
});

test("only the service worker file may claim scope /: Service-Worker-Allowed is sent for /v2/sw.js and for nothing else", async (t) => {
  const asset = ensureBuild(t), sw = path.join(V2, "sw.js");
  if (!fs.existsSync(sw)) { fs.writeFileSync(sw, "// stub worker\n"); t.after(() => fs.rmSync(sw, { force: true })); }
  const port = await boot(t);
  const r = await req(port, "/v2/sw.js"); assert.equal(r.status, 200); assert.equal(r.headers["service-worker-allowed"], "/"); assert.match(r.headers["content-type"], /^application\/javascript/); assert.equal(r.headers["cache-control"], "no-store");
  for (const p of [asset, "/v2/index.html", "/manifest.json", "/passkey.js"]) assert.equal((await req(port, p)).headers["service-worker-allowed"], undefined, p);
});

test("with no public/v2 build, / answers 503 and says to run the build; it does not fall back to anything else", async (t) => {
  // A copy of the server's own files with no public/v2 (the real folder is never touched, other tests may be using it).
  const root = copyRoot(t, "byx-nobuild-");
  const port = await boot(t, { root });
  const r = await req(port, "/", { ...ID, accept: "text/html" });
  assert.equal(r.status, 503); assert.match(r.headers["content-type"], /^text\/html/); assert.match(r.body, /npm run web:build/); assert.equal(r.headers["cache-control"], "no-store");
  assert.equal((await req(port, "/classic", { ...ID, accept: "text/html" })).status, 404);
  assert.equal((await req(port, "/v2", { ...ID, accept: "text/html" })).status, 308, "/v2 still redirects to /");
});

test("the unlock page still gets its stylesheet, theme script, passkey script, manifest and fonts before the second factor is passed", async (t) => {
  ensureBuild(t); const port = await boot(t, { totp: true });
  const page = await req(port, "/unlock", { ...ID, accept: "text/html" }); assert.equal(page.status, 200);
  const refs = [...page.body.matchAll(/(?:href|src)="(\/[^"?#]*)"/g)].map((m) => m[1]).filter((p) => p !== "/" && p !== "/unlock");
  assert.ok(refs.includes("/design/tokens.css") && refs.includes("/design/pages.css") && refs.includes("/design/theme.js"), "the unlock page links its styles and theme script: " + refs);
  for (const p of [...new Set([...refs, "/passkey.js", "/manifest.json", "/fonts/Inter-variable.woff2", "/fonts/JetBrainsMono.woff2", "/icon-192.png"])]) assert.equal((await req(port, p)).status, 200, p + " is served locked");
  assert.equal((await req(port, "/vendor/xterm/xterm.js")).status, 401, "everything else is still behind the second factor");
});

test("/v2 is behind the identity gate and cannot be used to read files outside public/", async (t) => {
  ensureBuild(t); const port = await boot(t);
  assert.equal((await req(port, "/v2", { "tailscale-user-login": "evil@example.com", "x-forwarded-for": "100.1.1.1" })).status, 403, "wrong login");
  assert.equal((await req(port, "/v2", {})).status, 403, "no login");
  for (const p of ["/v2/%2e%2e/server.js", "/v2/..%2fserver.js", "/v2/%2e%2e/%2e%2e/package.json", "/v2/missing.js"]) assert.equal((await req(port, p)).status, 404, p);
});

test("/v2 is behind the second factor: locked pages redirect to /unlock and assets get 401", async (t) => {
  const asset = ensureBuild(t), port = await boot(t, { totp: true });
  const page = await req(port, "/v2", { ...ID, accept: "text/html" }); assert.equal(page.status, 303); assert.equal(page.headers.location, "/unlock");
  const js = await req(port, asset); assert.equal(js.status, 401); assert.match(js.body, /locked/);
  assert.equal((await req(port, "/v2", { "tailscale-user-login": "evil@example.com" })).status, 403, "the identity gate still comes first");
});

test("parseRoute carries a fresh flag on #/new only when ?fresh= is given", async () => {
  const { parseRoute } = await import(require("url").pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "group.js")).href);
  assert.equal(parseRoute("#/new?fresh=123").fresh, "123");
  assert.equal("fresh" in parseRoute("#/new"), false);
  assert.equal(parseRoute("#/new?project=%2Fsrv%2Fprojects%2Fapp").project, "/srv/projects/app");
});

// A raw GET: the body stays bytes, so a gzipped answer can be gunzipped and compared with the file.
const rawGet = (port, p, headers = {}) => new Promise((resolve, reject) => {
  const r = require("http").request({ host: "127.0.0.1", port, method: "GET", path: p, headers: { host: "127.0.0.1:" + port, ...ID, cookie: (sessions.get(port) || {}).cookie || "", ...headers } }, (res) => {
    const chunks = []; res.on("data", (c) => chunks.push(c)); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
  });
  r.on("error", reject); r.end();
});

test("the build's hashed assets are cached for a year (private, immutable) and gzipped when asked, kept in memory by name; the page and unhashed files stay no-store", async (t) => {
  const zlib = require("zlib");
  // Runs on a copy of the checkout with its own public/v2: the files this test writes (about 55, one of 9 MB) are never in the real build folder that other tests scan.
  const root = copyRoot(t, "byx-gz-"), v2 = path.join(root, "public", "v2"), dir = path.join(v2, "assets");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(v2, "index.html"), '<!doctype html><html><head><title>Byx</title></head><body><script type="module" src="/v2/assets/stub-test.js"></script></body></html>');
  fs.writeFileSync(path.join(dir, "stub-test.js"), "export {};\n"); fs.writeFileSync(path.join(v2, "sw.js"), "// stub worker\n");
  const put = (name, content) => { const f = path.join(dir, name); fs.writeFileSync(f, content); return f; };
  const js = "export const x = " + JSON.stringify("a".repeat(5000)) + ";\n", name = "zz-test-AbCd1234.js";
  put(name, js);
  const port = await boot(t, { root }), GZIP = { "accept-encoding": "gzip, br" };

  const gz = await rawGet(port, "/v2/assets/" + name, GZIP);
  assert.equal(gz.status, 200); assert.equal(gz.headers["cache-control"], "private, max-age=31536000, immutable");
  assert.equal(gz.headers["content-encoding"], "gzip"); assert.equal(gz.headers.vary, "Accept-Encoding");
  assert.ok(+gz.headers["content-length"] < 1000, "compressed"); assert.equal(gz.headers["content-length"], String(gz.body.length));
  assert.equal(zlib.gunzipSync(gz.body).toString("utf8"), js, "gunzips to the file's bytes");

  const plain = await rawGet(port, "/v2/assets/" + name);
  assert.equal(plain.headers["content-encoding"], undefined); assert.equal(plain.headers.vary, "Accept-Encoding"); assert.equal(plain.headers["cache-control"], "private, max-age=31536000, immutable");
  assert.equal(plain.body.toString("utf8"), js, "sent uncompressed without gzip in Accept-Encoding");
  assert.equal((await rawGet(port, "/v2/assets/" + name, { "accept-encoding": "br" })).headers["content-encoding"], undefined);

  // css and svg are gzipped too
  for (const [n, body] of [["zz-test-AbCd1234.css", "a{color:red}".repeat(300)], ["zz-test-AbCd1234.svg", "<svg xmlns=\"http://www.w3.org/2000/svg\">" + " ".repeat(2000) + "</svg>"]]) {
    put(n, body); const r = await rawGet(port, "/v2/assets/" + n, GZIP);
    assert.equal(r.headers["content-encoding"], "gzip", n); assert.equal(zlib.gunzipSync(r.body).toString("utf8"), body, n);
  }

  // the second request is served from the kept bytes: the file changes on disk under the same name and the answer is still the first one
  put(name, "export const y = 1;\n");
  const again = await rawGet(port, "/v2/assets/" + name, GZIP);
  assert.equal(zlib.gunzipSync(again.body).toString("utf8"), js, "served from the cache, not read again");

  // the page and unhashed files stay no-store, and are never gzipped
  const page = await rawGet(port, "/", { accept: "text/html", ...GZIP });
  assert.equal(page.headers["cache-control"], "no-store"); assert.equal(page.headers["content-encoding"], undefined);
  const stub = await rawGet(port, "/v2/assets/stub-test.js", GZIP);
  assert.equal(stub.status, 200); assert.equal(stub.headers["cache-control"], "no-store"); assert.equal(stub.headers["content-encoding"], undefined);
  assert.equal((await rawGet(port, "/manifest.json", GZIP)).headers["cache-control"], "no-store");
  assert.equal((await rawGet(port, "/v2/sw.js", GZIP)).headers["cache-control"] || "no-store", "no-store");

  // a file over 8 MB is sent as it is
  const big = "export const b = '" + "x".repeat(9 << 20) + "';\n";
  put("zz-big-AbCd1234.js", big);
  const b = await rawGet(port, "/v2/assets/zz-big-AbCd1234.js", GZIP);
  assert.equal(b.status, 200); assert.equal(b.headers["content-encoding"], undefined); assert.equal(b.body.length, Buffer.byteLength(big));

  // the cache is cleared past 50 entries: after 51 more names, the first one is read again
  for (let i = 0; i < 51; i++) { put("zz-many" + i + "-AbCd1234.js", "export const n = " + i + ";\n"); await rawGet(port, "/v2/assets/zz-many" + i + "-AbCd1234.js", GZIP); }
  const fresh = await rawGet(port, "/v2/assets/" + name, GZIP);
  assert.equal(zlib.gunzipSync(fresh.body).toString("utf8"), "export const y = 1;\n", "the cleared cache reads the file again");
});

test("a sub-agent in the address of a chat: read, written back, and refused when it is not an id", async () => {
  const { parseRoute, routeHash } = await import(require("url").pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "group.js")).href);
  assert.equal(parseRoute("#/sessions/t1?agent=a-1_b").agent, "a-1_b"); assert.equal(routeHash(parseRoute("#/sessions/t1?agent=a-1_b")), "#/sessions/t1?agent=a-1_b");
  assert.equal(parseRoute("#/sessions/s1~t4?agent=a1").id, "s1~t4");
  for (const h of ["#/sessions/t1", "#/sessions/t1?agent=", "#/sessions/t1?agent=..%2Fx", "#/fleet/t1?agent=a1", "#/sessions?agent=a1"]) assert.equal("agent" in parseRoute(h), false, h);
});
