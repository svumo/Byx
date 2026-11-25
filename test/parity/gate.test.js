"use strict";
// Parity: the security gate's decisions, the same on every OS (test/parity/expected/gate.json): a set of requests as different callers (nobody, a stranger,
// a forged login, Funnel, the owner before and after the second factor, a write without the CSRF token, from another site) and WebSocket upgrades, each with
// the status the gate answered. The full walk of every route is test/security-release-gate.test.js; this is the same gate seen as one table per OS.
const test = require("node:test");
const assert = require("node:assert/strict");
const { WebSocket } = require("ws");
const H = require("../helpers/server");
const P = require("./helpers");
const { matchExpected } = require("./observed");

const ROUTES = [["GET", "/"], ["GET", "/api/terminals"], ["POST", "/api/terminals/new"], ["POST", "/api/terminals/kill-all"], ["GET", "/api/v2/security"], ["POST", "/api/v2/security/panic"], ["GET", "/api/v2/files/x"], ["GET", "/unlock"], ["GET", "/api/stepup"], ["GET", "/fonts/Inter-variable.woff2"], ["GET", "/server.js"], ["GET", "/..%2fserver.js"], ["PUT", "/api/terminals/new"]];

test("parity: the gate decides the same way on every OS", { timeout: 60000 }, async (t) => {
  const s = await P.boot(t, { prefix: "byx-par-gate-" });
  const W = { "content-type": "application/json", "x-byx": "1", "sec-fetch-site": "same-origin" };
  const callers = {
    nobody: {}, stranger: { "tailscale-user-login": "evil@example.com", "x-forwarded-for": "100.9.9.9" }, forged: { "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.9.9.9" },
    offTailnet: { "tailscale-user-login": "me@example.com", "x-forwarded-for": "203.0.113.7" }, funnel: { ...H.ID, "tailscale-funnel-request": "?1" },
    locked: { ...H.ID, cookie: "" }, unlocked: { ...H.ID, cookie: s.cookie, "x-csrf-token": s.csrf }, noCsrf: { ...H.ID, cookie: s.cookie, "x-csrf-token": "" },
    crossSite: { ...H.ID, cookie: s.cookie, "x-csrf-token": s.csrf, "sec-fetch-site": "cross-site" }, wrongOrigin: { ...H.ID, cookie: s.cookie, "x-csrf-token": s.csrf, origin: "http://evil.example" },
  };
  const seen = { http: {}, ws: {} };
  for (const [who, h] of Object.entries(callers)) {
    seen.http[who] = {};
    for (const [m, p] of ROUTES) {
      const body = m === "GET" ? undefined : JSON.stringify(p === "/api/terminals/new" ? { project: "nope" } : {});
      const r = await H.request(s.port, m, p, { ...(body ? W : {}), accept: "application/json", ...h }, body);
      seen.http[who][m + " " + p] = r.status;
    }
  }
  const wsTry = (p, headers) => new Promise((res) => {
    const ws = new WebSocket("ws://127.0.0.1:" + s.port + p, { headers: { host: "127.0.0.1:" + s.port, origin: "http://127.0.0.1:" + s.port, ...headers } });
    let opened = false; ws.on("open", () => { opened = true; ws.close(); }); ws.on("close", (code) => res(opened ? "open" : "closed:" + code)); ws.on("error", () => {}); ws.on("unexpected-response", (req, r) => res("refused:" + r.statusCode));
  });
  for (const [who, h] of Object.entries({ nobody: {}, stranger: callers.stranger, locked: { ...H.ID, cookie: "" }, unlocked: { ...H.ID, cookie: s.cookie }, wrongOrigin: { ...H.ID, cookie: s.cookie, origin: "http://evil.example" }, nullOrigin: { ...H.ID, cookie: s.cookie, origin: "null" } }))
    for (const p of ["/ws", "/term-ws?id=t1", "/bridge"]) seen.ws[who + " " + p] = await wsTry(p, h);
  matchExpected("gate", seen);
  assert.equal(seen.http.unlocked["GET /api/terminals"], 200);
});
