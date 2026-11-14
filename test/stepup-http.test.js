// End-to-end: boots the real server.js on a free port with a temp HOME and drives the second factor over HTTP + WebSocket.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path"), http = require("http"), net = require("net");
const { spawn } = require("child_process");
const { WebSocket } = require("ws");
const { hotp, b32encode } = require("../stepup");

const SECRET = Buffer.from("e2e-secret-0123456789");
const ID = { "tailscale-user-login": "me@x.com", "x-forwarded-for": "100.1.1.1" };
const free = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const req = (port, method, p, headers = {}, body) => new Promise((resolve, reject) => {
  const r = http.request({ host: "127.0.0.1", port, method, path: p, headers: { host: "127.0.0.1:" + port, ...ID, ...headers } }, (res) => { let d = ""; res.on("data", (c) => (d += c)); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: d })); });
  r.on("error", reject); if (body) r.write(body); r.end();
});
const form = (code) => ({ headers: { "content-type": "application/x-www-form-urlencoded" }, body: "code=" + code });
const wsOpen = (port, cookie) => new Promise((resolve) => {
  const ws = new WebSocket("ws://127.0.0.1:" + port + "/ws", { headers: { ...ID, origin: "http://127.0.0.1:" + port, host: "127.0.0.1:" + port, cookie: cookie || "" } });
  ws.on("open", () => { ws.close(); resolve(true); }); ws.on("error", () => resolve(false)); ws.on("unexpected-response", () => resolve(false));
});

test("second factor end to end", async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "piweb-e2e-")); fs.writeFileSync(path.join(home, ".pi-web-token"), "tok-" + "x".repeat(30));
  fs.mkdirSync(path.join(home, ".pi/agent"), { recursive: true });
  const port = await free(), totp = path.join(home, "totp");
  const p = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env: { ...process.env, USERPROFILE: home, APPDATA: home, HOME: home, PORT: String(port), PI_WEB_ALLOWED: "me@x.com", PI_WEB_TOTP: totp, PI_PROJECTS: path.join(home, "none"), PI_LIBRARY: path.join(home, "lib"), PI_SSH_DIR: path.join(home, "ssh") }, stdio: "ignore" });
  t.after(() => p.kill());
  for (let i = 0; i < 50; i++) { try { await req(port, "GET", "/ver"); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  const code = (d = 0) => hotp(SECRET, Math.floor(Date.now() / 30000) + d);

  // step-up off: nothing changes
  assert.equal((await req(port, "GET", "/", { accept: "text/html" })).status, 200);
  assert.equal(JSON.parse((await req(port, "GET", "/api/stepup")).body).enabled, false);
  assert.equal(await wsOpen(port), true, "ws works while step-up is off");
  // the identity gate still comes first
  assert.equal((await req(port, "GET", "/unlock", { "tailscale-user-login": "evil@x.com" })).status, 403);

  // enrol: pending secret changes nothing until the first code
  fs.writeFileSync(totp + ".pending", b32encode(SECRET));
  await new Promise((r) => setTimeout(r, 2200));
  assert.equal((await req(port, "GET", "/", { accept: "text/html" })).status, 200, "pending is not enforced");
  const page = await req(port, "GET", "/unlock"); assert.equal(page.status, 200); assert.match(page.body, /Turn on and unlock/);
  const bad = await req(port, "POST", "/unlock", form("000000").headers, form("000000").body); assert.equal(bad.status, 401);
  // Regression: a real browser's same-origin FORM post under `Referrer-Policy: no-referrer` sends `Origin: null` (verified in Chrome). It must be
  // accepted when Sec-Fetch-Site says same-origin (a wrong code then gives 401, not the 403 "Blocked"), and refused in every other case.
  const FORMH = { "content-type": "application/x-www-form-urlencoded" };
  const post = (extra, p = "/unlock", body = "code=000000") => req(port, "POST", p, { ...FORMH, ...extra }, body);
  assert.equal((await post({ origin: "null", "sec-fetch-site": "same-origin" })).status, 401, "Origin null + same-origin is a genuine browser form post");
  assert.equal((await post({ origin: "http://127.0.0.1:" + port, "sec-fetch-site": "same-origin" })).status, 401, "normal Origin");
  assert.equal((await post({ origin: "null" })).status, 403, "Origin null with nothing vouching for it");
  assert.equal((await post({ origin: "null", "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await post({ origin: "null", "sec-fetch-site": "same-site" })).status, 403, "a sibling site (another *.ts.net machine) is not us");
  assert.equal((await post({ origin: "http://evil.example", "sec-fetch-site": "same-origin" })).status, 403, "wrong Origin host");
  assert.equal((await post({ "sec-fetch-site": "same-site" })).status, 403);
  const hdr = await req(port, "GET", "/unlock"); assert.equal(hdr.headers["referrer-policy"], "same-origin", "form pages keep a real Origin");
  assert.equal((await req(port, "POST", "/api/servers/check", { "content-type": "application/json", "x-pi-web": "1", "sec-fetch-site": "same-site" }, "{}")).status, 403, "JSON endpoints also refuse a non-same-origin browser request");
  const usedCode = code();                                         // remembered so the replay check below uses the very same code, whatever the clock does
  const ok = await req(port, "POST", "/unlock", form(usedCode).headers, form(usedCode).body);
  assert.equal(ok.status, 303); assert.equal(ok.headers.location, "/");
  const cookie = String(ok.headers["set-cookie"]).split(";")[0]; assert.match(String(ok.headers["set-cookie"]), /HttpOnly; SameSite=Strict/);
  await new Promise((r) => setTimeout(r, 2200));

  // enforced now
  const nav = await req(port, "GET", "/", { accept: "text/html" }); assert.equal(nav.status, 303); assert.equal(nav.headers.location, "/unlock");
  for (const [m, u] of [["GET", "/api/servers"], ["GET", "/api/library"], ["GET", "/api/projects"], ["GET", "/app.js"], ["POST", "/api/servers/run"]]) {
    const r = await req(port, m, u); assert.equal(r.status, 401, m + " " + u); assert.match(r.body, /locked/);
  }
  assert.equal((await req(port, "GET", "/manifest.json")).status, 200, "manifest open so the phone icon still works");
  assert.equal(await wsOpen(port), false, "ws refused without the cookie");
  // with the cookie
  assert.equal((await req(port, "GET", "/", { accept: "text/html", cookie })).status, 200);
  assert.equal((await req(port, "GET", "/api/servers", { cookie })).status, 200);
  assert.equal(await wsOpen(port, cookie), true, "ws works with the cookie");
  // cookie is bound to the device and the login
  assert.equal((await req(port, "GET", "/api/servers", { cookie, "x-forwarded-for": "100.9.9.9" })).status, 401);
  assert.equal((await req(port, "GET", "/api/servers", { cookie, "tailscale-user-login": "evil@x.com" })).status, 403);
  // replay of the used code, and cross-site form post
  const replay = await req(port, "POST", "/unlock", form(usedCode).headers, form(usedCode).body); assert.ok([401, 429].includes(replay.status), "replay got " + replay.status + " " + replay.body.slice(0, 200));
  const xs = await req(port, "POST", "/unlock", { ...form(code(1)).headers, "sec-fetch-site": "cross-site" }, form(code(1)).body); assert.equal(xs.status, 403);
  // brute force: 5 wrong codes then even the right one is refused
  for (let i = 0; i < 5; i++) await req(port, "POST", "/unlock", { ...form("111111").headers, "x-forwarded-for": "100.4.4.4" }, form("111111").body);
  const locked = await req(port, "POST", "/unlock", { ...form(code(1)).headers, "x-forwarded-for": "100.4.4.4" }, form(code(1)).body); assert.equal(locked.status, 429);
  // ---- Security page while ON: needs the cookie, shows no secret until "reset", reset makes a new QR, cancel removes it, nothing is enforced early
  assert.equal((await req(port, "GET", "/2fa", { accept: "text/html" })).status, 303, "security page is locked behind the code");
  const sec = await req(port, "GET", "/2fa", { cookie }); assert.equal(sec.status, 200); assert.match(sec.body, /ON/); assert.doesNotMatch(sec.body, /<svg/);
  const FORM = { "content-type": "application/x-www-form-urlencoded", cookie };
  assert.equal((await req(port, "POST", "/2fa", { ...FORM, "sec-fetch-site": "cross-site" }, "action=reset")).status, 403, "cross-site reset refused");
  assert.equal(fs.existsSync(totp + ".pending"), false);
  const rs = await req(port, "POST", "/2fa", FORM, "action=reset"); assert.equal(rs.status, 200); assert.match(rs.body, /<svg/); assert.match(rs.body, /keeps working/);
  assert.equal(fs.existsSync(totp + ".pending"), true);
  const seed2 = fs.readFileSync(totp + ".pending", "utf8").trim(); assert.ok(rs.body.includes(seed2.slice(0, 4) + " " + seed2.slice(4, 8)), "page shows the new key");
  assert.equal((await req(port, "GET", "/api/servers", { cookie })).status, 200, "still unlocked, old secret still in force");
  const cancel = await req(port, "POST", "/2fa", FORM, "action=cancel"); assert.equal(cancel.status, 200); assert.equal(fs.existsSync(totp + ".pending"), false);
  assert.equal((await req(port, "POST", "/2fa", FORM, "action=bogus")).status, 400);
  // replace for real: new secret's first code (typed on /unlock) takes over; the old cookie dies
  await req(port, "POST", "/2fa", FORM, "action=reset"); const NEWKEY = require("../stepup").b32decode(fs.readFileSync(totp + ".pending", "utf8").trim());
  await new Promise((r) => setTimeout(r, 2200));
  const newCode = hotp(NEWKEY, Math.floor(Date.now() / 30000));
  const swap = await req(port, "POST", "/unlock", { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": "100.6.6.6" }, "code=" + newCode); assert.equal(swap.status, 303);
  await new Promise((r) => setTimeout(r, 2200));
  assert.equal((await req(port, "GET", "/api/servers", { cookie })).status, 401, "old cookie rejected after the authenticator was replaced");
  assert.equal((await req(port, "GET", "/api/servers", { cookie: String(swap.headers["set-cookie"]).split(";")[0], "x-forwarded-for": "100.6.6.6" })).status, 200);

  // recovery: removing the secret file turns it off again (what totp-setup.js disable does)
  fs.unlinkSync(totp); await new Promise((r) => setTimeout(r, 2200));
  assert.equal((await req(port, "GET", "/", { accept: "text/html" })).status, 200);
  // ---- Security page while OFF: create makes a pending secret with a QR; it still does not enforce anything
  const off = await req(port, "GET", "/2fa"); assert.match(off.body, /OFF/);
  const mk2 = await req(port, "POST", "/2fa", { "content-type": "application/x-www-form-urlencoded" }, "action=create"); assert.equal(mk2.status, 200); assert.match(mk2.body, /<svg/); assert.match(mk2.body, /Set up two-step sign-in/);
  await new Promise((r) => setTimeout(r, 2200));
  assert.equal((await req(port, "GET", "/", { accept: "text/html" })).status, 200, "pending is still not enforced");
});
