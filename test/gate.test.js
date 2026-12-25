// The access gate (server/gate.js), in process: no server, no tailscale. `whois` is a fake, the clock is injected, requests and responses are doubles.
// Covers the order of checks, the http/upgrade parity matrix, the token and loopback rules (including a non-ASCII token), /hook, the CSRF guard,
// passkey registration while locked out, the audit events and their buffering until listen, and the pages the gate serves.
// The spawn tests (stepup-http, passkey-http, terminals-http, https-redirect, v2-route) are the end-to-end checks; the last test here boots the real server for the token edge cases.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path"), net = require("net");
const { Readable } = require("stream");
const { createGate, createAuditBuffer, isLoopback, isHttps, OPEN_BEFORE_UNLOCK, PAGE_CSP } = require("../server/gate");
const { hotp, b32encode, clearCookie } = require("../server/stepup");
const { SoftAuth } = require("./softauth");
const { startServer, request, ID } = require("./helpers/server");

const TOKEN = "tok-" + "x".repeat(30), SECRET = Buffer.from("gate-test-secret-012"), T0 = Date.UTC(2026, 10, 15, 12, 0, 0);
const HOST = "127.0.0.1:8601", TSHOST = "box.example.ts.net:8443", TSORIGIN = "https://" + TSHOST;
const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "gate-")); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

// o.totp: an authenticator is active. o.devices: the device allowlist. o.httpsOrigin: the plain-http redirect target. o.token: the token file's content. o.attach === false: leave the audit sink unattached.
function rig(t, o = {}) {
  const dir = tmp(t), clock = { now: T0 }, events = [];
  const tokenFile = path.join(dir, "token"), totpFile = path.join(dir, "totp");
  fs.writeFileSync(tokenFile, o.token === undefined ? TOKEN : o.token);
  if (o.totp) fs.writeFileSync(totpFile, b32encode(SECRET) + "\n");
  const whois = { "100.1.1.1": { login: "me@example.com", device: "laptop" }, "100.2.2.2": { login: "me@example.com", device: "phone2" }, "100.9.9.9": { login: "evil@example.com", device: "laptop" } };
  for (let i = 0; i < 30; i++) whois["100.8.8." + i] = { login: "me@example.com", device: "d" + i };      // many devices of mine, for the lockout tests
  const gate = createGate({
    logins: ["me@example.com"], devices: o.devices || [], whois: (ip) => { if (!whois[ip]) throw new Error("not on the tailnet"); return whois[ip]; },
    tokenFile, totpFile, passkeysFile: path.join(dir, "passkeys.json"), httpsOrigin: o.httpsOrigin || "", pkHosts: o.pkHosts || [], log: () => {}, now: () => clock.now, paired: o.paired ? o.paired(clock) : null,
  });
  if (o.attach !== false) gate.audit.attach((e) => events.push(e));
  // a request double: identity headers by default (what tailscale serve adds), arriving from loopback
  const req = (over = {}) => {
    const { method = "GET", url = "/", headers = {}, remote = "127.0.0.1", body, id = true } = over;
    return Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(body)]), { method, url, socket: { remoteAddress: remote }, headers: { host: HOST, ...(id ? ID : {}), ...headers } });
  };
  const res = () => { const r = { statusCode: 200, headers: {}, body: "", done: null, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end(b) { this.body += b || ""; this.resolve(); } }; r.done = new Promise((ok) => { r.resolve = ok; }); Object.defineProperty(r, "json", { get() { try { return JSON.parse(r.body); } catch { return null; } } }); return r; };
  const cookieFor = (headers = ID) => /byx_step=[^;]+/.exec(gate.step.issue(req({ headers, id: false }), false))[0];
  const csrfFor = (cookie, headers = ID) => gate.step.csrfToken(req({ headers: { ...headers, cookie }, id: false }));
  // runs a request through checkHttp and, when allowed, serve(): resolves { d, res, served }
  const run = async (over) => { const q = req(over), s = res(), d = gate.checkHttp(q); if (d.type !== "allow") { gate.reply(s, d); return { d, res: s, served: true }; } const served = gate.serve(q, s, d); if (served) await s.done; return { d, res: s, served }; };
  const lock = (headers = ID) => { for (let i = 0; i < 5; i++) gate.step.noteFailure(req({ headers, id: false })); };
  return { dir, gate, clock, events, req, res, run, cookieFor, csrfFor, lock, blocked: () => events.filter((e) => e.type === "blocked") };
}
const J = { "content-type": "application/json", "x-byx": "1", "sec-fetch-site": "same-origin" };
const bearer = (tok) => ({ authorization: "Bearer " + tok });

test("check order over http: identity first (on every route), then the https redirect, then the second factor, then the route", (t) => {
  const r = rig(t, { totp: true, httpsOrigin: TSORIGIN }), EVIL = { "tailscale-user-login": "evil@example.com", "x-forwarded-for": "100.9.9.9" };
  for (const p of ["/", "/unlock", "/api/stepup", "/2fa", "/api/passkey/auth", "/manifest.json", "/ver", "/hook/x", "/api/new"]) {
    const d = r.gate.checkHttp(r.req({ url: p, headers: EVIL, id: false })); assert.equal(d.type, "deny", p); assert.equal(d.status, 403, p);
  }
  assert.ok(r.blocked().length >= 7 && r.blocked().every((e) => e.who === "evil@example.com" || e.who === "127.0.0.1"), "every refusal is audited with who it was");
  assert.ok(r.blocked().every((e) => e.verified === false), "a claimed login Tailscale did not vouch for is never marked verified");
  assert.deepEqual(r.gate.checkHttp(r.req({ url: "/", id: false })), { type: "deny", status: 403 }, "no identity at all (a loopback caller without the token) is refused too");

  // the https redirect: for plain http with the identity, before any second-factor question; the target is the fixed origin + the path and query
  const redir = r.gate.checkHttp(r.req({ url: "/api/x?y=1", headers: { accept: "text/html" } }));
  assert.deepEqual(redir, { type: "redirect", status: 308, location: TSORIGIN + "/api/x?y=1" });
  assert.equal(r.gate.checkHttp(r.req({ url: "/unlock" })).type, "redirect", "even the unlock page moves to https first");
  const sec = { "x-forwarded-proto": "https" };
  assert.equal(r.gate.checkHttp(r.req({ url: "/unlock", headers: sec })).route, "unlock", "over https it is served");
  const page = r.gate.checkHttp(r.req({ url: "/", headers: { ...sec, accept: "text/html" } })); assert.deepEqual(page, { type: "unlock", status: 303, location: "/unlock" });
  assert.deepEqual(r.gate.checkHttp(r.req({ url: "/api/servers", headers: sec })), { type: "locked", status: 401, setup: false });
  assert.deepEqual(r.gate.checkHttp(r.req({ url: "/", method: "POST", headers: { ...sec, accept: "text/html" } })), { type: "locked", status: 401, setup: false }, "only a GET that wants html is sent to /unlock");
  for (const p of ["/manifest.json", "/passkey.js", "/api/stepup", "/api/passkey/auth", "/api/passkey/auth-options", "/design/tokens.css"]) assert.equal(r.gate.checkHttp(r.req({ url: p, headers: sec })).type, "allow", p + " is open before the second factor");
  for (const p of ["/2fa", "/api/passkey/register", "/api/passkey/remove", "/api/passkey/reg-options", "/v2/index.html", "/api/v2/quick"]) assert.equal(r.gate.checkHttp(r.req({ url: p, headers: sec })).type, "locked", p + " is not");
  const ck = r.cookieFor(); const ok = r.gate.checkHttp(r.req({ url: "/2fa", headers: { ...sec, cookie: ck } })); assert.equal(ok.type, "allow"); assert.equal(ok.route, "2fa");
  assert.equal(r.gate.checkHttp(r.req({ url: "/api/passkey/register", headers: { ...sec, cookie: ck } })).route, "passkey"); assert.equal(r.gate.checkHttp(r.req({ url: "/api/v2/x", headers: { ...sec, cookie: ck } })).route, "app");
  assert.equal(r.gate.checkHttp(r.req({ url: "/", headers: { ...sec, cookie: ck, "x-forwarded-for": "100.2.2.2" } })).type, "locked", "the cookie is bound to the device it was issued to");
  // a malformed request line: refused for strangers, a 400 for someone who passed identity
  assert.equal(r.gate.checkHttp(r.req({ url: "//", id: false })).status, 403); assert.equal(r.gate.checkHttp(r.req({ url: "//", headers: sec })).status, 400);
  // unknown paths in OPEN_BEFORE_UNLOCK stay shut
  assert.ok(OPEN_BEFORE_UNLOCK.test("/unlock") && !OPEN_BEFORE_UNLOCK.test("/unlock/x") && !OPEN_BEFORE_UNLOCK.test("/api/stepup2"));
});

test("device allowlist: the caller's device (from whois) must be listed; no ip, a failed whois or someone else's ip is refused", (t) => {
  const r = rig(t, { devices: ["laptop"] });
  assert.equal(r.gate.checkHttp(r.req({ url: "/unlock" })).type, "allow", "100.1.1.1 is me on the laptop");
  assert.equal(r.gate.checkHttp(r.req({ url: "/unlock", headers: { "x-forwarded-for": "100.2.2.2" } })).type, "deny", "my other device is not on the list");
  assert.equal(r.gate.checkHttp(r.req({ url: "/unlock", headers: { "x-forwarded-for": "100.3.3.3" } })).type, "deny", "whois failed: fail closed");
  assert.equal(r.gate.checkHttp(r.req({ url: "/unlock", headers: { "x-forwarded-for": "100.9.9.9" } })).type, "deny", "that ip belongs to another login");
  const noIp = r.req({ url: "/unlock" }); delete noIp.headers["x-forwarded-for"]; assert.equal(r.gate.checkHttp(noIp).type, "deny", "no ip, no way to tell the device");
  assert.equal(r.blocked().length, 4);
});

// A passkey-only install has no code to ask for: adding a sign-in method takes a fresh passkey instead.
test("passkeys without an authenticator: adding a passkey or an authenticator app needs a fresh passkey made for that; a refused one counts toward the lockout", async (t) => {
  const r = rig(t, { totp: true }), a = new SoftAuth(), pending = path.join(r.dir, "totp.pending");
  let cookie = r.cookieFor();
  const hdr = () => ({ host: TSHOST, origin: TSORIGIN, "x-forwarded-proto": "https", cookie, "x-csrf-token": r.csrfFor(cookie) });
  const api = async (name, body = {}) => (await r.run({ method: "POST", url: "/api/passkey/" + name, headers: { ...J, ...hdr() }, body: JSON.stringify(body) })).res;
  const form = async (action, passkey) => (await r.run({ method: "POST", url: "/2fa", headers: { ...hdr(), "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" }, body: new URLSearchParams({ action, ...(passkey ? { passkey: JSON.stringify(passkey) } : {}) }).toString() })).res;
  const fresh = async (tweak) => a.get((await api("enrol-options")).json, TSORIGIN, tweak);
  const first = await api("register", a.create((await api("reg-options", { code: hotp(SECRET, Math.floor(r.clock.now / 30000)) })).json, TSORIGIN)); assert.equal(first.statusCode, 200);
  fs.unlinkSync(path.join(r.dir, "totp")); r.clock.now += 3000; cookie = r.cookieFor();      // now passkeys only

  for (let i = 0; i < 6; i++) {      // asking without one is not a failed attempt
    const no = await api("reg-options"); assert.equal(no.statusCode, 403); assert.equal(no.json.needsPasskey, true); assert.equal(no.json.challenge, undefined);
  }
  const noForm = await form("create"); assert.equal(noForm.statusCode, 403); assert.match(noForm.body, /passkey/i); assert.ok(!fs.existsSync(pending), "no authenticator without a passkey");
  const page = (await r.run({ url: "/2fa", headers: hdr() })).res.body; assert.match(page, /<form[^>]* data-enrol/); assert.match(page, /name="passkey"/);

  const login = a.get((await api("auth-options")).json, TSORIGIN);
  assert.equal((await api("reg-options", { passkey: login })).statusCode, 403, "a sign-in assertion is not for this"); assert.equal((await form("create", login)).statusCode, 403); assert.ok(!fs.existsSync(pending));

  const used = await fresh(), made = await form("create", used); assert.equal(made.statusCode, 200); assert.ok(fs.existsSync(pending), "a fresh passkey makes the QR");
  assert.equal((await form("reset", used)).statusCode, 403, "it works once");
  const second = new SoftAuth(), opts = await api("reg-options", { passkey: await fresh() }); assert.equal(opts.statusCode, 200);
  assert.equal((await api("register", second.create(opts.json, TSORIGIN))).statusCode, 200); assert.equal(r.gate.passkeys.list().length, 2);
  cookie = r.cookieFor();

  r.clock.now += 20 * 60 * 1000; cookie = r.cookieFor();
  for (let i = 0; i < 5; i++) assert.equal((await api("reg-options", { passkey: await fresh({ badSig: true }) })).statusCode, 403);
  assert.equal((await api("enrol-options")).statusCode, 429, "five refused passkeys lock like five wrong codes");
});

// With an authenticator app set up, an unlocked browser alone is not enough to add a passkey either.
test("with an authenticator: adding a passkey needs a fresh code or a passkey you already have; refused ones share the lockout", async (t) => {
  const r = rig(t, { totp: true }), a = new SoftAuth(), second = new SoftAuth(), third = new SoftAuth();
  let cookie = r.cookieFor();
  const hdr = () => ({ host: TSHOST, origin: TSORIGIN, "x-forwarded-proto": "https", cookie, "x-csrf-token": r.csrfFor(cookie) });
  const api = async (name, body = {}) => (await r.run({ method: "POST", url: "/api/passkey/" + name, headers: { ...J, ...hdr() }, body: JSON.stringify(body) })).res;
  const page = async () => (await r.run({ url: "/2fa", headers: hdr() })).res.body;
  const code = () => hotp(SECRET, Math.floor(r.clock.now / 30000));
  const wrong = () => String((Number(code()) + 500000) % 1000000).padStart(6, "0");
  const fresh = async (tweak) => a.get((await api("enrol-options")).json, TSORIGIN, tweak);
  const add = async (key, opts) => { assert.equal(opts.statusCode, 200, opts.body); assert.equal((await api("register", key.create(opts.json, TSORIGIN))).statusCode, 200); cookie = r.cookieFor(); };

  for (let i = 0; i < 6; i++) {      // asking with nothing is not a failed attempt
    const no = await api("reg-options"); assert.equal(no.statusCode, 403, "an unlocked browser alone is not enough"); assert.equal(no.json.needsPasskey, false, "no passkey to ask for yet"); assert.equal(no.json.challenge, undefined);
  }
  assert.match(await page(), /id="pk-code"/, "the Security page asks for the code");
  const bad = await api("reg-options", { code: wrong() }); assert.equal(bad.statusCode, 403); assert.equal(bad.json.challenge, undefined);
  const used = code();
  await add(a, await api("reg-options", { code: used }));
  const again = await api("reg-options", { code: used }); assert.equal(again.statusCode, 403, "a code works once"); assert.match(again.json.error, /already used/);

  const none = await api("reg-options"); assert.equal(none.statusCode, 403); assert.equal(none.json.needsPasskey, true, "now there is a passkey to confirm with");
  const login = a.get((await api("auth-options")).json, TSORIGIN);
  assert.equal((await api("reg-options", { passkey: login })).statusCode, 403, "a sign-in assertion is not for this");
  a.uv = false; const noUv = await fresh(); a.uv = true;
  assert.equal((await api("reg-options", { passkey: noUv })).statusCode, 403, "the passkey must verify the person");
  const spent = await fresh();
  await add(second, await api("reg-options", { passkey: spent }));
  assert.equal((await api("reg-options", { passkey: spent })).statusCode, 403, "it works once");
  r.clock.now += 30000;
  await add(third, await api("reg-options", { code: code() }));
  assert.equal(r.gate.passkeys.list().length, 3);
  assert.match(await page(), /id="pk-code"/);

  r.clock.now += 20 * 60 * 1000; cookie = r.cookieFor();
  for (let i = 0; i < 3; i++) assert.equal((await api("reg-options", { code: wrong() })).statusCode, 403);
  for (let i = 0; i < 2; i++) assert.equal((await api("reg-options", { passkey: await fresh({ badSig: true }) })).statusCode, 403);
  assert.equal((await api("reg-options", { code: code() })).statusCode, 429, "wrong codes and refused passkeys count together");
});

// ---- http / upgrade parity (fix 4)
test("upgrade parity: /ws and /term-ws ask the same questions as http, in the same order, and a refused identity writes the same blocked audit event", (t) => {
  const r = rig(t, { totp: true }), ORIGIN = "http://" + HOST, ck = r.cookieFor();
  let n = 0;
  for (const ident of [true, false]) for (const unlocked of [true, false]) for (const origin of [undefined, "", "null", "http://evil.example", ORIGIN]) for (const p of ["/ws", "/term-ws", "/other"]) {
    const who = ident ? ID : { "tailscale-user-login": "evil@example.com", "x-forwarded-for": "100.9.9.9" };
    const headers = { ...who, ...(unlocked && ident ? { cookie: ck } : {}), ...(origin !== undefined ? { origin } : {}) }, label = JSON.stringify({ ident, unlocked, origin, p });
    const before = r.blocked().length;
    const up = r.gate.checkUpgrade(r.req({ url: p, headers, id: false }));
    const httpD = r.gate.checkHttp(r.req({ url: "/api/probe", headers, id: false }));
    const httpAllows = httpD.type === "allow";
    assert.equal(httpAllows, ident && unlocked, "http " + label);
    assert.equal(up.type === "allow", ident && unlocked && origin === ORIGIN && p !== "/other", "upgrade " + label);
    if (up.type === "allow") assert.equal(up.route, p === "/ws" ? "ws" : "term-ws");
    const added = r.blocked().slice(before); n++;
    if (!ident) assert.deepEqual(added.map((e) => [e.who, e.why]), [["evil@example.com", "identity"], ["evil@example.com", "identity"]], "both the upgrade and the http request audit the refused identity: " + label);
    else assert.deepEqual(added.filter((e) => e.why === "identity"), [], "a known identity is never reported as an unknown login: " + label);
  }
  assert.equal(n, 60);
  // the origin must name this host: "" (empty), "null" and no Origin are all refused; a Host that is missing cannot match
  const noHost = r.req({ url: "/ws", headers: { cookie: ck, origin: ORIGIN } }); delete noHost.headers.host; assert.equal(r.gate.checkUpgrade(noHost).type, "deny");
});

test("ws: a signed-in, unlocked caller with a wrong or missing Origin, or an unknown socket path, is refused AND audited (origin / path)", (t) => {
  const r = rig(t, { totp: true }), ck = r.cookieFor();
  for (const origin of [undefined, "", "null", "http://evil.example"]) {
    const before = r.blocked().length, d = r.gate.checkUpgrade(r.req({ url: "/ws", headers: { cookie: ck, ...(origin !== undefined ? { origin } : {}) } }));
    assert.equal(d.type, "deny"); assert.deepEqual(r.blocked().slice(before).map((e) => [e.why, e.who, e.verified]), [["origin", "me@example.com", true]], JSON.stringify(origin) + ": a verified login is marked verified, so its audit line is never shared");
  }
  const before = r.blocked().length; assert.equal(r.gate.checkUpgrade(r.req({ url: "/nope", headers: { cookie: ck, origin: "http://" + HOST } })).type, "deny");
  assert.deepEqual(r.blocked().slice(before).map((e) => e.why), ["path"]);
  const ok = r.blocked().length; assert.equal(r.gate.checkUpgrade(r.req({ url: "/term-ws", headers: { cookie: ck, origin: "http://" + HOST } })).type, "allow"); assert.equal(r.blocked().length, ok, "a good upgrade writes nothing");
  // still not audited (and .github/SECURITY.md says so): a malformed request line
  const k = r.blocked().length; r.gate.checkHttp(r.req({ url: "//" })); assert.equal(r.blocked().length, k);
});

test("/bridge is gone (it belonged to earlier chats): a socket upgrade there is refused like any unknown path, even with the right token on loopback", (t) => {
  const r = rig(t), up = (q, over = {}) => r.gate.checkUpgrade(r.req({ url: "/bridge" + q, id: false, ...over }));
  assert.equal(up("?token=" + TOKEN).type, "deny");
  assert.equal(up("?token=" + TOKEN, { remote: "::1" }).type, "deny");
  for (const q of ["", "?token=", "?token=nope", "?token=%FF%FE"]) assert.equal(up(q).type, "deny", q);
});

// ---- fix 1: the token compare must not throw
test("loopback rule: 127.0.0.1, ::ffff:127.0.0.1 or ::1 count, and any of x-forwarded-for, tailscale-user-login, tailscale-ip (even empty) disqualify; /api/browser-agent/ is the only door that uses it", (t) => {
  const r = rig(t, { totp: true }), ba = (over) => r.gate.checkHttp(r.req({ method: "POST", url: "/api/browser-agent/t1/navigate", id: false, ...over }));
  for (const remote of ["127.0.0.1", "::ffff:127.0.0.1", "::1"]) { assert.equal(isLoopback(r.req({ id: false, remote })), true, remote); assert.equal(ba({ remote }).type, "allow", "browser-agent from " + remote); }
  for (const remote of ["100.1.1.1", "192.168.0.9", "::ffff:192.168.0.9", "127.0.0.2", "::2", null]) assert.equal(isLoopback(r.req({ id: false, remote })), false, String(remote));
  for (const h of ["x-forwarded-for", "tailscale-user-login", "tailscale-ip"]) for (const v of ["100.1.1.1", "me@example.com", ""]) {
    assert.equal(isLoopback(r.req({ id: false, headers: { [h]: v } })), false, h);
    assert.equal(ba({ headers: { [h]: v } }).type, "deny", "browser-agent with " + h + "=" + JSON.stringify(v));
  }
  assert.equal(r.gate.checkHttp(r.req({ method: "GET", url: "/api/browser-agent/t1/navigate", id: false })).type, "deny", "POST only");
  // the old host doors are gone: a loopback caller with no identity (token or not) gets nothing from /api/new, /hook or a Bearer header
  for (const url of ["/api/new", "/hook/h", "/api/projects"]) assert.equal(r.gate.checkHttp(r.req({ method: "POST", url, id: false, headers: bearer(TOKEN) })).type, "deny", url + " has no token door any more");
  assert.equal(r.gate.checkHttp(r.req({ method: "POST", url: "/api/new", headers: { ...J, cookie: r.cookieFor() } })).route, "app", "/api/new is just an unknown app route for a signed-in browser (the server 404s it)");
});

// ---- fix 3: /hook
test("writeAllowed and formSameOrigin: a present Origin must name this host (empty counts as present, and refused); no Origin is left to the other gates", (t) => {
  const r = rig(t, { totp: true }), ck = r.cookieFor(), tok = r.csrfFor(ck), w = (headers) => r.gate.writeAllowed(r.req({ headers: { cookie: ck, "x-csrf-token": tok, ...headers } }));      // an unlocked caller with its CSRF token (SG-3); the token is tested in test/security-release-gate.test.js
  assert.equal(w(J), true, "no Origin at all: a non-browser caller with the header");
  assert.equal(w({ ...J, origin: "http://" + HOST }), true);
  assert.equal(w({ ...J, origin: "" }), false, "Origin: (empty) used to count as absent");
  assert.equal(w({ ...J, origin: "null" }), false); assert.equal(w({ ...J, origin: "http://evil.example" }), false); assert.equal(w({ ...J, origin: "not a url" }), false);
  assert.equal(w({ ...J, origin: "file://" , host: "" }), false, "an empty Host cannot match an Origin that has no host either");
  assert.equal(w({ ...J, origin: "http://" + HOST, "sec-fetch-site": "same-origin" }), true);
  for (const sfs of ["cross-site", "same-site", "none", ""]) assert.equal(w({ ...J, "sec-fetch-site": sfs }), false, "sec-fetch-site=" + JSON.stringify(sfs));
  assert.equal(w({ ...J, "x-byx": "2" }), false); assert.equal(w({ ...J, "content-type": "application/jsonx" }), true, "(the type test is a prefix match, as before)"); assert.equal(w({ ...J, "content-type": "text/plain" }), false);
  assert.equal(r.gate.writeAllowed(r.req({ headers: { ...J, "content-type": "text/plain", cookie: ck, "x-csrf-token": tok } }), /^text\/plain/), true, "a caller can name another type");

  const f = (headers) => r.gate.formSameOrigin(r.req({ headers, id: false }));
  assert.equal(f({}), true); assert.equal(f({ origin: "http://" + HOST }), true); assert.equal(f({ origin: "" }), false); assert.equal(f({ origin: "http://evil.example" }), false);
  assert.equal(f({ origin: "null" }), false, "null with nothing vouching for it"); assert.equal(f({ origin: "null", "sec-fetch-site": "same-origin" }), true, "null + same-origin is a real browser form post");
  assert.equal(f({ origin: "null", "sec-fetch-site": "cross-site" }), false); assert.equal(f({ "sec-fetch-site": "same-site" }), false);
  assert.equal(isHttps(r.req({ headers: { "x-forwarded-proto": "https" } })), true); assert.equal(isHttps(r.req({ headers: { "x-forwarded-proto": "https, http" } })), true); assert.equal(isHttps(r.req({ headers: { "x-forwarded-proto": "http, https" } })), false); assert.equal(isHttps(r.req()), false);
});

// ---- fix 6: passkey register while locked
test("passkey: registering (and asking to register) is refused while this caller is locked out, then works once the lock has run out", async (t) => {
  const r = rig(t, { totp: true }), a = new SoftAuth(), H = { ...J, host: TSHOST, origin: TSORIGIN, "x-forwarded-proto": "https", cookie: r.cookieFor() };
  const post = (p, body, extra = {}) => { const h = { ...H, ...extra }; return r.run({ method: "POST", url: "/api/passkey/" + p, headers: { ...h, "x-csrf-token": r.csrfFor(h.cookie) || "" }, body: JSON.stringify(body || {}) }); };
  const o = await post("reg-options", { code: hotp(SECRET, Math.floor(r.clock.now / 30000)) }); assert.equal(o.res.statusCode, 200); assert.ok(o.res.json.challenge);
  const body = a.create(o.res.json, TSORIGIN);
  r.lock(); assert.ok(r.gate.step.lockedFor(r.req()) > 0);
  // locked: nothing is registered and no challenge is handed out
  const refused = await post("register", body); assert.equal(refused.res.statusCode, 429); assert.match(refused.res.json.error, /Too many failed attempts/);
  assert.equal((await post("reg-options")).res.statusCode, 429); assert.equal(r.gate.passkeys.list().length, 0, "nothing was stored while locked"); assert.equal(r.gate.passkeys.enabled(), false);
  assert.equal(r.events.filter((e) => e.type === "passkey_registered").length, 0);
  // the lock runs out (5 minutes): the same challenge still works and the passkey is stored
  r.clock.now += 5 * 60 * 1000 + 1000;
  const ok = await post("register", body); assert.equal(ok.res.statusCode, 200, ok.res.body); assert.equal(ok.res.json.ok, true);
  assert.equal(r.gate.passkeys.list().length, 1); assert.ok(r.gate.passkeys.enabled());
  assert.ok(/byx_step=/.test(String(ok.res.headers["set-cookie"])), "a fresh cookie comes with it");
  assert.equal(r.gate.step.valid(r.req({ headers: { cookie: H.cookie } })), false, "adding a passkey changes the cookie key: the old cookie is dead (STEP.refresh)");
  assert.deepEqual(r.events.filter((e) => e.type === "passkey_registered").map((e) => [e.name, e.count]), [["Passkey 1", 1]]);
  // the other passkey calls were already refused while locked
  r.lock(); const cookie2 = /byx_step=[^;]+/.exec(String(ok.res.headers["set-cookie"]))[0];
  const ao = await r.run({ method: "POST", url: "/api/passkey/auth-options", headers: { ...H, cookie: cookie2 }, body: "{}" }); assert.equal(ao.res.statusCode, 429);
  const au = await r.run({ method: "POST", url: "/api/passkey/auth", headers: { ...H, cookie: cookie2 }, body: "{}" }); assert.equal(au.res.statusCode, 429);
  // not on a tailnet https name, not a POST, not guarded: refused before anything is read
  r.clock.now += 6 * 60 * 1000;
  assert.equal((await post("reg-options", {}, { host: "evil.example.com", origin: "https://evil.example.com", cookie: cookie2 })).res.statusCode, 400, "a Host that is not *.ts.net or listed cannot pick the RP id");
  assert.equal((await r.run({ method: "GET", url: "/api/passkey/auth-options", headers: { ...H, cookie: cookie2 } })).res.statusCode, 405);
  assert.equal((await post("reg-options", {}, { "x-byx": "", cookie: cookie2 })).res.statusCode, 403);
  assert.equal((await post("reg-options", {}, { origin: "", cookie: cookie2 })).res.statusCode, 403, "an empty Origin is refused here too");
  assert.equal((await post("nope", {}, { cookie: cookie2 })).res.statusCode, 404);
  // remove: audited, and the cookie key changes again
  const nope = await post("remove", { id: a.id }, { cookie: cookie2 }); assert.equal(nope.res.statusCode, 403, "removing takes a fresh check too (threat model T2)"); assert.equal(r.gate.passkeys.list().length, 1);
  const gone = await post("remove", { id: a.id, code: hotp(SECRET, Math.floor(r.clock.now / 30000)) }, { cookie: cookie2 }); assert.equal(gone.res.statusCode, 200); assert.equal(r.gate.passkeys.list().length, 0);
  assert.deepEqual(r.events.filter((e) => e.type === "passkey_removed").map((e) => [e.count, e.ident]), [[0, "me@example.com|laptop"]]);
  const cookie3 = /byx_step=[^;]+/.exec(String(gone.res.headers["set-cookie"]))[0];
  assert.equal((await post("reg-options", {}, { cookie: cookie2 })).res.statusCode, 401, "the cookie from before the removal no longer fits");
  r.clock.now += 30000; assert.equal((await post("remove", { id: "nothing", code: hotp(SECRET, Math.floor(r.clock.now / 30000)) }, { cookie: cookie3 })).res.statusCode, 400);
});

test("passkey sign-in through the gate: a good assertion unlocks (event with the passkey's name), a bad one counts as a failure", async (t) => {
  const r = rig(t, { totp: true }), a = new SoftAuth(), H = { ...J, host: TSHOST, origin: TSORIGIN, "x-forwarded-proto": "https" }, ck = r.cookieFor();
  const post = (p, body, extra = {}) => { const h = { ...H, ...extra }; return r.run({ method: "POST", url: "/api/passkey/" + p, headers: { ...h, "x-csrf-token": r.csrfFor(h.cookie) || "" }, body: JSON.stringify(body) }); };
  const ro = await post("reg-options", { code: hotp(SECRET, Math.floor(r.clock.now / 30000)) }, { cookie: ck }); const rg = await post("register", a.create(ro.res.json, TSORIGIN), { cookie: ck }); assert.equal(rg.res.statusCode, 200);
  const none = await post("auth-options", {}); assert.equal(none.res.statusCode, 200, "open before the second factor");
  const ok = await post("auth", a.get(none.res.json, TSORIGIN)); assert.equal(ok.res.statusCode, 200, ok.res.body); assert.match(String(ok.res.headers["set-cookie"]), /^byx_step=\d+\./);
  assert.deepEqual(r.events.filter((e) => e.type === "unlocked").map((e) => [e.method, e.name, e.ident]), [["passkey", "Passkey 1", "me@example.com|laptop"]]);
  const o2 = await post("auth-options", {}); const bad = a.get(o2.res.json, TSORIGIN); bad.response.signature = Buffer.alloc(70, 1).toString("base64url");
  const no = await post("auth", bad); assert.equal(no.res.statusCode, 401); assert.equal(r.gate.step.lockedFor(r.req()), 0, "one failure is not a lockout"); r.lock(); assert.ok(r.gate.step.lockedFor(r.req()) > 0);
  assert.equal(r.events.filter((e) => e.type === "lockout").length, 1);
});

// ---- fix 7 and the typed events
test("audit buffer: events from before the sink is attached are kept and delivered in order; a failing sink never breaks the caller; it is bounded", () => {
  const b = createAuditBuffer(3), got = [];
  b.emit({ n: 1 }); b.emit({ n: 2 }); assert.equal(b.pending(), 2);
  b.attach((e) => got.push(e.n)); assert.deepEqual(got, [1, 2], "handed over in order at attach"); assert.equal(b.pending(), 0);
  b.emit({ n: 3 }); assert.deepEqual(got, [1, 2, 3], "after attach they go straight through");
  const c = createAuditBuffer(3); for (let i = 1; i <= 5; i++) c.emit({ n: i }); const kept = []; c.attach((e) => kept.push(e.n)); assert.deepEqual(kept, [3, 4, 5], "the newest are kept when the cap is hit");
  const d = createAuditBuffer(); d.emit({ n: 1 }); d.emit({ n: 2 }); const seen = []; assert.doesNotThrow(() => d.attach((e) => { seen.push(e.n); throw new Error("sink broke"); })); assert.deepEqual(seen, [1, 2], "one failure does not stop the rest");
  assert.doesNotThrow(() => d.emit({ n: 3 }));
});

test("a refusal or a failed unlock before the server is listening is not lost: it reaches the sink when it attaches", (t) => {
  const r = rig(t, { attach: false, totp: true });
  r.gate.checkHttp(r.req({ url: "/", headers: { "tailscale-user-login": "evil@example.com", "x-forwarded-for": "100.9.9.9" }, id: false }));
  for (let i = 0; i < 5; i++) r.gate.step.noteFailure(r.req());
  assert.equal(r.events.length, 0, "nothing attached yet");
  r.gate.audit.attach((e) => r.events.push(e));
  assert.deepEqual(r.events.map((e) => e.type), ["blocked", "lockout"], "in the order they happened");
});

test("typed events: a code unlocks, the first code of a pending secret enrols (and is NOT an unlock), lockouts, revoke-all, and /2fa actions are all emitted", async (t) => {
  const r = rig(t, { totp: true }), q = r.req(), code = (s = SECRET, d = 0) => hotp(s, Math.floor(r.clock.now / 30000) + d);
  assert.deepEqual(r.gate.step.attempt(q, code()), { ok: true });
  assert.deepEqual(r.events, [{ type: "unlocked", ident: "me@example.com|laptop", method: "code", name: "" }]);
  r.events.length = 0;
  // enrolling a replacement: /2fa creates a pending secret (audited), its first code replaces the old one but is not an unlock
  const ck = r.cookieFor();
  r.clock.now += 31000;      // the code that unlocked a moment ago cannot be used again for the new-QR request (SG-5): the next one is needed
  const noCode = await r.run({ method: "POST", url: "/2fa", headers: { "content-type": "application/x-www-form-urlencoded", cookie: ck }, body: "action=reset" }); assert.equal(noCode.res.statusCode, 403, "a new QR needs a fresh code");
  r.events.length = 0;
  const mk = await r.run({ method: "POST", url: "/2fa", headers: { "content-type": "application/x-www-form-urlencoded", cookie: ck }, body: "action=reset&code=" + code() }); assert.equal(mk.res.statusCode, 200);
  assert.deepEqual(r.events, [{ type: "pending_secret", action: "reset", ident: "me@example.com|laptop" }]);
  const next = require("../server/stepup").b32decode(fs.readFileSync(path.join(r.dir, "totp.pending"), "utf8").trim()); r.gate.step.refresh();
  r.clock.now += 31000; r.events.length = 0;
  assert.deepEqual(r.gate.step.attempt(r.req(), code(next)), { ok: true });
  assert.deepEqual(r.events, [{ type: "totp_enrolled", ident: "me@example.com|laptop", replaced: true }], "the first code of the new secret is an enrolment, not an unlock");
  assert.ok(!r.events.some((e) => e.type === "unlocked"));
  const cn = await r.run({ method: "POST", url: "/2fa", headers: { "content-type": "application/x-www-form-urlencoded", cookie: r.cookieFor() }, body: "action=cancel" }); assert.equal(cn.res.statusCode, 200);
  assert.equal(r.events.at(-1).type, "pending_secret"); assert.equal(r.events.at(-1).action, "cancel");
  // lockouts: 5 failures from one caller, 20 from anywhere
  r.events.length = 0; for (let i = 0; i < 5; i++) r.gate.step.noteFailure(r.req({ headers: { "x-forwarded-for": "100.2.2.2" } }));
  assert.deepEqual(r.events, [{ type: "lockout", ident: "me@example.com|phone2" }]);
  r.events.length = 0; for (let i = 0; i < 25; i++) r.gate.step.noteFailure(r.req({ headers: { "x-forwarded-for": "100.8.8." + i } }));
  assert.ok(r.events.filter((e) => e.type === "global_lockout").length >= 1, "past 20 failures from anywhere the global lock is reported"); assert.ok(r.gate.step.lockedFor(r.req()) > 0);
  // threat model T10: the global lock is for typed codes; the passkey path of a caller that is not itself locked stays open, and passkey failures never feed the global count
  assert.equal(r.gate.step.lockedFor(r.req(), { passkey: true }), 0, "a flood of wrong codes does not shut passkey sign-in");
  assert.ok(r.gate.step.lockedFor(r.req({ headers: { "x-forwarded-for": "100.2.2.2" } }), { passkey: true }) > 0, "a caller's own lockout still covers its passkey too");
  const pk = rig(t, { totp: true }); for (let i = 0; i < 25; i++) pk.gate.step.noteFailure(pk.req({ headers: { "x-forwarded-for": "100.8.8." + i } }), { passkey: true });
  assert.equal(pk.events.filter((e) => e.type === "global_lockout").length, 0, "passkey failures are not counted globally"); assert.equal(pk.gate.step.lockedFor(pk.req()), 0);
  r.events.length = 0; r.gate.step.revokeAll(); assert.deepEqual(r.events, [{ type: "revoke_all" }]);
  // a sink that throws must never break step-up
  const s2 = rig(t, { totp: true }); s2.gate.audit.attach(() => { throw new Error("sink"); }); assert.deepEqual(s2.gate.step.attempt(s2.req(), hotp(SECRET, Math.floor(s2.clock.now / 30000))), { ok: true });
});

test("stepup helpers: clearCookie is the one place the cookie is cleared, refresh() re-reads the files, needsFreshCode() is true only with an active authenticator", (t) => {
  assert.equal(clearCookie(false), "byx_step=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0"); assert.equal(clearCookie(true), "byx_step=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0; Secure");
  const r = rig(t), file = path.join(r.dir, "totp");
  assert.equal(r.gate.step.clearCookie(true), clearCookie(true));
  assert.equal(r.gate.step.needsFreshCode(), false, "nothing set up");
  fs.writeFileSync(file + ".pending", b32encode(SECRET)); r.gate.step.refresh(); assert.equal(r.gate.step.needsFreshCode(), false, "a pending secret is not active");
  fs.writeFileSync(file, b32encode(SECRET)); assert.equal(r.gate.step.needsFreshCode(), false, "still cached"); r.gate.step.refresh(); assert.equal(r.gate.step.needsFreshCode(), true);
  assert.equal(typeof r.gate.step._cacheReset, "undefined", "the private reset is gone");
});

test("the pages the gate serves: /unlock and /2fa carry the strict page headers, a good code unlocks with a cookie, a cross-site form post is refused, /api/stepup reports state", async (t) => {
  const r = rig(t, { totp: true }), F = { "content-type": "application/x-www-form-urlencoded" }, code = () => hotp(SECRET, Math.floor(r.clock.now / 30000));
  const get = await r.run({ url: "/unlock" }); assert.equal(get.res.statusCode, 200);
  assert.equal(get.res.headers["content-security-policy"], PAGE_CSP); assert.equal(get.res.headers["referrer-policy"], "same-origin"); assert.equal(get.res.headers["cache-control"], "no-store"); assert.equal(get.res.headers["x-content-type-options"], "nosniff");
  assert.equal((await r.run({ method: "PUT", url: "/unlock" })).res.statusCode, 405);
  const xs = await r.run({ method: "POST", url: "/unlock", headers: { ...F, "sec-fetch-site": "cross-site" }, body: "code=" + code() }); assert.equal(xs.res.statusCode, 403); assert.match(xs.res.body, /Blocked/);
  const bad = await r.run({ method: "POST", url: "/unlock", headers: F, body: "code=000000" }); assert.equal(bad.res.statusCode, 401); assert.match(bad.res.body, /not right/);
  const ok = await r.run({ method: "POST", url: "/unlock", headers: F, body: "code=" + code() }); assert.equal(ok.res.statusCode, 303); assert.equal(ok.res.headers.location, "/"); assert.match(String(ok.res.headers["set-cookie"]), /^byx_step=\d+\..*HttpOnly; SameSite=Strict/); assert.ok(!/Secure/.test(ok.res.headers["set-cookie"]));
  const rep = await r.run({ method: "POST", url: "/unlock", headers: F, body: "code=" + code() }); assert.equal(rep.res.statusCode, 401); assert.match(rep.res.body, /already used/);
  r.clock.now += 31000; const https = await r.run({ method: "POST", url: "/unlock", headers: { ...F, "x-forwarded-proto": "https" }, body: "code=" + code() }); assert.match(String(https.res.headers["set-cookie"]), /; Secure$/);
  const st = await r.run({ url: "/api/stepup" }); assert.deepEqual([st.res.json.enabled, st.res.json.unlocked, st.res.json.methods.totp], [true, false, true]);
  const st2 = await r.run({ url: "/api/stepup", headers: { cookie: r.cookieFor() } }); assert.equal(st2.res.json.unlocked, true);
  for (let i = 0; i < 5; i++) await r.run({ method: "POST", url: "/unlock", headers: F, body: "code=111111" });
  const lk = await r.run({ method: "POST", url: "/unlock", headers: F, body: "code=" + code() }); assert.equal(lk.res.statusCode, 429); assert.match(lk.res.body, /Too many/);
  const big = await r.run({ method: "POST", url: "/unlock", headers: F, body: "code=" + "1".repeat(2000) }); assert.equal(big.res.statusCode, 413, "the form is read with a 500 byte limit");
  const two = await r.run({ url: "/2fa", headers: { cookie: r.cookieFor() } }); assert.equal(two.res.statusCode, 200); assert.equal(two.res.headers["content-security-policy"], PAGE_CSP);
  assert.equal((await r.run({ method: "POST", url: "/2fa", headers: { ...F, cookie: r.cookieFor() }, body: "action=bogus" })).res.statusCode, 400);
  assert.equal((await r.run({ method: "POST", url: "/2fa", headers: { ...F, cookie: r.cookieFor(), origin: "http://evil.example" }, body: "action=reset" })).res.statusCode, 403);
  assert.equal(fs.existsSync(path.join(r.dir, "totp.pending")), false, "a refused request made nothing");
  assert.equal(r.gate.serve(r.req({ url: "/ver" }), r.res(), { route: "app", url: new URL("/ver", "http://x") }), false, "app routes are the caller's");
  assert.throws(() => r.gate.reply(r.res(), { type: "allow" }), /nothing to say/);
});

// ---- end to end on the real server (the helper from PR 3): what could not be reached in process
function rawUpgrade(port, p, headers = {}) {
  return new Promise((resolve) => {
    const s = net.connect(port, "127.0.0.1"); let got = ""; const done = (v) => { try { s.destroy(); } catch {} resolve(v); };
    s.on("data", (d) => { got += d; if (got.includes("\r\n")) done(got.split("\r\n")[0]); }); s.on("error", () => done("error")); s.on("close", () => done(got.split("\r\n")[0] || "closed")); setTimeout(() => done("timeout"), 4000);
    s.write(["GET " + p + " HTTP/1.1", "Host: 127.0.0.1:" + port, "Connection: Upgrade", "Upgrade: websocket", "Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", ...Object.entries(headers).map(([k, v]) => k + ": " + v), "", ""].join("\r\n"));
  });
}
test("on the real server: no token door (a Bearer header opens nothing), /bridge and /hook are gone, a refused ws upgrade answers 403", async (t) => {
  const s = await startServer(t, { prefix: "byx-gate-" }), token = "tok-" + "x".repeat(30);
  const post = (p, headers, body = "{}") => request(s.port, "POST", p, headers, body);
  for (const auth of ["Bearer " + token, "Bearer " + "é".repeat(token.length)]) for (const p of ["/api/new", "/hook/h"]) { const r = await Promise.race([post(p, { authorization: auth }), new Promise((ok) => setTimeout(() => ok({ status: "hung" }), 4000))]); assert.equal(r.status, 403, p + " must answer 403, not hang"); }
  assert.equal(await rawUpgrade(s.port, "/bridge?token=" + token), "HTTP/1.1 403 Forbidden", "there is no bridge socket");
  assert.equal((await s.req("POST", "/hook/nothing", { "content-type": "application/json", "x-byx": "1", "sec-fetch-site": "same-origin" }, "{}")).status, 404, "a signed-in browser gets a plain 404 for /hook");
  assert.equal(await rawUpgrade(s.port, "/ws", { "tailscale-user-login": "evil@example.com", "x-forwarded-for": "100.9.9.9", Origin: "http://127.0.0.1:" + s.port }), "HTTP/1.1 403 Forbidden");
  assert.equal(await rawUpgrade(s.port, "/ws", { ...ID, Origin: "" }), "HTTP/1.1 403 Forbidden", "an empty Origin is refused on ws");
  assert.match(await rawUpgrade(s.port, "/ws", { ...ID, Origin: "http://127.0.0.1:" + s.port, Cookie: s.cookie }), /^HTTP\/1\.1 101/);
  assert.equal(await rawUpgrade(s.port, "/ws", { ...ID, Origin: "http://127.0.0.1:" + s.port }), "HTTP/1.1 403 Forbidden", "no unlock cookie, no socket");
});

test("on the real server with a second factor: the console needs the unlock cookie, and refusals reach the audit log", async (t) => {
  const s = await startServer(t, { prefix: "byx-gate2-", factor: false, setup(home) { fs.writeFileSync(path.join(home, "totp"), b32encode(SECRET) + "\n"); } });
  const H = { "content-type": "application/json", "x-byx": "1", "sec-fetch-site": "same-origin" };
  assert.equal((await s.req("POST", "/api/projects", H, "{}")).status, 401, "locked: the console without a cookie gets a 401, not a page");
  assert.equal((await request(s.port, "POST", "/api/projects", { "tailscale-user-login": "evil@example.com", "x-forwarded-for": "100.9.9.9", ...H }, "{}")).status, 403);
  assert.equal((await request(s.port, "GET", "/api/projects", { "tailscale-user-login": "evil@example.com", "x-forwarded-for": "100.9.9.9" })).status, 403);
  const un = await s.req("POST", "/unlock", { "content-type": "application/x-www-form-urlencoded" }, "code=" + hotp(SECRET, Math.floor(Date.now() / 30000))), cookie = String(un.headers["set-cookie"]).split(";")[0];
  assert.equal((await s.req("GET", "/api/projects", { cookie })).status, 200, "unlocked: the console gets in");
  const audit = (await s.req("GET", "/api/v2/security", { cookie })).json.audit.map((e) => e.res + "|" + e.what + "|" + e.who);
  assert.ok(audit.some((a) => /^ok\|Unlocked with a code/.test(a)), "the unlock: " + audit.join("; "));
  assert.ok(audit.some((a) => /^blocked\|Sign-in from an unknown device or login\|evil@example.com$/.test(a)), "the stranger: " + audit.join("; "));
});

// PR 6's swap route (POST /api/v2/term/<id>/swap, reason user or guard from the browser) is an /api/v2 route, so it sits behind the whole gate.
// Paired devices (devices.js) through the gate: a machine BYX_DEVICES leaves out reaches only the device's own requests, never the console (owner decision), and a device socket
// stops when the access token its ticket was fetched with runs out.
test("pairing: a machine BYX_DEVICES leaves out gets the device's token routes only, never the browser console; a device socket ends with its token", async (t) => {
  const { createPairing, TOKEN_MS } = require("../server/devices"), { newDevice } = require("./helpers/device-client");
  const pdir = tmp(t); let P = null;
  const r = rig(t, { totp: true, devices: ["phone2"], paired: (clock) => (P = createPairing({ file: path.join(pdir, "devices.json"), deviceList: ["phone2"], now: () => clock.now, log: () => {} })) });
  const dev = newDevice(), LAPTOP = { login: "me@example.com", device: "laptop" };
  const s = P.start({ name: "Laptop", os: "linux", publicKey: dev.publicKey }, LAPTOP); const a = P.approve(s.requestId); assert.equal(a.ok, true); assert.equal(a.device.autoAdded, true);
  // the browser on that machine: refused as before (identity), however unlocked it might try to be
  const browser = r.gate.checkHttp(r.req({ url: "/api/servers" })); assert.deepEqual(browser, { type: "deny", status: 403 }, "pairing never opens the console to it");
  assert.equal(r.gate.checkUpgrade(r.req({ url: "/ws", headers: { origin: "https://" + HOST } })).type, "deny");
  // the device itself, with its token: let in on the app's routes
  const tk = P.issue(a.device.id), auth = { authorization: "Bearer " + tk.token, origin: "tauri://localhost" };
  const d = r.gate.checkHttp(r.req({ url: "/api/servers", headers: auth })); assert.equal(d.type, "allow"); assert.equal(d.via, "device");
  // its socket: the ticket carries the token's expiry, and nothing goes through once it has passed
  const tq = r.req({ url: "/api/devices/ws-ticket", method: "POST", headers: auth }); r.gate.checkHttp(tq); assert.equal(r.gate.deviceExpiry(tq), tk.expiresAt);
  const ticket = P.issueTicket(a.device.id, r.gate.deviceExpiry(tq)).ticket;
  const up = r.req({ url: "/ws?ticket=" + ticket, headers: { origin: "tauri://localhost" } }), u = r.gate.checkUpgrade(up);
  assert.equal(u.type, "allow", JSON.stringify(u)); assert.equal(r.gate.deviceExpiry(up), tk.expiresAt, "server.js closes the socket at this time (4440)");
  assert.equal(r.gate.wsAllowed(up, { type: "v2_term_list" }, "ws"), true);
  r.clock.now += TOKEN_MS + 1;
  assert.equal(r.gate.wsAllowed(up, { type: "v2_term_list" }, "ws"), false, "its token ran out: nothing more goes through the socket");
  const late = P.issueTicket(a.device.id, tk.expiresAt).ticket;
  assert.deepEqual(r.gate.checkUpgrade(r.req({ url: "/ws?ticket=" + late, headers: { origin: "tauri://localhost" } })), { type: "deny", status: 403 }, "a ticket fetched with a token that has run out opens nothing");
});

test("pairing: on a device's open socket a wrong CSRF token of the right length is refused, a refused Read only change is audited, and nothing goes through once its 30 days are up", (t) => {
  const { createPairing, RECONFIRM_MS, TOKEN_MS } = require("../server/devices"), { newDevice } = require("./helpers/device-client");
  for (const scope of ["full", "read"]) {
    const pdir = tmp(t); let P = null;
    const r = rig(t, { totp: true, paired: (clock) => (P = createPairing({ file: path.join(pdir, "devices.json"), now: () => clock.now, log: () => {} })) });
    const s = P.start({ name: "Tablet", os: "linux", publicKey: newDevice().publicKey }, { login: "me@example.com", device: "laptop" }), id = P.approve(s.requestId, "me@example.com", { scope }).device.id, pairedAt = r.clock.now;
    r.clock.now = pairedAt + RECONFIRM_MS - 60000;      // a minute before the 30 days are up, so the token outlives them
    const tk = P.issue(id), sock = r.req({ url: "/ws?ticket=" + P.issueTicket(id, tk.expiresAt).ticket, headers: { origin: "tauri://localhost" } }), u = r.gate.checkUpgrade(sock); assert.equal(u.type, "allow", JSON.stringify(u));
    const csrf = r.gate.csrfToken(sock), wrong = (csrf[0] === "A" ? "B" : "A") + csrf.slice(1), change = { type: "v2_term_send", id: "t1", text: "x" }, refusals = () => r.events.filter((e) => /csrf/.test(JSON.stringify(e))).length;
    assert.ok(csrf.length > 20); assert.equal(r.gate.wsAllowed(sock, { ...change, csrf }, "ws"), true);
    for (const [m, kind] of [[change, "ws"], [{ type: "in", data: "x" }, "term-ws"]]) for (const bad of [wrong, csrf.slice(1), "", undefined]) { const n = refusals(); assert.equal(r.gate.wsAllowed(sock, { ...m, csrf: bad }, kind), false, kind + " " + bad); assert.equal(refusals(), n + 1, "audited"); }

    // the change itself: by a Read only device it is refused and in the audit log, with the device's name
    const refused = () => r.events.filter((e) => e.type === "device" && e.action === "refused" && e.why === "read_only"), no = [[change, "ws"], [{ type: "in", data: "x" }, "term-ws"], [{ type: "resize", cols: 80, rows: 24 }, "term-ws"]].map(([m, kind]) => r.gate.deviceWs(sock, m, kind));
    if (scope === "full") { assert.deepEqual(no, [null, null, null]); assert.deepEqual(refused(), []); }
    else { assert.deepEqual(no.map((x) => x && x.code), ["read_only", "read_only", "read_only"]); assert.deepEqual(refused().map((e) => [e.name, e.res]), [["Tablet", "blocked"], ["Tablet", "blocked"], ["Tablet", "blocked"]]); }
    assert.equal(r.gate.deviceWs(sock, { type: "v2_term_list" }, "ws"), null); assert.equal(refused().length, scope === "read" ? 3 : 0, "a read is neither refused nor audited");

    r.clock.now = pairedAt + RECONFIRM_MS; assert.ok(tk.expiresAt > r.clock.now && TOKEN_MS > 60000, "its token has not run out");
    assert.equal(r.gate.wsAllowed(sock, { type: "v2_term_list" }, "ws"), false, "30 days: not even a read, until it is confirmed again"); assert.equal(r.gate.wsAllowed(sock, { ...change, csrf }, "ws"), false);
    assert.deepEqual(P.confirmed(id), { ok: true }); assert.equal(r.gate.wsAllowed(sock, { type: "v2_term_list" }, "ws"), true);
  }
});

test("pairing: the ticket upgrade asks the same locked and https checks as a device's HTTP requests", async (t) => {
  const { createPairing } = require("../server/devices"), { newDevice } = require("./helpers/device-client");
  const pdir = tmp(t); let P = null;
  const r = rig(t, { totp: false, httpsOrigin: "", paired: (clock) => (P = createPairing({ file: path.join(pdir, "devices.json"), now: () => clock.now, log: () => {} })) });
  const dev = newDevice(), s = P.start({ name: "L", os: "linux", publicKey: dev.publicKey }, { login: "me@example.com", device: "laptop" }), a = P.approve(s.requestId);
  const tk = P.issue(a.device.id), ticket = P.issueTicket(a.device.id, tk.expiresAt).ticket;
  assert.deepEqual(r.gate.checkUpgrade(r.req({ url: "/ws?ticket=" + ticket, headers: { origin: "tauri://localhost" } })), { type: "deny", status: 403 }, "no second factor yet: the Server is locked to devices too");
  assert.ok(r.events.some((e) => e.type === "device" && e.why === "locked"), "audited as a device refusal");
  const r2 = rig(t, { totp: true, httpsOrigin: "https://box.example.ts.net", paired: (clock) => (P = createPairing({ file: path.join(tmp(t), "devices.json"), now: () => clock.now, log: () => {} })) });
  const s2 = P.start({ name: "L", os: "linux", publicKey: newDevice().publicKey }, { login: "me@example.com", device: "laptop" }), a2 = P.approve(s2.requestId);
  const t2 = P.issueTicket(a2.device.id, P.issue(a2.device.id).expiresAt).ticket;
  assert.deepEqual(r2.gate.checkUpgrade(r2.req({ url: "/ws?ticket=" + t2, headers: { origin: "tauri://localhost" } })), { type: "deny", status: 403 }, "plain http when the Server has an https address");
  assert.ok(r2.events.some((e) => e.type === "device" && e.why === "plain_http"));
});
