// End-to-end: boots the real server.js and drives passkey set-up and sign-in over HTTP with a software passkey.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path");
const { SoftAuth } = require("./softauth");
const { hotp } = require("../server/stepup");
const { startServer, request, ID, SECRET } = require("./helpers/server");

const raw = (port, method, p, headers = {}, body) => request(port, method, p, { ...ID, ...headers }, body);
const J = { "content-type": "application/json", "x-byx": "1" };
const api = async (port, p, body, headers = {}) => { const r = await raw(port, "POST", p, { ...J, ...headers }, JSON.stringify(body || {})); let j = {}; try { j = JSON.parse(r.body); } catch {} return { ...r, json: j }; };

test("passkeys end to end", async (t) => {
  const s = await startServer(t, { prefix: "byx-pk-", session: false, env: (h) => ({ BYX_PASSKEYS: path.join(h, "pk.json"), BYX_HOSTS: "127.0.0.1" }) });
  const { port, home, login } = s, lastStep = () => s.lastStep;      // the time step of the code that unlocked the browser
  const pkFile = path.join(home, "pk.json"), ORIGIN = "https://127.0.0.1:" + port;
  const key = new SoftAuth("es256");
  const cookieOf = (r) => String(r.headers["set-cookie"]).split(";")[0];
  const csrfOf = async (cookie) => (await raw(port, "GET", "/api/stepup", { cookie })).json.csrf;      // the per-session CSRF token that goes with an unlock cookie
  const as = async (cookie) => ({ cookie, "x-csrf-token": await csrfOf(cookie) });
  const sesRaw = await login(), ses = { cookie: sesRaw.cookie, "x-csrf-token": sesRaw.csrf };      // the authenticator (SG-2: a passkey is only ever an addition to it) unlocks this browser

  // off: nothing to sign in with yet; the guards on these endpoints hold
  assert.equal(JSON.parse((await raw(port, "GET", "/api/stepup")).body).methods.passkey, false);
  assert.equal((await api(port, "/api/passkey/auth-options")).status, 400);
  assert.equal((await api(port, "/api/passkey/reg-options")).status, 401, "adding a passkey needs you unlocked: no first-come enrolment");
  assert.equal((await raw(port, "POST", "/api/passkey/reg-options", { "content-type": "application/json", ...ses }, "{}")).status, 403, "needs the X-Byx header");
  assert.equal((await raw(port, "POST", "/api/passkey/reg-options", { ...J, cookie: ses.cookie }, "{}")).status, 403, "needs the CSRF token");
  assert.equal((await raw(port, "POST", "/api/passkey/reg-options", { ...J, ...ses, origin: "http://evil.example" }, "{}")).status, 403, "cross-origin refused");
  const wrongHost = await raw(port, "POST", "/api/passkey/reg-options", { ...J, ...ses, host: "evil.example" }, "{}"); assert.equal(wrongHost.status, 400); assert.match(wrongHost.body, /https address/);

  // register the first passkey (the authenticator stays on) and get a cookie so the registering device is not locked out. An unlocked browser is not enough: it takes a fresh code.
  const noCode = await api(port, "/api/passkey/reg-options", {}, ses); assert.equal(noCode.status, 403); assert.equal(noCode.json.challenge, undefined);
  const spent = await api(port, "/api/passkey/reg-options", { code: hotp(SECRET, lastStep()) }, ses); assert.equal(spent.status, 403, "the code that unlocked this browser does not count"); assert.match(spent.json.error, /already used/);
  const ro = await api(port, "/api/passkey/reg-options", { code: hotp(SECRET, lastStep() + 1) }, ses); assert.equal(ro.status, 200, JSON.stringify(ro.json)); assert.equal(ro.json.rp.id, "127.0.0.1"); assert.equal(ro.json.authenticatorSelection.userVerification, "required");
  const reg = await api(port, "/api/passkey/register", { ...key.create(ro.json, ORIGIN), name: "Dashlane" }, ses); assert.equal(reg.status, 200, JSON.stringify(reg.json)); assert.equal(reg.json.name, "Dashlane");
  const c1 = cookieOf(reg); assert.match(String(reg.headers["set-cookie"]), /HttpOnly; SameSite=Strict/);
  assert.equal(fs.existsSync(pkFile), true);

  // now enforced (and the cookie from before the passkey is dead: the key changed)
  assert.equal((await raw(port, "GET", "/api/servers", { cookie: ses.cookie })).status, 401, "adding a passkey ends the older unlocks");
  assert.equal((await raw(port, "GET", "/", { accept: "text/html" })).status, 303);
  assert.equal((await raw(port, "GET", "/api/servers")).status, 401);
  assert.equal((await raw(port, "GET", "/api/servers", { cookie: c1 })).status, 200);
  assert.equal((await raw(port, "GET", "/api/servers", { cookie: c1, "x-forwarded-for": "100.5.5.5" })).status, 401, "cookie bound to the device");
  assert.equal((await api(port, "/api/passkey/reg-options")).status, 401, "adding passkeys needs you unlocked");
  assert.equal((await api(port, "/api/passkey/remove", { id: key.id })).status, 401, "removing needs you unlocked");
  const unlockPage = await raw(port, "GET", "/unlock"); assert.match(unlockPage.body, /data-passkey="login"/); assert.match(unlockPage.body, /\/passkey\.js/); assert.match(unlockPage.body, /name="code"/, "the code box stays: the authenticator is still a way in");
  const js = await raw(port, "GET", "/passkey.js"); assert.equal(js.status, 200, "script reachable before unlock"); assert.match(js.body, /navigator\.credentials/);

  // sign in from another device with the passkey
  const other = { "x-forwarded-for": "100.2.2.2" };
  const ao = await api(port, "/api/passkey/auth-options", {}, other); assert.equal(ao.status, 200); assert.equal(ao.json.allowCredentials[0].id, key.id); assert.equal(ao.json.userVerification, "required");
  const good = await api(port, "/api/passkey/auth", key.get(ao.json, ORIGIN), other); assert.equal(good.status, 200, JSON.stringify(good.json));
  const c2 = cookieOf(good); assert.equal((await raw(port, "GET", "/api/servers", { cookie: c2, ...other })).status, 200);
  assert.equal((await raw(port, "GET", "/api/servers", { cookie: c2 })).status, 401, "that cookie is for the other device only");
  // a captured sign-in cannot be replayed
  const ao2 = await api(port, "/api/passkey/auth-options", {}, other); const resp = key.get(ao2.json, ORIGIN);
  assert.equal((await api(port, "/api/passkey/auth", resp, other)).status, 200);
  assert.equal((await api(port, "/api/passkey/auth", resp, other)).status, 401, "same response twice is refused");
  // sign-in asked for by one device cannot be finished by another
  const ao3 = await api(port, "/api/passkey/auth-options", {}, other);
  assert.equal((await api(port, "/api/passkey/auth", key.get(ao3.json, ORIGIN), { "x-forwarded-for": "100.3.3.3" })).status, 401);

  // brute force: 5 bad signatures lock this device, even the genuine passkey is then refused
  const atk = { "x-forwarded-for": "100.4.4.4" };
  for (let i = 0; i < 5; i++) { const o = await api(port, "/api/passkey/auth-options", {}, atk); const r = await api(port, "/api/passkey/auth", key.get(o.json, ORIGIN, { badSig: true }), atk); assert.equal(r.status, 401); }
  assert.equal((await api(port, "/api/passkey/auth-options", {}, atk)).status, 429);
  assert.equal((await raw(port, "GET", "/api/servers", { ...atk })).status, 401);

  // Security page lists it; adding a second one replaces the cookie (old one dies, new one works)
  const sec = await raw(port, "GET", "/2fa", { cookie: c1 }); assert.equal(sec.status, 200); assert.match(sec.body, /Dashlane/); assert.match(sec.body, /data-passkey="remove"/); assert.match(sec.body, /data-passkey="register"/);
  // (the code is spent, so this time the passkey already there confirms it)
  const confirmed = async () => api(port, "/api/passkey/reg-options", { passkey: key.get((await api(port, "/api/passkey/enrol-options", {}, await as(c1))).json, ORIGIN) }, await as(c1));
  const key2 = new SoftAuth("eddsa"); const ro2 = await confirmed();
  const bad = await api(port, "/api/passkey/register", { ...key2.create(ro2.json, "https://evil.example"), name: "x" }, await as(c1)); assert.equal(bad.status, 400); assert.match(bad.json.error, /origin/);
  const ro3 = await confirmed(); assert.equal(ro3.json.excludeCredentials[0].id, key.id);
  const reg2 = await api(port, "/api/passkey/register", { ...key2.create(ro3.json, ORIGIN), name: "Phone" }, await as(c1)); assert.equal(reg2.status, 200);
  assert.equal((await raw(port, "GET", "/api/servers", { cookie: c1 })).status, 401, "old cookie dies when the passkey set changes");
  const c3 = cookieOf(reg2); assert.equal((await raw(port, "GET", "/api/servers", { cookie: c3 })).status, 200);

  // remove both: the authenticator is still there, so the console is still locked (SG-2: removing the last passkey never opens it)
  // removing takes the same fresh check as adding (threat model T2): here a passkey that is still registered confirms it
  const removeWith = async (id, cookie, k) => api(port, "/api/passkey/remove", { id, passkey: k.get((await api(port, "/api/passkey/enrol-options", {}, await as(cookie))).json, ORIGIN) }, await as(cookie));
  const unconfirmed = await api(port, "/api/passkey/remove", { id: key.id }, await as(c3)); assert.equal(unconfirmed.status, 403, "an unlocked browser alone cannot remove a passkey"); assert.equal(unconfirmed.json.needsPasskey, true);
  assert.equal((await removeWith("nope", c3, key2)).status, 400);
  const rm1 = await removeWith(key.id, c3, key2); assert.equal(rm1.status, 200, JSON.stringify(rm1.json));      // (the server's reason, e.g. a store that could not be saved)
  const rm2 = await removeWith(key2.id, cookieOf(rm1), key2); assert.equal(rm2.status, 200, JSON.stringify(rm2.json));
  assert.equal((await raw(port, "GET", "/", { accept: "text/html" })).status, 303, "no passkey left: still locked by the authenticator");
  assert.equal(JSON.parse((await raw(port, "GET", "/api/stepup")).body).methods.passkey, false);
  assert.equal(fs.existsSync(pkFile), false);
});
