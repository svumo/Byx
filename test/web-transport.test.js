"use strict";
// web/src/lib/transport.js: the console's one way to its engine. In the browser (a Server serves the page) it must behave exactly as before: relative URLs, the session cookie,
// a WebSocket to this host at once. In Byx Desktop (window.__BYX_DESKTOP__ from the shell) every request goes to http://127.0.0.1:<port> with X-Byx-Launch and no cookie, and every
// WebSocket first fetches a one-time ticket (POST /api/local/ws-ticket) and connects with ?ticket=. Nothing else in web/src may call fetch() or new WebSocket() itself.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");
const { CORS_HEADERS } = require("../server/security-headers");

const LIB = path.join(__dirname, "..", "web", "src", "lib");
const load = (f) => import(pathToFileURL(path.join(LIB, f)).href);      // one module instance per file, shared with socket.js's own import
const SECRET = "k".repeat(16) + "-launch-0123456789abcdef0123456789";
const CFG = () => ({ baseUrl: "http://127.0.0.1:43117", headers: { "X-Byx-Launch": SECRET } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A recording fetch and WebSocket in place of the browser's.
function fakes({ ticket = "tk-1", ticketStatus = 200, blob = null } = {}) {
  const calls = [], sockets = [];
  global.fetch = async (url, init = {}) => {
    calls.push({ url, init });
    if (String(url).endsWith("/api/local/ws-ticket")) return { ok: ticketStatus === 200, status: ticketStatus, json: async () => ({ ok: true, ticket, expiresInMs: 30000 }) };
    return { ok: true, status: 200, json: async () => ({ ok: true, csrf: "c1" }), blob: async () => blob };
  };
  class WS { constructor(u) { this.url = u; this.readyState = 0; this.sent = []; sockets.push(this); } send(s) { this.sent.push(JSON.parse(s)); } close() { this.closed = true; } }
  global.WebSocket = WS; global.location = { protocol: "http:", host: "byx.example.ts.net" };
  return { calls, sockets };
}
// FileReader is the browser's; Node has Blob but not FileReader.
global.FileReader = class { readAsDataURL(b) { b.arrayBuffer().then((a) => { this.result = "data:" + b.type + ";base64," + Buffer.from(a).toString("base64"); this.onload(); }); } };

test("readDesktopConfig: none = browser mode; a good hand-off is returned and removed from window; a bad one throws without repeating the secret", async () => {
  const T = await load("transport.js");
  assert.equal(T.readDesktopConfig({}), null);
  const win = { __BYX_DESKTOP__: CFG() };
  assert.deepEqual(T.readDesktopConfig(win), { baseUrl: CFG().baseUrl, headers: { "x-byx-launch": SECRET } });
  assert.equal("__BYX_DESKTOP__" in win, false, "read once: the secret is gone from window");
  assert.deepEqual(T.readDesktopConfig({ __BYX_DESKTOP__: { baseUrl: "http://127.0.0.1:1", headers: { "X-BYX-LAUNCH": SECRET } } }).headers, { "x-byx-launch": SECRET }, "the header name in any case");
  const bad = [
    null, "x", { headers: { "X-Byx-Launch": SECRET } }, { ...CFG(), baseUrl: "http://localhost:43117" }, { ...CFG(), baseUrl: "http://127.0.0.1:43117/" }, { ...CFG(), baseUrl: "https://127.0.0.1:43117" },
    { ...CFG(), baseUrl: "http://127.0.0.1:0" }, { ...CFG(), baseUrl: "http://127.0.0.1:65536" }, { ...CFG(), baseUrl: "http://127.0.0.1.evil.example:80" }, { ...CFG(), baseUrl: "http://192.168.1.2:43117" },
    { ...CFG(), headers: {} }, { ...CFG(), headers: null }, { ...CFG(), headers: { "X-Byx-Launch": "short" } }, { ...CFG(), headers: { "X-Byx-Launch": SECRET + " x" } },
    { ...CFG(), headers: { "X-Byx-Launch": SECRET, Cookie: "a=b" } }, { ...CFG(), headers: { Authorization: SECRET } },
  ];
  for (const c of bad) assert.throws(() => T.readDesktopConfig({ __BYX_DESKTOP__: c }), (e) => /bad engine connection/.test(e.message) && !e.message.includes(SECRET), JSON.stringify(c));
  // a property the page cannot delete is still checked, and still read
  const frozen = {}; Object.defineProperty(frozen, "__BYX_DESKTOP__", { value: CFG(), configurable: false });
  assert.equal(T.readDesktopConfig(frozen).baseUrl, CFG().baseUrl);
  assert.throws(() => T.configure({ baseUrl: "http://evil.example", headers: {} }), /bad engine connection/, "configure checks too");
});

test("browser mode (a Server): relative paths with the session cookie, the CSRF header as before, a WebSocket to this host at once, no ticket, pictures by path", async () => {
  const T = await load("transport.js"), S = await load("socket.js"); T.configure(null);
  const f = fakes();
  assert.equal(T.transportMode(), "browser");
  await T.request("/api/v2/settings", { cache: "no-store" });
  assert.deepEqual(f.calls[0], { url: "/api/v2/settings", init: { credentials: "same-origin", cache: "no-store" } });
  S.setCsrf("c0"); await S.postJson("/api/v2/prompts", { op: "delete", id: "p1" });
  assert.deepEqual(f.calls[1], { url: "/api/v2/prompts", init: { credentials: "same-origin", method: "POST", headers: { "content-type": "application/json", "x-byx": "1", "x-csrf-token": "c0" }, body: '{"op":"delete","id":"p1"}' } });
  let got = null; T.openSocket("/term-ws?id=t1", (ws) => { got = ws; }, () => assert.fail("no ticket in the browser"));
  assert.ok(got, "the socket is made at once (synchronously), as before"); assert.equal(got.url, "ws://byx.example.ts.net/term-ws?id=t1");
  global.location.protocol = "https:"; T.openSocket("/ws", (ws) => { got = ws; }, () => {}); assert.equal(got.url, "wss://byx.example.ts.net/ws");
  const s = S.createSocket({ onMessage() {}, onState() {} }); assert.equal(f.sockets.at(-1).url, "wss://byx.example.ts.net/ws", "createSocket connects at once"); s.close();
  assert.ok(!f.calls.some((c) => String(c.url).includes("ws-ticket")), "no ticket is ever asked for");
  let src = null; T.mediaSrc("/api/v2/term-images/a.png", (u) => { src = u; }); assert.equal(src, "/api/v2/term-images/a.png", "a picture keeps its path, set at once");
  assert.equal(f.calls.length, 2, "and is not fetched by the page");
});

test("desktop mode: the engine's base URL, X-Byx-Launch on every request, no cookie; only paths on the engine", async () => {
  const T = await load("transport.js"), S = await load("socket.js"); T.configure(CFG());
  const f = fakes();
  assert.equal(T.transportMode(), "desktop");
  await T.request("/api/stepup", { cache: "no-store" });
  assert.deepEqual(f.calls[0], { url: "http://127.0.0.1:43117/api/stepup", init: { cache: "no-store", credentials: "omit", headers: { "x-byx-launch": SECRET } } });
  S.setCsrf("c9"); await S.postJson("/api/v2/settings", { theme: "dark" });
  assert.equal(f.calls[1].url, "http://127.0.0.1:43117/api/v2/settings"); assert.equal(f.calls[1].init.credentials, "omit");
  assert.deepEqual(f.calls[1].init.headers, { "content-type": "application/json", "x-byx": "1", "x-csrf-token": "c9", "x-byx-launch": SECRET });
  await T.request("/api/x", { headers: { "x-byx-launch": "a caller cannot replace it" } }); assert.equal(f.calls[2].init.headers["x-byx-launch"], SECRET);
  for (const p of ["//evil.example/x", "http://evil.example/x", "api/x", ""]) await assert.rejects(T.request(p), TypeError, p);
  await T.request("/api/y", { method: "POST", headers: new Headers({ "x-byx": "1" }) }); assert.deepEqual(f.calls.at(-1).init.headers, { "x-byx": "1", "x-byx-launch": SECRET }, "a Headers object is kept too");
  // every header the console sends cross-origin is one the engine's preflight allows (security-headers.js)
  const allowed = CORS_HEADERS.toLowerCase().split(/,\s*/);
  for (const c of f.calls) for (const k of Object.keys(c.init.headers || {})) assert.ok(allowed.includes(k.toLowerCase()), k + " is not in Access-Control-Allow-Headers");
  T.configure(null);
});

test("desktop mode: a WebSocket fetches a one-time ticket with the secret and connects with ?ticket= (or &ticket=); no ticket = failed(); cancel opens nothing", async () => {
  const T = await load("transport.js"); T.configure(CFG());
  let f = fakes({ ticket: "a/b+c" });
  const opened = await new Promise((res) => T.openSocket("/ws", res, () => res(null)));
  assert.deepEqual(f.calls[0], { url: "http://127.0.0.1:43117/api/local/ws-ticket", init: { method: "POST", cache: "no-store", credentials: "omit", headers: { "x-byx-launch": SECRET } } });
  assert.equal(opened.url, "ws://127.0.0.1:43117/ws?ticket=a%2Fb%2Bc");
  const term = await new Promise((res) => T.openSocket("/term-ws?id=t7", res, () => res(null)));
  assert.equal(term.url, "ws://127.0.0.1:43117/term-ws?id=t7&ticket=a%2Fb%2Bc"); assert.equal(f.calls.length, 2, "one ticket per socket");
  f = fakes({ ticketStatus: 403 });
  assert.equal(await new Promise((res) => T.openSocket("/ws", () => res("opened"), () => res("failed"))), "failed");
  f = fakes(); let made = 0, failed = 0;
  const cancel = T.openSocket("/ws", () => made++, () => failed++); cancel(); await sleep(20);
  assert.equal(made + failed, 0, "a ticket that arrives after cancel opens nothing"); assert.equal(f.sockets.length, 0);
  T.configure(null);
});

test("desktop mode: createSocket connects with a ticket, counts a missing ticket as a close and retries, and close() stops a pending connect", async () => {
  const T = await load("transport.js"), S = await load("socket.js"); T.configure(CFG());
  let f = fakes({ ticket: "t1" }); const states = [];
  const s = S.createSocket({ onMessage() {}, onState: (x) => states.push(x) });
  assert.equal(f.sockets.length, 0, "not before the ticket"); await sleep(20);
  assert.equal(f.sockets[0].url, "ws://127.0.0.1:43117/ws?ticket=t1"); s.close();
  f = fakes({ ticketStatus: 403 }); states.length = 0;
  const s2 = S.createSocket({ onMessage() {}, onState: (x) => states.push(x) }); await sleep(20);
  assert.deepEqual(states, ["connecting", "closed"], "no ticket is a close (retried later, like any close)"); s2.close();
  f = fakes(); const s3 = S.createSocket({ onMessage() {}, onState() {} }); s3.close(); await sleep(20);
  assert.equal(f.sockets.length, 0, "closed before its ticket came: nothing opened");
  T.configure(null);
});

test("desktop mode: a picture is fetched with the secret and shown as a data: URL (png, jpeg, gif, webp only), once per path unless told not to keep it", async () => {
  const T = await load("transport.js"); T.configure(CFG());
  const png = new Blob([Buffer.from([137, 80, 78, 71])], { type: "image/png" });
  let f = fakes({ blob: png }); const got = [];
  T.mediaSrc("/api/v2/term-images/x.png", (u) => got.push(u)); assert.equal(got.length, 0, "not at once"); await sleep(20);
  assert.deepEqual(got, ["data:image/png;base64,iVBORw=="]); assert.equal(f.calls[0].init.headers["x-byx-launch"], SECRET);
  T.mediaSrc("/api/v2/term-images/x.png", (u) => got.push(u)); await sleep(20); assert.equal(f.calls.length, 1, "kept: a redraw does not fetch it again"); assert.equal(got.length, 2);
  T.mediaSrc("/api/v2/term/t1/file?path=a.png&raw=1", () => {}, { keep: false }); T.mediaSrc("/api/v2/term/t1/file?path=a.png&raw=1", () => {}, { keep: false }); await sleep(20);
  assert.equal(f.calls.length, 3, "keep: false fetches every time");
  f = fakes({ blob: new Blob(["<svg onload=alert(1)>"], { type: "image/svg+xml" }) }); let svg = null;
  T.mediaSrc("/api/v2/term-images/y.svg", (u) => { svg = u; }); await sleep(20); assert.equal(svg, null, "an SVG (or anything not a plain picture) is not shown");
  T.configure(null);
});

test("nothing in web/src calls fetch() or new WebSocket() except lib/transport.js", () => {
  const SRC = path.join(__dirname, "..", "web", "src"), bad = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.js$/.test(e.name) && p !== path.join(LIB, "transport.js")) {
    fs.readFileSync(p, "utf8").split("\n").forEach((l, i) => { if (/(^|[^.\w])fetch\(|new\s+WebSocket\(|new\s+EventSource\(|XMLHttpRequest|sendBeacon\(/.test(l)) bad.push(path.relative(SRC, p) + ":" + (i + 1)); });
  } } };
  walk(SRC);
  assert.deepEqual(bad, [], "route these through web/src/lib/transport.js (request / openSocket / mediaSrc)");
});
