// The access gate (gate.js), in process: no server, no tailscale. `whois` is a fake, the clock is injected, requests and responses are doubles.
// Covers the order of checks, the http/upgrade parity matrix, the token and loopback rules (including a non-ASCII token), /hook, the CSRF guard,
// passkey registration while locked out, the audit events and their buffering until listen, and the pages the gate serves.
// The spawn tests (stepup-http, passkey-http, terminals-http, https-redirect, v2-route) are the end-to-end checks; the last test here boots the real server for the token edge cases.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path"), net = require("net");
const { Readable } = require("stream");
const { createGate, createAuditBuffer, isLoopback, isHttps, OPEN_BEFORE_UNLOCK, PAGE_CSP } = require("../gate");
const { hotp, b32encode, clearCookie } = require("../stepup");
const { SoftAuth } = require("./softauth");
const { startServer, request, ID } = require("./helpers/server");

const TOKEN = "tok-" + "x".repeat(30), SECRET = Buffer.from("gate-test-secret-012"), T0 = Date.UTC(2026, 10, 15, 12, 0, 0);
const HOST = "127.0.0.1:8601", TSHOST = "box.tail1234.ts.net:8443", TSORIGIN = "https://" + TSHOST;
const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "gate-")); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

// o.totp: an authenticator is active. o.devices: the device allowlist. o.httpsOrigin: the plain-http redirect target. o.token: the token file's content. o.attach === false: leave the audit sink unattached.
function rig(t, o = {}) {
  const dir = tmp(t), clock = { now: T0 }, events = [];
  const tokenFile = path.join(dir, "token"), totpFile = path.join(dir, "totp");
  fs.writeFileSync(tokenFile, o.token === undefined ? TOKEN : o.token);
  if (o.totp) fs.writeFileSync(totpFile, b32encode(SECRET) + "\n");
  const whois = { "100.1.1.1": { login: "me@x.com", device: "laptop" }, "100.2.2.2": { login: "me@x.com", device: "phone2" }, "100.9.9.9": { login: "evil@x.com", device: "laptop" } };
  const gate = createGate({
    logins: ["me@x.com"], devices: o.devices || [], whois: (ip) => { if (!whois[ip]) throw new Error("not on the tailnet"); return whois[ip]; },
    tokenFile, totpFile, passkeysFile: path.join(dir, "passkeys.json"), httpsOrigin: o.httpsOrigin || "", pkHosts: o.pkHosts || [], log: () => {}, now: () => clock.now,
  });
  if (o.attach !== false) gate.audit.attach((e) => events.push(e));
  // a request double: identity headers by default (what tailscale serve adds), arriving from loopback
  const req = (over = {}) => {
    const { method = "GET", url = "/", headers = {}, remote = "127.0.0.1", body, id = true } = over;
    return Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(body)]), { method, url, socket: { remoteAddress: remote }, headers: { host: HOST, ...(id ? ID : {}), ...headers } });
  };
  const res = () => { const r = { statusCode: 200, headers: {}, body: "", done: null, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end(b) { this.body += b || ""; this.resolve(); } }; r.done = new Promise((ok) => { r.resolve = ok; }); Object.defineProperty(r, "json", { get() { try { return JSON.parse(r.body); } catch { return null; } } }); return r; };
  const cookieFor = (headers = ID) => /pi_step=[^;]+/.exec(gate.step.issue({ headers }, false))[0];
  // runs a request through checkHttp and, when allowed, serve(): resolves { d, res, served }
  const run = async (over) => { const q = req(over), s = res(), d = gate.checkHttp(q); if (d.type !== "allow") { gate.reply(s, d); return { d, res: s, served: true }; } const served = gate.serve(q, s, d); if (served) await s.done; return { d, res: s, served }; };
  const lock = (headers = ID) => { for (let i = 0; i < 5; i++) gate.step.noteFailure({ headers }); };
  return { dir, gate, clock, events, req, res, run, cookieFor, lock, blocked: () => events.filter((e) => e.type === "blocked") };
}
const J = { "content-type": "application/json", "x-pi-web": "1", "sec-fetch-site": "same-origin" };
const bearer = (tok) => ({ authorization: "Bearer " + tok });

test("check order over http: identity first (on every route), then the https redirect, then the second factor, then the route", (t) => {
  const r = rig(t, { totp: true, httpsOrigin: TSORIGIN }), EVIL = { "tailscale-user-login": "evil@x.com", "x-forwarded-for": "100.9.9.9" };
  for (const p of ["/", "/unlock", "/api/stepup", "/2fa", "/api/passkey/auth", "/manifest.json", "/ver", "/hook/x", "/api/new"]) {
    const d = r.gate.checkHttp(r.req({ url: p, headers: EVIL, id: false })); assert.equal(d.type, "deny", p); assert.equal(d.status, 403, p);
  }
  assert.ok(r.blocked().length >= 7 && r.blocked().every((e) => e.who === "evil@x.com" || e.who === "127.0.0.1"), "every refusal is audited with who it was");
  assert.deepEqual(r.gate.checkHttp(r.req({ url: "/", id: false })), { type: "deny", status: 403 }, "no identity at all (a loopback caller without the token) is refused too");

  // the https redirect: for plain http with the identity, before any second-factor question; the target is the fixed origin + the path and query
  const redir = r.gate.checkHttp(r.req({ url: "/api/x?y=1", headers: { accept: "text/html" } }));
  assert.deepEqual(redir, { type: "redirect", status: 308, location: TSORIGIN + "/api/x?y=1" });
  assert.equal(r.gate.checkHttp(r.req({ url: "/unlock" })).type, "redirect", "even the unlock page moves to https first");
  const sec = { "x-forwarded-proto": "https" };
  assert.equal(r.gate.checkHttp(r.req({ url: "/unlock", headers: sec })).route, "unlock", "over https it is served");
  const page = r.gate.checkHttp(r.req({ url: "/", headers: { ...sec, accept: "text/html" } })); assert.deepEqual(page, { type: "unlock", status: 303, location: "/unlock" });
  assert.deepEqual(r.gate.checkHttp(r.req({ url: "/api/servers", headers: sec })), { type: "locked", status: 401 });
  assert.deepEqual(r.gate.checkHttp(r.req({ url: "/", method: "POST", headers: { ...sec, accept: "text/html" } })), { type: "locked", status: 401 }, "only a GET that wants html is sent to /unlock");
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
  assert.equal(r.gate.checkHttp(r.req({ url: "/ver" })).type, "allow", "100.1.1.1 is me on the laptop");
  assert.equal(r.gate.checkHttp(r.req({ url: "/ver", headers: { "x-forwarded-for": "100.2.2.2" } })).type, "deny", "my other device is not on the list");
  assert.equal(r.gate.checkHttp(r.req({ url: "/ver", headers: { "x-forwarded-for": "100.3.3.3" } })).type, "deny", "whois failed: fail closed");
  assert.equal(r.gate.checkHttp(r.req({ url: "/ver", headers: { "x-forwarded-for": "100.9.9.9" } })).type, "deny", "that ip belongs to another login");
  const noIp = r.req({ url: "/ver" }); delete noIp.headers["x-forwarded-for"]; assert.equal(r.gate.checkHttp(noIp).type, "deny", "no ip, no way to tell the device");
  assert.equal(r.blocked().length, 4);
});

// ---- http / upgrade parity (fix 4)
test("upgrade parity: /ws and /term-ws ask the same questions as http, in the same order, and a refused identity writes the same blocked audit event", (t) => {
  const r = rig(t, { totp: true }), ORIGIN = "http://" + HOST, ck = r.cookieFor();
  let n = 0;
  for (const ident of [true, false]) for (const unlocked of [true, false]) for (const origin of [undefined, "", "null", "http://evil.example", ORIGIN]) for (const p of ["/ws", "/term-ws", "/other"]) {
    const who = ident ? ID : { "tailscale-user-login": "evil@x.com", "x-forwarded-for": "100.9.9.9" };
    const headers = { ...who, ...(unlocked && ident ? { cookie: ck } : {}), ...(origin !== undefined ? { origin } : {}) }, label = JSON.stringify({ ident, unlocked, origin, p });
    const before = r.blocked().length;
    const up = r.gate.checkUpgrade(r.req({ url: p, headers, id: false }));
    const httpD = r.gate.checkHttp(r.req({ url: "/api/probe", headers, id: false }));
    const httpAllows = httpD.type === "allow";
    assert.equal(httpAllows, ident && unlocked, "http " + label);
    assert.equal(up.type === "allow", ident && unlocked && origin === ORIGIN && p !== "/other", "upgrade " + label);
    if (up.type === "allow") assert.equal(up.route, p === "/ws" ? "ws" : "term-ws");
    const added = r.blocked().slice(before); n++;
    if (!ident) assert.deepEqual(added.map((e) => [e.who, e.why]), [["evil@x.com", "identity"], ["evil@x.com", "identity"]], "both the upgrade and the http request audit the refused identity: " + label);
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
    assert.equal(d.type, "deny"); assert.deepEqual(r.blocked().slice(before).map((e) => [e.why, e.who]), [["origin", "me@x.com"]], JSON.stringify(origin));
  }
  const before = r.blocked().length; assert.equal(r.gate.checkUpgrade(r.req({ url: "/nope", headers: { cookie: ck, origin: "http://" + HOST } })).type, "deny");
  assert.deepEqual(r.blocked().slice(before).map((e) => e.why), ["path"]);
  const ok = r.blocked().length; assert.equal(r.gate.checkUpgrade(r.req({ url: "/term-ws", headers: { cookie: ck, origin: "http://" + HOST } })).type, "allow"); assert.equal(r.blocked().length, ok, "a good upgrade writes nothing");
  // still not audited (and SECURITY.md says so): non-POST to the host's doors, malformed request lines
  const k = r.blocked().length;
  r.gate.checkHttp(r.req({ method: "GET", url: "/api/new", id: false, headers: bearer(TOKEN) })); r.gate.checkHttp(r.req({ method: "GET", url: "/hook/x", id: false, headers: bearer(TOKEN) })); r.gate.checkHttp(r.req({ url: "//" }));
  assert.equal(r.blocked().length, k);
});

test("/bridge: loopback only, the token in the query, no tailnet headers (not even an empty one); wrong, empty and non-ASCII tokens are refused without throwing", (t) => {
  const r = rig(t), up = (q, over = {}) => r.gate.checkUpgrade(r.req({ url: "/bridge" + q, id: false, ...over }));
  assert.equal(up("?token=" + TOKEN).type, "allow"); assert.equal(up("?token=" + TOKEN).route, "bridge");
  assert.equal(up("?token=" + TOKEN, { remote: "::1" }).type, "allow", "::1 is loopback");
  assert.equal(up("?token=" + TOKEN, { remote: "::ffff:127.0.0.1" }).type, "allow");
  for (const remote of ["100.1.1.1", "10.0.0.5", "::ffff:10.0.0.5", "", null]) assert.equal(up("?token=" + TOKEN, { remote }).type, "deny", "from " + remote);
  for (const q of ["", "?token=", "?token=nope", "?token=" + TOKEN + "x", "?token=" + TOKEN.slice(1), "?token=" + encodeURIComponent("€".repeat(TOKEN.length)), "?token=" + encodeURIComponent("é".repeat(TOKEN.length)), "?token=%FF%FE"]) assert.equal(up(q).type, "deny", q);
  for (const h of ["x-forwarded-for", "tailscale-user-login", "tailscale-ip"]) for (const v of ["1.2.3.4", "me@x.com", ""]) assert.equal(up("?token=" + TOKEN, { headers: { [h]: v } }).type, "deny", h + "=" + JSON.stringify(v));
  assert.ok(r.blocked().length > 0 && r.blocked().every((e) => e.why === "token"), "a refused bridge is audited as a token refusal");
});

// ---- fix 1: the token compare must not throw
test("token compare is sha256 + timingSafeEqual: a non-ASCII or oddly sized token is refused (it used to throw a RangeError and hang the request)", (t) => {
  const r = rig(t);
  // the old code compared the Strings' length, then Buffers of different byte length: these two have the right JS length and the wrong byte length
  const euro = "€".repeat(TOKEN.length), eacute = "é".repeat(TOKEN.length), pair = "😀".repeat(TOKEN.length / 2);
  assert.equal(euro.length, TOKEN.length); assert.notEqual(Buffer.byteLength(euro), TOKEN.length); assert.equal(pair.length, TOKEN.length);
  for (const bad of [euro, eacute, pair, "", " ", TOKEN + " ", TOKEN.toUpperCase(), "\u0000".repeat(TOKEN.length), "x".repeat(10000)]) {
    for (const url of ["/api/new", "/hook/h"]) {
      let d; assert.doesNotThrow(() => { d = r.gate.checkHttp(r.req({ method: "POST", url, id: false, headers: bearer(bad) })); }, JSON.stringify(bad.slice(0, 5)));
      assert.equal(d.type, "deny", url + " " + JSON.stringify(bad.slice(0, 5)));
    }
    assert.doesNotThrow(() => r.gate.tokenOk(bad)); assert.equal(r.gate.tokenOk(bad), false);
  }
  assert.equal(r.gate.tokenOk(TOKEN), true);
  assert.equal(r.gate.checkHttp(r.req({ method: "POST", url: "/api/new", id: false, headers: bearer(TOKEN) })).type, "allow");
  assert.equal(r.gate.checkHttp(r.req({ method: "POST", url: "/api/new", id: false, headers: { authorization: "bearer " + TOKEN } })).type, "deny", "the scheme is exact");
  assert.equal(r.gate.checkHttp(r.req({ method: "POST", url: "/api/new", id: false, headers: { authorization: TOKEN } })).type, "deny", "no scheme");
  // a token file that itself holds non-ASCII text works for the caller who has it
  const u = rig(t, { token: "tök€-" + "y".repeat(20) + "\n" });
  assert.equal(u.gate.checkHttp(u.req({ method: "POST", url: "/api/new", id: false, headers: bearer("tök€-" + "y".repeat(20)) })).type, "allow");
  assert.equal(u.gate.tokenOk("tok-" + "y".repeat(20)), false);
  // an empty token file means no token: "Bearer " with nothing after it must not pass
  const e = rig(t, { token: "\n" });
  for (const h of [{ authorization: "Bearer " }, { authorization: "Bearer" }, {}]) assert.equal(e.gate.checkHttp(e.req({ method: "POST", url: "/api/new", id: false, headers: h })).type, "deny", JSON.stringify(h));
  assert.equal(e.gate.tokenOk(""), false);
  // the first run makes a token file
  const f = tmp(t), file = path.join(f, "tok"); createGate({ logins: ["me@x.com"], whois() {}, tokenFile: file, totpFile: path.join(f, "t"), passkeysFile: path.join(f, "p") });
  assert.match(fs.readFileSync(file, "utf8"), /^[0-9a-f]{64}$/);
});

// ---- fix 2: one loopback rule
test("one loopback rule everywhere: 127.0.0.1, ::ffff:127.0.0.1 or ::1, and any of x-forwarded-for, tailscale-user-login, tailscale-ip (even empty) refuses", (t) => {
  const r = rig(t);
  for (const remote of ["127.0.0.1", "::ffff:127.0.0.1", "::1"]) { assert.equal(isLoopback(r.req({ id: false, remote })), true, remote); assert.equal(r.gate.checkHttp(r.req({ method: "POST", url: "/api/new", id: false, remote, headers: bearer(TOKEN) })).type, "allow", "/api/new from " + remote); assert.equal(r.gate.checkHttp(r.req({ method: "POST", url: "/hook/h", id: false, remote, headers: bearer(TOKEN) })).type, "allow", "/hook from " + remote); }
  for (const remote of ["100.1.1.1", "192.168.0.9", "::ffff:192.168.0.9", "127.0.0.2", "::2", null]) assert.equal(isLoopback(r.req({ id: false, remote })), false, String(remote));
  for (const h of ["x-forwarded-for", "tailscale-user-login", "tailscale-ip"]) for (const v of ["100.1.1.1", "me@x.com", ""]) {
    const headers = { ...bearer(TOKEN), [h]: v };
    assert.equal(isLoopback(r.req({ id: false, headers })), false, h);
    for (const url of ["/api/new", "/hook/h"]) assert.equal(r.gate.checkHttp(r.req({ method: "POST", url, id: false, headers })).type, "deny", url + " with " + h + "=" + JSON.stringify(v));
  }
  // /api/new is POST only, exact path, never the tailnet identity
  assert.equal(r.gate.checkHttp(r.req({ method: "GET", url: "/api/new", id: false, headers: bearer(TOKEN) })).type, "deny");
  assert.equal(r.gate.checkHttp(r.req({ method: "POST", url: "/api/new", headers: J })).type, "deny", "a signed-in browser cannot use /api/new: it is the host's own door");
  assert.equal(r.gate.checkHttp(r.req({ method: "POST", url: "/api/new?x=1", id: false, headers: bearer(TOKEN) })).type, "deny", "with a query it is not /api/new (and has no identity)");
});

// ---- fix 3: /hook
test("/hook: the local token, OR identity + second factor + the CSRF guard; identity alone is no longer enough", (t) => {
  const off = rig(t), on = rig(t, { totp: true });
  const hook = (r, over = {}) => r.gate.checkHttp(r.req({ method: "POST", url: "/hook/build-1", ...over }));
  // token path (the host's own tools): loopback, no tailnet headers
  const viaToken = hook(off, { id: false, headers: bearer(TOKEN) }); assert.deepEqual([viaToken.type, viaToken.route, viaToken.hook, viaToken.via], ["allow", "hook", "build-1", "token"]);
  assert.equal(hook(off, { id: false, headers: { ...bearer(TOKEN), "x-forwarded-for": "1.2.3.4" } }).type, "deny", "a forwarded request is not the host's own");
  assert.equal(hook(on, { id: false, headers: bearer(TOKEN) }).via, "token", "the token needs no second factor: it is the host's own");
  // tailnet path, second factor off: identity + the CSRF guard
  const viaTail = hook(off, { headers: J }); assert.deepEqual([viaTail.type, viaTail.via, viaTail.hook], ["allow", "tailnet", "build-1"]);
  // BEFORE this change an allowed login with no CSRF headers and no second factor got through; each missing piece now refuses
  assert.equal(hook(off, { headers: {} }).type, "deny", "identity alone (no x-pi-web, no JSON) is refused");
  assert.equal(hook(off, { headers: { ...J, "x-pi-web": "0" } }).type, "deny");
  assert.equal(hook(off, { headers: { ...J, "content-type": "text/plain" } }).type, "deny", "the guard wants JSON");
  assert.equal(hook(off, { headers: { ...J, "sec-fetch-site": "cross-site" } }).type, "deny");
  assert.equal(hook(off, { headers: { ...J, "sec-fetch-site": "same-site" } }).type, "deny");
  assert.equal(hook(off, { headers: { ...J, origin: "http://evil.example" } }).type, "deny");
  assert.equal(hook(off, { headers: { ...J, origin: "" } }).type, "deny", "an empty Origin is a refusal");
  assert.equal(hook(off, { headers: { ...J, origin: "http://" + HOST } }).type, "allow", "a matching Origin is fine");
  // with a second factor on, the cookie is needed too
  assert.deepEqual([hook(on, { headers: J }).type, hook(on, { headers: J }).status], ["deny", 403], "no cookie: refused (not 401: a webhook is not a page)");
  assert.equal(hook(on, { headers: { ...J, cookie: on.cookieFor() } }).via, "tailnet");
  assert.equal(hook(on, { headers: { ...J, cookie: on.cookieFor(), "x-pi-web": "" } }).type, "deny", "cookie but no CSRF header");
  assert.equal(hook(on, { headers: { ...J, cookie: on.cookieFor({ ...ID, "x-forwarded-for": "100.2.2.2" }) } }).type, "deny", "someone else's cookie");
  // unknown login, wrong method, odd names
  assert.equal(hook(off, { id: false, headers: { ...J, "tailscale-user-login": "evil@x.com", "x-forwarded-for": "100.9.9.9" } }).type, "deny");
  assert.ok(off.blocked().some((e) => e.who === "evil@x.com" && e.why === "identity"), "the refused login is audited");
  assert.ok(on.blocked().some((e) => e.why === "stepup"), "a signed-in caller refused for the second factor is audited as such");
  // the true reason: unlocked, but the CSRF guard failed, is "csrf" (not "stepup"); second factor missing stays "stepup", even when the guard would also fail
  const n0 = on.blocked().length;
  hook(on, { headers: { ...J, cookie: on.cookieFor(), "x-pi-web": "" } }); hook(on, { headers: { ...J, cookie: on.cookieFor(), origin: "http://evil.example" } }); hook(on, { headers: { ...J, cookie: on.cookieFor(), "content-type": "text/plain" } });
  assert.deepEqual(on.blocked().slice(n0).map((e) => e.why), ["csrf", "csrf", "csrf"], "the second factor was fine, the guard failed");
  const n1 = on.blocked().length; hook(on, { headers: {} });
  assert.deepEqual(on.blocked().slice(n1).map((e) => e.why), ["stepup"], "no cookie is a second-factor refusal first");
  for (const method of ["GET", "PUT", "DELETE"]) assert.equal(hook(off, { method, id: false, headers: bearer(TOKEN) }).type, "deny", method);
  assert.equal(off.gate.checkHttp(off.req({ method: "POST", url: "/hook/" + "a".repeat(41), id: false, headers: bearer(TOKEN) })).type, "deny", "name too long: not a hook route (and no identity)");
  assert.equal(off.gate.checkHttp(off.req({ method: "POST", url: "/hook/a.b", id: false, headers: bearer(TOKEN) })).type, "deny");
  assert.equal(off.gate.checkHttp(off.req({ method: "POST", url: "/hook/ok?x=1", id: false, headers: bearer(TOKEN) })).hook, "ok", "a query string is allowed");
});

// ---- fix 5: Origin ""
test("writeAllowed and formSameOrigin: a present Origin must name this host (empty counts as present, and refused); no Origin is left to the other gates", (t) => {
  const r = rig(t), w = (headers) => r.gate.writeAllowed(r.req({ headers, id: false }));
  assert.equal(w(J), true, "no Origin at all: a non-browser caller with the header");
  assert.equal(w({ ...J, origin: "http://" + HOST }), true);
  assert.equal(w({ ...J, origin: "" }), false, "Origin: (empty) used to count as absent");
  assert.equal(w({ ...J, origin: "null" }), false); assert.equal(w({ ...J, origin: "http://evil.example" }), false); assert.equal(w({ ...J, origin: "not a url" }), false);
  assert.equal(w({ ...J, origin: "file://" , host: "" }), false, "an empty Host cannot match an Origin that has no host either");
  assert.equal(w({ ...J, origin: "http://" + HOST, "sec-fetch-site": "same-origin" }), true);
  for (const sfs of ["cross-site", "same-site", "none", ""]) assert.equal(w({ ...J, "sec-fetch-site": sfs }), false, "sec-fetch-site=" + JSON.stringify(sfs));
  assert.equal(w({ ...J, "x-pi-web": "2" }), false); assert.equal(w({ ...J, "content-type": "application/jsonx" }), true, "(the type test is a prefix match, as before)"); assert.equal(w({ ...J, "content-type": "text/plain" }), false);
  assert.equal(r.gate.writeAllowed(r.req({ headers: { ...J, "content-type": "text/plain" } }), /^text\/plain/), true, "a caller can name another type");

  const f = (headers) => r.gate.formSameOrigin(r.req({ headers, id: false }));
  assert.equal(f({}), true); assert.equal(f({ origin: "http://" + HOST }), true); assert.equal(f({ origin: "" }), false); assert.equal(f({ origin: "http://evil.example" }), false);
  assert.equal(f({ origin: "null" }), false, "null with nothing vouching for it"); assert.equal(f({ origin: "null", "sec-fetch-site": "same-origin" }), true, "null + same-origin is a real browser form post");
  assert.equal(f({ origin: "null", "sec-fetch-site": "cross-site" }), false); assert.equal(f({ "sec-fetch-site": "same-site" }), false);
  assert.equal(isHttps(r.req({ headers: { "x-forwarded-proto": "https" } })), true); assert.equal(isHttps(r.req({ headers: { "x-forwarded-proto": "https, http" } })), true); assert.equal(isHttps(r.req({ headers: { "x-forwarded-proto": "http, https" } })), false); assert.equal(isHttps(r.req()), false);
});

// ---- fix 6: passkey register while locked
test("passkey: registering (and asking to register) is refused while this caller is locked out, then works once the lock has run out", async (t) => {
  const r = rig(t, { totp: true }), a = new SoftAuth(), H = { ...J, host: TSHOST, origin: TSORIGIN, "x-forwarded-proto": "https", cookie: r.cookieFor() };
  const post = (p, body, extra = {}) => r.run({ method: "POST", url: "/api/passkey/" + p, headers: { ...H, ...extra }, body: JSON.stringify(body || {}) });
  const o = await post("reg-options"); assert.equal(o.res.statusCode, 200); assert.ok(o.res.json.challenge);
  const body = a.create(o.res.json, TSORIGIN);
  r.lock(); assert.ok(r.gate.step.lockedFor({ headers: ID }) > 0);
  // locked: nothing is registered and no challenge is handed out
  const refused = await post("register", body); assert.equal(refused.res.statusCode, 429); assert.match(refused.res.json.error, /Too many failed attempts/);
  assert.equal((await post("reg-options")).res.statusCode, 429); assert.equal(r.gate.passkeys.list().length, 0, "nothing was stored while locked"); assert.equal(r.gate.passkeys.enabled(), false);
  assert.equal(r.events.filter((e) => e.type === "passkey_registered").length, 0);
  // the lock runs out (5 minutes): the same challenge still works and the passkey is stored
  r.clock.now += 5 * 60 * 1000 + 1000;
  const ok = await post("register", body); assert.equal(ok.res.statusCode, 200, ok.res.body); assert.equal(ok.res.json.ok, true);
  assert.equal(r.gate.passkeys.list().length, 1); assert.ok(r.gate.passkeys.enabled());
  assert.ok(/pi_step=/.test(String(ok.res.headers["set-cookie"])), "a fresh cookie comes with it");
  assert.equal(r.gate.step.valid(r.req({ headers: { cookie: H.cookie } })), false, "adding a passkey changes the cookie key: the old cookie is dead (STEP.refresh)");
  assert.deepEqual(r.events.filter((e) => e.type === "passkey_registered").map((e) => [e.name, e.count]), [["Passkey 1", 1]]);
  // the other passkey calls were already refused while locked
  r.lock(); const cookie2 = /pi_step=[^;]+/.exec(String(ok.res.headers["set-cookie"]))[0];
  const ao = await r.run({ method: "POST", url: "/api/passkey/auth-options", headers: { ...H, cookie: cookie2 }, body: "{}" }); assert.equal(ao.res.statusCode, 429);
  const au = await r.run({ method: "POST", url: "/api/passkey/auth", headers: { ...H, cookie: cookie2 }, body: "{}" }); assert.equal(au.res.statusCode, 429);
  // not on a tailnet https name, not a POST, not guarded: refused before anything is read
  r.clock.now += 6 * 60 * 1000;
  assert.equal((await post("reg-options", {}, { host: "evil.example.com", origin: "https://evil.example.com", cookie: cookie2 })).res.statusCode, 400, "a Host that is not *.ts.net or listed cannot pick the RP id");
  assert.equal((await r.run({ method: "GET", url: "/api/passkey/auth-options", headers: { ...H, cookie: cookie2 } })).res.statusCode, 405);
  assert.equal((await post("reg-options", {}, { "x-pi-web": "", cookie: cookie2 })).res.statusCode, 403);
  assert.equal((await post("reg-options", {}, { origin: "", cookie: cookie2 })).res.statusCode, 403, "an empty Origin is refused here too");
  assert.equal((await post("nope", {}, { cookie: cookie2 })).res.statusCode, 404);
  // remove: audited, and the cookie key changes again
  const gone = await post("remove", { id: a.id }, { cookie: cookie2 }); assert.equal(gone.res.statusCode, 200); assert.equal(r.gate.passkeys.list().length, 0);
  assert.deepEqual(r.events.filter((e) => e.type === "passkey_removed").map((e) => [e.count, e.ident]), [[0, "me@x.com|100.1.1.1"]]);
  const cookie3 = /pi_step=[^;]+/.exec(String(gone.res.headers["set-cookie"]))[0];
  assert.equal((await post("reg-options", {}, { cookie: cookie2 })).res.statusCode, 401, "the cookie from before the removal no longer fits");
  assert.equal((await post("remove", { id: "nothing" }, { cookie: cookie3 })).res.statusCode, 400);
});

test("passkey sign-in through the gate: a good assertion unlocks (event with the passkey's name), a bad one counts as a failure", async (t) => {
  const r = rig(t, { totp: true }), a = new SoftAuth(), H = { ...J, host: TSHOST, origin: TSORIGIN, "x-forwarded-proto": "https" }, ck = r.cookieFor();
  const post = (p, body, extra = {}) => r.run({ method: "POST", url: "/api/passkey/" + p, headers: { ...H, ...extra }, body: JSON.stringify(body) });
  const ro = await post("reg-options", {}, { cookie: ck }); const rg = await post("register", a.create(ro.res.json, TSORIGIN), { cookie: ck }); assert.equal(rg.res.statusCode, 200);
  const none = await post("auth-options", {}); assert.equal(none.res.statusCode, 200, "open before the second factor");
  const ok = await post("auth", a.get(none.res.json, TSORIGIN)); assert.equal(ok.res.statusCode, 200, ok.res.body); assert.match(String(ok.res.headers["set-cookie"]), /^pi_step=\d+\./);
  assert.deepEqual(r.events.filter((e) => e.type === "unlocked").map((e) => [e.method, e.name, e.ident]), [["passkey", "Passkey 1", "me@x.com|100.1.1.1"]]);
  const o2 = await post("auth-options", {}); const bad = a.get(o2.res.json, TSORIGIN); bad.response.signature = Buffer.alloc(70, 1).toString("base64url");
  const no = await post("auth", bad); assert.equal(no.res.statusCode, 401); assert.equal(r.gate.step.lockedFor({ headers: ID }), 0, "one failure is not a lockout"); r.lock(); assert.ok(r.gate.step.lockedFor({ headers: ID }) > 0);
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
  r.gate.checkHttp(r.req({ url: "/", headers: { "tailscale-user-login": "evil@x.com", "x-forwarded-for": "100.9.9.9" }, id: false }));
  for (let i = 0; i < 5; i++) r.gate.step.noteFailure({ headers: ID });
  assert.equal(r.events.length, 0, "nothing attached yet");
  r.gate.audit.attach((e) => r.events.push(e));
  assert.deepEqual(r.events.map((e) => e.type), ["blocked", "lockout"], "in the order they happened");
});

test("typed events: a code unlocks, the first code of a pending secret enrols (and is NOT an unlock), lockouts, revoke-all, and /2fa actions are all emitted", async (t) => {
  const r = rig(t, { totp: true }), q = { headers: ID }, code = (s = SECRET, d = 0) => hotp(s, Math.floor(r.clock.now / 30000) + d);
  assert.deepEqual(r.gate.step.attempt(q, code()), { ok: true });
  assert.deepEqual(r.events, [{ type: "unlocked", ident: "me@x.com|100.1.1.1", method: "code", name: "" }]);
  r.events.length = 0;
  // enrolling a replacement: /2fa creates a pending secret (audited), its first code replaces the old one but is not an unlock
  const ck = r.cookieFor();
  const mk = await r.run({ method: "POST", url: "/2fa", headers: { "content-type": "application/x-www-form-urlencoded", cookie: ck }, body: "action=reset" }); assert.equal(mk.res.statusCode, 200);
  assert.deepEqual(r.events, [{ type: "pending_secret", action: "reset", ident: "me@x.com|100.1.1.1" }]);
  const next = require("../stepup").b32decode(fs.readFileSync(path.join(r.dir, "totp.pending"), "utf8").trim()); r.gate.step.refresh();
  r.clock.now += 31000; r.events.length = 0;
  assert.deepEqual(r.gate.step.attempt({ headers: ID }, code(next)), { ok: true });
  assert.deepEqual(r.events, [{ type: "totp_enrolled", ident: "me@x.com|100.1.1.1", replaced: true }], "the first code of the new secret is an enrolment, not an unlock");
  assert.ok(!r.events.some((e) => e.type === "unlocked"));
  const cn = await r.run({ method: "POST", url: "/2fa", headers: { "content-type": "application/x-www-form-urlencoded", cookie: r.cookieFor() }, body: "action=cancel" }); assert.equal(cn.res.statusCode, 200);
  assert.equal(r.events.at(-1).type, "pending_secret"); assert.equal(r.events.at(-1).action, "cancel");
  // lockouts: 5 failures from one caller, 20 from anywhere
  r.events.length = 0; for (let i = 0; i < 5; i++) r.gate.step.noteFailure({ headers: { "tailscale-user-login": "a@x.com", "x-forwarded-for": "100.7.7.7" } });
  assert.deepEqual(r.events, [{ type: "lockout", ident: "a@x.com|100.7.7.7" }]);
  r.events.length = 0; for (let i = 0; i < 25; i++) r.gate.step.noteFailure({ headers: { "tailscale-user-login": "b" + i + "@x.com", "x-forwarded-for": "100.8.8." + i } });
  assert.ok(r.events.filter((e) => e.type === "global_lockout").length >= 1, "past 20 failures from anywhere the global lock is reported"); assert.ok(r.gate.step.lockedFor({ headers: ID }) > 0);
  r.events.length = 0; r.gate.step.revokeAll(); assert.deepEqual(r.events, [{ type: "revoke_all" }]);
  // a sink that throws must never break step-up
  const s2 = rig(t, { totp: true }); s2.gate.audit.attach(() => { throw new Error("sink"); }); assert.deepEqual(s2.gate.step.attempt({ headers: ID }, hotp(SECRET, Math.floor(s2.clock.now / 30000))), { ok: true });
});

test("stepup helpers: clearCookie is the one place the cookie is cleared, refresh() re-reads the files, needsFreshCode() is true only with an active authenticator", (t) => {
  assert.equal(clearCookie(false), "pi_step=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0"); assert.equal(clearCookie(true), "pi_step=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0; Secure");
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
  const ok = await r.run({ method: "POST", url: "/unlock", headers: F, body: "code=" + code() }); assert.equal(ok.res.statusCode, 303); assert.equal(ok.res.headers.location, "/"); assert.match(String(ok.res.headers["set-cookie"]), /^pi_step=\d+\..*HttpOnly; SameSite=Strict/); assert.ok(!/Secure/.test(ok.res.headers["set-cookie"]));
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
test("on the real server: odd tokens get a plain 403 (the request used to hang), /bridge follows the same rule, /hook needs more than an identity", async (t) => {
  const s = await startServer(t, { prefix: "piweb-gate-" }), token = "tok-" + "x".repeat(30);
  const post = (p, headers, body = "{}") => request(s.port, "POST", p, headers, body);
  const evil = { authorization: "Bearer " + "é".repeat(token.length) };                   // right length in characters, wrong in bytes: the old compare threw here
  for (const p of ["/api/new", "/hook/h"]) { const r = await Promise.race([post(p, evil), new Promise((ok) => setTimeout(() => ok({ status: "hung" }), 4000))]); assert.equal(r.status, 403, p + " must answer, not hang"); }
  assert.equal((await post("/api/new", { authorization: "Bearer " + token, "content-type": "application/json" }, JSON.stringify({ cwd: s.home, message: "" }))).status !== 403, true, "the right token still gets in");
  assert.equal((await post("/api/new", { authorization: "Bearer " + token, "x-forwarded-for": "100.1.1.1" })).status, 403, "forwarded: not the host's own");
  assert.equal((await post("/api/new", { authorization: "Bearer " + token, "tailscale-ip": "100.1.1.1" })).status, 403, "tailscale-ip counts too (it used to count for /api/new only)");
  assert.equal(await rawUpgrade(s.port, "/bridge?token=" + encodeURIComponent("€".repeat(token.length))), "HTTP/1.1 403 Forbidden");
  assert.equal(await rawUpgrade(s.port, "/bridge?token=" + token + "x"), "HTTP/1.1 403 Forbidden");
  assert.equal(await rawUpgrade(s.port, "/bridge?token=" + token, { "tailscale-ip": "100.1.1.1" }), "HTTP/1.1 403 Forbidden", "any tailnet header refuses the bridge");
  assert.match(await rawUpgrade(s.port, "/bridge?token=" + token), /^HTTP\/1\.1 101/);
  // /hook: an identity alone used to be enough; now it needs the CSRF headers (the second factor is off on this server)
  assert.equal((await s.req("POST", "/hook/nothing", {}, "{}")).status, 403, "identity alone is refused");
  const viaConsole = await s.req("POST", "/hook/nothing", { "content-type": "application/json", "x-pi-web": "1", "sec-fetch-site": "same-origin" }, "{}");
  assert.notEqual(viaConsole.status, 403, "identity + CSRF guard reaches the workflow (404 or 202 depending on whether a workflow listens)");
  assert.equal((await post("/hook/nothing", { authorization: "Bearer " + token })).status !== 403, true, "the token reaches the workflow");
  // the identity gate still comes first on a ws upgrade, and the refusal is in the audit log once unlocked state is on; here: a refused upgrade just answers 403
  assert.equal(await rawUpgrade(s.port, "/ws", { "tailscale-user-login": "evil@x.com", "x-forwarded-for": "100.9.9.9", Origin: "http://127.0.0.1:" + s.port }), "HTTP/1.1 403 Forbidden");
  assert.equal(await rawUpgrade(s.port, "/ws", { ...ID, Origin: "" }), "HTTP/1.1 403 Forbidden", "an empty Origin is refused on ws");
  assert.match(await rawUpgrade(s.port, "/ws", { ...ID, Origin: "http://127.0.0.1:" + s.port }), /^HTTP\/1\.1 101/);
});

test("on the real server with a second factor: /hook from the console also needs the unlock cookie, and refusals reach the audit log", async (t) => {
  const s = await startServer(t, { prefix: "piweb-gate2-", setup(home) { fs.writeFileSync(path.join(home, "totp"), b32encode(SECRET) + "\n"); } });
  const H = { "content-type": "application/json", "x-pi-web": "1", "sec-fetch-site": "same-origin" };
  assert.equal((await s.req("POST", "/hook/nothing", H, "{}")).status, 403, "locked: the console without a cookie gets a 403, not a page");
  assert.equal((await request(s.port, "POST", "/hook/nothing", { "tailscale-user-login": "evil@x.com", "x-forwarded-for": "100.9.9.9", ...H }, "{}")).status, 403);
  assert.equal((await request(s.port, "GET", "/api/projects", { "tailscale-user-login": "evil@x.com", "x-forwarded-for": "100.9.9.9" })).status, 403);
  const un = await s.req("POST", "/unlock", { "content-type": "application/x-www-form-urlencoded" }, "code=" + hotp(SECRET, Math.floor(Date.now() / 30000))), cookie = String(un.headers["set-cookie"]).split(";")[0];
  assert.notEqual((await s.req("POST", "/hook/nothing", { ...H, cookie }, "{}")).status, 403, "unlocked + CSRF guard reaches the workflow");
  const audit = (await s.req("GET", "/api/v2/security", { cookie })).json.audit.map((e) => e.res + "|" + e.what + "|" + e.who);
  assert.ok(audit.some((a) => /^blocked\|Request refused: second factor not passed\|me@x.com$/.test(a)), "the locked hook call: " + audit.join("; "));
  assert.ok(audit.some((a) => /^blocked\|Sign-in from an unknown device or login\|evil@x.com$/.test(a)), "the stranger: " + audit.join("; "));
});

// PR 6's swap route (POST /api/v2/term/<id>/swap, reason user or guard from the browser) is an /api/v2 route, so it sits behind the whole gate.
test("on the real server: the terminal swap route keeps identity, second factor and the CSRF guard (both reasons)", async (t) => {
  const s = await startServer(t, { prefix: "piweb-gate3-", setup(home) { fs.writeFileSync(path.join(home, "totp"), b32encode(SECRET) + "\n"); } });
  const swap = (headers, body) => s.req("POST", "/api/v2/term/t1/swap", headers, JSON.stringify(body || { to: "work" }));
  const stranger = { "tailscale-user-login": "evil@x.com", "x-forwarded-for": "100.9.9.9" };
  assert.equal((await request(s.port, "POST", "/api/v2/term/t1/swap", { ...stranger, ...J }, "{}")).status, 403, "unknown login");
  assert.equal((await swap(J)).status, 401, "locked: the console without the unlock cookie");
  const un = await s.req("POST", "/unlock", { "content-type": "application/x-www-form-urlencoded" }, "code=" + hotp(SECRET, Math.floor(Date.now() / 30000))), cookie = String(un.headers["set-cookie"]).split(";")[0];
  for (const reason of ["user", "guard"]) {
    const body = { to: "work", reason };
    assert.equal((await swap({ cookie }, body)).status, 403, reason + ": unlocked but no CSRF headers");
    assert.equal((await swap({ ...J, cookie, origin: "" }, body)).status, 403, reason + ": empty Origin");
    assert.equal((await swap({ ...J, cookie, origin: "http://evil.example" }, body)).status, 403, reason + ": cross-origin");
    assert.equal((await swap({ ...J, cookie, "sec-fetch-site": "cross-site" }, body)).status, 403, reason + ": cross-site");
  }
  const ok = await swap({ ...J, cookie }); assert.equal(ok.status, 404, ok.body); assert.equal(ok.json.code, "no_such_terminal", "unlocked + guard: it reaches the bridge");
  assert.equal((await swap({ ...J, cookie }, { to: "work", reason: "bogus" })).status, 400);
});
