// End-to-end: boots the real server.js and drives passkey set-up and sign-in over HTTP with a software passkey.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path");
const { SoftAuth } = require("./softauth");
const { startServer, request, ID } = require("./helpers/server");

const raw = (port, method, p, headers = {}, body) => request(port, method, p, { ...ID, ...headers }, body);
const J = { "content-type": "application/json", "x-pi-web": "1" };
const api = async (port, p, body, headers = {}) => { const r = await raw(port, "POST", p, { ...J, ...headers }, JSON.stringify(body || {})); let j = {}; try { j = JSON.parse(r.body); } catch {} return { ...r, json: j }; };

test("passkeys end to end", async (t) => {
  const { port, home } = await startServer(t, { prefix: "piweb-pk-", env: (h) => ({ PI_WEB_PASSKEYS: path.join(h, "pk.json"), PI_WEB_HOSTS: "127.0.0.1" }) });
  const pkFile = path.join(home, "pk.json"), ORIGIN = "https://127.0.0.1:" + port;
  const key = new SoftAuth("es256");
  const cookieOf = (r) => String(r.headers["set-cookie"]).split(";")[0];

  // off: nothing to sign in with yet; the guards on these endpoints hold
  assert.equal(JSON.parse((await raw(port, "GET", "/api/stepup")).body).methods.passkey, false);
  assert.equal((await api(port, "/api/passkey/auth-options")).status, 400);
  assert.equal((await raw(port, "POST", "/api/passkey/reg-options", { "content-type": "application/json" }, "{}")).status, 403, "needs the X-Pi-Web header");
  assert.equal((await raw(port, "POST", "/api/passkey/reg-options", { ...J, origin: "http://evil.example" }, "{}")).status, 403, "cross-origin refused");
  const wrongHost = await raw(port, "POST", "/api/passkey/reg-options", { ...J, host: "evil.example" }, "{}"); assert.equal(wrongHost.status, 400); assert.match(wrongHost.body, /https address/);

  // register the first passkey (this switches step-up on) and get a cookie so the registering device is not locked out
  const ro = await api(port, "/api/passkey/reg-options"); assert.equal(ro.status, 200); assert.equal(ro.json.rp.id, "127.0.0.1"); assert.equal(ro.json.authenticatorSelection.userVerification, "required");
  const bad = await api(port, "/api/passkey/register", { ...key.create(ro.json, "https://evil.example"), name: "x" }); assert.equal(bad.status, 400); assert.match(bad.json.error, /origin/);
  const ro2 = await api(port, "/api/passkey/reg-options");
  const reg = await api(port, "/api/passkey/register", { ...key.create(ro2.json, ORIGIN), name: "Dashlane" }); assert.equal(reg.status, 200, JSON.stringify(reg.json)); assert.equal(reg.json.name, "Dashlane");
  const c1 = cookieOf(reg); assert.match(String(reg.headers["set-cookie"]), /HttpOnly; SameSite=Strict/);
  assert.equal(fs.existsSync(pkFile), true);

  // now enforced
  assert.equal((await raw(port, "GET", "/", { accept: "text/html" })).status, 303);
  assert.equal((await raw(port, "GET", "/api/servers")).status, 401);
  assert.equal((await raw(port, "GET", "/api/servers", { cookie: c1 })).status, 200);
  assert.equal((await raw(port, "GET", "/api/servers", { cookie: c1, "x-forwarded-for": "100.9.9.9" })).status, 401, "cookie bound to the device");
  assert.equal((await api(port, "/api/passkey/reg-options")).status, 401, "adding passkeys needs you unlocked");
  assert.equal((await api(port, "/api/passkey/remove", { id: key.id })).status, 401, "removing needs you unlocked");
  const unlockPage = await raw(port, "GET", "/unlock"); assert.match(unlockPage.body, /data-passkey="login"/); assert.match(unlockPage.body, /\/passkey\.js/); assert.doesNotMatch(unlockPage.body, /name="code"/, "no code box when only a passkey exists");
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
  const key2 = new SoftAuth("eddsa"); const ro3 = await api(port, "/api/passkey/reg-options", {}, { cookie: c1 }); assert.equal(ro3.json.excludeCredentials[0].id, key.id);
  const reg2 = await api(port, "/api/passkey/register", { ...key2.create(ro3.json, ORIGIN), name: "Phone" }, { cookie: c1 }); assert.equal(reg2.status, 200);
  assert.equal((await raw(port, "GET", "/api/servers", { cookie: c1 })).status, 401, "old cookie dies when the passkey set changes");
  const c3 = cookieOf(reg2); assert.equal((await raw(port, "GET", "/api/servers", { cookie: c3 })).status, 200);

  // remove both: step-up goes back off
  assert.equal((await api(port, "/api/passkey/remove", { id: "nope" }, { cookie: c3 })).status, 400);
  const rm1 = await api(port, "/api/passkey/remove", { id: key.id }, { cookie: c3 }); assert.equal(rm1.status, 200);
  const rm2 = await api(port, "/api/passkey/remove", { id: key2.id }, { cookie: cookieOf(rm1) }); assert.equal(rm2.status, 200);
  assert.equal((await raw(port, "GET", "/", { accept: "text/html" })).status, 200, "no factor left: step-up is off");
  assert.equal(fs.existsSync(pkFile), false);
});
