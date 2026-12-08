"use strict";
// Byx Desktop end to end: a real desktop engine (BYX_PROFILE=desktop, PORT=0, BYX_READY) driven by the console's own transport (web/src/lib/transport.js and socket.js), the way the
// webview will: the shell's hand-off in window.__BYX_DESKTOP__, every request cross-origin from the app origin with X-Byx-Launch, every WebSocket with a one-time ticket.
// The webview adds the Origin header itself; here a thin fetch and WebSocket in place of the browser's do the same, and nothing else.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const { WebSocket: WsClient } = require("ws");
const { startDesktop, request } = require("./helpers/server");
const { CORS_HEADERS } = require("../server/security-headers");
require("./helpers/chrome-dir");      // a server this file starts must never resolve the real Chrome profiles

const ORIGIN = "tauri://localhost";
const SECRET = "d7".repeat(16) + "0123456789abcdef".repeat(2);        // 64 hex characters (32 random bytes), the shape the engine requires (Q1)
const load = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);
const realFetch = global.fetch;

test("desktop: the console's transport reaches a real desktop engine over HTTP (CORS, secret, CSRF) and WebSocket (ticket), as the webview will", async (t) => {
  const s = await startDesktop(t, { prefix: "byx-desk-tr-", env: { BYX_LAUNCH_SECRET: SECRET, BYX_UI_ORIGIN: ORIGIN } });
  const seen = [];
  global.fetch = (url, init = {}) => { seen.push({ url, init }); return realFetch(url, { ...init, headers: { ...(init.headers || {}), origin: ORIGIN } }); };
  global.WebSocket = class extends WsClient { constructor(u) { super(u, { headers: { origin: ORIGIN } }); seen.push({ ws: u }); } };
  global.location = { protocol: "http:", host: "never-used.example", reload() { throw new Error("no reload in desktop"); } };
  t.after(() => { global.fetch = realFetch; delete global.WebSocket; delete global.location; });

  const T = await load("transport.js"), S = await load("socket.js");
  global.__BYX_DESKTOP__ = { baseUrl: "http://127.0.0.1:" + s.port, headers: { "X-Byx-Launch": SECRET } };      // what the shell's initialization script sets
  T.configure(T.readDesktopConfig(globalThis));
  assert.equal(global.__BYX_DESKTOP__, undefined, "the hand-off is gone from window once read");
  assert.equal(T.transportMode(), "desktop");

  // The preflight a Chromium webview sends first (custom headers, and the Private Network Access question): answered without the secret, for the app origin only
  const pre = await request(s.port, "OPTIONS", "/api/v2/settings", { origin: ORIGIN, "access-control-request-method": "POST", "access-control-request-headers": "content-type,x-byx,x-byx-launch,x-csrf-token", "access-control-request-private-network": "true" });
  assert.equal(pre.status, 204); assert.equal(pre.headers["access-control-allow-origin"], ORIGIN); assert.equal(pre.headers["access-control-allow-private-network"], "true");
  for (const h of ["content-type", "x-byx", "x-byx-launch", "x-csrf-token"]) assert.ok(CORS_HEADERS.toLowerCase().split(/,\s*/).includes(h), h);
  assert.equal(pre.headers["access-control-allow-credentials"], undefined);

  // HTTP: a plain GET through the transport
  const st = await T.request("/api/stepup", { cache: "no-store" });
  assert.equal(st.status, 200); assert.equal(st.headers.get("access-control-allow-origin"), ORIGIN, "the answer may be read by the app origin");
  const sj = await st.json(); assert.equal(sj.profile, "desktop"); assert.equal(sj.unlocked, true);
  assert.equal(seen[0].url, "http://127.0.0.1:" + s.port + "/api/stepup"); assert.equal(seen[0].init.credentials, "omit");
  assert.equal(await S.getJson("/api/terminals").then((j) => !!(j && j.ok)), true, "getJson through the transport");

  // WebSocket: createSocket fetches a ticket, connects with it, and gets the launch's CSRF token
  const msgs = [], states = [];
  const sock = S.createSocket({ onMessage: (m) => msgs.push(m), onState: (x) => states.push(x) });
  t.after(() => sock.close());
  const until = async (fn, ms = 5000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, 20)); } return true; };
  assert.ok(await until(() => states.includes("open")), "the /ws socket opened: " + states.join(","));
  const wsUrl = seen.find((x) => x.ws && x.ws.includes("/ws?")).ws;
  assert.match(wsUrl, new RegExp("^ws://127\\.0\\.0\\.1:" + s.port + "/ws\\?ticket=[A-Za-z0-9_-]{22}$"));
  assert.ok(seen.some((x) => x.url === "http://127.0.0.1:" + s.port + "/api/local/ws-ticket" && x.init.method === "POST"), "the ticket came from POST /api/local/ws-ticket");
  assert.ok(await until(() => msgs.some((m) => m.type === "ver")), "the server's first message arrived");
  assert.ok(await until(() => S.getCsrf() === sj.csrf), "the socket's CSRF token is the launch's");

  // A write: postJson through the transport with the CSRF token the socket gave
  const saved = await S.postJson("/api/v2/settings", { theme: "dark" });
  assert.equal(saved.ok, true, JSON.stringify(saved));

  // /term-ws with its own ticket: the gate lets it through (an unknown terminal is then closed by the server with 4404, not refused at the door)
  const code = await new Promise((res) => T.openSocket("/term-ws?id=t1", (ws) => { ws.onclose = (e) => res(e.code); ws.onerror = () => {}; }, () => res("no ticket")));
  assert.equal(code, 4404);
  assert.match(seen.filter((x) => x.ws).at(-1).ws, /\/term-ws\?id=t1&ticket=/);

  // the ticket the first socket used is spent: it opens nothing a second time
  const again = await new Promise((res) => { const w = new WsClient(wsUrl, { headers: { origin: ORIGIN } }); w.on("unexpected-response", (_q, r) => res(r.statusCode)); w.on("open", () => { w.close(); res("open"); }); w.on("error", () => res("error")); });
  assert.equal(again, 403);
  assert.ok(!(s.engineLog() + s.stdout() + s.stderr()).includes(SECRET), "the secret is never printed");
});
