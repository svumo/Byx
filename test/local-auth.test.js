"use strict";
// Byx Desktop's engine gate (BYX_PROFILE=desktop): local-auth.js, gate.js createGate({ local }), then the real server.js on the desktop profile (its launch secret: src/desktop/startup.ts, test/desktop-startup.test.js).
// Every refusal path (remote socket, proxy headers, Host, Origin, secret, ticket) must give the same bare 403; a WS ticket works once and only for 30 s;
// /setup, /unlock, /2fa and /api/passkey/* are 404; /api/browser-agent/ keeps its own loopback + per-chat key door; and a Server (profile unset) behaves exactly as before.
const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("stream");
const { WebSocket } = require("ws");
const { createLocalAuth, uiOrigins, platformOrigins, TAURI_ORIGINS, SECRET_HEADER, TICKET_TTL_MS, TICKET_CAP } = require("../server/local-auth");
const { createGate } = require("../server/gate");
const { startServer, startDesktop, runOnce, request, waitFor, ID } = require("./helpers/server");
require("./helpers/chrome-dir");      // a server this file starts must never resolve the real Chrome profiles

const SECRET = "0123456789abcdef".repeat(3) + "fedcba9876543210";       // 64 hex characters, the shape the shell sends
const PORT = 47123, HOST = "127.0.0.1:" + PORT, ORIGIN = "tauri://localhost";
const GOOD = { host: HOST, origin: ORIGIN, [SECRET_HEADER]: SECRET };

function rig(o = {}) {
  const clock = { now: 1_000_000 }, events = [];
  const local = createLocalAuth({ secret: SECRET, port: () => PORT, origins: [ORIGIN], now: () => clock.now, ...o });
  const gate = createGate({ local, features: ["x"] });
  gate.audit.attach((e) => events.push(e));
  const req = ({ method = "GET", url = "/", headers = GOOD, remote = "127.0.0.1", body } = {}) =>
    Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(body)]), { method, url, headers: { ...headers }, socket: { remoteAddress: remote } });
  const res = () => { const r = { statusCode: 200, headers: {}, body: undefined, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end(b) { this.body = b; this.ended = true; } }; return r; };
  const without = (k) => { const h = { ...GOOD }; delete h[k]; return h; };
  return { clock, events, local, gate, req, res, without };
}

test("createLocalAuth refuses a secret that is not exactly 64 hex characters, and its message never repeats the value", () => {
  for (const bad of [undefined, "", "short", "x".repeat(31), "x".repeat(32), "a".repeat(63), "a".repeat(65), "g".repeat(64), "a".repeat(62) + " y", "a".repeat(63) + "\u00e9", "x".repeat(513)]) {
    assert.throws(() => createLocalAuth({ secret: bad, port: () => 1 }), (e) => e.code === "no_secret" && /Refusing to start/.test(e.message) && (!bad || !e.message.includes(bad)), JSON.stringify(bad));
  }
  assert.ok(createLocalAuth({ secret: "A".repeat(64), port: () => 1 }));
  assert.throws(() => createLocalAuth({ secret: SECRET, port: 1 }), /port must be a function/);
  assert.throws(() => createLocalAuth({ secret: SECRET, port: () => 1, origins: ["http://127.0.0.1"] }), /no allowed origin/, "only Tauri origins can be allowed");
});

test("uiOrigins: this platform's Tauri origins by default; BYX_UI_ORIGIN narrows it to one, and anything but a Tauri origin refuses to start", () => {
  assert.deepEqual(TAURI_ORIGINS, ["http://tauri.localhost", "https://tauri.localhost", "tauri://localhost"]);
  assert.deepEqual(uiOrigins({}, "win32"), ["http://tauri.localhost", "https://tauri.localhost"]);
  assert.deepEqual(uiOrigins({}, "linux"), ["tauri://localhost"]); assert.deepEqual(uiOrigins({}, "darwin"), ["tauri://localhost"]);
  assert.deepEqual(platformOrigins("win32"), uiOrigins({ BYX_UI_ORIGIN: "" }, "win32"));
  assert.deepEqual(uiOrigins({ BYX_UI_ORIGIN: "https://tauri.localhost" }, "win32"), ["https://tauri.localhost"]);
  for (const bad of ["http://127.0.0.1:5173", "null", "https://evil.example", "tauri://localhost/", "TAURI://LOCALHOST"]) assert.throws(() => uiOrigins({ BYX_UI_ORIGIN: bad }), (e) => e.code === "bad_origin", bad);
});

test("http: every refusal is the same bare 403 (remote, proxy headers, Host, Origin, secret), audited with a reason and never the secret", () => {
  const r = rig();
  assert.equal(r.gate.checkHttp(r.req()).type, "allow");
  const cases = [
    ["remote", { remote: "203.0.113.9" }], ["remote", { remote: "192.168.1.5" }],
    ["proxy", { headers: { ...GOOD, "x-forwarded-for": "127.0.0.1" } }], ["proxy", { headers: { ...GOOD, "tailscale-user-login": "me@example.com" } }],
    ["proxy", { headers: { ...GOOD, "tailscale-ip": "" } }], ["proxy", { headers: { ...GOOD, forwarded: "for=1.2.3.4" } }], ["proxy", { headers: { ...GOOD, "x-forwarded-proto": "https" } }],
    ["host", { headers: r.without("host") }], ["host", { headers: { ...GOOD, host: "localhost:" + PORT } }], ["host", { headers: { ...GOOD, host: "127.0.0.1" } }],
    ["host", { headers: { ...GOOD, host: "127.0.0.1:" + (PORT + 1) } }], ["host", { headers: { ...GOOD, host: "evil.example:" + PORT } }], ["host", { headers: { ...GOOD, host: "[::1]:" + PORT } }],
    ["origin", { headers: r.without("origin") }], ["origin", { headers: { ...GOOD, origin: "null" } }], ["origin", { headers: { ...GOOD, origin: "" } }],
    ["origin", { headers: { ...GOOD, origin: "http://127.0.0.1:" + PORT } }], ["origin", { headers: { ...GOOD, origin: "https://evil.example" } }],
    ["origin", { headers: { ...GOOD, origin: "http://tauri.localhost" } }],      // a Windows origin on a rig that allows only tauri://localhost
    ["secret", { headers: r.without(SECRET_HEADER) }], ["secret", { headers: { ...GOOD, [SECRET_HEADER]: "" } }], ["secret", { headers: { ...GOOD, [SECRET_HEADER]: SECRET + "x" } }],
    ["secret", { headers: { ...GOOD, [SECRET_HEADER]: SECRET.slice(0, -1) } }], ["secret", { headers: { ...GOOD, [SECRET_HEADER]: SECRET.toUpperCase() } }],
  ];
  for (const [why, over] of cases) for (const url of ["/", "/api/stepup", "/api/local/ws-ticket", "/setup", "/unlock", "/api/passkey/auth", "/ver"]) for (const method of ["GET", "POST"]) {
    const before = r.events.length, d = r.gate.checkHttp(r.req({ url, method, ...over }));
    assert.deepEqual(d, { type: "deny", status: 403 }, why + " " + method + " " + url);
    const s = r.res(); r.gate.reply(s, d);
    assert.equal(s.statusCode, 403); assert.equal(s.body, undefined, "no body at all"); assert.deepEqual(s.headers, {}, "no header of its own");
    assert.deepEqual(r.events.slice(before), [{ type: "blocked", who: over.remote || "127.0.0.1", why, verified: why === "secret" }], why + ": only a loopback caller that passed every check but the secret is vouched for");
  }
  assert.ok(!JSON.stringify(r.events).includes(SECRET.slice(0, 20)), "the secret is never in the audit log");
  assert.equal(r.gate.checkHttp(r.req({ url: "//" })).status, 400, "a broken request line from the app itself is a 400");
});

test("http: the second-factor pages are 404; /api/stepup says desktop with no step-up; the CSRF guard needs X-Byx, JSON and the launch's token", async () => {
  const r = rig();
  for (const url of ["/setup", "/setup?token=x", "/unlock", "/2fa", "/api/passkey/auth", "/api/passkey/auth-options", "/api/passkey/register", "/api/passkey/"]) {
    const d = r.gate.checkHttp(r.req({ url })); assert.deepEqual(d, { type: "missing", status: 404 }, url);
    const s = r.res(); r.gate.reply(s, d); assert.equal(s.statusCode, 404); assert.equal(s.body, undefined);
  }
  for (const url of ["/unlock/x", "/setupx", "/api/passkeys"]) assert.equal(r.gate.checkHttp(r.req({ url })).route, "app", url + " is just an app path");
  const d = r.gate.checkHttp(r.req({ url: "/api/stepup" })); assert.equal(d.route, "stepup");
  const s = r.res(); assert.equal(r.gate.serve(r.req({ url: "/api/stepup" }), s, d), true);
  const st = JSON.parse(s.body);
  assert.deepEqual(st, { ok: true, enabled: false, unlocked: true, setup: false, pending: false, methods: { totp: false, totpPending: false, passkey: false }, csrf: r.local.csrfToken(), profile: "desktop", features: ["x"] });
  assert.ok(st.csrf.length >= 40);
  assert.equal(r.gate.serve(r.req(), r.res(), r.gate.checkHttp(r.req())), false, "an app route is left to server.js");

  const W = { ...GOOD, "x-byx": "1", "content-type": "application/json", "x-csrf-token": st.csrf };
  assert.equal(r.gate.writeAllowed(r.req({ method: "POST", headers: W })), true);
  assert.equal(r.gate.writeAllowed(r.req({ method: "POST", headers: { ...W, "sec-fetch-site": "cross-site" } })), true, "the UI is cross-origin to the engine by design");
  assert.equal(r.gate.writeAllowed(r.req({ method: "POST", headers: { ...W, "x-csrf-token": "nope" } })), false);
  assert.equal(r.gate.writeAllowed(r.req({ method: "POST", headers: { ...W, "x-byx": undefined } })), false);
  assert.equal(r.gate.writeAllowed(r.req({ method: "POST", headers: { ...W, "content-type": "text/plain" } })), false);
  assert.equal(r.gate.formSameOrigin(r.req()), false, "no form pages on the desktop profile");
  assert.equal(r.gate.wsAllowed(r.req(), { type: "v2_sync" }, "ws"), true, "read-only messages need no token");
  assert.equal(r.gate.wsAllowed(r.req(), { type: "v2_term_create" }, "ws"), false);
  assert.equal(r.gate.wsAllowed(r.req(), { type: "v2_term_create", csrf: st.csrf }, "ws"), true);
  assert.equal(r.gate.wsAllowed(r.req(), { type: "in", data: "x" }, "term-ws"), false); assert.equal(r.gate.wsAllowed(r.req(), { type: "in", data: "x", csrf: st.csrf }, "term-ws"), true);
  // the null step-up the rest of server.js asks
  assert.equal(r.gate.step.enabled(), false); assert.equal(r.gate.step.valid(r.req()), false); assert.equal(r.gate.step.confirm, undefined, "no fresh code to confirm (the panic switch is refused)");
  assert.equal(r.gate.setup.needed(), false); assert.deepEqual(r.gate.passkeys.list(), []);
});

test("CORS: a preflight from the app origin passes without the secret and names only the app origin; a preflight from anywhere else is the bare 403; allowed answers carry the origin", () => {
  const r = rig(), PRE = { host: HOST, origin: ORIGIN, "access-control-request-method": "POST", "access-control-request-headers": "x-byx-launch,content-type" };
  const d = r.gate.checkHttp(r.req({ method: "OPTIONS", url: "/api/local/ws-ticket", headers: PRE }));
  assert.deepEqual(d, { type: "preflight", status: 204, cors: ORIGIN, privateNetwork: false });
  const s = r.res(); r.gate.reply(s, d);
  assert.equal(s.statusCode, 204); assert.equal(s.body, undefined);
  assert.deepEqual(s.headers, { "access-control-allow-origin": ORIGIN, vary: "Origin", "access-control-allow-methods": "GET, POST", "access-control-allow-headers": "X-Byx-Launch, X-Byx, X-Csrf-Token, Content-Type", "access-control-max-age": "600" });
  for (const [why, h] of [["origin", { ...PRE, origin: "https://evil.example" }], ["origin", { ...PRE, origin: undefined }], ["host", { ...PRE, host: "localhost:" + PORT }], ["proxy", { ...PRE, "x-forwarded-for": "1.1.1.1" }]]) {
    const before = r.events.length;
    assert.deepEqual(r.gate.checkHttp(r.req({ method: "OPTIONS", headers: Object.fromEntries(Object.entries(h).filter(([, v]) => v !== undefined)) })), { type: "deny", status: 403 }, why);
    assert.equal(r.events[before].why, why);
  }
  assert.equal(s.headers["access-control-allow-private-network"], undefined, "no Private Network Access answer unless it was asked");
  assert.equal(s.headers["access-control-allow-credentials"], undefined, "no credentials: no cookie on the desktop profile");
  // A Chromium webview asks whether the app's page may reach 127.0.0.1 (Private Network Access): the app origin is told yes; anyone else still gets the bare 403 and no CORS header
  const pna = r.gate.checkHttp(r.req({ method: "OPTIONS", url: "/api/stepup", headers: { ...PRE, "access-control-request-private-network": "true" } }));
  assert.equal(pna.privateNetwork, true); const ps = r.res(); r.gate.reply(ps, pna);
  assert.equal(ps.statusCode, 204); assert.equal(ps.headers["access-control-allow-private-network"], "true"); assert.equal(ps.headers["access-control-allow-origin"], ORIGIN);
  const pnaBad = r.gate.checkHttp(r.req({ method: "OPTIONS", headers: { ...PRE, origin: "https://evil.example", "access-control-request-private-network": "true" } }));
  assert.deepEqual(pnaBad, { type: "deny", status: 403 }); const pb = r.res(); r.gate.reply(pb, pnaBad); assert.deepEqual(pb.headers, {}, "a refused preflight carries no CORS header at all");
  assert.equal(r.gate.checkHttp(r.req({ method: "OPTIONS", headers: { host: HOST, origin: ORIGIN } })).type, "deny", "an OPTIONS that is not a preflight needs the secret like anything else");
  assert.equal(r.gate.checkHttp(r.req()).cors, ORIGIN, "an allowed request names the origin it may be read by");
  assert.equal(r.gate.checkHttp(r.req({ url: "/api/stepup" })).cors, ORIGIN);
});

test("the log names the first allowed preflight, request and socket of the webview and of the shell, once each, with their Origin (and whether Private Network Access was asked)", () => {
  const lines = [], local = createLocalAuth({ secret: SECRET, port: () => PORT, origins: [ORIGIN] });
  const gate = createGate({ local, log: (s) => lines.push(s) });
  const req = (method, url, headers) => ({ method, url, headers: { ...headers }, socket: { remoteAddress: "127.0.0.1" } });
  const WEB = { ...GOOD, "sec-fetch-mode": "cors", "user-agent": "Mozilla/5.0" };
  lines.length = 0;
  for (let i = 0; i < 3; i++) {
    gate.checkHttp(req("OPTIONS", "/api/stepup", { host: HOST, origin: ORIGIN, "access-control-request-method": "GET", "access-control-request-private-network": "true", "sec-fetch-mode": "cors" }));
    gate.checkHttp(req("GET", "/api/stepup", WEB));
    gate.checkHttp(req("POST", "/api/local/ws-ticket", GOOD));      // the shell's own connection: no browser headers
    gate.checkUpgrade(req("GET", "/ws?ticket=" + local.issueTicket().ticket, { host: HOST, origin: ORIGIN }));
  }
  gate.checkHttp(req("GET", "/api/stepup", { ...WEB, origin: "https://evil.example" }));      // refused: never logged as allowed
  assert.equal(gate.fromShell(req("GET", "/ws", { host: HOST, origin: ORIGIN })), true, "no browser headers: the shell's own socket (it shows the notifications)");
  assert.equal(gate.fromShell(req("GET", "/ws", { host: HOST, origin: ORIGIN, "user-agent": "Mozilla/5.0" })), false, "the webview's socket");
  assert.equal(gate.fromShell(req("GET", "/ws", { host: HOST, origin: ORIGIN, "sec-fetch-mode": "websocket" })), false);
  assert.deepEqual(lines, [
    "access: first webview preflight from origin " + ORIGIN + " (it asks Private Network Access)",
    "access: first webview request from origin " + ORIGIN,
    "access: first shell request from origin " + ORIGIN,
    "access: first shell socket from origin " + ORIGIN,
  ]);
});

test("/api/browser-agent/ keeps its own door: loopback POST without the secret goes to the live browser; not loopback, a proxy header or a GET is refused", () => {
  const r = rig(), u = "/api/browser-agent/navigate";
  assert.equal(r.gate.checkHttp(r.req({ url: u, method: "POST", headers: { host: HOST } })).route, "browser-agent", "no secret, no Origin: the live browser checks its per-chat key");
  assert.equal(r.gate.checkHttp(r.req({ url: u, method: "POST", remote: "10.0.0.2", headers: { host: HOST } })).type, "deny");
  assert.equal(r.gate.checkHttp(r.req({ url: u, method: "POST", headers: { host: HOST, "x-forwarded-for": "1.2.3.4" } })).type, "deny");
  assert.equal(r.gate.checkHttp(r.req({ url: u, method: "GET", headers: GOOD })).type, "deny");
});

test("ws ticket: POST only, 128-bit, works once, expires after 30 s, and is spent even by a refused upgrade", () => {
  const r = rig();
  const tk = () => { const s = r.res(), d = r.gate.checkHttp(r.req({ url: "/api/local/ws-ticket", method: "POST" })); assert.equal(d.route, "ws-ticket"); r.gate.serve(r.req({ method: "POST" }), s, d); return JSON.parse(s.body); };
  const g = r.res(); r.gate.serve(r.req(), g, r.gate.checkHttp(r.req({ url: "/api/local/ws-ticket" }))); assert.equal(g.statusCode, 405, "GET does not mint a ticket");
  const up = (ticket, over = {}) => r.gate.checkUpgrade(r.req({ url: "/ws" + (ticket === undefined ? "" : "?ticket=" + encodeURIComponent(ticket)), headers: { host: HOST, origin: ORIGIN }, ...over }));

  const a = tk(); assert.equal(a.ok, true); assert.equal(a.expiresInMs, TICKET_TTL_MS); assert.equal(Buffer.from(a.ticket, "base64url").length, 16);
  assert.deepEqual(up(a.ticket).route, "ws");
  assert.deepEqual(up(a.ticket), { type: "deny", status: 403 }, "a second use is refused");
  const b = tk(); assert.equal(r.gate.checkUpgrade(r.req({ url: "/term-ws?id=t1&ticket=" + b.ticket, headers: { host: HOST, origin: ORIGIN } })).route, "term-ws");

  const c = tk(); r.clock.now += TICKET_TTL_MS; assert.equal(up(c.ticket).type, "deny", "expired at 30 s");
  const c2 = tk(); r.clock.now += TICKET_TTL_MS - 1; assert.equal(up(c2.ticket).route, "ws", "still live just before");

  for (const [why, over] of [["origin", { headers: { host: HOST, origin: "https://evil.example" } }], ["origin", { headers: { host: HOST } }], ["host", { headers: { host: "localhost:" + PORT, origin: ORIGIN } }],
    ["remote", { remote: "10.1.1.1" }], ["proxy", { headers: { host: HOST, origin: ORIGIN, "tailscale-user-login": "x" } }]]) {
    const t = tk(), before = r.events.length;
    assert.deepEqual(up(t.ticket, over), { type: "deny", status: 403 }, why);
    assert.deepEqual(r.events.slice(before), [{ type: "blocked", who: over.remote || "127.0.0.1", why, verified: why === "secret" }]);
    assert.equal(up(t.ticket).type, "deny", why + ": the ticket was spent by the refused upgrade");
  }
  assert.equal(up(undefined).type, "deny", "no ticket"); assert.equal(up("").type, "deny"); assert.equal(up("x".repeat(22)).type, "deny", "an unknown ticket");
  assert.equal(r.gate.checkUpgrade(r.req({ url: "/ws?ticket=" + tk().ticket, headers: GOOD })).route, "ws", "the secret header does no harm");
  assert.equal(r.gate.checkUpgrade(r.req({ url: "/ws", headers: GOOD })).type, "deny", "but it is not a substitute for the ticket");
  const p = tk(); assert.equal(r.gate.checkUpgrade(r.req({ url: "/bridge?ticket=" + p.ticket, headers: { host: HOST, origin: ORIGIN } })).type, "deny", "unknown path");
  assert.equal(up(p.ticket).type, "deny", "and that spent it");
  // a flood never grows the store without end
  for (let i = 0; i < TICKET_CAP * 3; i++) r.local.issueTicket();
  assert.equal(r.local.pendingTickets(), TICKET_CAP);
  r.clock.now += TICKET_TTL_MS; assert.equal(r.local.pendingTickets(), 0, "expired tickets are swept");
});

// ---- the real server.js on the desktop profile
// runOnce starts from a Server's test env, so BYX_ALLOWED is removed (the desktop profile refuses it, src/desktop/startup.ts); startDesktop sets none of the tailnet settings.
const desktopEnv = (extra = {}) => ({ BYX_PROFILE: "desktop", BYX_LAUNCH_SECRET: SECRET, BYX_UI_ORIGIN: ORIGIN, BYX_ALLOWED: undefined, ...extra });

for (const [label, env, re] of [
  ["no launch secret", { BYX_LAUNCH_SECRET: undefined }, /needs BYX_LAUNCH_SECRET/],
  ["a short launch secret", { BYX_LAUNCH_SECRET: "x".repeat(31) }, /needs BYX_LAUNCH_SECRET/],
  ["a BYX_UI_ORIGIN that is not a Tauri origin", { BYX_UI_ORIGIN: "http://127.0.0.1:5173" }, /BYX_UI_ORIGIN must be one of/],
]) {
  test("desktop profile refuses to start with " + label, () => {
    const r = runOnce({ env: desktopEnv(env) });
    assert.equal(r.status, 1, "exit code 1, got " + r.status + " / " + r.signal + "\n" + r.stdout + r.stderr);
    assert.match(r.stderr, re); assert.doesNotMatch(r.stdout, /security:/);
    assert.ok(!(r.stdout + r.stderr).includes("x".repeat(31)), "never prints the secret");
  });
}

test("desktop server: starts without BYX_ALLOWED, never prints the secret, and serves only the app with the secret; WS needs a one-time ticket", async (t) => {
  // As the shell runs it: PORT=0, and the port every Host check below uses is the one the BYX_READY line reported.
  const s = await startDesktop(t, { prefix: "byx-desk-", env: { BYX_LAUNCH_SECRET: SECRET, BYX_UI_ORIGIN: ORIGIN } });
  assert.equal(s.stdout(), "BYX_READY " + s.port + "\n", "stdout carries the ready line only");
  const H = { origin: ORIGIN, [SECRET_HEADER]: SECRET };
  const ok = await request(s.port, "GET", "/api/stepup", H);
  assert.equal(ok.status, 200); assert.equal(ok.json.profile, "desktop"); assert.equal(ok.json.unlocked, true);
  const csrf = ok.json.csrf;
  assert.ok(await waitFor(() => /security: desktop profile, loopback \+ launch secret, origins tauri:\/\/localhost/.test(s.engineLog())), "the security line is in engine.log:\n" + s.engineLog());
  assert.ok(!(s.engineLog() + s.stdout() + s.stderr()).includes(SECRET), "the secret is never printed");

  // refusals over the wire: the same bare 403, whatever is wrong
  const refusals = [
    ["no secret", { origin: ORIGIN }], ["wrong secret", { ...H, [SECRET_HEADER]: SECRET + "1" }], ["no origin", { [SECRET_HEADER]: SECRET }], ["other origin", { ...H, origin: "https://evil.example" }],
    ["localhost host", { ...H, host: "localhost:" + s.port }], ["the PORT=0 host", { ...H, host: "127.0.0.1:0" }], ["rebinding host", { ...H, host: "evil.example:" + s.port }], ["tailscale identity", { ...H, ...ID }],
  ];
  let first = null;
  for (const [why, h] of refusals) for (const p of ["/", "/api/stepup", "/api/terminals", "/unlock", "/api/local/ws-ticket"]) {
    const r = await request(s.port, "GET", p, h);
    assert.equal(r.status, 403, why + " " + p); assert.equal(r.body, "", why + " " + p + ": no body");
    const shape = Object.keys(r.headers).filter((k) => k !== "date").sort().map((k) => k + "=" + r.headers[k]).join("\n");
    if (first === null) first = shape; else assert.equal(shape, first, why + " " + p + ": the same headers as every other refusal");
  }
  for (const p of ["/setup", "/unlock", "/2fa", "/api/passkey/auth-options"]) assert.equal((await request(s.port, "POST", p, H)).status, 404, p);
  // CORS over the wire: the preflight answers without the secret, the real answer names the app origin, a refusal names nothing
  const pre = await request(s.port, "OPTIONS", "/api/local/ws-ticket", { origin: ORIGIN, "access-control-request-method": "POST", "access-control-request-headers": "x-byx-launch" });
  assert.equal(pre.status, 204); assert.equal(pre.headers["access-control-allow-origin"], ORIGIN); assert.match(pre.headers["access-control-allow-headers"], /X-Byx-Launch/);
  assert.equal(ok.headers["access-control-allow-origin"], ORIGIN);
  const badPre = await request(s.port, "OPTIONS", "/api/stepup", { origin: "https://evil.example", "access-control-request-method": "GET" });
  assert.equal(badPre.status, 403); assert.equal(badPre.headers["access-control-allow-origin"], undefined);
  const w = await request(s.port, "GET", "/api/terminals", H); assert.equal(w.status, 200, "an app route with the secret");
  const noCsrf = await request(s.port, "POST", "/api/servers/check", { ...H, "x-byx": "1", "content-type": "application/json" }, "{}");
  assert.equal(noCsrf.status, 403, "a write still needs the CSRF token");
  const withCsrf = await request(s.port, "POST", "/api/servers/check", { ...H, "x-byx": "1", "content-type": "application/json", "x-csrf-token": csrf }, JSON.stringify({ alias: "nope" }));
  assert.notEqual(withCsrf.status, 403, "and passes with it");
  // the live browser's agent door: no secret needed, its own per-chat key answers (JSON, not the gate's bare 403)
  const ag = await request(s.port, "POST", "/api/browser-agent/navigate", {}, "{}");
  assert.equal(ag.status, 403); assert.equal(ag.json.ok, false); assert.match(ag.json.error, /^not allowed: .*restart the chat/);

  const ticket = async () => (await request(s.port, "POST", "/api/local/ws-ticket", H)).json.ticket;
  const open = (q, origin = ORIGIN) => new Promise((resolve) => {
    const ws = new WebSocket("ws://127.0.0.1:" + s.port + "/ws" + q, { headers: { origin, host: "127.0.0.1:" + s.port } }), got = [];
    ws.on("message", (d) => { got.push(JSON.parse(String(d))); if (got.some((m) => m.type === "csrf")) { ws.close(); resolve({ ok: true, got }); } });      // hello and ver come first: wait for the csrf frame itself, never a count
    ws.on("unexpected-response", (_q, res) => resolve({ ok: false, status: res.statusCode }));
    ws.on("error", () => resolve({ ok: false, status: 0 }));
  });
  const tk = await ticket();
  const a = await open("?ticket=" + tk);
  assert.equal(a.ok, true); assert.deepEqual(a.got.find((m) => m.type === "csrf"), { type: "csrf", token: csrf }, "the socket's CSRF token is the launch's");
  assert.deepEqual(await open("?ticket=" + tk), { ok: false, status: 403 }, "the ticket works once");
  assert.deepEqual(await open(""), { ok: false, status: 403 }, "no ticket");
  assert.deepEqual(await open("?ticket=" + (await ticket()), "https://evil.example"), { ok: false, status: 403 }, "a ticket with the wrong Origin");
});

test("Server unchanged when the profile is unset: BYX_ALLOWED still required, the secret header and the ticket route open nothing, the factor pages still answer", async (t) => {
  const r = runOnce({ env: { BYX_ALLOWED: undefined, BYX_LAUNCH_SECRET: SECRET } });
  assert.equal(r.status, 1); assert.match(r.stderr, /BYX_ALLOWED is not set/);
  const s = await startServer(t, { prefix: "byx-srv-", env: { BYX_LAUNCH_SECRET: SECRET } });
  const H = { origin: ORIGIN, [SECRET_HEADER]: SECRET };
  assert.equal((await request(s.port, "GET", "/api/terminals", H)).status, 403, "the launch secret is no identity on a Server");
  assert.equal((await request(s.port, "POST", "/api/local/ws-ticket", H)).status, 403);
  assert.equal((await request(s.port, "GET", "/unlock", ID)).status, 200, "the unlock page is served");
  const st = await s.req("GET", "/api/stepup"); assert.equal(st.status, 200); assert.equal(st.json.enabled, true); assert.equal(st.json.profile, undefined, "a Server's stepup answer has no profile field");
  assert.equal((await s.req("POST", "/api/local/ws-ticket", { "x-byx": "1", "content-type": "application/json" }, "{}")).status, 404, "no ticket route on a Server, even unlocked");
  assert.match(s.output(), /security: logins=me@example.com/);
  const pre = await request(s.port, "OPTIONS", "/api/stepup", { ...ID, origin: ORIGIN, "access-control-request-method": "GET" });
  // A Server answers the app's preflight now (a paired Byx Desktop's token goes in Authorization, gate.js checkDevice), but never lets the launch secret header through,
  // and a request without a device token gets no CORS header at all
  assert.equal(pre.status, 204); assert.doesNotMatch(String(pre.headers["access-control-allow-headers"]), /X-Byx-Launch/i, "the launch secret is not a Server header");
  assert.equal((await request(s.port, "GET", "/api/terminals", { ...ID, origin: ORIGIN, cookie: "" })).headers["access-control-allow-origin"], undefined, "no token: no CORS header");
  assert.equal(st.headers["access-control-allow-origin"], undefined);
});
