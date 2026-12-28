// End-to-end: boots the real server.js on a free port with a temp HOME and drives the second factor over HTTP + WebSocket.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { hotp, b32encode } = require("../server/stepup");
const { startServer, removeHome, request, wsConnect, ID } = require("./helpers/server");

const SECRET = Buffer.from("e2e-secret-0123456789");
const req = (port, method, p, headers = {}, body) => request(port, method, p, { ...ID, ...headers }, body);
const form = (code) => ({ headers: { "content-type": "application/x-www-form-urlencoded" }, body: "code=" + code });
const wsOpen = (port, cookie) => new Promise((resolve) => {
  const ws = wsConnect(port, "/ws", { cookie: cookie || "" });
  ws.on("open", () => { ws.close(); resolve(true); }); ws.on("error", () => resolve(false)); ws.on("unexpected-response", () => resolve(false));
});

test("second factor end to end", async (t) => {
  const { port, home } = await startServer(t, { prefix: "byx-e2e-", factor: false }), totp = path.join(home, "totp");
  const code = (d = 0) => hotp(SECRET, Math.floor(Date.now() / 30000) + d);

  // no second factor yet (SG-2): the console is CLOSED, not open
  assert.equal((await req(port, "GET", "/", { accept: "text/html" })).status, 303);
  const off = JSON.parse((await req(port, "GET", "/api/stepup")).body); assert.deepEqual([off.enabled, off.unlocked, off.setup], [false, false, true]);
  assert.equal((await req(port, "GET", "/api/servers")).status, 401);
  assert.equal(await wsOpen(port), false, "no ws while there is no second factor");
  assert.match((await req(port, "GET", "/unlock")).body, /no second factor yet/);
  // the identity gate still comes first
  assert.equal((await req(port, "GET", "/unlock", { "tailscale-user-login": "evil@example.com" })).status, 403);

  // a pending secret (what totp-setup.js makes) cannot be switched on from the tailnet: the right code typed at /unlock is refused, nothing changes (only the loopback /setup page enrols: see security-release-gate.test.js SG-2)
  fs.writeFileSync(totp + ".pending", b32encode(SECRET));
  await new Promise((r) => setTimeout(r, 2200));
  const early = await req(port, "POST", "/unlock", form(code()).headers, form(code()).body); assert.equal(early.status, 409); assert.equal(fs.existsSync(totp), false); assert.equal(JSON.parse((await req(port, "GET", "/api/stepup")).body).enabled, false);
  // the operator's own action on the host: the secret file is put in place
  fs.renameSync(totp + ".pending", totp); await new Promise((r) => setTimeout(r, 2200));
  assert.equal(JSON.parse((await req(port, "GET", "/api/stepup")).body).enabled, true);
  const page = await req(port, "GET", "/unlock"); assert.equal(page.status, 200); assert.match(page.body, /name="code"/);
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
  const usedCode = code();                                         // remembered so the replay check below uses the very same code, whatever the clock does
  const ok = await req(port, "POST", "/unlock", form(usedCode).headers, form(usedCode).body);
  assert.equal(ok.status, 303); assert.equal(ok.headers.location, "/");
  const cookie = String(ok.headers["set-cookie"]).split(";")[0]; assert.match(String(ok.headers["set-cookie"]), /HttpOnly; SameSite=Strict/);
  await new Promise((r) => setTimeout(r, 2200));

  // enforced now
  const nav = await req(port, "GET", "/", { accept: "text/html" }); assert.equal(nav.status, 303); assert.equal(nav.headers.location, "/unlock");
  for (const [m, u] of [["GET", "/api/servers"], ["GET", "/api/library"], ["GET", "/api/projects"], ["GET", "/v2/index.html"], ["POST", "/api/servers/check"]]) {
    const r = await req(port, m, u); assert.equal(r.status, 401, m + " " + u); assert.match(r.body, /locked/);
  }
  assert.equal((await req(port, "GET", "/manifest.json")).status, 200, "manifest open so the phone icon still works");
  assert.equal(await wsOpen(port), false, "ws refused without the cookie");
  // with the cookie
  assert.equal((await req(port, "POST", "/api/servers/check", { "content-type": "application/json", "x-byx": "1", "sec-fetch-site": "same-site", cookie }, "{}")).status, 403, "JSON endpoints also refuse a non-same-origin browser request");
  assert.equal((await req(port, "POST", "/api/servers/check", { "content-type": "application/json", "x-byx": "1", cookie }, "{}")).status, 403, "and one without the per-session CSRF token (SG-3)");
  assert.equal((await req(port, "GET", "/", { accept: "text/html", cookie })).status, 200);
  assert.equal((await req(port, "GET", "/api/servers", { cookie })).status, 200);
  assert.equal(await wsOpen(port, cookie), true, "ws works with the cookie");
  // cookie is bound to the device and the login
  assert.equal((await req(port, "GET", "/api/servers", { cookie, "x-forwarded-for": "100.5.5.5" })).status, 401);
  assert.equal((await req(port, "GET", "/api/servers", { cookie, "tailscale-user-login": "evil@example.com" })).status, 403);
  assert.equal((await req(port, "GET", "/api/servers", { cookie, "x-forwarded-for": "100.9.9.9" })).status, 403, "100.9.9.9 is somebody else's address: whois disagrees with the header");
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
  assert.equal((await req(port, "POST", "/2fa", { ...FORM, "sec-fetch-site": "cross-site" }, "action=reset&code=" + code(1))).status, 403, "cross-site reset refused");
  assert.equal(fs.existsSync(totp + ".pending"), false);
  assert.equal((await req(port, "POST", "/2fa", FORM, "action=reset")).status, 403, "a new QR needs a fresh code (SG-5)");
  assert.equal(fs.existsSync(totp + ".pending"), false);
  const rs = await req(port, "POST", "/2fa", FORM, "action=reset&code=" + code(1)); assert.equal(rs.status, 200); assert.match(rs.body, /<svg/); assert.match(rs.body, /keeps working/);
  assert.equal(fs.existsSync(totp + ".pending"), true);
  const seed2 = fs.readFileSync(totp + ".pending", "utf8").trim(); assert.ok(rs.body.includes(seed2.slice(0, 4) + " " + seed2.slice(4, 8)), "page shows the new key");
  assert.equal((await req(port, "GET", "/api/servers", { cookie })).status, 200, "still unlocked, old secret still in force");
  assert.equal((await req(port, "POST", "/2fa", FORM, "action=bogus")).status, 400);
  // replace for real: new secret's first code (typed on /unlock) takes over; the old cookie dies
  const NEWKEY = require("../server/stepup").b32decode(fs.readFileSync(totp + ".pending", "utf8").trim());
  await new Promise((r) => setTimeout(r, 2200));
  const newCode = hotp(NEWKEY, Math.floor(Date.now() / 30000));
  const swap = await req(port, "POST", "/unlock", { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": "100.6.6.6" }, "code=" + newCode); assert.equal(swap.status, 303);
  await new Promise((r) => setTimeout(r, 2200));
  assert.equal((await req(port, "GET", "/api/servers", { cookie })).status, 401, "old cookie rejected after the authenticator was replaced");
  assert.equal((await req(port, "GET", "/api/servers", { cookie: String(swap.headers["set-cookie"]).split(";")[0], "x-forwarded-for": "100.6.6.6" })).status, 200);

  // recovery: removing the secret file (what totp-setup.js disable does) does NOT open the console: it closes it until a new factor is set up on the host (SG-2)
  fs.unlinkSync(totp); await new Promise((r) => setTimeout(r, 2200));
  assert.equal((await req(port, "GET", "/", { accept: "text/html" })).status, 303);
  assert.equal((await req(port, "GET", "/2fa", { accept: "text/html" })).status, 303, "the Security page is closed too");
  assert.equal((await req(port, "POST", "/2fa", { "content-type": "application/x-www-form-urlencoded" }, "action=create")).status, 401, "nobody can create a secret from the tailnet");
  assert.equal(fs.existsSync(totp + ".pending"), false);
});

// Browsers keep cookies per host name, not per port: two installs on one host share one cookie jar.
async function twoInstalls(t, { sharedFactor }) {
  const dirs = [0, 1].map(() => fs.mkdtempSync(path.join(os.tmpdir(), "byx-two-")));
  t.after(() => { for (const d of dirs) removeHome(d); });
  const secrets = [SECRET, sharedFactor ? SECRET : Buffer.from("e2e-other-secret-012345")];
  const boot = async (i) => {
    const dir = dirs[sharedFactor ? 0 : i];
    fs.writeFileSync(path.join(dir, "totp"), b32encode(secrets[i]) + "\n");
    return startServer(t, { prefix: "byx-twoi-", session: false, env: { BYX_TOTP: path.join(dir, "totp"), BYX_PASSKEYS: path.join(dir, "passkeys.json") } });
  };
  const A = await boot(0), B = await boot(1);      // both up before either unlock: the last used code is read from its file at start
  const jar = new Map(), cookie = () => [...jar].map(([k, v]) => k + "=" + v).join("; ");
  const step = Math.floor(Date.now() / 30000);
  for (const [i, s] of [A, B].entries()) {
    const f = form(hotp(secrets[i], step));      // B read the shared last-used file before A unlocked, so it takes the same code
    const r = await req(s.port, "POST", "/unlock", f.headers, f.body); assert.equal(r.status, 303, r.body.slice(0, 200));
    const [name, value] = String(r.headers["set-cookie"]).split(";")[0].split("="); jar.set(name, value);
  }
  return { A, B, jar, cookie, secrets, step };
}

for (const sharedFactor of [true, false]) {
  test("two installs on one host name keep their own unlock (" + (sharedFactor ? "same" : "different") + " authenticator files)", async (t) => {
    const { A, B, jar, cookie } = await twoInstalls(t, { sharedFactor });
    for (const s of [A, B]) {
      assert.equal((await req(s.port, "GET", "/api/servers", { cookie: cookie() })).status, 200, (s === A ? "A" : "B") + " is still unlocked");
      const csrf = JSON.parse((await req(s.port, "GET", "/api/stepup", { cookie: cookie() })).body).csrf;
      const w = await req(s.port, "POST", "/api/servers/check", { "content-type": "application/json", "x-byx": "1", "x-csrf-token": csrf, cookie: cookie() }, "{}");
      assert.notEqual(w.status, 401); assert.notEqual(w.status, 403, "a write with its own CSRF token: " + w.body.slice(0, 200));
      assert.equal(await wsOpen(s.port, cookie()), true, "/ws");
    }
    assert.equal(jar.size, 2, "two different cookie names: " + [...jar.keys()].join(", "));
    const [[nameA, valueA], [nameB]] = [...jar];
    assert.match(nameA, /^byx_step_[0-9a-f]{12}$/); assert.match(nameB, /^byx_step_[0-9a-f]{12}$/);
    assert.equal((await req(B.port, "GET", "/api/servers", { cookie: nameB + "=" + valueA })).status, 401, "A's value under B's name");
    assert.equal((await req(B.port, "GET", "/api/servers", { cookie: "byx_step=" + valueA })).status, 401, "the old name is not accepted");
  });
}

test("two installs on one host name: Lock now and Cut off access in one leave the other unlocked, also after a restart on another port", async (t) => {
  const { A, B, jar, cookie, secrets, step } = await twoInstalls(t, { sharedFactor: false }), [nameA, nameB] = [...jar.keys()], before = cookie();
  const open = async (s, c = cookie()) => (await req(s.port, "GET", "/api/servers", { cookie: c })).status;
  const write = async (s, p, body = {}, extra = {}) => {
    const csrf = JSON.parse((await req(s.port, "GET", "/api/stepup", { cookie: cookie() })).body).csrf;
    return req(s.port, "POST", p, { "content-type": "application/json", "x-byx": "1", "x-csrf-token": csrf, cookie: cookie(), ...extra }, JSON.stringify(body));
  };
  const setCookies = (r) => [].concat(r.headers["set-cookie"] || []);
  // the same data folder again on a new port: the cookie from before still opens it
  const restart = async (s) => {
    const gone = new Promise((r) => s.proc.once("exit", r)); s.proc.kill(); await gone;
    return startServer(t, { prefix: "byx-twoi-", session: false, env: { BYX_DATA: s.data, BYX_TOTP: s.env.BYX_TOTP, BYX_PASSKEYS: s.env.BYX_PASSKEYS } });
  };

  const A2 = await restart(A); assert.notEqual(A2.port, A.port); assert.equal(await open(A2), 200, "the name survives a restart and a new port");

  // Lock now: A's name only, with and without https in front
  const lock = await write(A2, "/api/v2/security/lock"); assert.equal(lock.status, 200, lock.body);
  assert.deepEqual(setCookies(lock), [nameA + "=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0"]);
  assert.deepEqual(setCookies(await write(A2, "/api/v2/security/lock", {}, { "x-forwarded-proto": "https" })), [nameA + "=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0; Secure"]);
  const valueA = jar.get(nameA); jar.delete(nameA);      // what the browser does with that header
  assert.equal(await open(A2), 401, "A is locked"); assert.equal(await open(B), 200, "B is not");

  // Cut off access: A's name only, and every cookie A gave out is dead, also after another restart
  jar.set(nameA, valueA);
  const cut = await write(A2, "/api/v2/security/panic", { confirm: "cut off access", code: hotp(secrets[0], step + 1) }); assert.equal(cut.status, 200, cut.body);
  assert.deepEqual(setCookies(cut).map((c) => c.split(";")[0]), [nameA + "="]);
  assert.equal(await open(A2, before), 401); assert.equal(await open(B, before), 200, "B is still unlocked");
  assert.equal(await open(await restart(A2), before), 401, "still refused after a restart");
  assert.ok(jar.has(nameB));
});

test("the old byx_step cookie: refused, never cleared, and one unlock is enough", async (t) => {
  const s = await startServer(t, { prefix: "byx-oldc-", session: false }), old = "byx_step=" + (Date.now() + 3600e3) + "." + "A".repeat(43);
  const page = await req(s.port, "GET", "/", { accept: "text/html", cookie: old });
  assert.equal(page.status, 303); assert.equal(page.headers.location, "/unlock"); assert.equal(page.headers["set-cookie"], undefined);
  const ask = await req(s.port, "GET", "/unlock", { accept: "text/html", cookie: old }); assert.equal(ask.status, 200, "no redirect loop"); assert.equal(ask.headers["set-cookie"], undefined);
  const f = form(s.code()), un = await req(s.port, "POST", "/unlock", { ...f.headers, "x-forwarded-proto": "https", cookie: old }, f.body); assert.equal(un.status, 303, un.body.slice(0, 200));
  const set = [].concat(un.headers["set-cookie"]); assert.equal(set.length, 1, "only the new cookie is touched");
  assert.match(set[0], /^byx_step_[0-9a-f]{12}=\d+\.[\w-]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=86400; Secure$/);
  const next = await req(s.port, "GET", "/", { accept: "text/html", cookie: old + "; " + set[0].split(";")[0] }); assert.equal(next.status, 200); assert.equal(next.headers["set-cookie"], undefined);
});
