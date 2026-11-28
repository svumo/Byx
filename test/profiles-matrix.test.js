"use strict";
// The two-profile regression matrix: the real server.js started as a Server (BYX_PROFILE unset) and as Byx Desktop's engine (BYX_PROFILE=desktop), side by side,
// asked the same things. Each row says what each profile must answer, so a change that lets desktop behaviour leak into a Server (or a Server's into the desktop engine)
// fails here by name. The details of each side are tested in their own files: test/local-auth.test.js (the local gate), test/desktop-startup.test.js (secret, port, stdin, log),
// test/profile.test.js (data folders), test/desktop-features.test.js (push, Security, SSH hosts), and the Server's gate in test/gate.test.js and test/security-release-gate.test.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { WebSocket } = require("ws");
const { startServer, startDesktop, runOnce, request, wsConnect, ID, LAUNCH_SECRET } = require("./helpers/server");
require("./helpers/chrome-dir");      // a server this file starts must never resolve the real Chrome profiles

const ORIGIN = "tauri://localhost";      // allowed on every OS once BYX_UI_ORIGIN names it (Windows' default is the tauri.localhost pair)
const JSONW = { "x-byx": "1", "content-type": "application/json" };

// ---- start-up: what each profile refuses. A Server that starts would not exit, so the "starts" half of each row is the pair booted below
// (a desktop engine with no BYX_ALLOWED; a Server with a junk BYX_UI_ORIGIN and a short BYX_LAUNCH_SECRET, which mean nothing to it).
test("start-up refusals: a Server needs BYX_ALLOWED; the desktop engine needs its secret and an absolute BYX_DATA and refuses every tailnet setting; both refuse an unknown profile", () => {
  const desk = (extra) => ({ BYX_PROFILE: "desktop", BYX_LAUNCH_SECRET: LAUNCH_SECRET, BYX_ALLOWED: undefined, BYX_DEVICES: undefined, ...extra });
  const rows = [
    // [who, label, env, what stderr must say]
    ["server", "no BYX_ALLOWED", { BYX_ALLOWED: undefined }, /BYX_ALLOWED is not set/],
    ["server", "an unknown profile", { BYX_PROFILE: "Desktop" }, /is not a profile/],
    ["desktop", "an unknown profile", desk({ BYX_PROFILE: "desk" }), /is not a profile/],
    ["desktop", "no launch secret", desk({ BYX_LAUNCH_SECRET: undefined }), /needs BYX_LAUNCH_SECRET/],
    ["desktop", "a short launch secret", desk({ BYX_LAUNCH_SECRET: "x".repeat(31) }), /needs BYX_LAUNCH_SECRET/],
    ["desktop", "no BYX_DATA", desk({ BYX_DATA: undefined }), /needs BYX_DATA/],
    ["desktop", "a relative BYX_DATA", desk({ BYX_DATA: "rel/data" }), /needs BYX_DATA/],
    ["desktop", "BYX_ALLOWED", desk({ BYX_ALLOWED: "me@example.com" }), /BYX_ALLOWED is a Server setting/],
    ["desktop", "BYX_DEVICES", desk({ BYX_DEVICES: "laptop" }), /BYX_DEVICES is a Server setting/],
    ["desktop", "BYX_HTTPS_ORIGIN", desk({ BYX_HTTPS_ORIGIN: "https://box.example.ts.net" }), /BYX_HTTPS_ORIGIN is a Server setting/],
    ["desktop", "BYX_STEP_HOURS", desk({ BYX_STEP_HOURS: "48" }), /BYX_STEP_HOURS is a Server setting/],
    ["desktop", "a PORT that is not a port", desk({ PORT: "junk" }), /is not a port number/],
    ["desktop", "a BYX_UI_ORIGIN that is not the app's", desk({ BYX_UI_ORIGIN: "https://evil.example" }), /BYX_UI_ORIGIN must be one of/],
  ];
  for (const [who, label, env, re] of rows) {
    const r = runOnce({ env });
    assert.equal(r.status, 1, who + " with " + label + ": exit 1, got " + r.status + " / " + r.signal + "\n" + r.stdout + r.stderr);
    assert.match(r.stderr, re, who + " with " + label);
    assert.doesNotMatch(r.stdout, /security:|BYX_READY/, who + " with " + label + ": refused before it listened");
    assert.ok(!(r.stdout + r.stderr).includes(LAUNCH_SECRET), who + " with " + label + ": never prints the secret");
  }
});

// Opens a websocket; resolves { ok: true } once open, or { ok: false, status } when the upgrade is refused.
const wsTry = (ws) => new Promise((resolve) => {
  ws.on("open", () => { ws.close(); resolve({ ok: true }); });
  ws.on("unexpected-response", (_q, res) => resolve({ ok: false, status: res.statusCode }));
  ws.on("error", () => resolve({ ok: false, status: 0 }));
});
// This machine's addresses that are not loopback (none on a box with no network: the bind check then has nothing to try).
const outsideAddrs = () => Object.values(os.networkInterfaces()).flat().filter((a) => a && !a.internal && a.family === "IPv4").map((a) => a.address);
const reaches = (host, port) => new Promise((resolve) => {
  const s = net.connect({ host, port }); const done = (v) => { s.destroy(); resolve(v); };
  s.setTimeout(1500, () => done(false)); s.on("connect", () => done(true)); s.on("error", () => done(false));
});

test("a Server and a desktop engine side by side: the same requests get each profile's own answers", async (t) => {
  // The same ssh config and a planted home-folder second factor for both: a Server reads ~/.byx-totp (its own test one is BYX_TOTP), the desktop engine never does.
  const setup = (home) => {
    fs.mkdirSync(path.join(home, "ssh"), { recursive: true }); fs.writeFileSync(path.join(home, "ssh", "config"), "Host box\n  HostName 10.0.0.2\n");
    fs.writeFileSync(path.join(home, ".byx-totp"), "JBSWY3DPEHPK3PXP\n"); fs.writeFileSync(path.join(home, ".byx-passkeys.json"), "{}");
  };
  const [srv, desk] = await Promise.all([
    startServer(t, { prefix: "byx-mx-s-", setup, env: { BYX_UI_ORIGIN: "https://evil.example", BYX_LAUNCH_SECRET: "short" } }),
    startDesktop(t, { prefix: "byx-mx-d-", setup, env: { BYX_UI_ORIGIN: ORIGIN } }),
  ]);
  const app = { origin: ORIGIN, "x-byx-launch": desk.secret };
  const deskStep = await request(desk.port, "GET", "/api/stepup", app);
  const csrf = deskStep.json.csrf;

  await t.test("how each one starts: the desktop engine prints only the ready line and logs to its file; a Server prints its log and has no ready line", () => {
    assert.equal(desk.stdout(), "BYX_READY " + desk.port + "\n");
    assert.match(desk.engineLog(), /security: desktop profile, loopback \+ launch secret, origins tauri:\/\/localhost/);
    assert.match(srv.output(), /security: logins=me@example\.com/); assert.doesNotMatch(srv.output(), /BYX_READY/);
    assert.equal(fs.existsSync(path.join(srv.data, "logs", "engine.log")), false, "a Server has no engine.log");
    assert.ok(!(desk.engineLog() + desk.stdout() + desk.stderr()).includes(desk.secret), "the secret is never printed");
  });

  await t.test("the gate: the same requests from a tailnet browser, the desktop app and nobody", async () => {
    // Columns: Server asked by [tailnet browser (identity + unlocked cookie), the desktop app (Origin + launch secret), nobody], then the desktop engine asked by the same three.
    // A write carries X-Byx, JSON and the CSRF token of whoever sends it.
    const MATRIX = [
      // method path                                Server: tailnet app none     Desktop: tailnet app none
      ["GET", "/",                                       200, 403, 403,          403, 200, 403],
      ["GET", "/api/terminals",                          200, 403, 403,          403, 200, 403],
      ["GET", "/api/stepup",                             200, 403, 403,          403, 200, 403],
      ["GET", "/unlock",                                 200, 403, 403,          403, 404, 403],
      ["GET", "/2fa",                                    200, 403, 403,          403, 404, 403],
      ["GET", "/setup",                                  403, 404, 404,          403, 404, 403],      // a Server: loopback only, and only while setup is needed
      ["POST", "/api/passkey/auth-options",              400, 403, 403,          403, 404, 403],
      ["POST", "/api/local/ws-ticket",                   404, 403, 403,          403, 200, 403],
      ["GET", "/api/v2/push/key",                        200, 403, 403,          403, 404, 403],
      ["POST", "/api/v2/push/subscribe",                 400, 403, 403,          403, 404, 403],
      ["GET", "/api/v2/security",                        200, 403, 403,          403, 200, 403],
      ["POST", "/api/v2/security/panic",                 400, 403, 403,          403, 404, 403],
      ["POST", "/api/v2/security/lock",                  null, 403, 403,         403, 404, 403],     // not sent to the Server unlocked: it would lock this test's browser
      ["GET", "/api/servers",                            200, 403, 403,          403, 200, 403],
      ["GET", "/api/servers/detail?alias=box",           200, 403, 403,          403, 200, 403],
      ["POST", "/api/browser-agent/navigate",            403, 403, 403,          403, 403, 403],     // its own door on both: loopback + a per-chat key
    ];
    const got = [], want = [];
    for (const [m, p, ...expect] of MATRIX) {
      const body = m === "POST" ? "{}" : undefined, w = (extra) => (m === "POST" ? { ...JSONW, ...extra } : {});
      const asks = [
        () => srv.req(m, p, w({}), body),
        () => request(srv.port, m, p, { ...app, ...w({}) }, body),
        () => request(srv.port, m, p, w({}), body),
        () => request(desk.port, m, p, { ...ID, ...w({}) }, body),
        () => request(desk.port, m, p, { ...app, ...w({ "x-csrf-token": csrf }) }, body),
        () => request(desk.port, m, p, w({}), body),
      ];
      const row = [];
      for (let i = 0; i < asks.length; i++) row.push(expect[i] === null ? null : (await asks[i]()).status);
      got.push(m + " " + p + " " + row.join(" ")); want.push(m + " " + p + " " + expect.join(" "));
    }
    assert.deepEqual(got, want);
  });

  await t.test("a desktop refusal is one bare 403 whatever failed; a Server's identity headers are a refusal there, never an identity", async () => {
    const shape = (r) => r.status + " " + JSON.stringify(r.body) + " " + Object.keys(r.headers).filter((k) => k !== "date").sort().map((k) => k + "=" + r.headers[k]).join(";");
    const refusals = [{}, { ...ID }, { origin: ORIGIN }, { "x-byx-launch": desk.secret }, { ...app, ...ID }, { ...app, host: "localhost:" + desk.port }, { ...app, origin: "https://evil.example" }];
    const shapes = new Set();
    for (const h of refusals) shapes.add(shape(await request(desk.port, "GET", "/api/terminals", h)));
    assert.equal(shapes.size, 1, [...shapes].join("\n")); assert.match([...shapes][0], /^403 "" /);
    // and the launch secret is no identity on a Server, from any origin
    for (const origin of [ORIGIN, "http://127.0.0.1:" + srv.port]) assert.equal((await request(srv.port, "GET", "/api/terminals", { origin, "x-byx-launch": desk.secret })).status, 403);
  });

  await t.test("second factor: a Server has its authenticator and pages; the desktop engine has no step-up and never reads the home folder's files", async () => {
    const s = (await srv.req("GET", "/api/stepup")).json;
    assert.equal(s.enabled, true); assert.equal(s.methods.totp, true); assert.equal("profile" in s, false, "a Server's answer has no profile field");
    const d = deskStep.json;
    assert.deepEqual({ enabled: d.enabled, unlocked: d.unlocked, profile: d.profile, methods: d.methods }, { enabled: false, unlocked: true, profile: "desktop", methods: { totp: false, totpPending: false, passkey: false } });
    assert.ok(typeof d.csrf === "string" && d.csrf.length >= 32, "a per-launch CSRF token");
  });

  await t.test("push: a Server serves Web Push; on the desktop engine every push route is gone", async () => {
    const k = await srv.req("GET", "/api/v2/push/key"); assert.equal(k.status, 200); assert.ok(k.json.publicKey, "a VAPID public key");
    for (const p of ["/api/v2/push/key", "/api/v2/push/anything"]) assert.equal((await request(desk.port, "GET", p, app)).status, 404, p);
    for (const p of ["/api/v2/push/subscribe", "/api/v2/push/unsubscribe", "/api/v2/push/test"]) assert.equal((await request(desk.port, "POST", p, { ...app, ...JSONW, "x-csrf-token": csrf }, "{}")).status, 404, p);
  });

  await t.test("the Security API: a Server answers unlock, checklist and panic; the desktop engine the audit log only", async () => {
    const s = (await srv.req("GET", "/api/v2/security")).json, d = (await request(desk.port, "GET", "/api/v2/security", app)).json;
    assert.deepEqual(Object.keys(s).sort(), ["about", "audit", "checklist", "devices", "ok", "panicReady", "unlock"]); assert.equal(s.panicReady, true);      // devices: the paired Byx Desktops (#93)
    assert.deepEqual(Object.keys(d).sort(), ["about", "audit", "ok", "profile"]); assert.equal(d.profile, "desktop");
  });

  await t.test("SSH hosts: the same route, the same list and the same words on both profiles", async () => {
    const s = await srv.req("GET", "/api/servers"), d = await request(desk.port, "GET", "/api/servers", app);
    assert.deepEqual(d.json, s.json); assert.deepEqual(s.json.servers.map((h) => h.alias), ["box"]);
    const sn = await srv.req("GET", "/api/servers/detail?alias=nope"), dn = await request(desk.port, "GET", "/api/servers/detail?alias=nope", app);
    assert.equal(sn.json.error, "unknown SSH host"); assert.deepEqual(dn.json, sn.json);
  });

  await t.test("websockets: a Server opens for the unlocked tailnet browser; the desktop engine only with a fresh one-time ticket", async () => {
    assert.deepEqual(await wsTry(wsConnect(srv.port, "/ws")), { ok: true }, "a Server: identity, cookie and its own Origin");
    assert.deepEqual(await wsTry(wsConnect(desk.port, "/ws")), { ok: false, status: 403 }, "the desktop engine: a Server's identity and cookie are nothing");
    const open = (port, q, origin = ORIGIN) => wsTry(new WebSocket("ws://127.0.0.1:" + port + "/ws" + q, { headers: { origin, host: "127.0.0.1:" + port } }));
    const ticket = (await request(desk.port, "POST", "/api/local/ws-ticket", app)).json.ticket;
    assert.deepEqual(await open(srv.port, "?ticket=" + ticket), { ok: false, status: 403 }, "a ticket is nothing to a Server");
    const fresh = (await request(desk.port, "POST", "/api/local/ws-ticket", app)).json.ticket;
    assert.deepEqual(await open(desk.port, "?ticket=" + fresh), { ok: true });
    assert.deepEqual(await open(desk.port, "?ticket=" + fresh), { ok: false, status: 403 }, "once only");
    assert.deepEqual(await open(desk.port, ""), { ok: false, status: 403 }, "no ticket");
  });

  // A Server answers the app's preflight too, for a paired Byx Desktop (#93, gate.js checkDevice), but with the device header list (Authorization, never X-Byx-Launch);
  // a request that carries no device token gets no CORS header from a Server.
  await t.test("CORS: the desktop engine answers the app's origin; a Server only a paired device's preflight and token requests", async () => {
    const pre = { origin: ORIGIN, "access-control-request-method": "GET", "access-control-request-headers": "x-byx-launch" };
    const dp = await request(desk.port, "OPTIONS", "/api/stepup", pre); assert.equal(dp.status, 204); assert.equal(dp.headers["access-control-allow-origin"], ORIGIN);
    assert.equal(deskStep.headers["access-control-allow-origin"], ORIGIN);
    const sp = await request(srv.port, "OPTIONS", "/api/stepup", { ...ID, ...pre }); assert.equal(sp.status, 204); assert.equal(sp.headers["access-control-allow-origin"], ORIGIN);
    assert.match(sp.headers["access-control-allow-headers"], /Authorization/); assert.doesNotMatch(sp.headers["access-control-allow-headers"], /X-Byx-Launch/i);
    assert.equal((await request(srv.port, "OPTIONS", "/api/stepup", pre)).status, 403, "no tailnet identity: no preflight answer");
    assert.equal((await srv.req("GET", "/api/stepup", { origin: ORIGIN })).headers["access-control-allow-origin"], undefined);
  });

  await t.test("both listen on loopback only: neither port answers on this machine's other addresses", async (st) => {
    const addrs = outsideAddrs();
    if (!addrs.length) return st.diagnostic("no non-loopback IPv4 address here: nothing to try");
    for (const a of addrs) for (const [who, port] of [["Server", srv.port], ["desktop", desk.port]]) assert.equal(await reaches(a, port), false, who + " answered on " + a);
  });

  await t.test("where data lives (after the requests above): the desktop engine keeps everything in its own BYX_DATA and writes nothing of a Server's in the home folder", () => {
    const has = (d, n) => fs.existsSync(path.join(d, n));
    for (const n of ["audit.jsonl", "terminals", path.join("logs", "engine.log")]) assert.ok(has(desk.data, n), n + " in the desktop data folder");
    assert.equal(has(desk.data, "push-vapid.json"), false, "no Web Push keys on the desktop profile");
    assert.ok(has(srv.data, "push-vapid.json") && has(srv.data, "audit.jsonl"), "a Server keeps its push keys and audit log in its data folder");
    for (const n of ["data", "byx-worktrees", path.join(".byx", "mcp.json"), path.join(".byx", "sessions"), path.join(".byx", "shared")]) assert.equal(has(desk.home, n), false, "the desktop engine made no ~/" + n);
    assert.equal(fs.readFileSync(path.join(desk.home, ".byx-totp"), "utf8"), "JBSWY3DPEHPK3PXP\n", "the planted home second factor is left alone");
    if (process.platform !== "win32") for (const d of [srv.data, desk.data]) assert.equal(fs.statSync(d).mode & 0o077, 0, "owner-only: " + d);
  });
});
