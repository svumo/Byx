// Device pairing end to end (spec 7): the real server.js, a Byx Desktop played by the small test client (helpers/device-client.js: an Ed25519 key pair and its proofs),
// and the Server's own console. BYX_DEVICES is in use and the Desktop's tailnet machine is not in it, so pairing has to add it.
// Covers: the hello and pairing routes before pairing (login only), CORS for the Tauri origins only, approval with a FRESH code, the challenge-response token,
// what a token opens and what it never opens, the socket ticket, and Revoke: the token, the socket and the tailnet name stop at once. The 30-day re-confirm (a clock) is the in-process test below.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path"), os = require("os");
const { Readable } = require("stream");
const { hotp, b32encode } = require("../server/stepup");
const P = require("../src/protocol.ts");
const { DEVICE_ORIGINS, createGate } = require("../server/gate");
const { TAURI_ORIGINS } = require("../server/local-auth");
const { createPairing, createDeviceApi, RECONFIRM_MS } = require("../server/devices");
const { readBody, sendJson, replyError } = require("../server/http-kit");
const { startServer, request, wsConnect, ID, SECRET, sleep, waitFor } = require("./helpers/server");
const { newDevice } = require("./helpers/device-client");

const R = P.DEVICE_ROUTES, APP = "http://tauri.localhost";
const DESK = { "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.3.3.3" };      // the Desktop's machine: d-100-3-3-3 (helpers/whois-stub.js)
const J = { "content-type": "application/json", "x-byx": "1" };

// A code the server has not seen: the step after the newest one used (it refuses a replay), waiting for the clock when that is still too far ahead.
async function freshCode(s) {
  const step = (s.lastStep || 0) + 1;
  while (step > Math.floor(Date.now() / 30000) + 1) await sleep(500);
  s.lastStep = step; return hotp(SECRET, step);
}

test("pair, use, revoke: a Desktop end to end against a Server with BYX_DEVICES in use", { timeout: 120000 }, async (t) => {
  const s = await startServer(t, { prefix: "byx-pair-", env: { BYX_DEVICES: "d-100-1-1-1" } });
  const desk = (method, p, headers = {}, body) => request(s.port, method, p, { ...DESK, ...headers }, body);
  const dev = newDevice();
  assert.deepEqual([...DEVICE_ORIGINS].sort(), [...TAURI_ORIGINS].sort(), "the gate's app origins are local-auth.js's");

  // before pairing: this machine is not in BYX_DEVICES, so only the hello and the two pairing routes answer it
  assert.equal((await desk("GET", "/api/hello")).status, 200);
  assert.equal((await desk("GET", "/api/servers")).status, 403);
  // the challenge needs a listed machine: an unlisted one is only told that the device it names is not paired here (Byx Desktop then offers Link again), never given a challenge
  const unlisted = await desk("POST", R.challenge, J, "{}"); assert.equal(unlisted.status, 401); assert.equal(unlisted.json.code, "device_removed"); assert.equal(unlisted.json.challenge, undefined);
  // CORS: the app's preflight is answered (no credentials), another origin's is not
  const pre = await desk("OPTIONS", R.pairStart, { origin: APP, "access-control-request-method": "POST", "access-control-request-headers": "content-type,x-byx" });
  assert.equal(pre.status, 204); assert.equal(pre.headers["access-control-allow-origin"], APP); assert.match(pre.headers["access-control-allow-headers"], /Authorization/);
  assert.equal(pre.headers["access-control-allow-credentials"], undefined);
  const evilPre = await desk("OPTIONS", R.pairStart, { origin: "https://evil.example", "access-control-request-method": "POST" });
  assert.notEqual(evilPre.status, 204); assert.equal(evilPre.headers["access-control-allow-origin"], undefined);
  assert.equal((await desk("OPTIONS", R.pairStart, { origin: APP, "access-control-request-method": "POST", "tailscale-user-login": "evil@example.com", "x-forwarded-for": "100.9.9.9" })).status, 403, "the preflight still needs the login");
  // pair/start: JSON with X-Byx only (a page elsewhere cannot send that without a preflight), never from another origin, never for another login
  const body = JSON.stringify({ name: "Laptop", os: "windows", publicKey: dev.publicKey });
  assert.equal((await desk("POST", R.pairStart, { "content-type": "text/plain" }, body)).status, 403);
  assert.equal((await desk("POST", R.pairStart, { ...J, origin: "https://evil.example" }, body)).status, 403);
  assert.equal((await desk("POST", R.pairStart, { ...J, "tailscale-user-login": "evil@example.com", "x-forwarded-for": "100.9.9.9" }, body)).status, 403);
  const st = await desk("POST", R.pairStart, { ...J, origin: APP }, body);
  assert.equal(st.status, 200, st.body); assert.match(st.json.code, /^[2-9A-Z]{3}-[2-9A-Z]{3}$/); assert.equal(st.headers["access-control-allow-origin"], APP);
  assert.equal((await desk("GET", R.pairStatus + "?id=" + st.json.requestId)).json.state, "pending");

  // the console: the waiting request with its code, approved only with a FRESH code
  const sec = await s.req("GET", "/api/v2/security"); assert.equal(sec.status, 200);
  assert.deepEqual(sec.json.devices.pending.map((x) => [x.name, x.osName, x.code, x.tailnetDevice]), [["Laptop", "Windows", st.json.code, "d-100-3-3-3"]]);
  assert.equal(sec.json.devices.max, 10); assert.equal(sec.headers["access-control-allow-origin"], undefined, "the console gets no CORS header");
  const approve = (code) => s.req("POST", "/api/v2/security/devices/approve", J, JSON.stringify({ id: st.json.requestId, code }));
  assert.equal((await s.req("POST", "/api/v2/security/devices/approve", J, JSON.stringify({ id: "nosuchrequest", code: "000000" }))).status, 404, "an unknown request is refused before any code is looked at");
  assert.equal((await approve("000000")).status, 403, "a wrong code");
  assert.equal((await approve(hotp(SECRET, s.lastStep))).status, 403, "the code that unlocked this browser is spent");
  assert.equal((await approve(undefined)).status, 403, "no code");
  assert.equal((await desk("POST", "/api/v2/security/devices/approve", J, JSON.stringify({ id: st.json.requestId, code: await freshCode(s) }))).status, 403, "never from the Desktop's machine");
  const ok = await approve(await freshCode(s)); assert.equal(ok.status, 200, ok.body); assert.equal(ok.json.device.autoAdded, true);
  const stat = await desk("GET", R.pairStatus + "?id=" + st.json.requestId); assert.equal(stat.json.state, "approved"); const deviceId = stat.json.deviceId;
  const other = await request(s.port, "POST", R.challenge, { "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.4.4.4", ...J }, JSON.stringify({ deviceId }));
  assert.equal(other.status, 403, "another unlisted machine naming a paired device: refused, nothing said"); assert.equal(other.json, null);
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(s.data, "devices.json")).mode & 0o077, 0, "devices.json is owner-only");

  // the Desktop's machine is not in BYX_DEVICES: its device routes take it while it stays paired, but a browser there never reaches the console (owner decision)
  assert.equal((await desk("GET", "/api/servers")).status, 403, "a browser on the machine pairing let in is refused at the identity gate, as before pairing");
  const token = async () => {
    const c = await desk("POST", R.challenge, J, JSON.stringify({ deviceId })); assert.equal(c.status, 200, c.body);
    return desk("POST", R.token, J, JSON.stringify({ deviceId, challenge: c.json.challenge, signature: dev.sign("token", deviceId, c.json.challenge) }));
  };
  const tk = await token(); assert.equal(tk.status, 200, tk.body); assert.ok(tk.json.expiresAt - Date.now() <= 15 * 60 * 1000 + 1000);
  const bad = await desk("POST", R.challenge, J, JSON.stringify({ deviceId }));
  assert.equal((await desk("POST", R.token, J, JSON.stringify({ deviceId, challenge: bad.json.challenge, signature: newDevice().sign("token", deviceId, bad.json.challenge) }))).status, 401, "another key's signature");
  const auth = { authorization: "Bearer " + tk.json.token };
  const g = await desk("GET", "/api/servers", { ...auth, origin: APP }); assert.equal(g.status, 200, g.body); assert.equal(g.headers["access-control-allow-origin"], APP);
  assert.equal((await desk("OPTIONS", "/api/servers", { origin: APP, "access-control-request-method": "GET", "access-control-request-headers": "authorization" })).status, 204);
  assert.equal((await desk("GET", "/api/stepup", auth)).json.device, true);
  assert.notEqual((await desk("POST", "/api/servers/check", { ...auth, ...J, origin: APP }, "{}")).status, 403, "a POST with the token and X-Byx passes the write guard");
  assert.equal((await desk("POST", "/api/servers/check", { ...auth, "content-type": "application/json" }, "{}")).status, 403, "no X-Byx: refused");
  assert.equal((await desk("POST", "/api/servers/check", { ...auth, ...J, origin: "https://evil.example" }, "{}")).status, 403, "another origin: refused");
  for (const p of ["/api/v2/security", "/2fa"]) { const r = await desk("GET", p, auth); assert.equal(r.status, 403, p); assert.equal(r.json.code, "console_only", p); }
  assert.equal((await desk("POST", "/api/v2/security/devices/revoke", { ...auth, ...J }, JSON.stringify({ id: deviceId }))).status, 403, "a device cannot revoke");
  assert.equal((await request(s.port, "GET", "/api/servers", { ...ID, cookie: "", ...auth })).json.code, "wrong_machine", "the token from another machine");
  assert.equal((await desk("GET", "/api/servers", { authorization: "Bearer nope" })).status, 401);

  // the socket: a one-time ticket, the app's Origin
  const tic = async () => (await desk("POST", R.wsTicket, { ...auth, ...J }, "{}")).json.ticket;
  assert.equal((await desk("POST", R.wsTicket, J, "{}")).status, 401, "a ticket needs the token");
  const open = (ticket, origin = APP, headers = DESK) => new Promise((resolve) => {
    const ws = wsConnect(s.port, "/ws?ticket=" + ticket, { origin, cookie: "", headers }), got = [];
    ws.on("message", (d) => got.push(JSON.parse(String(d)))); ws.on("open", () => resolve({ ws, got })); ws.on("unexpected-response", () => resolve(null)); ws.on("error", () => resolve(null));
  });
  const t1 = await tic();
  assert.equal(await open(t1, "https://evil.example"), null, "another origin");
  assert.equal(await open(t1), null, "the ticket was spent by the refused upgrade");
  assert.equal(await open(await tic(), APP, ID), null, "from another machine");
  const live = await open(await tic()); assert.ok(live, "the device's socket opens");
  await waitFor(() => live.got.some((m) => m.type === "csrf"));
  assert.equal(live.got[0].type, "hello"); const csrf = live.got.find((m) => m.type === "csrf").token; assert.ok(csrf && csrf.length > 20, "the socket has its own CSRF token");
  live.ws.send(JSON.stringify({ type: "v2_term_list", rid: 1 })); await waitFor(() => live.got.some((m) => m.rid === 1));
  live.ws.send(JSON.stringify({ type: "v2_term_stop", id: "t1", rid: 2 })); await waitFor(() => live.got.some((m) => m.rid === 2));
  assert.equal(live.got.find((m) => m.rid === 2).type, "v2_denied", "a changing message without the socket's token is refused");

  // a browser on the Desktop's machine cannot even unlock: the console never takes a machine only pairing lets in
  const un = await request(s.port, "POST", "/unlock", { ...DESK, "x-forwarded-proto": "https", "content-type": "application/x-www-form-urlencoded" }, "code=" + await freshCode(s));
  assert.equal(un.status, 403, "no unlock for a browser on the auto-added machine"); assert.equal(/byx_step=/.test([].concat(un.headers["set-cookie"] || []).join(";")), false);

  // Revoke: at once, the token, the socket and the machine's place in BYX_DEVICES
  const closed = new Promise((ok) => live.ws.on("close", (code) => ok(code)));
  const rv = await s.req("POST", "/api/v2/security/devices/revoke", J, JSON.stringify({ id: deviceId })); assert.equal(rv.status, 200, rv.body);
  assert.equal(await closed, 4401, "the open socket is closed");
  // the very next request is refused, and says why (its machine left BYX_DEVICES with it, but the token is one this Server made): Byx Desktop shows "This Server removed this device"
  const after = await desk("GET", "/api/servers", { ...auth, origin: APP }); assert.equal(after.status, 401, "the very next request is refused"); assert.equal(after.json.code, "device_removed");
  assert.equal(after.headers["access-control-allow-origin"], APP, "the app can read why");
  const gone = await desk("POST", R.challenge, J, JSON.stringify({ deviceId })); assert.equal(gone.json.code, "device_removed", "the shell's own challenge is told too"); assert.equal(gone.json.challenge, undefined);
  assert.equal((await desk("GET", "/api/servers", { authorization: "Bearer " + tk.json.token.replace(/.$/, (c) => (c === "A" ? "B" : "A")) })).status, 403, "a token this Server did not make: refused, nothing said");
  assert.equal((await desk("GET", "/api/servers")).status, 403, "the auto-added tailnet name is gone");
  const st2 = await desk("POST", R.pairStart, J, JSON.stringify({ name: "Laptop", os: "windows", publicKey: dev.publicKey })); assert.equal(st2.status, 200, "Link again works (a new approval)");
  const audit = (await s.req("GET", "/api/v2/security")).json.audit.map((e) => e.what);
  for (const re of [/Pairing asked by 'Laptop' \(Windows\)/, /Device paired \(Full control\): 'Laptop' \(Windows\); its tailnet machine d-100-3-3-3 is not in BYX_DEVICES, so it may use this device's own/, /Pairing approval refused/, /Device removed: 'Laptop'/, /Device (refused|sign-in refused)/]) assert.ok(audit.some((w) => re.test(w)), re + " in " + JSON.stringify(audit));
  assert.ok(!audit.some((w) => w.includes(st.json.code)), "the pairing code is never in the audit log");
});

test("an open BYX_DEVICES (any device) adds nothing; the 10-device cap answers 409", { timeout: 120000 }, async (t) => {
  const s = await startServer(t, { prefix: "byx-pair2-", setup(home) {
    // ten devices already paired (the file as devices.js writes it)
    const devs = []; for (let i = 0; i < 10; i++) devs.push({ id: "dev" + String(i).padStart(6, "0"), name: "D" + i, os: "linux", publicKey: newDevice().publicKey, login: "me@example.com", tailnetDevice: "m" + i, autoAdded: false, pairedAt: 1, confirmedAt: Date.now(), lastSeen: null });
    fs.mkdirSync(path.join(home, "data"), { recursive: true }); fs.writeFileSync(path.join(home, "data", "devices.json"), JSON.stringify({ v: 1, devices: devs }));
  } });
  const r = await request(s.port, "POST", R.pairStart, { ...DESK, ...J }, JSON.stringify({ name: "Eleventh", os: "macos", publicKey: newDevice().publicKey }));
  assert.equal(r.status, 409); assert.equal(r.json.code, "device_limit");
  assert.equal((await s.req("GET", "/api/v2/security")).json.devices.list.length, 10);
});

// ---- in process: the gate and the device API with a clock, for the 30-day re-confirm and the access token's lifetime
test("the 30-day re-confirm: the token endpoint refuses after 30 days until a fresh code is given through /api/devices/reconfirm", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-reconf-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const KEY = Buffer.from("reconfirm-secret-0123456"), clock = { now: Date.UTC(2026, 10, 27, 12, 0, 0) }, events = [];
  fs.writeFileSync(path.join(dir, "totp"), b32encode(KEY) + "\n");
  const whois = { "100.3.3.3": { login: "me@example.com", device: "laptop" } };
  const paired = createPairing({ file: path.join(dir, "devices.json"), now: () => clock.now, onEvent: (e) => events.push(e) });
  const gate = createGate({ logins: ["me@example.com"], devices: [], paired, whois: (ip) => whois[ip], totpFile: path.join(dir, "totp"), passkeysFile: path.join(dir, "pk.json"), now: () => clock.now });
  gate.audit.attach((e) => events.push(e));
  const api = createDeviceApi({ pairing: paired, gate, readBody, sendJson, replyError, routes: R });
  const call = async (method, url, headers = {}, body) => {
    const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(body)]), { method, url, socket: { remoteAddress: "127.0.0.1" }, headers: { host: "box.example.ts.net", ...DESK, ...headers } });
    const res = { statusCode: 200, headers: {}, body: "", setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end(b) { this.body += b || ""; this.done(); } };
    const done = new Promise((ok) => { res.done = ok; });
    const d = gate.checkHttp(req);
    if (d.type !== "allow") gate.reply(res, d); else if (d.route === "device") await api.handle(req, res, d.url); else { sendJson(res, 200, { ok: true, route: d.route, via: d.via }); }
    await done; let json = null; try { json = JSON.parse(res.body); } catch {} return { status: res.statusCode, json, headers: res.headers };
  };
  const dev = newDevice(), who = { login: "me@example.com", device: "laptop" };
  const s0 = paired.start({ name: "Laptop", os: "linux", publicKey: dev.publicKey }, who), deviceId = paired.approve(s0.requestId).device.id;
  const proof = async (purpose) => { const c = await call("POST", R.challenge, J, JSON.stringify({ deviceId })); return { deviceId, challenge: c.json.challenge, signature: dev.sign(purpose, deviceId, c.json.challenge) }; };
  const first = await call("POST", R.token, J, JSON.stringify(await proof("token"))); assert.equal(first.status, 200);
  const auth = { authorization: "Bearer " + first.json.token };
  assert.equal((await call("GET", "/api/terminals", auth)).json.via, "device");
  clock.now += 15 * 60 * 1000;
  const old = await call("GET", "/api/terminals", auth); assert.equal(old.status, 401); assert.equal(old.json.code, "token_expired", "15 minutes, then a new token");
  clock.now += RECONFIRM_MS;
  const late = await call("POST", R.token, J, JSON.stringify(await proof("token"))); assert.equal(late.status, 403); assert.equal(late.json.code, "reconfirm_required");
  const step = Math.floor(clock.now / 30000);
  assert.equal((await call("POST", R.reconfirm, J, JSON.stringify({ ...(await proof("reconfirm")), code: "000000" }))).json.code, "fresh_code_required");
  assert.equal((await call("POST", R.reconfirm, J, JSON.stringify({ ...(await proof("token")), code: hotp(KEY, step) }))).status, 401, "signed for the token, not for the re-confirm");
  const re = await call("POST", R.reconfirm, J, JSON.stringify({ ...(await proof("reconfirm")), code: hotp(KEY, step) })); assert.equal(re.status, 200, JSON.stringify(re.json));
  assert.equal((await call("POST", R.reconfirm, J, JSON.stringify({ ...(await proof("reconfirm")), code: hotp(KEY, step) }))).json.code, "fresh_code_required", "a code works once");
  assert.equal((await call("GET", "/api/terminals", { authorization: "Bearer " + re.json.token })).json.via, "device");
  assert.equal((await call("POST", R.token, J, JSON.stringify(await proof("token")))).status, 200, "and the token endpoint answers again");
  assert.ok(events.some((e) => e.type === "device" && e.action === "reconfirmed"));
  assert.ok(events.some((e) => e.type === "device" && e.why === "reconfirm_required"));
  // plain http when the Server has an https address, and a second factor that became unusable: refused like a browser would be
  const g2 = createGate({ logins: ["me@example.com"], devices: [], paired, whois: (ip) => whois[ip], totpFile: path.join(dir, "totp"), passkeysFile: path.join(dir, "pk.json"), httpsOrigin: "https://box.example.ts.net", now: () => clock.now });
  const reqOf = (headers) => ({ method: "GET", url: "/api/terminals", socket: { remoteAddress: "127.0.0.1" }, headers: { host: "box.example.ts.net", ...DESK, authorization: "Bearer " + re.json.token, ...headers } });
  assert.equal(g2.checkHttp(reqOf({})).code, "plain_http"); assert.equal(g2.checkHttp(reqOf({ "x-forwarded-proto": "https" })).via, "device");
  fs.writeFileSync(path.join(dir, "totp"), "not base32 at all!\n"); clock.now += 5000;
  assert.equal(gate.checkHttp(reqOf({})).code, "locked", "a broken second factor closes the Server to devices too");
  assert.equal(gate.checkHttp({ ...reqOf({}), url: "/api/hello" }).type, "allow", "the hello still answers");

  // the refusals are rate-limited in the audit log (v2/security.js): twenty bad tokens make one line
  const { createSecurity } = require("../v2/security");
  const secDir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-reconf-sec-")); t.after(() => fs.rmSync(secDir, { recursive: true, force: true }));
  const sec = createSecurity({ dataDir: secDir, stepUp: null, sendJson, needPost: () => true, readJson: () => ({}) });
  for (let i = 0; i < 20; i++) sec.observeEvent({ type: "device", action: "refused", why: "token_expired", who: "me@example.com" });
  assert.equal(sec.list().length, 1);
});

// ---- in process: the per-caller rate limits answer 429 with Retry-After (readable by the app), and the audit log gets one line a minute however hard it is hammered
test("rate limits over HTTP: the challenge and pair/start answer 429 with Retry-After; the audit log is not flooded", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-rate-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const KEY = Buffer.from("ratelimit-secret-0123456"), clock = { now: Date.UTC(2026, 10, 27, 12, 0, 0) }, events = [];
  fs.writeFileSync(path.join(dir, "totp"), b32encode(KEY) + "\n");
  const whois = { "100.3.3.3": { login: "me@example.com", device: "laptop" } };
  const paired = createPairing({ file: path.join(dir, "devices.json"), now: () => clock.now, onEvent: (e) => events.push(e) });
  const gate = createGate({ logins: ["me@example.com"], devices: [], paired, whois: (ip) => whois[ip], totpFile: path.join(dir, "totp"), passkeysFile: path.join(dir, "pk.json"), now: () => clock.now });
  const api = createDeviceApi({ pairing: paired, gate, readBody, sendJson, replyError, routes: R });
  const call = async (p, body) => {
    const req = Object.assign(Readable.from([Buffer.from(body)]), { method: "POST", url: p, socket: { remoteAddress: "127.0.0.1" }, headers: { host: "box.example.ts.net", ...DESK, ...J, origin: APP } });
    const res = { statusCode: 200, headers: {}, body: "", setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end(b) { this.body += b || ""; this.done(); } };
    const done = new Promise((ok) => { res.done = ok; });
    const d = gate.checkHttp(req); assert.equal(d.route, "device", JSON.stringify(d));
    if (d.cors) res.setHeader("Access-Control-Allow-Origin", d.cors);
    await api.handle(req, res, d.url);
    await done; return { status: res.statusCode, json: JSON.parse(res.body), headers: res.headers };
  };
  const ch = () => call(R.challenge, JSON.stringify({ deviceId: "somedevice1" }));
  for (let i = 0; i < 10; i++) { const a = await ch(); assert.equal(a.status, 200); assert.equal(a.headers["retry-after"], undefined); }
  const no = await ch();
  assert.equal(no.status, 429); assert.equal(no.json.code, "rate_limited"); assert.equal(no.headers["retry-after"], "60");
  assert.equal(no.headers["access-control-expose-headers"], "Retry-After", "the app may read it across origins");
  assert.equal(no.json.retryMs, undefined, "Retry-After is the header, not the body");
  clock.now += 20500; assert.equal((await ch()).headers["retry-after"], "40", "whole seconds, rounded up");
  const start = () => call(R.pairStart, JSON.stringify({ name: "Laptop", os: "linux", publicKey: newDevice().publicKey }));
  for (let i = 0; i < 5; i++) assert.equal((await start()).status, 200);
  const st = await start(); assert.equal(st.status, 429); assert.equal(st.headers["retry-after"], "600");
  assert.equal(paired.pending().length, 2, "two waiting from this machine at most");
  // thirty refusals in a minute: one audit line
  for (let i = 0; i < 30; i++) await ch();
  const { createSecurity } = require("../v2/security");
  const secDir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-rate-sec-")); t.after(() => fs.rmSync(secDir, { recursive: true, force: true }));
  const sec = createSecurity({ dataDir: secDir, stepUp: null, sendJson, needPost: () => true, readJson: () => ({}) });
  for (const e of events.filter((x) => x.action === "refused")) sec.observeEvent(e);
  assert.ok(events.filter((x) => x.action === "refused").length >= 32);
  assert.equal(sec.list().filter((x) => /too many challenges/.test(x.what)).length, 1, "one line per caller and reason a minute");
});

// ---- in process: what a locked Server, plain http or an unreadable device file says, and in which order (review of B23: none of them may ever answer device_removed)
test("gate: locked, plain http and an unreadable device file are said before any device_removed; a ticket socket is refused the same way; Private Network Access is for the app origin only", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-closed-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const KEY = Buffer.from("closed-secret-0123456789"), clock = { now: Date.UTC(2026, 10, 28, 12, 0, 0) }, totp = path.join(dir, "totp"), file = path.join(dir, "devices.json");
  fs.writeFileSync(totp, b32encode(KEY) + "\n");
  const whois = { "100.3.3.3": { login: "me@example.com", device: "laptop" }, "100.4.4.4": { login: "me@example.com", device: "gone" } };
  const GONE = { "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.4.4.4" }, HTTPS = { "x-forwarded-proto": "https" };
  const rig = () => {
    const paired = createPairing({ file, deviceList: ["laptop"], now: () => clock.now });
    const gate = createGate({ logins: ["me@example.com"], devices: ["laptop"], paired, whois: (ip) => whois[ip], totpFile: totp, passkeysFile: path.join(dir, "pk.json"), httpsOrigin: "https://box.example.ts.net", now: () => clock.now });
    const api = createDeviceApi({ pairing: paired, gate, readBody, sendJson, replyError, routes: R });
    const call = async (method, url, headers = {}, body) => {
      const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(body)]), { method, url, socket: { remoteAddress: "127.0.0.1" }, headers: { host: "box.example.ts.net", ...DESK, ...headers } });
      const res = { statusCode: 200, headers: {}, body: "", setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end(b) { this.body += b || ""; this.done(); } };
      const done = new Promise((ok) => { res.done = ok; });
      const d = gate.checkHttp(req);
      if (d.type !== "allow") gate.reply(res, d); else if (d.route === "device") await api.handle(req, res, d.url, d); else sendJson(res, 200, { ok: true, route: d.route, via: d.via });
      await done; let json = null; try { json = JSON.parse(res.body); } catch {} return { status: res.statusCode, json, headers: res.headers };
    };
    const upgrade = (ticket, headers = {}) => gate.checkUpgrade({ method: "GET", url: "/ws?ticket=" + ticket, socket: { remoteAddress: "127.0.0.1" }, headers: { host: "box.example.ts.net", origin: APP, ...DESK, ...headers } });
    return { paired, gate, call, upgrade };
  };
  let g = rig();
  // a device on the listed machine, and one paired from "gone" (auto-added) and then revoked: its machine is unlisted again, and it holds a token this Server made
  const dev = newDevice(), s0 = g.paired.start({ name: "Laptop", os: "linux", publicKey: dev.publicKey }, whois["100.3.3.3"]), deviceId = g.paired.approve(s0.requestId).device.id;
  const s1 = g.paired.start({ name: "Old", os: "linux", publicKey: newDevice().publicKey }, whois["100.4.4.4"]), oldId = g.paired.approve(s1.requestId).device.id;
  const oldTok = g.paired.issue(oldId).token; assert.equal(g.paired.revoke(oldId).ok, true);
  const ask = (h) => g.call("POST", R.challenge, { ...GONE, ...J, ...h }, JSON.stringify({ deviceId: oldId }));
  const bearer = (h) => g.call("GET", "/api/terminals", { ...GONE, authorization: "Bearer " + oldTok, ...h });

  // open and on https: the unlisted machine is told its device is gone (the shell then deletes its key and offers Link again)
  assert.equal((await ask(HTTPS)).json.code, "device_removed");
  assert.equal((await bearer(HTTPS)).json.code, "device_removed");
  // plain http on a Server with an https address: plain_http, never device_removed
  for (const r of [await ask({}), await bearer({})]) { assert.equal(r.status, 403); assert.equal(r.json.code, "plain_http"); }
  // a ticket socket: refused over plain http, let in over https
  assert.equal(g.upgrade(g.paired.issueTicket(deviceId, clock.now + 60000).ticket).type, "deny", "plain http: no device socket even with a good ticket");
  assert.equal(g.upgrade(g.paired.issueTicket(deviceId, clock.now + 60000).ticket, HTTPS).type, "allow");
  // Private Network Access: the app origin's preflight is told yes; another origin gets no CORS answer at all
  const pna = { "access-control-request-method": "POST", "access-control-request-private-network": "true" };
  const pre = await g.call("OPTIONS", R.challenge, { ...pna, origin: APP, ...HTTPS }); assert.equal(pre.status, 204); assert.equal(pre.headers["access-control-allow-private-network"], "true");
  const evil = await g.call("OPTIONS", R.challenge, { ...pna, origin: "https://evil.example", ...HTTPS });
  assert.notEqual(evil.status, 204); assert.equal(evil.headers["access-control-allow-private-network"], undefined); assert.equal(evil.headers["access-control-allow-origin"], undefined);
  const plain = await g.call("OPTIONS", R.challenge, { "access-control-request-method": "POST", origin: APP, ...HTTPS }); assert.equal(plain.headers["access-control-allow-private-network"], undefined, "not asked, not told");

  // a second factor that became unusable: the Server is locked, and says so before device_removed
  fs.writeFileSync(totp, "not base32 at all!\n"); clock.now += 5000;
  for (const r of [await ask(HTTPS), await bearer(HTTPS)]) { assert.equal(r.status, 401); assert.equal(r.json.code, "locked"); }
  assert.equal(g.upgrade(g.paired.issueTicket(deviceId, clock.now + 60000).ticket, HTTPS).type, "deny", "locked: no device socket even with a good ticket");
  fs.writeFileSync(totp, b32encode(KEY) + "\n"); clock.now += 5000;
  assert.equal((await ask(HTTPS)).json.code, "device_removed", "unlocked again");

  // an unreadable devices.json (read at start): every device is told broken (503), the known one on its listed machine and the unlisted one alike
  fs.writeFileSync(file, "{not json"); g = rig(); assert.equal(g.paired.broken(), true);
  const known = await g.call("POST", R.challenge, { ...J, ...HTTPS }, JSON.stringify({ deviceId }));
  assert.equal(known.status, 503); assert.equal(known.json.code, "broken");
  const tok = await g.call("POST", R.token, { ...J, ...HTTPS }, JSON.stringify({ deviceId, challenge: "c".repeat(43), signature: dev.sign("token", deviceId, "c".repeat(43)) }));
  assert.equal(tok.status, 503); assert.equal(tok.json.code, "broken");
  for (const id of [deviceId, oldId]) { const r = await g.call("POST", R.challenge, { ...GONE, ...J, ...HTTPS }, JSON.stringify({ deviceId: id })); assert.equal(r.json.code, "broken", id); }
  assert.notEqual((await bearer(HTTPS)).json?.code, "device_removed", "a token from before the restart is not ours any more: never device_removed");
});
