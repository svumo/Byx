// The release gate for the open-source Byx: every fix in docs/SECURITY-FIXES.md has a test here, named SG-n. Nothing is marked FIXED in that file without one passing.
//   SG-1  identity headers are checked with `tailscale whois` and only trusted on the loopback tailscale-serve path; child processes get a scrubbed environment
//   SG-2  a second factor is mandatory; the first one is set up only from this computer (loopback) with a one-time token printed in the server console, or from a terminal on it (--enrol)
//   SG-3  CSRF: an unlocked session AND a per-session token for every write (HTTP and WebSocket)
//   SG-4  lockout and rate limit are keyed on the VERIFIED identity plus device, not on headers anyone can type
//   SG-5  the panic switch and a new authenticator QR need a fresh code; the audit log never holds a secret, a code or a token
//   SG-11 BYX_ALLOW_BYPASS and BYX_AUTO_TRUST are off by default and bypass permission modes cannot be chosen unless the host opts in
// Plus: every HTTP route and WebSocket upgrade is behind the gate, security headers, upload limits, no shell strings in child_process.
//   SG-6  one ACL helper (secure-file.js: icacls on Windows, chmod 600 elsewhere) for every secret file and the data folder; SG-6b no ssh private-key upload, no dead install()/run()
//   SG-7  the live browser blocks private/loopback/link-local/tailnet targets (every navigation, every redirect hop, after DNS), debugging port, chrome:/file:/devtools:, pre-approves read-only tools only
//   SG-8  ssh servers are contacted on demand only (no background polling)
//   SG-9  the Files tab deny-list: case-insensitive, per path segment, secrets, browser profiles, Byx data dir, link/junction escapes
//   SG-10 custom providers: no SSRF in base URLs (same helper as SG-7), keys stored through the ACL helper and never returned
//   XSS   every innerHTML in the page code goes through the escape helper

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path"), net = require("net"), cp = require("child_process");
const { Readable } = require("stream");
const { startServer, request, wsConnect, ID } = require("./helpers/server");
const { hotp, b32decode, b32encode, createStepUp } = require("../server/stepup");
const { createGate } = require("../server/gate");
const { createSecurity } = require("../v2/security");
const { scrubEnv } = require("../server/child-env");
const { createTerminals, cleanEnv } = require("../server/terminals");
const { routesOf } = require("./helpers/routes");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
// Source files are JavaScript and, under src/, TypeScript that Node runs by type stripping. Every source scan below reads both, so nothing escapes the gate by moving to .ts.
const SOURCE = /\.[cm]?[jt]s$/;
// everything the engine runs that can register a route or read a body: server/, v2/ (its folders too) and the TypeScript under src/
const ENGINE = () => ["server", "v2"].flatMap((d) => fs.readdirSync(path.join(ROOT, d), { recursive: true }).map((n) => d + "/" + String(n).replace(/\\/g, "/")).filter((n) => SOURCE.test(n))).concat(srcTs());
const srcTs = () => { const out = []; const walk = (d) => { for (const e of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) { const r = d + "/" + e.name; if (e.isDirectory()) walk(r); else if (/\.[cm]?ts$/.test(e.name)) out.push(r); } }; walk("src"); return out; };
const step = () => Math.floor(Date.now() / 30000);
const codeFor = (secret, off = 0) => hotp(secret, step() + off);
const FORM = { "content-type": "application/x-www-form-urlencoded" };
const WRITE = (csrf, extra = {}) => ({ "content-type": "application/json", "x-byx": "1", "x-csrf-token": csrf, "sec-fetch-site": "same-origin", ...extra });
const tmp = (t, p = "sg-") => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// "open" | "refused" | "closed:<code>"
const wsTry = (port, p, o = {}) => new Promise((resolve) => {
  const ws = wsConnect(port, p, o); let opened = false;
  ws.on("open", () => { opened = true; ws.close(); }); ws.on("close", (code) => resolve(opened ? (code === 1005 || code === 1000 ? "open" : "closed:" + code) : "refused"));
  ws.on("error", () => {}); ws.on("unexpected-response", () => resolve("refused"));
});
const wsClosedWith = (port, p, o = {}) => new Promise((resolve) => {      // stays open until the server closes it; resolves the code
  const ws = wsConnect(port, p, o); let opened = false;
  ws.on("open", () => { opened = true; }); ws.on("close", (code) => resolve(opened ? "closed:" + code : "refused"));
  ws.on("error", () => {}); ws.on("unexpected-response", () => resolve("refused"));
});

// ===================================================================================================== SG-1
const mkReq = (login, xff, { remote = "127.0.0.1", extra = {} } = {}) => ({ headers: { ...(login ? { "tailscale-user-login": login } : {}), ...(xff ? { "x-forwarded-for": xff } : {}), ...extra }, socket: { remoteAddress: remote } });

test("SG-1: an identity header is believed only when tailscale whois agrees, and only on the loopback tailscale-serve path (unit)", () => {
  const { makeAuth, peerIp } = require("../server/auth");
  const WHO = { "100.1.1.1": { login: "me@example.com", device: "Laptop.example.ts.net." }, "100.9.9.9": { login: "evil@example.com", device: "x" } };
  const calls = []; let clock = 1000;
  const mk = (o = {}) => makeAuth({ logins: ["me@example.com"], whois: (ip) => { calls.push(ip); if (!WHO[ip]) throw new Error("no match"); return WHO[ip]; }, now: () => clock, ...o });
  const A = mk();
  assert.deepEqual(A.identity(mkReq("me@example.com", "100.1.1.1")), { login: "me@example.com", device: "laptop", ip: "100.1.1.1" }, "a real peer with the header that whois confirms");
  assert.equal(A(mkReq("ME@EXAMPLE.COM", "100.1.1.1")), true, "login case does not matter");
  // forged headers
  assert.equal(A(mkReq("me@example.com", "100.9.9.9")), false, "the header says me, whois says the address is evil@example.com");
  assert.equal(A(mkReq("me@example.com", "100.7.7.7")), false, "an address whois does not know");
  assert.equal(A(mkReq("me@example.com", "")), false, "no X-Forwarded-For: nobody to look up");
  assert.equal(A(mkReq("", "100.1.1.1")), false, "no login header");
  assert.equal(A(mkReq("evil@example.com", "100.9.9.9")), false, "a login that is not on the list, even when whois agrees");
  // the proxy appends the real peer LAST; whatever the client put in front is ignored
  assert.equal(A(mkReq("me@example.com", "100.9.9.9, 100.1.1.1")), true, "last entry is the proxy's");
  assert.equal(A(mkReq("me@example.com", "100.1.1.1, 100.9.9.9")), false, "a client cannot hide behind a good address placed first");
  assert.equal(peerIp(mkReq("me@example.com", "100.1.1.1, nonsense")), "", "a last entry that is not an IP is no identity");
  for (const bad of ["--help", "100.1.1.1; calc", "$(id)", "100.1.1.1\r\nx", "1.2.3", "../../etc/passwd"]) { const n = calls.length; assert.equal(A(mkReq("me@example.com", bad)), false, bad); assert.equal(calls.length, n, "whois is never run for " + JSON.stringify(bad)); }
  // not the local proxy
  const n0 = calls.length;
  assert.equal(A(mkReq("me@example.com", "100.1.1.1", { remote: "100.64.0.5" })), false, "identity headers on a connection from the network");
  assert.equal(A(mkReq("me@example.com", "100.1.1.1", { remote: "192.168.1.20" })), false);
  assert.equal(A(mkReq("me@example.com", "100.1.1.1", { remote: "::ffff:10.0.0.9" })), false);
  assert.equal(A({ headers: mkReq("me@example.com", "100.1.1.1").headers }), false, "no socket at all");
  assert.equal(calls.length, n0, "no lookup for a connection that is not from loopback");
  assert.equal(A(mkReq("me@example.com", "100.1.1.1", { remote: "::1" })), true); assert.equal(A(mkReq("me@example.com", "100.1.1.1", { remote: "::ffff:127.0.0.1" })), true);
  assert.equal(A(mkReq("me@example.com", "100.1.1.1", { extra: { "tailscale-funnel-request": "?1" } })), false, "Tailscale Funnel = the public internet");
  assert.equal(A(mkReq("me@example.com", "100.1.1.1", { extra: { "tailscale-funnel-request": "" } })), false, "even an empty Funnel header");
  // devices
  const D = mk({ devices: ["phone"] }); assert.equal(D(mkReq("me@example.com", "100.1.1.1")), false, "device allowlist: laptop is not phone");
  assert.equal(mk({ devices: ["LAPTOP.example.ts.net"] })(mkReq("me@example.com", "100.1.1.1")), true);
  // cache: one lookup per address per minute; a failure is remembered for a shorter time, then asked again
  calls.length = 0; const C = mk(); for (let i = 0; i < 5; i++) C(mkReq("me@example.com", "100.1.1.1")); assert.deepEqual(calls, ["100.1.1.1"], "a burst costs one lookup");
  clock += 61000; C(mkReq("me@example.com", "100.1.1.1")); assert.equal(calls.length, 2, "asked again after a minute");
  calls.length = 0; for (let i = 0; i < 3; i++) C(mkReq("me@example.com", "100.5.5.5")); assert.equal(calls.length, 1, "a failure is cached too");
  clock += 11000; C(mkReq("me@example.com", "100.5.5.5")); assert.equal(calls.length, 2, "a failure is retried after ten seconds");
  // a whois that throws or returns junk fails closed
  assert.equal(makeAuth({ logins: ["me@example.com"], whois: () => { throw new Error("boom"); } })(mkReq("me@example.com", "100.1.1.1")), false);
  assert.equal(makeAuth({ logins: ["me@example.com"], whois: () => ({}) })(mkReq("me@example.com", "100.1.1.1")), false);
  assert.equal(makeAuth({ logins: ["me@example.com"], whois: () => null })(mkReq("me@example.com", "100.1.1.1")), false);
  assert.equal(makeAuth({ logins: ["me@example.com"], whois: () => ({ login: "", device: "d" }) })(mkReq("", "100.1.1.1")), false);
  assert.equal(makeAuth({ logins: [], whois: () => WHO["100.1.1.1"] })(mkReq("me@example.com", "100.1.1.1")), false, "an empty allowlist lets nobody in");
});

test("SG-1: the real whois call is `tailscale whois --json <ip>` through execFile (no shell), with a scrubbed environment", (t) => {
  const real = cp.execFileSync, calls = [];
  const authPath = require.resolve("../server/auth");
  t.after(() => { cp.execFileSync = real; delete require.cache[authPath]; });
  cp.execFileSync = (file, args, opts) => { calls.push({ file, args, opts }); return JSON.stringify({ Node: { ComputedName: "pc", Name: "pc.example.ts.net." }, UserProfile: { LoginName: "Me@example.com" } }); };
  delete require.cache[authPath];
  const { tailscaleWhois } = require("../server/auth");
  const env = { PATH: "p", SystemRoot: "C:\\Windows", BYX_SECRET_THING: "1", BYX_ALLOWED: "me@example.com", TS_AUTHKEY: "tskey-xyz", TAILSCALE_AUTHKEY: "x", TOTP_SECRET: "x", NODE_ENV: "production", BYX_WHOIS_STUB: "C:\\evil.js" };
  assert.deepEqual(tailscaleWhois("100.1.1.1", "C:\\ts dir\\tailscale.exe", env), { login: "me@example.com", device: "pc" });
  assert.equal(calls.length, 1); const c = calls[0];
  assert.equal(c.file, "C:\\ts dir\\tailscale.exe", "the binary is the first argument, not part of a command line"); assert.deepEqual(c.args, ["whois", "--json", "100.1.1.1"]);
  assert.ok(!c.opts.shell, "no shell"); assert.ok(c.opts.timeout > 0 && c.opts.timeout <= 5000, "a timeout, so a hung tailscale cannot hang a request");
  for (const k of ["BYX_SECRET_THING", "BYX_ALLOWED", "TS_AUTHKEY", "TAILSCALE_AUTHKEY", "TOTP_SECRET", "BYX_WHOIS_STUB"]) assert.equal(c.opts.env[k], undefined, k + " is not passed to tailscale");
  assert.equal(c.opts.env.PATH, "p"); assert.equal(c.opts.env.SystemRoot, "C:\\Windows", "what a program needs to start is kept");
  assert.throws(() => tailscaleWhois("100.1.1.1; calc", "x", env), /not an IP/); assert.throws(() => tailscaleWhois("--version", "x", env)); assert.equal(calls.length, 1, "a bad address never reaches the process");
  // the stub that stands in for tailscale in tests: honoured ONLY when NODE_ENV=test
  tailscaleWhois("100.1.1.1", "tailscale", { ...env, BYX_WHOIS_STUB: undefined });
  assert.equal(calls[1].file, "tailscale", "no NODE_ENV=test: the real binary is used even though BYX_WHOIS_STUB is set");
  tailscaleWhois("100.1.1.1", "tailscale", { ...env, NODE_ENV: "test", BYX_WHOIS_STUB: "C:\\stub.js" });
  assert.equal(calls[2].file, process.execPath); assert.deepEqual(calls[2].args.slice(0, 1), ["C:\\stub.js"]);
  tailscaleWhois("100.1.1.1", "tailscale", { ...env, NODE_ENV: "production", BYX_WHOIS_STUB: "C:\\stub.js" });
  assert.equal(calls[3].file, "tailscale", "NODE_ENV=production ignores the stub");
});

test("SG-1: the child environment is scrubbed: a process Byx starts (claude, copilot, ssh, git, chrome, tailscale) never sees Byx's own settings or secrets", () => {
  const base = { PATH: "p", SystemRoot: "C:\\Windows", USERPROFILE: "C:\\u", BYX_ALLOW_BYPASS: "1", BYX_AUTO_TRUST: "1", BYX_X: "1", byx_lower: "1", BYX_ALLOWED: "a", BYX_TOTP: "f", BYX_TERMINAL_STOP: "1", TAILSCALE_BIN: "x", TS_AUTHKEY: "k", TS_AUTH_KEY: "k", MY_TOTP_SEED: "s", PASSKEY_FILE: "f", SETUP_TOKEN: "t", CSRF_KEY: "k", ANTHROPIC_API_KEY: "kept-here-dropped-elsewhere" };
  const out = scrubEnv(base);
  for (const k of ["BYX_ALLOW_BYPASS", "BYX_AUTO_TRUST", "BYX_X", "byx_lower", "BYX_ALLOWED", "BYX_TOTP", "BYX_TERMINAL_STOP", "TAILSCALE_BIN", "TS_AUTHKEY", "TS_AUTH_KEY", "MY_TOTP_SEED", "PASSKEY_FILE", "SETUP_TOKEN", "CSRF_KEY"]) assert.equal(out[k], undefined, k);
  assert.equal(out.PATH, "p"); assert.equal(out.USERPROFILE, "C:\\u"); assert.equal(base.BYX_X, "1", "the original is not changed");
  // the environment of the Claude / Copilot terminal (a real PTY) is built from it
  const t = cleanEnv(base);
  for (const k of ["BYX_ALLOW_BYPASS", "BYX_AUTO_TRUST", "BYX_ALLOWED", "TS_AUTHKEY", "MY_TOTP_SEED", "SETUP_TOKEN"]) assert.equal(t[k], undefined, "terminal env: " + k);
  assert.equal(t.ANTHROPIC_API_KEY, undefined, "and a billing key never moves a subscription terminal onto the API");
  // every place that starts a program takes the scrubbed environment
  for (const [f, n] of [["server/terminals.js", 2], ["server/servers.js", 1], ["server/projects.js", 1], ["src/platform/win32.ts", 4], ["src/platform/posix.ts", 1], ["v2/livebrowser.js", 1], ["v2/terminal-bridge.js", 1], ["v2/claude-memory.js", 1], ["server/auth.js", 2], ["src/terminals/index.ts", 1], ["src/terminals/env.ts", 1]]) {
    assert.ok((read(f).match(/scrubEnv|cleanEnv|copilotEnv/g) || []).length >= n, f + " passes a scrubbed environment to what it starts");
  }
  // the modules whose programs moved into the platform layer (process start times, killing a process tree, stopping Chrome profile holders) start none of their own
  for (const f of ["server/outside-sessions.js", "server/chrome-profile.js"]) assert.ok(!/child_process|execFile|spawn/.test(read(f).replace(/\/\/[^\n]*/g, "")), f + " leaves starting programs to src/platform");
});

test("SG-1: a server over the real HTTP path: the header alone proves nothing (forged login, wrong address, no address, Funnel, spoofed chain)", async (t) => {
  const s = await startServer(t, { prefix: "byx-sg1-", session: false, factor: false, env: { BYX_ALLOWED: "me@example.com", BYX_TEST_WHOIS: JSON.stringify({ "100.1.1.1": { login: "me@example.com", device: "pc" }, "100.9.9.9": { login: "evil@example.com", device: "x" } }) } });
  const get = async (h) => (await request(s.port, "GET", "/unlock", h)).status;       // /unlock answers 200 to a verified person who is not unlocked yet
  const ME = { "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.1.1.1" };
  assert.equal(await get(ME), 200, "the real person");
  assert.equal(await get({ ...ME, "x-forwarded-for": "100.9.9.9" }), 403, "claims me, comes from evil's address");
  assert.equal(await get({ ...ME, "x-forwarded-for": "100.2.2.2" }), 403, "claims me, from an address whois has never heard of");
  assert.equal(await get({ "tailscale-user-login": "me@example.com" }), 403, "no address at all");
  assert.equal(await get({ ...ME, "tailscale-funnel-request": "?1" }), 403, "through Funnel");
  assert.equal(await get({ ...ME, "x-forwarded-for": "100.1.1.1, 100.9.9.9" }), 403, "a client-supplied first hop cannot vouch");
  assert.equal(await get({ ...ME, "x-forwarded-for": "100.9.9.9, 100.1.1.1" }), 200, "the proxy's entry is the last one");
  assert.equal(await get({ "tailscale-user-login": "evil@example.com", "x-forwarded-for": "100.9.9.9" }), 403, "a real tailnet user who is not on the list");
  assert.equal(await get({}), 403, "no headers: a local process or a browser pointed straight at the port");
  assert.equal(await get({ "x-forwarded-for": "100.1.1.1" }), 403, "an address but no login");
  assert.equal(await get({ ...ME, "tailscale-user-login": "me@example.com " }), 200, "surrounding whitespace in the header is harmless");
  assert.match(s.output(), /DENIED/, "refusals are logged");
});

// ===================================================================================================== SG-2
test("SG-2: with no second factor Byx is closed to everyone (the old behaviour was: open)", async (t) => {
  const s = await startServer(t, { prefix: "byx-sg2a-", factor: false, session: false });
  const totp = path.join(s.home, "totp");
  const nav = await s.req("GET", "/", { accept: "text/html" }); assert.equal(nav.status, 303); assert.equal(nav.headers.location, "/unlock");
  for (const p of ["/api/projects", "/api/servers", "/api/terminals", "/api/v2/settings", "/api/v2/skills", "/api/v2/security", "/api/library", "/ver", "/v2/index.html"]) {
    const r = await s.req("GET", p); assert.equal(r.status, 401, p); assert.equal(r.json && r.json.locked, true, p); assert.equal(r.json.setup, true, p + " says setup is needed");
  }
  assert.equal(await wsTry(s.port, "/ws"), "refused", "no websocket either"); assert.equal(await wsTry(s.port, "/term-ws?id=t1"), "refused");
  const st = (await s.req("GET", "/api/stepup")).json; assert.deepEqual([st.enabled, st.unlocked, st.setup], [false, false, true]); assert.equal(st.csrf, undefined, "no CSRF token for a locked browser");
  const page = await s.req("GET", "/unlock"); assert.equal(page.status, 200); assert.match(page.body, /no second factor yet/); assert.doesNotMatch(page.body, /class="qr"|otpauth|class="key"/, "the QR and the key are never shown to the tailnet");
  // any code, from anyone, enrols nothing and unlocks nothing
  for (const code of ["000000", "123456", codeFor(Buffer.from("anything"))]) { const r = await s.req("POST", "/unlock", FORM, "code=" + code); assert.ok([401, 409].includes(r.status), "unlock with " + code + " gave " + r.status); assert.equal(r.headers["set-cookie"], undefined); }
  assert.equal(fs.existsSync(totp), false); assert.equal(fs.existsSync(totp + ".pending"), false);
  // nobody on the tailnet can start an enrolment, over the Security page or the API
  const mk = await s.req("POST", "/2fa", FORM, "action=create"); assert.ok([401, 303, 403].includes(mk.status), "POST /2fa create: " + mk.status); assert.equal(fs.existsSync(totp + ".pending"), false);
  assert.equal((await s.req("GET", "/2fa", { accept: "text/html" })).status, 303);
  assert.equal((await s.req("POST", "/api/passkey/reg-options", WRITE("x"), "{}")).status, 401, "no first-come passkey either");
  assert.equal((await s.req("POST", "/api/v2/security/panic", WRITE("x"), JSON.stringify({ confirm: "cut off access" }))).status, 401);
  // a pending secret made with the CLI (totp-setup.js create) is not enforced and cannot be switched on from the tailnet
  fs.writeFileSync(totp + ".pending", b32encode(Buffer.from("cli-made-secret-01234")) + "\n"); await sleep(2300);
  const early = await s.req("POST", "/unlock", FORM, "code=" + codeFor(Buffer.from("cli-made-secret-01234"))); assert.equal(early.status, 409); assert.equal(early.headers["set-cookie"], undefined);
  assert.equal(fs.existsSync(totp), false, "still not active"); assert.equal((await s.req("GET", "/api/projects")).status, 401, "still closed");
});

test("SG-2: first-run setup works only from this computer, with the one-time token from the server console, then closes for good", async (t) => {
  const s = await startServer(t, { prefix: "byx-sg2b-", factor: false, session: false });
  const totp = path.join(s.home, "totp");
  const line = /SETUP REQUIRED[^\n]*?(http:\/\/127\.0\.0\.1:\d+\/setup\?token=([\w-]+))/.exec(s.output()); assert.ok(line, "the console prints the setup address: " + s.output());
  const token = line[2]; assert.ok(token.length >= 32, "a long random token");
  const url = "/setup?token=" + token, LOCAL = {};
  // not from the tailnet
  assert.equal((await request(s.port, "GET", url, ID)).status, 403, "with tailscale identity headers (a remote caller)");
  assert.equal((await request(s.port, "GET", url, { "x-forwarded-for": "100.1.1.1" })).status, 403, "with a forwarded address");
  assert.equal((await request(s.port, "GET", url, { "tailscale-user-login": "me@example.com" })).status, 403);
  assert.equal((await request(s.port, "GET", url, { host: "evil.example" })).status, 403, "a DNS-rebinding page talks to this port with another Host");
  assert.equal((await request(s.port, "GET", url, { host: "box.example.ts.net" })).status, 403);
  assert.equal((await request(s.port, "POST", "/setup", { ...FORM, ...ID }, "token=" + token + "&code=000000")).status, 403);
  assert.equal((await request(s.port, "PUT", url, LOCAL)).status, 405);
  assert.equal(fs.existsSync(totp + ".pending"), false, "none of that made a secret");
  // wrong token: refused, counted, never shows a secret
  for (const bad of ["", "nope", token.slice(0, -1) + (token.endsWith("a") ? "b" : "a"), token + "x"]) {
    const r = await request(s.port, "GET", "/setup" + (bad === "" ? "" : "?token=" + bad), LOCAL); assert.equal(r.status, 403, JSON.stringify(bad)); assert.doesNotMatch(r.body, /<svg|class="key"/);
  }
  assert.equal(fs.existsSync(totp + ".pending"), false);
  assert.equal((await request(s.port, "GET", "/setup?token=wrong5", LOCAL)).status, 403);
  assert.equal((await request(s.port, "GET", url, LOCAL)).status, 429, "five wrong tries lock the page for a while, even for the right token");
});

test("SG-2: the setup page: QR and key on the host's own browser, the first correct code switches the factor on, then /setup is closed and the tailnet can unlock", async (t) => {
  const s = await startServer(t, { prefix: "byx-sg2c-", factor: false, session: false });
  const totp = path.join(s.home, "totp"), token = /setup\?token=([\w-]+)/.exec(s.output())[1], url = "/setup?token=" + token;
  const page = await request(s.port, "GET", url, {}); assert.equal(page.status, 200); assert.match(page.body, /<svg/); assert.match(page.headers["content-security-policy"], /frame-ancestors 'none'/);
  assert.equal(page.headers["cache-control"], "no-store"); assert.equal(page.headers["referrer-policy"], "no-referrer", "the token in the address never leaves in a Referer");
  const key = /class="key"[^>]*>([^<]+)</.exec(page.body)[1].replace(/\s+/g, ""); const secret = b32decode(key);
  assert.equal(fs.existsSync(totp), false, "a QR is only a pending secret: nothing is on until a code is typed");
  assert.equal((await request(s.port, "GET", url, {})).body.includes(key.slice(0, 4) + " " + key.slice(4, 8)), true, "reloading shows the same secret");
  // static assets the page needs, loopback only (still served after setup finishes, for the "done" page)
  assert.equal((await request(s.port, "GET", "/design/pages.css", {})).status, 200, "the page's stylesheet loads for the host's own browser");
  const post = (body, h = {}) => request(s.port, "POST", "/setup", { ...FORM, ...h }, body);
  assert.equal((await post("token=" + token + "&code=000000")).status, 401, "wrong code");
  assert.equal((await post("code=" + codeFor(secret))).status, 403, "right code, no token");
  assert.equal((await post("token=" + token + "&code=" + codeFor(secret), { origin: "http://evil.example" })).status, 403, "a form from another site");
  assert.equal((await post("token=" + token + "&code=" + codeFor(secret), { "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal(fs.existsSync(totp), false);
  const ok = await post("token=" + token + "&code=" + codeFor(secret)); assert.equal(ok.status, 200); assert.match(ok.body, /Two-step sign-in is ON/); assert.equal(fs.existsSync(totp), true);
  for (const a of ["/design/tokens.css", "/design/pages.css", "/design/theme.js", "/icon-192.png"]) assert.equal((await request(s.port, "GET", a, {})).status, 200, a + " still loads on the host, so the done page is styled");
  assert.equal(fs.existsSync(totp + ".pending"), false);
  // closed for good, whoever asks
  const again = await request(s.port, "GET", url, {}); assert.equal(again.status, 404); assert.doesNotMatch(again.body, /<svg|class="key"/);
  assert.equal((await request(s.port, "GET", "/setup", ID)).status, 403);
  await sleep(2300);
  // now the tailnet can unlock with the NEXT code (the one just used cannot be used twice)
  const un = await s.req("POST", "/unlock", FORM, "code=" + codeFor(secret, 1)); assert.equal(un.status, 303); const cookie = /byx_step_[0-9a-f]{12}=[^;]+/.exec(un.headers["set-cookie"])[0];
  assert.equal((await s.req("GET", "/api/projects", { cookie })).status, 200); assert.equal((await s.req("GET", "/api/projects", { cookie: "" })).status, 401);
});

test("SG-2: deleting the secret closes Byx again instead of opening it, and a broken secret file locks everything", async (t) => {
  const s = await startServer(t, { prefix: "byx-sg2d-" });
  assert.equal((await s.req("GET", "/api/projects")).status, 200);
  fs.writeFileSync(path.join(s.home, "totp"), "this is not base32 !!!\n"); await sleep(2300);
  assert.equal((await s.req("GET", "/api/projects")).status, 401, "a broken secret file fails closed");
  fs.unlinkSync(path.join(s.home, "totp")); await sleep(2300);
  const r = await s.req("GET", "/api/projects"); assert.equal(r.status, 401, "no secret: closed"); assert.equal(r.json.setup, true);
  const su = createStepUp({ file: path.join(s.home, "nothing") });
  assert.equal(su.valid({ headers: {} }), false, "the unit agrees: no factor, nobody is valid"); assert.equal(su.attempt({ headers: {} }, "123456").ok, false);
});

// ===================================================================================================== SG-3
// SG-2 / SG-5, the terminal path (start.js --enrol, src/enrol.ts): for a machine with no browser. A person at a terminal on this machine scans a QR drawn there and types the first code.
const enrolRun = async (t, { file, tty = true, answers = [], argv = ["--enrol"], env = {} } = {}) => {
  const out = [], err = [], asked = [];
  const deps = { env: { BYX_TOTP: file, TERM: "dumb", ...env }, home: path.dirname(file), isTTY: tty, out: (s) => out.push(s), err: (s) => err.push(s),
    prompter: tty ? { ask: async (q) => { asked.push(q); const a = answers.shift(); return typeof a === "function" ? a(out.join("\n")) : (a === undefined ? "" : a); }, close() {} } : null,
    startSupervisor: () => { throw new Error("--enrol must not start a server"); }, execFile: async (f) => { throw new Error("--enrol must not run a program: " + f); } };
  const r = await require("../server/start").run(argv, deps);
  return { code: r.code, out: out.join("\n"), err: err.join("\n"), asked, text: out.concat(err).join("\n") };
};
const seedIn = (text) => { const m = /by hand:\s+([A-Z2-7]{4}(?: [A-Z2-7]{1,4})+)/.exec(text); return m ? b32decode(m[1].replace(/ /g, "")) : null; };

test("SG-2: enrolling from the terminal needs a terminal on this machine and a matching code; only then is the secret written, owner-only, and a half-made pending one is removed", async (t) => {
  const d = tmp(t, "sg2e-"), file = path.join(d, "totp");
  const piped = await enrolRun(t, { file, tty: false }); assert.equal(piped.code, 1); assert.match(piped.err, /needs a terminal/); assert.equal(fs.existsSync(file), false, "no terminal: nothing");
  const wrong = await enrolRun(t, { file, answers: ["000000", "111111", "222222"] }); assert.equal(wrong.code, 1); assert.match(wrong.err, /nothing was saved/);
  assert.equal(fs.existsSync(file), false, "three wrong codes: nothing written"); assert.deepEqual(fs.readdirSync(d), [], "and no temp or pending file either");
  const stopped = await enrolRun(t, { file, answers: [""] }); assert.equal(stopped.code, 1); assert.equal(fs.existsSync(file), false, "Enter on its own stops");
  fs.writeFileSync(file + ".pending", b32encode(Buffer.from("half-made-pending-secret")) + "\n");
  const ok = await enrolRun(t, { file, answers: ["123", (shown) => codeFor(seedIn(shown))] });
  assert.equal(ok.code, 0, ok.text); assert.match(ok.out, /Second factor ON/);
  assert.match(ok.out, /[\u2580\u2584\u2588]{20,}/, "the QR is drawn in the terminal"); assert.ok(seedIn(ok.out), "and the key is shown for typing by hand");
  assert.equal(fs.readFileSync(file, "utf8").trim(), b32encode(seedIn(ok.out)), "the secret written is the one shown");
  assert.deepEqual(aclProblems(file), [], "owner-only, through secure-file.js"); assert.equal(fs.existsSync(file + ".pending"), false, "the old pending secret cannot replace it later");
  // nothing here is a network path: no server, no port, no setup token
  const code = read("src/enrol.ts").replace(/\/\/[^\n]*/g, "");
  assert.ok(!/node:(http|https|net|dgram|tls)|createServer|\.listen\(|fetch\(|WebSocket/.test(code), "src/enrol.ts opens no port and talks to no server");
  assert.ok(!/setupToken|setup\.token|SETUP_TOKEN/.test(code), "it has nothing to do with the loopback setup token");
  assert.match(code, /writeSecretFile\(/); assert.ok(!/fs\.writeFileSync\(/.test(code), "the secret is written only through secure-file.js");
});

test("SG-2: a running Byx takes the terminal enrolment by itself: the one-time /setup page closes, the token stays out of every file, and the tailnet still enrols nothing", async (t) => {
  const s = await startServer(t, { prefix: "byx-sg2e-", factor: false, session: false, env: { INVOCATION_ID: "0123abcd" } });      // as under systemd: no browser to open
  const token = /setup\?token=([\w-]+)/.exec(s.output())[1];
  assert.match(s.output(), /No browser on this machine\? In a terminal here run  npm run enrol .*ssh -L \d+:127\.0\.0\.1:\d+ /, "the console says how to do it with no browser");
  const r = await enrolRun(t, { file: s.env.BYX_TOTP, answers: [(shown) => codeFor(seedIn(shown))] }); assert.equal(r.code, 0, r.text);
  assert.ok(!r.text.includes(token), "the terminal path never sees the setup token");
  await sleep(2300);      // stepup.js reads the secret files again after 2 s
  const page = await request(s.port, "GET", "/setup?token=" + token); assert.equal(page.status, 404, "setup is over: " + page.body.slice(0, 80)); assert.match(page.body, /already exists/);
  const locked = await s.req("GET", "/api/projects"); assert.equal(locked.status, 401); assert.equal(locked.json.setup, undefined, "locked, no longer 'setup needed'");
  const files = []; const walk = (dd) => { for (const e of fs.readdirSync(dd, { withFileTypes: true })) { const p = path.join(dd, e.name); if (e.isDirectory()) walk(p); else files.push(p); } }; walk(s.home);
  assert.ok(!files.some((f) => fs.readFileSync(f, "utf8").includes(token)), "the setup token is in no file");
  const mk = await s.req("POST", "/2fa", FORM, "action=create"); assert.ok([401, 303, 403].includes(mk.status), "no enrolment from the tailnet: " + mk.status);
});

test("SG-5: --enrol refuses when an authenticator exists; --enrol --reset needs the typed words AND a fresh code from the CURRENT authenticator", async (t) => {
  const d = tmp(t, "sg5e-"), file = path.join(d, "totp"), OLD = Buffer.from("current-authenticator-key"); fs.writeFileSync(file, b32encode(OLD) + "\n");
  const same = () => fs.readFileSync(file, "utf8").trim() === b32encode(OLD);
  const plain = await enrolRun(t, { file }); assert.equal(plain.code, 1); assert.match(plain.err, /already set up/); assert.ok(same()); assert.equal(plain.asked.length, 0, "not even a question");
  const noWords = await enrolRun(t, { file, argv: ["--enrol", "--reset"], answers: ["yes", codeFor(OLD)] }); assert.equal(noWords.code, 1); assert.ok(same(), "the words are needed");
  const noCode = await enrolRun(t, { file, argv: ["--enrol", "--reset"], answers: ["replace my authenticator", "000000"] }); assert.equal(noCode.code, 1); assert.match(noCode.err, /not a current code/); assert.ok(same(), "a fresh code from the current authenticator is needed");
  assert.ok(!seedIn(noCode.out), "no new key is shown before both checks pass");
  const ok = await enrolRun(t, { file, argv: ["--enrol", "--reset"], answers: ["Replace my authenticator", codeFor(OLD), (shown) => codeFor(seedIn(shown))] });
  assert.equal(ok.code, 0, ok.text); assert.match(ok.out, /REPLACED/); assert.ok(!same()); assert.equal(fs.readFileSync(file, "utf8").trim(), b32encode(seedIn(ok.out)));
  // the file changed while the person was scanning (the setup page finished first, say): nothing is written over it
  const cur = seedIn(ok.out), other = b32encode(Buffer.from("written-meanwhile-key-01")) + "\n";
  const race = await enrolRun(t, { file, argv: ["--enrol", "--reset"], answers: ["replace my authenticator", codeFor(cur), (shown) => { fs.writeFileSync(file, other); return codeFor(seedIn(shown)); }] });
  assert.equal(race.code, 1); assert.match(race.err, /changed while you were scanning/); assert.equal(fs.readFileSync(file, "utf8"), other);
  const broken = path.join(d, "broken"); fs.writeFileSync(broken, "not base32 !!"); const b = await enrolRun(t, { file: broken, argv: ["--enrol", "--reset"] }); assert.equal(b.code, 1); assert.match(b.err, /cannot be read/);
  assert.equal((await enrolRun(t, { file, argv: ["--reset"] })).code, 2, "--reset alone is not an option");
});

test("SG-3: every write over HTTP needs the unlock cookie AND this session's CSRF token (and the same-origin and header guards still apply)", async (t) => {
  const s = await startServer(t, { prefix: "byx-sg3a-" });
  const other = await s.login({ ...ID, "x-forwarded-for": "100.1.1.2" });
  const post = (p, headers, body = "{}") => request(s.port, "POST", p, { ...ID, ...headers }, body);
  const W = (csrf, extra = {}) => ({ cookie: s.cookie, ...WRITE(csrf, extra) });
  // /api/projects/new is a plain write: a bad name is a 400 once the guards pass, a 403 when they do not
  const ENDPOINTS = ["/api/projects/new", "/api/servers/check", "/api/v2/settings", "/api/terminals/send", "/api/v2/security/lock"];
  for (const p of ENDPOINTS) {
    assert.equal((await post(p, W("")))?.status, 403, p + ": no token");
    assert.equal((await post(p, W("not-the-token"))).status, 403, p + ": wrong token");
    assert.equal((await post(p, W(other.csrf))).status, 403, p + ": another session's token (and another device's)");
    assert.equal((await post(p, W(s.csrf, { "x-byx": "" }))).status, 403, p + ": no X-Byx header");
    assert.equal((await post(p, W(s.csrf, { "content-type": "text/plain" }))).status, 403, p + ": not JSON");
    assert.equal((await post(p, W(s.csrf, { "sec-fetch-site": "cross-site" }))).status, 403, p + ": a cross-site browser request");
    assert.equal((await post(p, W(s.csrf, { origin: "http://evil.example" }))).status, 403, p + ": wrong Origin");
    const good = await post(p, W(s.csrf)); assert.notEqual(good.status, 403, p + ": the real page gets through the guards (" + good.status + ")"); assert.notEqual(good.status, 401);
    assert.equal((await post(p, { ...WRITE(s.csrf), cookie: "" })).status, 401, p + ": a token without the cookie");
  }
  // GET /api/stepup gives the token only to an unlocked browser, and it is different per session
  const mine = (await request(s.port, "GET", "/api/stepup", { ...ID, cookie: s.cookie })).json, theirs = (await request(s.port, "GET", "/api/stepup", { ...ID, "x-forwarded-for": "100.1.1.2", cookie: other.cookie })).json;
  assert.equal(mine.csrf, s.csrf); assert.ok(mine.csrf.length >= 32); assert.notEqual(mine.csrf, theirs.csrf); assert.equal((await request(s.port, "GET", "/api/stepup", { ...ID, cookie: "" })).json.csrf, undefined);
});

test("SG-3: a session that is cut off (panic switch) takes its CSRF token with it", async (t) => {
  const s = await startServer(t, { prefix: "byx-sg3c-" });
  const un = await request(s.port, "POST", "/api/v2/security/panic", { ...ID, cookie: s.cookie, ...WRITE(s.csrf) }, JSON.stringify({ confirm: "cut off access", code: codeFor(Buffer.from("byx-test-secret-0123456789"), 1) }));
  assert.equal(un.status, 200, un.body);
  assert.equal((await request(s.port, "POST", "/api/projects/new", { ...ID, cookie: s.cookie, ...WRITE(s.csrf) }, JSON.stringify({ name: "zz" }))).status, 401, "after the panic switch the old cookie and token are dead");
  assert.equal((await request(s.port, "GET", "/api/stepup", { ...ID, cookie: s.cookie })).json.csrf, undefined);
});

test("SG-3: the same on the websocket: messages that change anything need the session's token, reads do not; the token is re-checked on every message", async (t) => {
  const s = await startServer(t, { prefix: "byx-sg3b-" }), other = await startServer(t, { prefix: "byx-sg3b2-" });      // other: a second server, so its token is "somebody else's session"
  const ws = wsConnect(s.port, "/ws"), got = []; ws.on("message", (d) => got.push(JSON.parse(String(d)))); t.after(() => ws.close());
  await new Promise((res, rej) => { ws.on("open", res); ws.on("error", rej); });
  const until = async (fn) => { for (let i = 0; i < 100; i++) { const h = got.find(fn); if (h) return h; await sleep(30); } return null; };
  const first = await until((m) => m.type === "csrf"); assert.ok(first, "the server hands the token over when the socket opens"); assert.equal(first.token, s.csrf);
  let rid = 100; const ask = async (m, type) => { const r = ++rid; ws.send(JSON.stringify({ ...m, rid: r })); return until((x) => x.rid === r && (!type || x.type === type)); };
  for (const m of [{ type: "v2_term_send", id: "t1", text: "rm -rf /" }, { type: "v2_term_answer", id: "t1", rid2: 1, choice: "allow" }, { type: "v2_term_create", project: "x", account: "default" }, { type: "v2_term_mode", id: "t1", mode: "plan" }, { type: "v2_term_model", id: "t1", model: "x" }, { type: "v2_web_input", x: 1 }, { type: "v2_anything_new" }]) {
    assert.equal((await ask(m)).type, "v2_denied", m.type + " without a token");
    assert.equal((await ask({ ...m, csrf: "wrong" })).type, "v2_denied", m.type + " with a wrong token");
    assert.equal((await ask({ ...m, csrf: other.csrf })).type, "v2_denied", m.type + " with another session's token");
    assert.equal((await ask({ ...m, csrf: 12345 })).type, "v2_denied", m.type + " with a token that is not a string");
  }
  assert.equal((await ask({ type: "v2_term_answer", id: "t1", choice: "allow", csrf: s.csrf }, "v2_term_error")).code, "no_such_terminal", "with the token the permission answer reaches the bridge (which says there is no such terminal)");
  assert.equal((await ask({ type: "v2_term_send", id: "t1", text: "x", csrf: s.csrf }, "v2_term_error")).code, "no_such_terminal");
  // reads carry no token
  assert.equal((await ask({ type: "v2_term_list" }, "v2_term_list")).type, "v2_term_list");
  // end the session behind the socket's back: the open socket cannot keep writing
  const pn = await request(s.port, "POST", "/api/v2/security/panic", { ...ID, cookie: s.cookie, ...WRITE(s.csrf) }, JSON.stringify({ confirm: "cut off access", code: codeFor(Buffer.from("byx-test-secret-0123456789"), 1) }));
  assert.equal(pn.status, 200, pn.body); await sleep(200); assert.ok(ws.readyState > 1, "the panic switch closed the socket");
});

test("SG-3: the raw terminal socket needs the token for keystrokes (gate unit: what /term-ws asks before it writes to a terminal)", (t) => {
  const dir = tmp(t), totpFile = path.join(dir, "totp"), SECRET = Buffer.from("ws-unit-secret-0123456");
  fs.writeFileSync(totpFile, b32encode(SECRET) + "\n");
  const gate = createGate({ logins: ["me@example.com"], devices: [], whois: () => ({ login: "me@example.com", device: "pc" }), tokenFile: path.join(dir, "token"), totpFile, passkeysFile: path.join(dir, "pk.json"), log: () => {}, now: () => Date.now() });
  const req = (cookie = "") => ({ method: "GET", url: "/term-ws?id=t1", socket: { remoteAddress: "127.0.0.1" }, headers: { host: "127.0.0.1:8601", "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.1.1.1", cookie } });
  const cookie = /byx_step=[^;]+/.exec(gate.step.issue(req(), false))[0], r = req(cookie), tok = gate.csrfToken(r);
  assert.ok(tok);
  for (const m of [{ type: "in", data: "rm -rf /\r" }, { type: "in", data: "" }, { type: "in", data: "x", csrf: "nope" }, { type: "in", data: "x", csrf: 1 }, { type: "in", data: "x", csrf: null }]) assert.equal(gate.wsAllowed(r, m, "term-ws"), false, JSON.stringify(m));
  assert.equal(gate.wsAllowed(r, { type: "in", data: "x", csrf: tok }, "term-ws"), true);
  assert.equal(gate.wsAllowed(r, { type: "resize", cols: 80, rows: 24 }, "term-ws"), true, "resizing is not input");
  assert.equal(gate.wsAllowed(req("byx_step=1.abc"), { type: "in", data: "x", csrf: tok }, "term-ws"), false, "a token with a different cookie");
  assert.equal(gate.wsAllowed(req(""), { type: "in", data: "x", csrf: tok }, "term-ws"), false, "a token with no cookie");
  gate.step.revokeAll(); assert.equal(gate.wsAllowed(r, { type: "in", data: "x", csrf: tok }, "term-ws"), false, "after the panic switch the same socket cannot type any more");
  // the server wires the check into both sockets (the end-to-end one is above)
  const src = read("server/server.js"); assert.match(src, /GATE\.wsAllowed\(req, m, "term-ws"\)/); assert.match(src, /GATE\.wsAllowed\(req, m, "ws"\)/); assert.match(src, /type: "csrf", token: GATE\.csrfToken\(req\)/);
});

// ===================================================================================================== SG-4
test("SG-4: lockout counts the verified person and device; headers a stranger types cannot dodge it, and cannot lock the real person out", async (t) => {
  const s = await startServer(t, { prefix: "byx-sg4a-", session: false });
  const SECRET = Buffer.from("byx-test-secret-0123456789"), dev = (n) => ({ "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.4.4." + n });
  const unlock = (h, code) => request(s.port, "POST", "/unlock", { ...h, ...FORM }, "code=" + code);
  // five wrong codes from one device lock that device, even for the right code
  for (let i = 0; i < 5; i++) assert.equal((await unlock(dev(1), "11111" + i)).status, 401);
  const locked = await unlock(dev(1), codeFor(SECRET)); assert.equal(locked.status, 429, "locked: the right code does not help"); assert.match(locked.body, /Too many/);
  // a different device of the same login is not locked by that (and an attacker who is not on the tailnet cannot lock anyone)
  assert.equal((await unlock(dev(2), "000001")).status, 401, "another device is still evaluated");
  // the lockout cannot be dodged by changing what a stranger types: a fake address or login never reaches the code check, so it never gets a guess
  const attempts = [];
  for (let i = 0; i < 30; i++) attempts.push(unlock({ "tailscale-user-login": i % 2 ? "me@example.com" : "evil@example.com", "x-forwarded-for": i % 3 ? "203.0.113." + i : "100.9.9.9" }, "00000" + (i % 10)));
  const got = (await Promise.all(attempts)).map((r) => r.status); assert.deepEqual([...new Set(got)], [403], "forged identities are refused before any code is looked at");
  // dodging by the X-Forwarded-For chain: only the last entry counts, and it must be a real peer
  assert.equal((await unlock({ ...dev(1), "x-forwarded-for": "100.4.4.77, 100.4.4.1" }, codeFor(SECRET))).status, 429, "same device behind a made-up first hop: still locked");
  // a stranger hammering does not use up the real person's attempts
  assert.equal((await unlock(dev(3), codeFor(SECRET))).status, 303, "a third device still gets in with the right code");
  const audit = s.output(); assert.match(audit, /locked/i);
});

test("SG-4: there is also a global lockout across all devices, so many devices cannot add up to unlimited guesses", async (t) => {
  const s = await startServer(t, { prefix: "byx-sg4b-", session: false });
  const SECRET = Buffer.from("byx-test-secret-0123456789"), dev = (n) => ({ "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.5.5." + n });
  let n = 0; for (let d = 1; d <= 5; d++) for (let i = 0; i < 4; i++) { n++; assert.equal((await request(s.port, "POST", "/unlock", { ...dev(d), ...FORM }, "code=22222" + (i % 10))).status, 401, "guess " + n); }
  assert.equal((await request(s.port, "POST", "/unlock", { ...dev(6), ...FORM }, "code=" + codeFor(SECRET))).status, 429, "20 wrong codes in total from different devices: everything waits, the right code included");
});

test("SG-4: the lock state is keyed on login|device (unit: the key the gate uses is the verified one, never a raw header)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sg4c-")); const SECRET = Buffer.from("key-unit-secret-01234"); fs.writeFileSync(path.join(dir, "totp"), b32encode(SECRET) + "\n");
  let clock = 1_800_000_000_000;
  const who = { "100.1.1.1": ["me@example.com", "pc"], "100.1.1.2": ["me@example.com", "phone"] };
  const gate = createGate({ logins: ["me@example.com"], devices: [], whois: (ip) => { if (!who[ip]) throw new Error("x"); return { login: who[ip][0], device: who[ip][1] }; }, tokenFile: path.join(dir, "t"), totpFile: path.join(dir, "totp"), passkeysFile: path.join(dir, "p.json"), log: () => {}, now: () => clock });
  const req = (ip, login = "me@example.com") => ({ method: "GET", url: "/", socket: { remoteAddress: "127.0.0.1" }, headers: { host: "127.0.0.1:8601", "tailscale-user-login": login, "x-forwarded-for": ip } });
  assert.equal(gate.step.ident(req("100.1.1.1")), "me@example.com|pc"); assert.equal(gate.step.ident(req("100.1.1.2")), "me@example.com|phone");
  for (let i = 0; i < 5; i++) gate.step.noteFailure(req("100.1.1.1"));
  assert.ok(gate.step.lockedFor(req("100.1.1.1")) > 0); assert.equal(gate.step.lockedFor(req("100.1.1.2")), 0, "the other device is not locked");
  assert.equal(gate.step.ident(req("100.1.1.1", "evil@example.com")), gate.step.ident(req("203.0.113.9", "evil@example.com")), "unverified callers all share one bucket instead of getting one each");
  clock += 6 * 60 * 1000; assert.equal(gate.step.lockedFor(req("100.1.1.1")), 0, "the lock ends after its time");
});

// ===================================================================================================== SG-5
test("SG-5: the panic switch needs the typed words AND a fresh code that is not the one that unlocked this browser; refusals are audited", async (t) => {
  const s = await startServer(t, { prefix: "byx-sg5a-" });
  const SECRET = Buffer.from("byx-test-secret-0123456789");
  const panic = (body, csrf = s.csrf) => request(s.port, "POST", "/api/v2/security/panic", { ...ID, cookie: s.cookie, ...WRITE(csrf) }, JSON.stringify(body));
  const WORDS = { confirm: "cut off access" };
  const a = await panic(WORDS); assert.equal(a.status, 403); assert.equal(a.json.code, "fresh_code_required", "the words alone do nothing");
  const b = await panic({ ...WORDS, code: "000000" }); assert.equal(b.status, 403, "a wrong code");
  const c = await panic({ ...WORDS, code: hotp(SECRET, s.lastStep) }); assert.equal(c.status, 403, "the code that unlocked this browser a moment ago is spent");
  const d = await panic({ code: codeFor(SECRET, 1) }); assert.equal(d.status, 400, "a good code without the words");
  const e = await panic({ ...WORDS, code: codeFor(SECRET, 1) }, "bad-token"); assert.equal(e.status, 403, "a good code and the words without the session token");
  assert.equal((await s.req("GET", "/api/projects")).status, 200, "so far nothing happened");
  const log = (await s.req("GET", "/api/v2/security")).json.audit.map((x) => x.what);
  assert.ok(log.filter((w) => /^Panic switch refused/.test(w)).length >= 3, "refusals are in the audit log: " + log.join(" | "));
  const ok = await panic({ ...WORDS, code: codeFor(SECRET, 1) }); assert.equal(ok.status, 200, ok.body); assert.match([].concat(ok.headers["set-cookie"] || []).join(";"), /Max-Age=0/);
  assert.equal((await s.req("GET", "/api/projects")).status, 401, "locked");
  const replay = await request(s.port, "POST", "/api/v2/security/panic", { ...ID, cookie: s.cookie, ...WRITE(s.csrf) }, JSON.stringify({ ...WORDS, code: codeFor(SECRET, 1) })); assert.ok([401, 403].includes(replay.status));
});

test("SG-5: a new authenticator QR (reset or create) needs a fresh code, and wrong ones count towards the lockout", async (t) => {
  const s = await startServer(t, { prefix: "byx-sg5b-" }); const SECRET = Buffer.from("byx-test-secret-0123456789"), totp = path.join(s.home, "totp");
  const post = (body) => request(s.port, "POST", "/2fa", { ...ID, cookie: s.cookie, ...FORM }, body);
  assert.equal((await post("action=reset")).status, 403, "no code"); assert.equal((await post("action=create")).status, 403);
  assert.equal((await post("action=reset&code=000000")).status, 403, "wrong code");
  assert.equal((await post("action=reset&code=" + hotp(SECRET, s.lastStep))).status, 403, "the code that unlocked this browser is spent");
  assert.equal(fs.existsSync(totp + ".pending"), false, "no new secret was made by any of that");
  assert.equal((await request(s.port, "POST", "/2fa", { ...ID, cookie: s.cookie, ...FORM, "sec-fetch-site": "cross-site" }, "action=reset&code=" + codeFor(SECRET, 1))).status, 403);
  const ok = await post("action=reset&code=" + codeFor(SECRET, 1)); assert.equal(ok.status, 200); assert.match(ok.body, /<svg/); assert.equal(fs.existsSync(totp + ".pending"), true);
  assert.equal((await post("action=cancel")).status, 200, "cancelling a pending secret needs no code: it only removes something");
  const page = await request(s.port, "GET", "/2fa", { ...ID, cookie: s.cookie }); assert.doesNotMatch(page.body, /<svg/, "the page does not show a secret unless one was just made");
  assert.match(page.body, /Fresh code/, "and says a fresh code is needed");
});

test("SG-5: the audit log, the console output and the files never contain a secret, a code, a cookie, a CSRF token or the setup token", async (t) => {
  const s = await startServer(t, { prefix: "byx-sg5c-" }); const SECRET = Buffer.from("byx-test-secret-0123456789"), seed = b32encode(SECRET);
  const dev2 = { ...ID, "x-forwarded-for": "100.1.1.2" }, bad = ["111111", "222222", "333333", "444444"];
  await request(s.port, "POST", "/unlock", { ...dev2, cookie: "", ...FORM }, "code=" + bad[0]);
  await request(s.port, "POST", "/unlock", { ...dev2, cookie: "", ...FORM }, "code=" + codeFor(SECRET, -1).toString().replace(/\d$/, "0"));
  await request(s.port, "POST", "/api/v2/security/panic", { ...ID, cookie: s.cookie, ...WRITE(s.csrf) }, JSON.stringify({ confirm: "cut off access", code: bad[1] }));
  await request(s.port, "POST", "/2fa", { ...ID, cookie: s.cookie, ...FORM }, "action=reset&code=" + bad[2]);
  await request(s.port, "POST", "/api/v2/settings", { ...ID, cookie: s.cookie, ...WRITE("not-a-token-" + bad[3]) }, "{}");
  const good = codeFor(SECRET, 1); await request(s.port, "POST", "/api/v2/security/panic", { ...ID, cookie: s.cookie, ...WRITE(s.csrf) }, JSON.stringify({ confirm: "cut off access", code: good }));
  const audit = JSON.stringify((await request(s.port, "GET", "/api/v2/security", { ...ID, cookie: "" })).json) + "\n" + JSON.stringify((await s.login({ ...ID, "x-forwarded-for": "100.1.1.3" }).catch(() => null)));
  const files = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/audit|log|\.jsonl?$/.test(e.name) && !/totp|passkeys/.test(e.name)) files.push(p); } };
  walk(s.home); assert.ok(files.length, "an audit file exists");
  const all = [s.output(), ...files.map((f) => fs.readFileSync(f, "utf8"))].join("\n");
  const cookieVal = s.cookie.split("=")[1];
  for (const [label, v] of [["secret (base32)", seed], ["secret (raw)", SECRET.toString()], ["cookie", cookieVal], ["csrf token", s.csrf], ["good code", good], ["typed wrong code", bad[1]], ["typed wrong code", bad[2]], ["typed wrong code", bad[3]], ["wrong code at unlock", bad[0]], ["otpauth", "otpauth://"]]) assert.ok(!all.includes(v), label + " must not be in logs or audit files");
  assert.ok(all.length > 200, "the log is not empty, so the check means something");
  // redaction is the second line of defence: even if a caller hands the audit a secret by mistake it is removed
  const dir = tmp(t, "sg5c-"); const S = createSecurity({ dataDir: dir, stepUp: { enabled: () => true, valid: () => true, expiryOf: () => 0, methods: () => ({}) }, now: () => Date.now() });
  S.record({ kind: "x", what: "typed code=123456 token=abcdef byx_step=1234.zzz byx_step_0123456789ab=5678.yyy otpauth://totp/x?secret=JBSWY3DPEHPK3PXP key: JBSWY3DPEHPK3PXPJBSWY3DPEH csrf=abc " + "a1".repeat(20) + " 12345678", who: "secret=hunter2", res: "ok" });
  const row = S.list()[0]; const text = JSON.stringify(row);
  for (const v of ["123456", "abcdef", "1234.zzz", "5678.yyy", "JBSWY3DPEHPK3PXP", "hunter2", "a1a1a1a1a1a1a1a1", "12345678"]) assert.ok(!text.includes(v), "redacted: " + v + " in " + text);
  assert.match(text, /\[removed\]/);
});

// ===================================================================================================== SG-11
function fakePty() { const spawned = []; return { spawned, spawn(file, args, opts) { const h = { file, args, opts, written: [], dataCb: null }; h.p = { pid: 4000 + spawned.length, onData: (cb) => (h.dataCb = cb), onExit: () => {}, resize: () => {}, kill: () => {}, write: (d) => h.written.push(d) }; spawned.push(h); return h.p; } }; }
function terms(t, extra = {}) {
  const dir = tmp(t, "sg11-"), cwd = tmp(t, "sg11cwd-"), pty = fakePty();
  const m = createTerminals({ pty, claudeBin: "C:\\fake\\claude.exe", copilotBin: "C:\\fake\\copilot.cmd", dataDir: dir, pollMs: 15, quietMs: 40, idleGoMs: 120, submitMs: 150, pasteWaitMs: 100, pasteQuietMs: 30, hookScript: "C:\\x\\terminal-hook.js", nodeBin: "C:\\node\\node.exe", env: { PATH: "x", USERPROFILE: dir, ...(extra.env || {}) }, ...Object.fromEntries(Object.entries(extra).filter(([k]) => k !== "env")) });
  t.after(() => m.stop()); return { m, cwd, pty };
}
test("SG-11: bypass permissions is off by default; only BYX_ALLOW_BYPASS=1 (exactly) or the explicit option turns it on", (t) => {
  const D = terms(t);
  assert.equal(D.m.allowBypass, false); assert.ok(!D.m.modes().includes("bypassPermissions")); assert.ok(D.m.modes().includes("plan"));
  assert.throws(() => D.m.create({ cwd: D.cwd, permissionMode: "bypassPermissions" }), /permission mode must be one of/); assert.equal(D.pty.spawned.length, 0, "nothing was started");
  assert.throws(() => D.m.create({ cwd: D.cwd, account: "copilot", permissionMode: "bypassPermissions" }), /permission mode/, "Copilot's --allow-all-tools is behind the same switch");
  D.m.create({ cwd: D.cwd }); const a = D.pty.spawned[0].args;
  assert.ok(!a.includes("--allow-dangerously-skip-permissions"), "no bypass flag on claude"); assert.equal(a[a.indexOf("--permission-mode") + 1], "default");
  D.m.create({ cwd: D.cwd, account: "copilot", permissionMode: "plan" }); assert.ok(!D.pty.spawned[1].args.includes("--allow-all-tools"), "no allow-all on copilot");
  // anything but the exact string "1" stays off
  for (const v of ["", "0", "true", "TRUE", "yes", "on", "2", " 1", "1 ", "false"]) { const X = terms(t, { env: { BYX_ALLOW_BYPASS: v, BYX_AUTO_TRUST: v } }); assert.equal(X.m.allowBypass, false, JSON.stringify(v)); assert.ok(!X.m.modes().includes("bypassPermissions"), JSON.stringify(v)); }
  const on = terms(t, { env: { BYX_ALLOW_BYPASS: "1" } }); assert.equal(on.m.allowBypass, true); assert.ok(on.m.modes().includes("bypassPermissions"));
  // and a terminal that was saved in bypass mode starts in "default" when the switch is off
  on.m.create({ cwd: on.cwd, permissionMode: "bypassPermissions" }); assert.equal(on.pty.spawned[0].args[on.pty.spawned[0].args.indexOf("--permission-mode") + 1], "bypassPermissions");
  // the environment of the child never carries the switches
  const E = terms(t, { env: { BYX_ALLOW_BYPASS: "1", BYX_AUTO_TRUST: "1" } }); E.m.create({ cwd: E.cwd }); assert.equal(E.pty.spawned[0].opts.env.BYX_ALLOW_BYPASS, undefined, "claude cannot read the host's switch"); assert.equal(E.pty.spawned[0].opts.env.BYX_AUTO_TRUST, undefined);
});

test("SG-11: the folder-trust dialog is never answered for the person unless BYX_AUTO_TRUST=1", async (t) => {
  const dialog = "\x1b[2J Do you trust the files in this folder?\r\n 1. Yes, proceed\r\n";
  const off = terms(t); const t1 = off.m.create({ cwd: off.cwd }); off.pty.spawned[0].dataCb(dialog);
  const r = off.m.waitReady(off.m.get(t1.id), { timeoutMs: 1500 }); r.catch(() => {}); await sleep(1700);
  assert.ok(!off.pty.spawned[0].written.includes("\r"), "default: no Enter pressed for the person");
  const variants = ["0", "true", "yes", ""].map((v) => { const X = terms(t, { env: { BYX_AUTO_TRUST: v } }); const tt = X.m.create({ cwd: X.cwd }); X.pty.spawned[0].dataCb(dialog); const q = X.m.waitReady(X.m.get(tt.id), { timeoutMs: 1200 }); q.catch(() => {}); return [v, X]; });
  await sleep(1400); for (const [v, X] of variants) assert.ok(!X.pty.spawned[0].written.includes("\r"), "BYX_AUTO_TRUST=" + JSON.stringify(v) + " is off");
  const yes = terms(t, { env: { BYX_AUTO_TRUST: "1" } }); const ty = yes.m.create({ cwd: yes.cwd }); yes.pty.spawned[0].dataCb(dialog); yes.m.waitReady(yes.m.get(ty.id), { timeoutMs: 3000 }).catch(() => {}); await sleep(1800); assert.ok(yes.pty.spawned[0].written.includes("\r"), "and BYX_AUTO_TRUST=1 does press it (so the off cases above mean something)");
});

test("SG-11: the only writers of the folder-trust keys are BYX_AUTO_TRUST and the chat card's 'trust' answer on a click", () => {
  const fs = require("node:fs"), path = require("node:path"), root = path.join(__dirname, "..");
  const walk = (d, out = []) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name === "node_modules" || e.name === "public" || e.name.startsWith(".")) continue; const p = path.join(d, e.name); if (e.isDirectory()) walk(p, out); else if (/\.(ts|js)$/.test(e.name)) out.push(p); } return out; };
  const files = [...walk(path.join(root, "src")), ...walk(path.join(root, "v2")), ...walk(path.join(root, "web", "src")), ...walk(path.join(root, "server")), ...fs.readdirSync(root).filter((f) => /\.js$/.test(f)).map((f) => path.join(root, f))];
  const rel = (f) => path.relative(root, f).split(path.sep).join("/");
  const users = files.filter((f) => /selectTrustRow\(/.test(fs.readFileSync(f, "utf8")) && !/trust-keys\.ts$/.test(f)).map(rel).sort();
  assert.deepEqual(users, ["src/terminals/agents/claude.ts", "src/terminals/bridge/ops.ts"], "nothing else presses keys on the trust dialog");
  const ops = fs.readFileSync(path.join(root, "src", "terminals", "bridge", "ops.ts"), "utf8");
  assert.equal((ops.match(/selectTrustRow\(/g) || []).length, 1, "one call in ops.ts"); assert.ok(/async function answerTrustOp[\s\S]*?selectTrustRow\(/.test(ops.split("async function opAnswer")[0]), "it is inside the trust answer");
  assert.equal((ops.match(/answerTrustOp\(/g) || []).length, 2, "defined once, called once"); assert.ok(/choice === "trust"\) return answerTrustOp\(/.test(ops), "only the 'trust' choice reaches it");
  const claude = fs.readFileSync(path.join(root, "src", "terminals", "agents", "claude.ts"), "utf8");
  assert.ok(/async trust\(t\) \{\s*if \(t\.sessionStarted \|\| t\.trustTaps >= 5/.test(claude), "the automatic path keeps its own gates (before the session, at most five taps)");
  const input = fs.readFileSync(path.join(root, "src", "terminals", "input.ts"), "utf8"); assert.ok(/autoTrust/.test(input), "and it is only asked for when BYX_AUTO_TRUST is on");
});

test("SG-11: over the real server the mode list has no bypass, and every way of asking for it is refused (HTTP, the console socket, the mode op)", async (t) => {
  const s = await startServer(t, { prefix: "byx-sg11-" });
  const list = (await s.req("GET", "/api/terminals")).json; assert.ok(list.modes.includes("plan") && !list.modes.includes("bypassPermissions"));
  const dir = tmp(t, "sg11p-"); const mk = (b) => s.req("POST", "/api/terminals/new", WRITE(s.csrf), JSON.stringify({ project: dir, permissionMode: b }));
  const http = await mk("bypassPermissions"); assert.equal(http.status, 400); assert.doesNotMatch(http.body, /started/i);
  // the console's own socket
  const ws = wsConnect(s.port, "/ws"), got = []; ws.on("message", (d) => got.push(JSON.parse(String(d)))); t.after(() => ws.close()); await new Promise((r, j) => { ws.on("open", r); ws.on("error", j); });
  const until = async (fn) => { for (let i = 0; i < 100; i++) { const h = got.find(fn); if (h) return h; await sleep(30); } return null; };
  await until((m) => m.type === "csrf");
  ws.send(JSON.stringify({ type: "v2_term_create", project: "~", account: "default", mode: "bypassPermissions", permissionMode: "bypassPermissions", rid: 7, csrf: s.csrf }));
  const e = await until((m) => m.rid === 7); assert.equal(e.type, "v2_term_error"); assert.notEqual(e.ok, true);
  ws.send(JSON.stringify({ type: "v2_term_mode", id: "t1", mode: "bypassPermissions", rid: 8, csrf: s.csrf }));
  const e2 = await until((m) => m.rid === 8); assert.equal(e2.type, "v2_term_error");
  const { checkMode, modesFor } = require("../v2/term-ops");
  assert.equal(checkMode("bypassPermissions").ok, false, "off unless the caller says the host allowed it"); assert.equal(checkMode("bypassPermissions", false, "copilot").ok, false); assert.equal(checkMode("bypassPermissions", true).ok, true);
  assert.ok(!modesFor(false).includes("bypassPermissions") && modesFor(true).includes("bypassPermissions"));
  assert.match(read("v2/terminal-bridge.js"), /terms\.allowBypass === true/, "the bridge reads the same switch as the terminals");
});

// ===================================================================================================== every route and upgrade is behind the gate
const OPEN = ["/unlock", "/api/stepup", "/passkey.js", "/manifest.json", "/icon-192.png", "/icon.svg", "/design/tokens.css", "/design/pages.css", "/design/theme.js", "/fonts/Inter-variable.woff2", "/api/passkey/auth-options", "/api/passkey/auth"];
const CLOSED = ["/", "/ver", "/2fa", "/api/projects", "/api/projects/discover", "/api/projects/new", "/api/library", "/api/library/item", "/api/servers", "/api/servers/add", "/api/servers/check", "/api/servers/detail",
  "/api/terminals", "/api/terminals/new", "/api/terminals/kill", "/api/terminals/remove", "/api/terminals/resume", "/api/terminals/send", "/api/terminals/takeover", "/api/terminals/kill-outside", "/api/terminals/kill-all", "/api/terminals/kill-orphan",
  "/api/passkey/enrol-options", "/api/passkey/reg-options", "/api/passkey/register", "/api/passkey/remove", "/api/v2/accounts", "/api/v2/attachments", "/api/v2/changelog", "/api/v2/voice", "/api/v2/voice/setup", "/api/v2/voice/transcribe", "/api/v2/voice/live", "/api/v2/claude-memory", "/api/v2/claude-memory/note", "/api/v2/custom-providers", "/api/v2/logins", "/api/v2/logins/chrome-browsers", "/api/v2/logins/chrome-profile", "/api/v2/clis", "/api/v2/shared", "/api/v2/crosstalk", "/api/v2/mcp", "/api/v2/setup/mcp", "/api/v2/credentials", "/api/v2/credentials/status", "/api/v2/earlier-chats", "/api/v2/prompts",
  "/api/v2/push/key", "/api/v2/push/status", "/api/v2/push/subscribe", "/api/v2/push/test", "/api/v2/push/unsubscribe", "/api/v2/security", "/api/v2/security/lock", "/api/v2/security/panic", "/api/v2/settings", "/api/v2/skills", "/api/v2/server-usage", "/api/v2/term", "/api/v2/term/t1/transcript", "/api/v2/term-images/a.png", "/api/v2/term-files", "/api/v2/term-files/remove", "/api/v2/files/x", "/api/v2/nothing-here",
  "/api/v2/synced", "/api/v2/synced/record", "/api/v2/synced/image", "/api/v2/synced/accept", "/api/v2/synced/delete", "/api/v2/synced/delete-device", "/api/v2/synced/continue", "/api/v2/sync-out", "/api/v2/bypass",      // the console's view of synced records (v2/synced.js)
  "/api/v2/flows", "/api/v2/flows/run",      // Workflows (v2/flows/)
  "/api/v2/security/link-requests", "/api/v2/security/devices/approve", "/api/v2/security/devices/approve-options", "/api/v2/security/devices/deny", "/api/v2/security/devices/revoke",
  "/api/v2/claude-memory/notes", "/api/v2/claude-memory/history", "/api/v2/claude-memory/search", "/api/v2/claude-memory/create",
  "/api/v2/setup",      // Setup scan (v2/setup-scan.js)
  "/api/v2/setup/memory",      // the setup map's memory adopt (v2/setup-memory.js)
  "/api/v2/setup/adopt", "/api/v2/setup/item",      // the setup store and Adopt (v2/setup-adopt.js)
  "/v2/index.html", "/v2/assets/x.js", "/vendor/xterm/xterm.js", "/data/x", "/nonexistent", "/server.js", "/package.json", "/..%2fserver.js", "/hook/x", "/bridge", "/ws", "/term-ws", "/api/local/ws-ticket", "/api/local/running"];
const OTHER = ["/setup", "/api/browser-agent/", "/api/browser-agent/open_my_chrome"];      // /setup: this computer only (SG-2 tests); /api/browser-agent/: loopback and a per-chat key (tested below)
// A paired Byx Desktop's routes (gate.js checkDevice, devices.js): the allowed login still on every one, but no second factor (the device key is its proof; test/devices-http.test.js).
// Sync (sync-store.js): a device's Sync token only, never a cookie (test/sync-http.test.js).
const DEVICE = ["/api/hello", ...Object.values(require("../src/protocol.ts").DEVICE_ROUTES), ...Object.values(require("../src/protocol.ts").SYNC_ROUTES)];
const METHODS = ["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"];

test("gate: every route the source mentions is in the route list this test walks (a new route cannot be added without being listed here)", () => {
  const known = [...OPEN, ...CLOSED, ...OTHER, ...DEVICE];
  const found = new Set();
  const engine = ENGINE(); for (const f of ["server/server.js", "server/gate.js", "server/credentials.js", "server/mcp.js", "server/earlier-history.js", "v2/index.js", "v2/flows/index.js", "src/terminals/bridge/http.ts"]) assert.ok(engine.includes(f), f + " is scanned");
  for (const f of engine) {
    for (const m of read(f).matchAll(/["'`](\/(?:api|ws|term-ws|setup|unlock|2fa|ver|v2|passkey|hook|bridge)[A-Za-z0-9_./:\-]*)/g)) found.add(m[1]);
  }
  const missing = [...found].filter((p) => !known.some((k) => k === p || k.startsWith(p) || (p.endsWith("/") && k.startsWith(p.slice(0, -1))) || p.startsWith(k + "/")));
  assert.deepEqual(missing, [], "add these routes to OPEN/CLOSED in test/security-release-gate.test.js so they are walked");
  // a route registered in the table under /api/v2/ is listed under its own path: one below a listed path does not count
  const own = engine.flatMap((f) => [...read(f).matchAll(/\b(?:api|table)\.(?:get|post)\(\s*["'`](\/[^"'`]+)["'`]/g)].map((m) => ({ f, p: m[1] })));
  assert.ok(own.length >= 50, "the scan sees the registered routes: " + own.length);
  assert.deepEqual(own.filter(({ p }) => !known.includes(p)), [], "add these routes to CLOSED in test/security-release-gate.test.js so they are walked");
  // server.js answers from one route table (src/http/router.ts). Every entry names its path as a string literal the scan above reads, so a new entry fails here until it is listed.
  const table = /const ROUTES = createRouter\(\[([\s\S]*?)\n\], \{/.exec(read("server/server.js"));
  assert.ok(table, "server.js has its route table");
  const entries = [...table[1].matchAll(/^ {2}\{ (?:path|prefix|match): /gm)].length, literal = [...table[1].matchAll(/^ {2}\{ (?:path|prefix): "(\/[^"]*)"/gm)].map((m) => m[1]);
  assert.equal(literal.length + 1, entries, "every entry but the /v2 redirect (a RegExp; /v2/index.html is walked) names its path as a string literal");
  for (const p of literal) if (p !== "/") assert.ok(found.has(p), p + " (a route table entry) is read by the scan");
});

test("gate: every route, every method, without a login, with the wrong login, with forged headers: 403; with the login but not unlocked: locked", async (t) => {
  const s = await startServer(t, { prefix: "byx-gate-", session: false });
  const bodyFor = (m) => (m === "POST" || m === "PUT" || m === "PATCH" ? "{}" : undefined);
  const hit = (m, p, h) => request(s.port, m, p, { ...(bodyFor(m) ? { "content-type": "application/json", "x-byx": "1" } : {}), ...h }, bodyFor(m));
  const NONE = {}, EVIL = { "tailscale-user-login": "evil@example.com", "x-forwarded-for": "100.9.9.9" }, FORGED = { "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.9.9.9" };
  const NOIP = { "tailscale-user-login": "me@example.com" }, FUNNEL = { ...ID, "tailscale-funnel-request": "?1" }, STRANGER = { "tailscale-user-login": "me@example.com", "x-forwarded-for": "203.0.113.7" };
  const bad = [];
  const all = [...OPEN, ...CLOSED.filter((p) => p !== "/ws" && p !== "/term-ws"), "/ws", "/term-ws", ...DEVICE];
  // at most 32 requests at once: ~3000 in one burst overflowed the listen backlog (macOS somaxconn is 128) and came back as ECONNRESET, not as an answer
  const pool = async (jobs, n = 32) => { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < jobs.length) await jobs[i++](); })); };
  await pool(all.flatMap((p) => METHODS.flatMap((m) => [["none", NONE], ["evil", EVIL], ["forged", FORGED], ["noip", NOIP], ["funnel", FUNNEL], ["stranger", STRANGER]].map(([label, h]) => async () => {
    const r = await hit(m, p, h); if (r.status !== 403) bad.push(label + " " + m + " " + p + " -> " + r.status);
  }))));
  assert.deepEqual(bad, [], "every request that is not a verified allowed person is refused with 403 and nothing more");
  // identity ok, second factor not passed
  const locked = []; const open = new Set(OPEN);
  await pool(CLOSED.flatMap((p) => METHODS.map((m) => async () => {
    const r = await hit(m, p, { ...ID, accept: "application/json" }); if (r.status !== 401) locked.push(m + " " + p + " -> " + r.status);
    else if (m !== "HEAD" && m !== "OPTIONS" && !(r.json && r.json.locked === true)) locked.push(m + " " + p + " -> 401 without the locked answer");
  })));
  assert.deepEqual(locked, [], "a verified person who has not passed the second factor gets 401 locked on everything that is not a pre-unlock page");
  // a made-up access token opens nothing: every closed route answers the device refusal (fetch a new token), never the route
  const forged = [];
  await pool(CLOSED.filter((p) => p !== "/ws" && p !== "/term-ws").map((p) => async () => { const r = await hit("GET", p, { ...ID, authorization: "Bearer byxd1.AAAAAAAA.99999999999999.AAAA." + "A".repeat(43) }); if (r.status !== 401 || !(r.json && r.json.code === "token_expired")) forged.push(p + " -> " + r.status); }));
  assert.deepEqual(forged, [], "a forged device token is refused everywhere");
  const page = await hit("GET", "/", { ...ID, accept: "text/html" }); assert.equal(page.status, 303); assert.equal(page.headers.location, "/unlock");
  // unknown paths do not reveal what exists: the same answer for a real and a made-up path
  assert.equal((await hit("GET", "/api/v2/security", ID)).status, (await hit("GET", "/api/v2/zzz", ID)).status);
  // the pre-unlock pages are only the pages and static files in OPEN, and they hold no secrets
  for (const p of OPEN.filter((x) => x !== "/api/passkey/auth-options" && x !== "/api/passkey/auth")) { const r = await hit("GET", p, ID); assert.ok(r.status === 200 || r.status === 400, p + " " + r.status); }
  assert.equal((await hit("GET", "/api/stepup", ID)).json.csrf, undefined); assert.equal(open.has("/api/projects"), false);
  // the live browser's agent route: loopback only with a per-chat key; the tailnet's identity does not open it
  assert.equal((await hit("POST", "/api/browser-agent/click", ID)).status, 403, "identity headers are not how this route is reached");
  assert.equal((await hit("GET", "/api/browser-agent/click", NONE)).status, 403, "GET is not allowed");
  assert.ok([401, 403, 404].includes((await hit("POST", "/api/browser-agent/click", NONE)).status), "no key, no service");
  assert.ok([401, 403, 404].includes((await request(s.port, "POST", "/api/browser-agent/click", { authorization: "Bearer wrong", "x-byx-terminal": "t1", "content-type": "application/json" }, "{}")).status), "wrong key");
});

test("gate: every WebSocket upgrade is behind identity, the second factor and a same-origin Origin, and only /ws and /term-ws exist", async (t) => {
  const s = await startServer(t, { prefix: "byx-gws-" });      // unlocked session available as s.cookie
  const EVIL = { "tailscale-user-login": "evil@example.com", "x-forwarded-for": "100.9.9.9" }, FORGED = { "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.9.9.9" };
  for (const p of ["/ws", "/term-ws?id=t1", "/bridge", "/", "/ws/extra", "/api/v2/term", "/hook/x"]) {
    const real = p === "/ws";
    assert.equal(await wsTry(s.port, p, { headers: { "tailscale-user-login": "", "x-forwarded-for": "" }, cookie: "" }), "refused", p + ": no identity and no cookie");
    assert.equal(await wsTry(s.port, p, { headers: EVIL, cookie: s.cookie }), "refused", p + ": wrong login");
    assert.equal(await wsTry(s.port, p, { headers: FORGED, cookie: s.cookie }), "refused", p + ": right login, wrong address, valid cookie");
    assert.equal(await wsTry(s.port, p, { headers: { "tailscale-funnel-request": "?1" }, cookie: s.cookie }), "refused", p + ": through Funnel");
    assert.equal(await wsTry(s.port, p, { cookie: "" }), "refused", p + ": identity but not unlocked");
    assert.equal(await wsTry(s.port, p, { cookie: s.cookie.split("=")[0] + "=" + (Date.now() + 3600e3) + ".forged" }), "refused", p + ": forged cookie");
    assert.equal(await wsTry(s.port, p, { cookie: s.cookie, origin: "http://evil.example" }), "refused", p + ": a hostile page's socket (wrong Origin)");
    assert.equal(await wsTry(s.port, p, { cookie: s.cookie, origin: "null" }), "refused", p + ": Origin null");
    const okish = await wsTry(s.port, p, { cookie: s.cookie });
    if (real) assert.equal(okish, "open", "the console's own socket works"); else if (p.startsWith("/term-ws")) assert.equal(okish, "closed:4404", "a real path with a terminal that does not exist"); else assert.equal(okish, "refused", p + " is not a socket");
  }
});

// ===================================================================================================== security headers
test("headers: every kind of answer carries the security headers (JSON, refusal, redirect, locked, page, static file, 404, 405, 413)", async (t) => {
  const s = await startServer(t, { prefix: "byx-hdr-" }), locked = await startServer(t, { prefix: "byx-hdr2-", session: false });
  const kinds = [];
  const add = async (label, port, m, p, h = {}, body) => kinds.push([label, await request(port, m, p, h, body)]);
  await add("json", s.port, "GET", "/api/projects", ID);
  await add("v2 json", s.port, "GET", "/api/v2/settings", ID);
  await add("ver text", s.port, "GET", "/ver", ID);
  await add("refusal 403", s.port, "GET", "/api/projects", {});
  await add("refusal evil", s.port, "GET", "/", { "tailscale-user-login": "evil@example.com", "x-forwarded-for": "100.9.9.9" });
  await add("locked 401", locked.port, "GET", "/api/projects", { ...ID, accept: "application/json" });
  await add("unlock redirect", locked.port, "GET", "/", { ...ID, accept: "text/html" });
  await add("unlock page", locked.port, "GET", "/unlock", ID);
  await add("2fa page", s.port, "GET", "/2fa", ID);
  await add("css", locked.port, "GET", "/design/pages.css", ID);
  await add("font", locked.port, "GET", "/fonts/Inter-variable.woff2", ID);
  await add("console page", s.port, "GET", "/", { ...ID, accept: "text/html" });
  await add("v2 redirect", s.port, "GET", "/v2", ID);
  await add("404", s.port, "GET", "/nothing-here", ID);
  await add("405", s.port, "PUT", "/api/projects", ID);
  await add("413", s.port, "POST", "/api/projects/new", WRITE(s.csrf, { cookie: s.cookie, ...ID }), JSON.stringify({ name: "x".repeat(5000) }));
  await add("https hsts", s.port, "GET", "/api/projects", { ...ID, "x-forwarded-proto": "https" });
  await add("setup page", locked.port, "GET", "/setup?token=nope", {});
  for (const [label, r] of kinds) {
    const h = r.headers;
    assert.equal(h["x-content-type-options"], "nosniff", label); assert.equal(h["x-frame-options"], "DENY", label);
    assert.match(h["referrer-policy"], /^(no-referrer|same-origin)$/, label); assert.match(h["cache-control"], /no-store/, label);
    assert.ok(h["content-security-policy"], label + " has a CSP"); assert.match(h["content-security-policy"], /frame-ancestors 'none'/, label);
    assert.doesNotMatch(h["content-security-policy"], /unsafe-eval|script-src[^;]*unsafe-inline|default-src \*|\*;/, label);
    assert.equal(h["cross-origin-resource-policy"], "same-origin", label); assert.equal(h["cross-origin-opener-policy"], "same-origin", label); assert.match(h["permissions-policy"], /camera=\(\)/, label);
    assert.equal(h["x-powered-by"], undefined, label + " does not advertise the framework");
  }
  const by = Object.fromEntries(kinds);
  assert.equal(by["json"].status, 200); assert.equal(by["refusal 403"].status, 403); assert.equal(by["404"].status, 404); assert.equal(by["405"].status, 405); assert.equal(by["413"].status, 413);
  assert.match(by["json"].headers["content-security-policy"], /default-src 'none'/, "API answers: nothing may load");
  assert.ok(by["https hsts"].headers["strict-transport-security"], "HSTS only over https"); assert.equal(by["json"].headers["strict-transport-security"], undefined);
  const con = by["console page"]; if (con.status === 200) {
    const csp = con.headers["content-security-policy"]; assert.match(csp, /script-src 'self'/); assert.match(csp, /connect-src 'self' ws:\/\/127\.0\.0\.1:\d+ wss:\/\/127\.0\.0\.1:\d+/); assert.match(csp, /object-src 'none'/); assert.match(csp, /base-uri 'none'/);
    assert.doesNotMatch(con.body, /<script(?![^>]*\bsrc=)[^>]*>[^<]/, "the console page has no inline script, so the strict script-src holds");
  }
  assert.doesNotMatch(by["unlock page"].body, /<script(?![^>]*\bsrc=)[^>]*>[^<]/, "no inline script on the pre-unlock pages"); assert.doesNotMatch(by["unlock page"].headers["content-security-policy"], /unsafe-inline/);
  // a host with odd characters never lands in the CSP
  const odd = await request(s.port, "GET", "/", { ...ID, host: "x; script-src *" }); assert.doesNotMatch(String(odd.headers["content-security-policy"] || ""), /script-src \*/);
  const { appCsp, API_CSP } = require("../server/security-headers"); assert.ok(!/ws:\/\/[^ ]*[;]/.test(appCsp("a b;c")), "appCsp ignores a host that is not a plain host name"); assert.match(API_CSP, /default-src 'none'/);
});

// ===================================================================================================== uploads and body limits
test("limits: request bodies are capped (413), a stalled upload is dropped, and the websocket payload is capped", async (t) => {
  const s = await startServer(t, { prefix: "byx-lim-" });
  const big = (n) => JSON.stringify({ name: "x".repeat(n) });
  const W = { ...ID, cookie: s.cookie, ...WRITE(s.csrf) };
  for (const [p, limit] of [["/api/projects/new", 2000], ["/api/servers/add", 20000], ["/api/servers/check", 20000], ["/api/v2/settings", 65536], ["/api/terminals/new", 120000]]) {
    const over = await request(s.port, "POST", p, W, big(limit + 100)); assert.equal(over.status, 413, p + " over its limit: " + over.status);
    const under = await request(s.port, "POST", p, W, big(20)); assert.notEqual(under.status, 413, p + " a small body is fine");
  }
  // a body that lies about its length, and one that never ends
  const raw = (head, body, ms = 10000) => new Promise((resolve) => { const c = net.connect(s.port, "127.0.0.1", () => { c.write(head); if (body) c.write(body); }); let out = ""; const fin = () => { clearTimeout(timer); c.destroy(); resolve(out); }; const timer = setTimeout(fin, ms); c.on("data", (d) => { out += d; if (out.includes("\r\n\r\n")) fin(); }); c.on("close", fin); c.on("error", fin); });   // done as soon as the answer's head is in (the wait is only an upper bound; a slow machine must not turn a late 413 into an empty answer)
  const H = (extra) => ["POST /api/projects/new HTTP/1.1", "Host: 127.0.0.1:" + s.port, "tailscale-user-login: me@example.com", "x-forwarded-for: 100.1.1.1", "cookie: " + s.cookie, "x-csrf-token: " + s.csrf, "x-byx: 1", "content-type: application/json", ...extra, "", ""].join("\r\n");
  // only the head: the refusal must come from the announced length alone (sending a body as well made Windows reset the socket on the server's close, which drops the 413 before it is read)
  const lie = await raw(H(["Content-Length: 99999999"]), ""); assert.match(lie, /^HTTP\/1\.1 413/, "an announced huge body is refused without reading it all");
  const chunked = await raw(H(["Transfer-Encoding: chunked"]), (3000).toString(16) + "\r\n" + "x".repeat(3000) + "\r\n0\r\n\r\n"); assert.match(chunked, /^HTTP\/1\.1 413/, "chunked bodies are counted too");
  const src = read("server/server.js"); assert.match(src, /headersTimeout\s*=\s*\d+/); assert.match(src, /requestTimeout\s*=\s*\d+/);
  // websockets: payload caps
  assert.match(src, /new WebSocketServer\(\{ noServer: true, maxPayload: 12 << 20 \}\)/); assert.match(src, /new WebSocketServer\(\{ noServer: true, maxPayload: 128 << 10 \}\)/);
  const ws = wsConnect(s.port, "/ws"); await new Promise((r, j) => { ws.on("open", r); ws.on("error", j); });
  const closed = new Promise((r) => ws.on("close", (c) => r(c))); ws.send(Buffer.alloc(13 << 20, 97).toString()); assert.equal(await closed, 1009, "a 13 MB message closes the socket (limit 12 MB)");
  // every body read in the code states a limit or takes the default; nothing reads a body by hand
  // (http-kit.js is where the body is read; sync-store.js reads through read(limit), and names a limit each time)
  const sync = [...read("server/sync-store.js").matchAll(/await read\(([^)]*)\)/g)].map((m) => m[1]); assert.ok(sync.length >= 3 && sync.every((a) => /^[A-Z][A-Z_]*(?:, "raw")?$/.test(a)), "sync-store.js: " + sync);
  let bodies = 0;
  for (const f of ENGINE()) {
    const code = read(f); assert.ok(f === "server/http-kit.js" || !/req\.on\(["']data["']/.test(code), f + " reads a request body by hand");
    if (f !== "server/http-kit.js" && f !== "server/sync-store.js") for (const m of code.matchAll(/readBody\(req(?:, \{([^}]*)\})?/g)) assert.ok(!m[1] || /limit:\s*[\w.]+/.test(m[1]) || /as:/.test(m[1]), f + ": readBody with a strange option " + m[0]);
    // the route table's c.body(limit, as): the default, or a number or a named size
    for (const m of code.matchAll(/\bc\.body\(([^)]*)\)/g)) { bodies++; assert.ok(/^(?:(?:\d+ \* )?(?:\d+|[A-Z][\w.]*)(?: \+ \d+)?(?:, "raw")?)?$/.test(m[1]) && !/Infinity|MAX_SAFE/.test(m[1]), f + ": c.body with a strange limit " + m[0]); }
  }
  assert.ok(bodies >= 25, "the scan sees the route table's body reads: " + bodies);
});

// ===================================================================================================== child_process hygiene
test("no shell: no shell:true, no exec()/execSync(), no command string built by concatenation anywhere in the shipped code", () => {
  const files = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (["node_modules", ".git", "test", "public", "web", "data", "vendor", "build", "engine-dist", "target"].includes(e.name)) continue; const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (SOURCE.test(e.name)) files.push(p); } };
  walk(ROOT); assert.ok(files.length > 30); assert.ok(srcTs().every((f) => files.includes(path.join(ROOT, f))), "the TypeScript sources are scanned too");
  const bad = [];
  for (const f of files) {
    const code = fs.readFileSync(f, "utf8").replace(/\/\/[^\n]*/g, ""), rel = path.relative(ROOT, f);
    if (/\bshell\s*:\s*(true|process\.platform|[^f\s,}][^,}]*)/.test(code)) bad.push(rel + ": shell option");
    if (/\b(?:child_process|cp)\.(exec|execSync)\(/.test(code)) bad.push(rel + ": child_process.exec");
    const imp = /const\s*\{([^}]*)\}\s*=\s*require\(["'](?:node:)?child_process["']\)/g; let m;
    while ((m = imp.exec(code))) { const names = m[1].split(",").map((x) => x.trim().split(":")[0].trim()); for (const n of names) if (n === "exec" || n === "execSync") bad.push(rel + ": imports " + n); }
    const esm = /import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*["'](?:node:)?child_process["']/g;
    while ((m = esm.exec(code))) { const names = m[1].split(",").map((x) => x.trim().split(/\s+as\s+/)[0].trim()); for (const n of names) if (n === "exec" || n === "execSync") bad.push(rel + ": imports " + n); }
    for (const c of code.matchAll(/\b(spawn|spawnSync|execFile|execFileSync)\(\s*([^,)]*)/g)) { const first = c[2].trim(); if (/^`/.test(first) || /["'`]\s*\+|\+\s*["'`]/.test(first)) bad.push(rel + ": " + c[1] + "(" + first.slice(0, 40)); }
  }
  assert.deepEqual(bad, [], "use execFile/spawn with an argument array, never a shell or a string");
});

// ===================================================================================================== SG-6 / SG-6b
const { lockDownFile, lockDownDir, writeSecretFile, createLockedFile } = require("../server/secure-file");
const SID = "S-1-5-21-111-222-333-1001";
// Who may open this file? win32: every principal icacls lists; elsewhere: the mode bits, and on macOS also every ACL entry `ls -le` shows (an allow entry gets past
// the mode bits, and Byx removes them all). Returns a list of problems (empty = owner only).
function aclProblems(file) {
  if (process.platform !== "win32") {
    const m = fs.statSync(file).mode & 0o777, bad = m & 0o077 ? ["mode " + m.toString(8)] : [];
    // macOS: any ACL entry is a problem, except the owner-only pair secure-file.js puts on a folder (the owner allowed, everyone denied), which only narrows access
    const me = os.userInfo().username, ours = (l) => new RegExp("^\\s*\\d+:\\s+(user:" + me.replace(/[.]/g, "\\.") + " (inherited )?allow|group:everyone (inherited )?deny) ").test(l);
    if (process.platform === "darwin") for (const line of cp.execFileSync("/bin/ls", ["-led", file], { encoding: "utf8" }).split("\n").slice(1)) if (/^\s*\d+:\s/.test(line) && !ours(line)) bad.push("acl " + line.trim());
    return bad;
  }
  const out = cp.execFileSync(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "icacls.exe"), [file], { encoding: "utf8" });
  const me = os.userInfo().username.toLowerCase(), bad = [];
  for (const line of out.split(/\r?\n/)) {
    const k = line.indexOf(":("); if (k < 0) continue;
    const who = line.slice(0, k).trim().split(/\s+/).pop().toLowerCase();      // "<path> NT AUTHORITY\SYSTEM:(F)" -> "authority\system"
    if (!(who === "system" || who.endsWith("\\system") || who.endsWith("\\" + me) || who === me)) bad.push(line.trim());
  }
  return bad;
}

test("SG-6: the ACL helper (unit): Windows runs icacls by SID, no inheritance, owner and SYSTEM only, everyone else stripped; elsewhere chmod 600/700; a failure writes nothing", (t) => {
  const d = tmp(t), calls = [];
  const fake = (file, args) => { calls.push({ file, args }); };
  const win = { platform: "win32", execFileSync: fake, sid: SID };
  const f = path.join(d, "secret.txt"); fs.writeFileSync(f, "x");
  lockDownFile(f, win);
  assert.equal(calls.length, 1); assert.match(calls[0].file, /System32[\\/]icacls\.exe$/i, "the full path to icacls, not a bare name that could resolve elsewhere");
  assert.deepEqual(calls[0].args, [f, "/inheritance:r", "/grant:r", "*" + SID + ":F", "*S-1-5-18:F", "/remove:g", "*S-1-1-0", "*S-1-5-11", "*S-1-5-32-545", "*S-1-5-32-544"], "inheritance removed; grant by SID; Everyone, Authenticated Users and Users removed");
  assert.ok(!calls[0].args.some((a) => /^(everyone|users|authenticated)/i.test(a)), "never granted by name");
  calls.length = 0; lockDownDir(d, win);
  assert.ok(calls[0].args.includes("*" + SID + ":(OI)(CI)F") && calls[0].args.includes("*S-1-5-18:(OI)(CI)F"), "a folder is locked so that what is created in it later inherits owner-only");
  assert.ok(!calls[0].args.includes("/T"), "never '/inheritance:r /T' (that strips existing children bare)"); assert.deepEqual(calls[1].args.slice(1), ["/reset", "/T", "/C", "/Q"], "what is already inside is put back to 'inherit from the folder'");
  const modes = []; const posix = { platform: "linux", chmodSync: (p, m) => modes.push([path.basename(p), m]), execFileSync: () => { throw new Error("no icacls on this platform"); } };
  lockDownFile(f, posix); lockDownDir(d, posix); assert.deepEqual(modes.map((x) => x[1]), [0o600, 0o700]);
  // fails closed: no secret on disk, no temp file left, the old file untouched, and the error never carries the content
  const target = path.join(d, "keys.json"); fs.writeFileSync(target, "OLD");
  assert.throws(() => writeSecretFile(target, "TOPSECRET-VALUE-123", { platform: "win32", sid: SID, execFileSync: () => { throw new Error("icacls: access denied"); } }), (e) => /could not save a secret file safely/.test(e.message) && !e.message.includes("TOPSECRET"), "it says it could not, and never repeats the content");
  assert.equal(fs.readFileSync(target, "utf8"), "OLD", "the old file is untouched when the new one could not be locked");
  assert.deepEqual(fs.readdirSync(d).filter((n) => n.endsWith(".tmp")), [], "no half-written temp file is left");
  // the order that matters: the file is locked while still EMPTY, then filled
  const seen = []; writeSecretFile(path.join(d, "ordered.json"), "VALUE", { platform: "win32", sid: SID, execFileSync: (_f, a) => { seen.push(fs.readFileSync(a[0], "utf8")); } });
  assert.deepEqual(seen, [""], "the secret is written only after the permissions were set"); assert.equal(fs.readFileSync(path.join(d, "ordered.json"), "utf8"), "VALUE");
  assert.equal(createLockedFile(path.join(d, "log.jsonl"), win), true); assert.equal(createLockedFile(path.join(d, "log.jsonl"), win), false, "an existing file is left alone");
});

test("SG-6: a folder that is locked has what is already in it tightened too (POSIX: group and others lose every bit, links are not followed), and another user's folder is refused", (t) => {
  const d = tmp(t), sub = path.join(d, "sub"); fs.mkdirSync(sub); fs.writeFileSync(path.join(d, "a.json"), "{}"); fs.writeFileSync(path.join(sub, "b.json"), "{}");
  if (process.platform !== "win32") { fs.chmodSync(sub, 0o755); fs.chmodSync(path.join(d, "a.json"), 0o644); fs.chmodSync(path.join(sub, "b.json"), 0o644); }      // widened on purpose: the run's umask may be 077
  const outside = path.join(tmp(t), "outside.txt"); fs.writeFileSync(outside, "x"); let linked = false; try { fs.symlinkSync(outside, path.join(d, "link")); linked = true; } catch { /* no link rights here (Windows) */ }
  const modes = new Map(), fake = { platform: "linux", children: true, chmodSync: (p, m) => modes.set(path.relative(d, p).replace(/\\/g, "/"), m), execFileSync: () => { throw new Error("no setfacl here"); } };
  lockDownDir(d, fake);
  assert.deepEqual([...modes.keys()].sort(), ["", "a.json", "sub", "sub/b.json"], "the folder and everything in it, never the link" + (linked ? "" : " (no link made on this machine)"));
  assert.equal(modes.get(""), 0o700); for (const [k, m] of modes) assert.equal(m & 0o077, 0, k + " keeps no group or other bit");
  // another user's folder: refused before anything is changed, with a code the server acts on
  const seen = []; assert.throws(() => lockDownDir(d, { platform: "linux", getuid: () => 4242, statSync: () => ({ uid: 1000 }), chmodSync: (p) => seen.push(p) }), (e) => e.code === "EOWNER" && /belongs to another user \(uid 1000\), not to you \(uid 4242\)/.test(e.message));
  assert.deepEqual(seen, [], "nothing was changed in a folder that is not ours");
  assert.match(read("server/secure-file.js"), /process\.umask\(0o077\)/, "the process umask is owner-only");
  const srv = read("server/server.js").split("\n"), first = srv.findIndex((l) => /^(const|let|var|require)\b/.test(l) || /require\(/.test(l));
  assert.match(srv[first], /require\("\.\/secure-file"\)\.ownerOnlyProcess\(\)/, "server.js makes itself owner-only before it loads or writes anything else");
});

test("SG-6 (POSIX, real): lockDownDir tightens the files already there and leaves what a link points at alone; the server refuses a data folder of another user", { skip: process.platform === "win32" }, (t) => {
  const d = tmp(t), sub = path.join(d, "sub"), f = path.join(sub, "old.json"), outside = path.join(tmp(t), "outside.txt");
  fs.mkdirSync(sub); fs.writeFileSync(f, "{}"); fs.writeFileSync(outside, "x");
  fs.chmodSync(sub, 0o775); fs.chmodSync(f, 0o664); fs.chmodSync(outside, 0o644); fs.symlinkSync(outside, path.join(d, "link"));      // widened on purpose
  lockDownDir(d);
  assert.deepEqual([d, sub, f].map(aclProblems), [[], [], []], "the folder, a folder in it and an old file in that are owner-only");
  assert.equal(fs.statSync(outside).mode & 0o777, 0o644, "the file a link points at is not touched");
  if (typeof process.getuid === "function" && process.getuid() !== 0) {
    const { runOnce } = require("./helpers/server");
    const r = runOnce({ env: { BYX_DATA: "/" } });
    assert.equal(r.status, 1, "it does not start"); assert.match(String(r.stderr), /the data folder \/ belongs to another user \(uid 0\)/);
  }
});

test("SG-6 (macOS, unit): every ACL entry is removed with /bin/chmod -N from a locked file, the folder and what is in it (never a link); a failure still leaves the mode bits; other systems never run it", (t) => {
  const d = tmp(t), sub = path.join(d, "sub"), f = path.join(sub, "b.json"); fs.mkdirSync(sub); fs.writeFileSync(path.join(d, "a.json"), "{}"); fs.writeFileSync(f, "{}");
  const outside = path.join(tmp(t), "outside.txt"); fs.writeFileSync(outside, "x"); let linked = false; try { fs.symlinkSync(outside, path.join(d, "link")); linked = true; } catch { /* no link rights here (Windows) */ }
  const calls = [], modes = [], mac = { platform: "darwin", user: "me", getuid: () => 501, statSync: () => ({ uid: 501 }), chmodSync: (p, m) => modes.push([p, m]), execFileSync: (file, args, opts) => { calls.push({ file, args, opts }); } };
  lockDownFile(f, mac);
  assert.deepEqual(modes, [[f, 0o600]], "the mode bits first"); assert.deepEqual(calls.map((c) => [c.file, c.args]), [["/bin/chmod", ["-N", "--", f]]], "then the ACL is removed, by the full path to chmod, with '--' before the path");
  assert.equal(calls[0].opts.stdio, "ignore"); assert.ok(calls[0].opts.env && !calls[0].opts.shell, "a scrubbed environment and no shell");
  // a folder: the ACL comes off it and what is in it, then the folder gets the inherited owner-allow, everyone-deny pair (in that order: the owner's entry first)
  const RIGHTS = "read,write,execute,delete,append,readattr,writeattr,readextattr,writeextattr,readsecurity,writesecurity,chown,list,search,add_file,add_subdirectory,delete_child,file_inherit,directory_inherit";
  const PAIR = [["+a", "user:me allow " + RIGHTS, d], ["+a#", "1", "everyone deny " + RIGHTS, d]];
  calls.length = 0; lockDownDir(d, { ...mac, children: true });
  assert.equal(calls.length, 3, "one chmod -N for the whole folder (paths are batched), then the pair"); assert.equal(calls[0].file, "/bin/chmod"); assert.deepEqual(calls[0].args.slice(0, 2), ["-N", "--"]);
  assert.deepEqual(calls.slice(1).map((c) => [c.file, c.args]), PAIR.map((a) => ["/bin/chmod", a]), "then the inherited pair, by the full path to chmod");
  assert.ok(calls.every((c) => c.opts.stdio === "ignore" && c.opts.env && !c.opts.shell));
  assert.deepEqual(calls[0].args.slice(2).map((p) => path.relative(d, p).replace(/\\/g, "/")).sort(), ["", "a.json", "sub", "sub/b.json"], "the folder and everything in it, never the link" + (linked ? "" : " (no link made on this machine)"));
  calls.length = 0; lockDownDir(d, mac); assert.deepEqual(calls.map((c) => c.args), [["-N", "--", d], ...PAIR], "a test that fakes chmodSync without children sees the folder only");
  // a user name chmod could misread gets no pair (the mode bits still keep others out); a pair that fails half way is removed again
  calls.length = 0; lockDownDir(d, { ...mac, user: "-x y" }); assert.deepEqual(calls.map((c) => c.args), [["-N", "--", d]], "no pair for an odd user name");
  calls.length = 0; lockDownDir(d, { ...mac, execFileSync: (file, args) => { calls.push({ args }); if (args[0] === "+a#") throw new Error("chmod: Invalid argument"); } });
  assert.deepEqual(calls.map((c) => c.args), [["-N", "--", d], PAIR[0], PAIR[1], ["-N", "--", d]], "a half-made pair is taken off again");
  // best effort: chmod -N failing never stops the lock or the write, and the mode bits are still set
  const failing = { ...mac, execFileSync: () => { throw new Error("chmod: Operation not supported"); } };
  modes.length = 0; lockDownFile(f, failing); lockDownDir(d, failing); assert.deepEqual(modes.map((x) => x[1]), [0o600, 0o700]);
  writeSecretFile(path.join(d, "s.json"), "VALUE", failing); assert.equal(fs.readFileSync(path.join(d, "s.json"), "utf8"), "VALUE");
  // writeSecretFile: the ACL comes off the temp file while it is still EMPTY (an ACL the folder passed on at create time never sees the secret)
  const seen = []; writeSecretFile(path.join(d, "ordered.json"), "VALUE", { ...mac, execFileSync: (_f, a) => { seen.push(fs.readFileSync(a[2], "utf8")); } });
  assert.deepEqual(seen, [""], "stripped before the secret is written");
  // many paths: batched, and each batch has '--' before its paths
  for (let i = 0; i < 450; i++) fs.writeFileSync(path.join(sub, "n" + i), "");
  calls.length = 0; lockDownDir(d, { ...mac, children: true }); const strips = calls.filter((c) => c.args[0] === "-N"); assert.equal(strips.length, 3, "200 paths per call"); assert.ok(strips.every((c) => c.args[1] === "--")); assert.equal(calls.length, 5, "and the pair once");
  // Linux and Windows never run chmod -N
  for (const platform of ["linux", "win32"]) {
    const ran = []; const o = { platform, sid: SID, chmodSync: () => {}, children: true, execFileSync: (file, args) => { ran.push(file); } };
    lockDownFile(f, o); lockDownDir(d, o); assert.ok(!ran.includes("/bin/chmod"), platform + " does not run chmod -N");
  }
});

test("SG-6 (macOS, real): an ACL allow entry on the data folder, a file in it and a new secret file is removed; ls -le shows none afterwards", { skip: process.platform !== "darwin" }, (t) => {
  const d = tmp(t, "byx-sg6-acl-"), sub = path.join(d, "sub"), old = path.join(sub, "old.json"), lone = path.join(tmp(t), "lone.json");
  fs.mkdirSync(sub); fs.writeFileSync(old, "{}"); fs.writeFileSync(lone, "{}");
  const addAcl = (p, rule) => cp.execFileSync("/bin/chmod", ["+a", rule, p], { stdio: "ignore" });
  addAcl(d, "everyone allow list,search,read,file_inherit,directory_inherit"); addAcl(sub, "everyone allow list,search"); addAcl(old, "everyone allow read"); addAcl(lone, "everyone allow read");
  assert.ok(aclProblems(d).some((x) => x.startsWith("acl ")) && aclProblems(old).some((x) => x.startsWith("acl ")), "(the checker does see an everyone entry)");
  const born = path.join(d, "born.json"); fs.writeFileSync(born, "{}"); assert.ok(aclProblems(born).some((x) => x.startsWith("acl ")), "(a file made in the folder inherits the entry)");
  lockDownDir(d); lockDownFile(lone);
  assert.deepEqual([d, sub, old, born, lone].map(aclProblems), [[], [], [], [], []], "no ACL entry and owner-only mode bits on the folder, what is in it and a single locked file");
  // (the folder's own pair is not in macOS's canonical order, so a plain +a is refused there: put the entry first, the worst place for it)
  cp.execFileSync("/bin/chmod", ["+a#", "0", "everyone allow read,file_inherit", d], { stdio: "ignore" }); const sec = path.join(d, "secret.json"); writeSecretFile(sec, "{}");
  assert.deepEqual(aclProblems(sec), [], "a secret written into a folder that passes on an ACL is owner-only anyway");
});

test("SG-6: with the real tools, every file Byx keeps a secret in ends up readable by the owner (and SYSTEM) only: authenticator seed, passkeys, push keys and subscriptions, provider keys, the audit log, the data folder", async (t) => {
  const d = tmp(t);
  // 1. the helper itself, on real files
  const f = path.join(d, "a.json"); writeSecretFile(f, "{}"); assert.deepEqual(aclProblems(f), [], "writeSecretFile");
  const wide = path.join(d, "wide.txt"); fs.writeFileSync(wide, "x"); if (process.platform === "win32") cp.execFileSync(path.join(process.env.SystemRoot, "System32", "icacls.exe"), [wide, "/grant", "*S-1-1-0:R"], { stdio: "ignore" });
  if (process.platform === "win32") assert.ok(aclProblems(wide).length > 0, "(the checker does see an Everyone entry)");
  lockDownFile(wide); assert.deepEqual(aclProblems(wide), [], "a file that had Everyone on it is stripped");
  // 2. the TOTP seed (stepup.createPending)
  const su = createStepUp({ file: path.join(d, "totp") }); su.createPending(); assert.deepEqual(aclProblems(path.join(d, "totp.pending")), [], "authenticator seed");
  // 3. push: VAPID private key and subscriptions
  const pdir = path.join(d, "push"); const push = require("../v2/push").createPush({ dataDir: pdir }); push.publicKey();
  assert.deepEqual(aclProblems(path.join(pdir, "push-vapid.json")), [], "VAPID keys");
  // 4. custom provider keys
  const ACC = require("../server/accounts"); t.after(() => ACC.setExtra([]));
  const cpf = path.join(d, "prov", "custom-providers.json"); const cprov = require("../v2/custom-providers").createCustomProviders({ file: cpf });
  await cprov.saveProvider({ id: "sg6", label: "SG6", baseUrl: "https://api.example.com/anthropic", models: { sonnet: "m1" }, key: "sk-sg6-0123456789" }, "me");
  assert.deepEqual(aclProblems(cpf), [], "provider keys");
  // 5. the whole server: data folder, audit log, a fresh file made in the data folder later (inherits)
  const s = await startServer(t, { prefix: "byx-sg6-" });
  assert.deepEqual(aclProblems(s.data), [], "the data folder"); const audit = path.join(s.data, "audit.jsonl"); assert.ok(fs.existsSync(audit), "the unlock was audited"); assert.deepEqual(aclProblems(audit), [], "audit log");
  const later = path.join(s.data, "made-later.json"); fs.writeFileSync(later, "{}");
  if (process.platform === "darwin") {
    // macOS has no default ACL that narrows the mode bits of a file another program makes later, so the folder passes on an owner-allow, everyone-deny pair
    // (secure-file.js): the new file keeps its 644 but nobody else gets in. The folder is 700 as well. Byx's own files are 600 through umask 077 (SG-6 above).
    assert.equal(fs.statSync(s.data).mode & 0o777, 0o700, "the data folder is the owner's only");
    assert.deepEqual(aclProblems(later).filter((x) => x.startsWith("acl ")), [], "a file created in the data folder after startup inherits no other ACL entry");
    const le = cp.execFileSync("/bin/ls", ["-led", later], { encoding: "utf8" });
    assert.match(le, /group:everyone inherited deny read,write/, "it inherits the everyone-deny entry"); assert.match(le, new RegExp("user:" + os.userInfo().username.replace(/[.]/g, "\\.") + " inherited allow read,write"), "and the owner's allow entry before it");
    assert.equal(fs.readFileSync(later, "utf8"), "{}", "the owner still reads it");
  } else assert.deepEqual(aclProblems(later), [], "a file created in the data folder after startup");
  // 6. the passkey store: the real save() path (a registered credential writes the cookie secret)
  const { SoftAuth } = require("./softauth"), CTX = { rpId: "box.example.ts.net", origins: ["https://box.example.ts.net:8443"] }, WHO = "me@example.com|100.1.1.1";
  const pkf = path.join(d, "passkeys.json"), pk = require("../server/passkeys").createPasskeys({ file: pkf });
  pk.register(WHO, new SoftAuth("es256").create(pk.registrationOptions(WHO, CTX), CTX.origins[0]), CTX);
  assert.ok(fs.existsSync(pkf), "the store was written"); assert.deepEqual(aclProblems(pkf), [], "passkey store (holds the cookie secret)");
});

// (credentials.js may say whoami: it runs "op whoami", a password manager's sign-in check, not an ACL tool)
test("SG-6: no secret is written any other way: the writers use secure-file.js and nothing else sets '0o600' or calls icacls/chmod", () => {
  for (const [f, what] of [["server/stepup.js", "authenticator seed"], ["server/passkeys.js", "passkey store and cookie secret"], ["server/totp-setup.js", "authenticator seed (cli)"], ["src/enrol.ts", "authenticator seed (terminal enrolment)"], ["v2/push.js", "VAPID keys and subscriptions"], ["v2/custom-providers.js", "provider keys"], ["server/devices.js", "paired devices' public keys"], ["server/credentials.js", "credential references (Library › Credentials)"], ["src/terminals/bridge/queue-store.ts", "messages waiting in Claude Code's queue"]]) {
    const code = read(f).replace(/\/\/[^\n]*/g, "");
    assert.match(code, /writeSecretFile(Async)?\(/, f + " (" + what + ") writes through writeSecretFile");
    assert.ok(!(f === "server/stepup.js" ? /writeFileSync\(\s*(pendingFile|file)\b/ : /fs\.writeFileSync\(/).test(code), f + " has no direct writeFileSync of its own");      // (stepup.js also saves a non-secret revocation time)
  }
  assert.match(read("v2/security.js"), /createLockedFile\(/, "the audit log is created locked"); assert.match(read("server/server.js"), /lockDownDir\(DATA\)/, "the data folder is locked at startup");
  const offenders = [], walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { if (["node_modules", ".git", "test", "public", "web", "data", "vendor", "build", "engine-dist", "target"].includes(e.name)) continue; const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else if (SOURCE.test(e.name)) { const rel = path.relative(ROOT, p).replace(/\\/g, "/"), code = fs.readFileSync(p, "utf8").replace(/\/\/[^\n]*/g, ""); if (rel !== "server/secure-file.js" && (rel === "server/credentials.js" ? /icacls|chmodSync/ : /icacls|chmodSync|\bwhoami\b/).test(code)) offenders.push(rel + ": own ACL code"); if (rel !== "server/secure-file.js" && rel !== "server/servers.js" && /mode:\s*0o[67]00/.test(code)) offenders.push(rel + ": own file mode"); } } };
  walk(ROOT); assert.deepEqual(offenders, [], "one helper for permissions, not one per file");
});

test("SG-6b: Byx never takes an ssh private key and has no installer or command runner for servers (they were dead code)", (t) => {
  const { createServers } = require("../server/servers"); const servers = require("../server/servers");
  const dir = tmp(t); fs.writeFileSync(path.join(dir, "config"), "Host a\n  HostName example.com\n");
  const calls = []; const s = createServers({ sshDir: dir, spawnFn: (...a) => { calls.push(a); throw new Error("must not run"); } });
  const KEYTEXT = "-----BEGIN " + "OPENSSH PRIVATE KEY-----\nAAAA\n-----END " + "OPENSSH PRIVATE KEY-----\n";
  for (const input of [{ alias: "b", host: "h.example.com", keyText: KEYTEXT }, { alias: "b", host: "h.example.com", keyFile: KEYTEXT }, { alias: "b", host: "h.example.com", key: "id_nope", keyText: KEYTEXT }]) {
    const r = s.addHost(input); assert.equal(r.ok, false); assert.ok(!JSON.stringify(r).includes("AAAA"), "the key text is not echoed");
  }
  assert.deepEqual(fs.readdirSync(dir).sort(), ["config"], "nothing was written to .ssh: no key file, no backup");
  assert.deepEqual(Object.keys(s).sort(), ["addHost", "check", "detail", "list", "parseConfig"], "no install, run, job, polling");
  for (const n of ["checkPrivateKey", "INSTALL_SHOWN"]) assert.equal(servers[n], undefined, n + " is gone");
  const code = read("server/servers.js");
  for (const re of [/PRIVATE KEY/, /\binstall\b/i, /install\.sh|install\.ps1/, /crypto/, /writeFileSync\([^)]*key/i]) assert.ok(!re.test(code.replace(/\/\/[^\n]*/g, "")), "servers.js has no " + re);
  const ui = read("web/src/ui/addServer.js"); assert.ok(!/type:\s*"file"|keyText|BEGIN/.test(ui), "the Add server form has no key upload");
  assert.equal(calls.length, 0);
});

// ===================================================================================================== SG-8
test("SG-8: ssh servers are contacted only when somebody asks: nothing on a timer, concurrent presses share one ssh, listing never connects", async (t) => {
  const { EventEmitter } = require("events");
  const dir = tmp(t); fs.writeFileSync(path.join(dir, "config"), "Host a\n  HostName example.com\nHost b\n  HostName example.org\n");
  const calls = [];
  const versions = [];      // the local ssh -V (which -o options this ssh takes): once, at the first press, never on a list
  const spawnFn = (bin, argv) => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => {}; if (argv[0] === "-V") { versions.push(argv); setImmediate(() => { c.stderr.emit("data", Buffer.from("OpenSSH_9.6p1\n")); c.emit("close", 0); }); return c; } calls.push(argv); setTimeout(() => { c.stdout.emit("data", Buffer.from("Linux\nNOCLAUDE\n")); c.emit("close", 0); }, 30); return c; };
  const { createServers } = require("../server/servers");
  const timers = []; const realSet = global.setInterval; global.setInterval = (...a) => { timers.push(a); return realSet(...a); };
  let s; try { s = createServers({ sshDir: dir, spawnFn }); } finally { global.setInterval = realSet; }
  assert.equal(timers.length, 0, "creating the module starts no timer");
  s.list(); s.detail("a"); await sleep(120); assert.equal(calls.length + versions.length, 0, "listing and reading details never run ssh");
  const [r1, r2] = await Promise.all([s.check("a"), s.check("a")]); assert.equal(calls.length, 1, "two presses at once: one ssh"); assert.equal(r1.ok, true); assert.equal(r2.ok, true);
  assert.equal(s.list().find((x) => x.alias === "b").status, null, "a server nobody checked has no status and was never contacted");
  await s.check("a"); assert.equal(calls.length, 2, "each press is one ssh"); await sleep(150); assert.equal(calls.length, 2, "and nothing happens in between");
  assert.equal(versions.length, 1, "ssh -V ran once, for the first press");
  // the real server: no timer for servers, and the console never calls check on its own
  const srv = read("server/server.js").replace(/\/\/[^\n]*/g, ""); assert.ok(!/startPolling|pollOnce|BYX_SERVERS_POLL/.test(srv), "server.js does not poll");
  assert.ok(!/setInterval/.test(read("server/servers.js")), "servers.js has no timer");
  for (const f of fs.readdirSync(path.join(ROOT, "web/src/ui")).map((n) => "web/src/ui/" + n).concat(["web/src/app.js"])) {
    const code = read(f); for (const m of code.matchAll(/setInterval\(([^;]*)\)/g)) assert.ok(!/checkServer|servers\/check/.test(m[1]), f + ": a timer that runs a server check");
  }
  const calls2 = []; const s2 = await startServer(t, { prefix: "byx-sg8-", setup(home) { fs.mkdirSync(path.join(home, "ssh")); fs.writeFileSync(path.join(home, "ssh", "config"), "Host zz\n  HostName 192.0.2.1\n"); fs.writeFileSync(path.join(home, "stub.js"), "require('fs').appendFileSync(process.argv[1] + '.calls', 'x');"); } , env: (home) => ({ BYX_SSH_STUB: path.join(home, "stub.js") }) });
  await sleep(1500); const list = await s2.req("GET", "/api/servers"); assert.equal(list.status, 200); assert.equal(list.json.servers.length, 1); assert.equal(list.json.servers[0].status, null);
  assert.ok(!fs.existsSync(path.join(s2.home, "stub.js.calls")), "after the server has been up and the list was read, ssh was never started"); void calls2;
});

// ===================================================================================================== SG-7
const NET = require("../server/netguard");
const POLICY = require("../v2/livebrowser-policy");
const FORBIDDEN_HOSTS = [
  // loopback, every spelling
  "127.0.0.1", "127.255.255.254", "127.1", "2130706433", "0x7f000001", "0x7f.0.0.1", "0177.0.0.1", "017700000001", "0x7f.1", "[::1]", "[0:0:0:0:0:0:0:1]", "[::ffff:127.0.0.1]", "[::ffff:7f00:1]", "[::127.0.0.1]", "localhost", "LOCALHOST", "localhost.", "app.localhost", "ip6-localhost",
  // unspecified
  "0.0.0.0", "0", "[::]",
  // private ranges and their edges
  "10.0.0.1", "10.255.255.255", "172.16.0.1", "172.31.255.255", "192.168.0.1", "192.168.255.255", "167772161", "0xa000001", "012.0.0.1", "[::ffff:10.0.0.1]", "[::ffff:a00:1]", "[::ffff:192.168.1.1]", "[::ffff:172.16.0.1]",
  // link-local and cloud metadata
  "169.254.169.254", "169.254.0.1", "2852039166", "0xa9fea9fe", "[fe80::1]", "[fe80::abcd:1%25eth0]", "[febf::1]", "[::ffff:169.254.169.254]", "[fd00:ec2::254]",
  // the tailnet (CGNAT) range and tailnet names
  "100.64.0.1", "100.100.100.100", "100.127.255.255", "my-pc.example.ts.net", "ts.net", "[::ffff:100.64.0.1]",
  // IPv6 private, tunnels that carry a private IPv4
  "[fc00::1]", "[fd12:3456::1]", "[fdff::1]", "[64:ff9b::a00:1]", "[2002:7f00:1::1]", "[2002:a00:1::]", "[fec0::1]", "[ff02::1]",
  // names that mean "here" or "my network"
  "printer.local", "nas.local.", "x.internal", "metadata.google.internal", "router.lan", "host.home.arpa", "server.corp", "intranet", "x.localdomain",
  // reserved and multicast
  "224.0.0.1", "255.255.255.255", "192.0.0.1", "198.18.0.1",
];
const PUBLIC_HOSTS = ["8.8.8.8", "1.1.1.1", "93.184.216.34", "172.15.255.255", "172.32.0.1", "100.63.255.255", "100.128.0.1", "169.253.1.1", "192.169.0.1", "11.0.0.1", "[2606:4700::1111]", "[::ffff:8.8.8.8]", "example.com", "sub.example.co.uk", "xn--bcher-kva.example"];

test("SG-7: no private, loopback, link-local, tailnet or 'here' address passes the host check, in any spelling; public ones do (unit)", () => {
  for (const h of FORBIDDEN_HOSTS) { assert.notEqual(NET.literalReason(h, {}), "", h + " must be refused"); const u = "http://" + h + "/"; const c = POLICY.checkUrl(u, {}); assert.equal(c.ok, false, u + " as a navigation"); assert.equal(POLICY.checkRequest(u, {}).ok, false, u + " as a page request"); assert.equal(POLICY.checkRequest("ws://" + h + "/", {}).ok, false, "a websocket to " + h); }
  for (const h of PUBLIC_HOSTS) { assert.equal(NET.literalReason(h, {}), "", h + " is public"); assert.equal(POLICY.checkUrl("https://" + h + "/", {}).ok, true, h); }
  // the opt-in opens loopback and only loopback
  const on = { allowLoopback: true };
  for (const h of ["127.0.0.1", "127.1", "2130706433", "[::1]", "[::ffff:127.0.0.1]", "localhost", "app.localhost"]) assert.equal(NET.literalReason(h, on), "", h + " with the opt-in");
  for (const h of FORBIDDEN_HOSTS.filter((x) => !/127|::1\]|localhost|0x7f|7f00|0177|017700000001|^0$|0\.0\.0\.0|\[::\]|\[0:0|2130706433/i.test(x))) assert.notEqual(NET.literalReason(h, on), "", h + " stays forbidden even with the opt-in");
  assert.equal(POLICY.checkUrl("http://127.0.0.1:9222/json", { ...on, blockedPorts: [9222] }).ok, false, "the browser's own debugging port, even with the opt-in");
  assert.equal(POLICY.checkUrl("http://localhost:8601/", { ...on, blockedPorts: [8601] }).ok, false, "byx's own port, even with the opt-in");
  assert.equal(POLICY.checkUrl("http://localhost:3000/", on).ok, true);
  // credentials in the address, and every scheme that is not http(s)
  for (const u of ["https://user@example.com/", "https://user:pw@example.com/", "https://example.com@127.0.0.1/", "http://:pw@example.com/"]) assert.equal(POLICY.checkUrl(u, {}).ok, false, u);
  for (const u of ["chrome://settings", "chrome://inspect", "chrome-extension://abc/page.html", "file:///C:/Windows/win.ini", "file://localhost/etc/passwd", "devtools://devtools/bundled/inspector.html", "view-source:https://example.com", "javascript:alert(1)", "data:text/html,<script>1</script>", "blob:https://example.com/x", "ftp://example.com/", "about:blank", "ws://example.com/", "filesystem:https://example.com/temporary/x", "chrome-error://chromewebdata/"]) assert.equal(POLICY.checkUrl(u, {}).ok, false, u + " cannot be opened");
  for (const u of ["chrome://settings", "file:///etc/passwd", "devtools://devtools/x", "view-source:https://a.com", "ftp://a/", "chrome-extension://x/y"]) assert.equal(POLICY.checkRequest(u, {}).ok, false, u + " cannot be requested by a page");
  // the page ITSELF may not sit on those either
  for (const u of ["chrome://settings/", "file:///C:/x.txt", "devtools://devtools/x", "view-source:https://a.com/", "chrome-extension://a/b", "data:text/html,x", "javascript:1"]) assert.notEqual(POLICY.topFrameRefusal(u), "", u);
  for (const u of ["https://example.com/", "http://example.com/", "about:blank", "chrome-error://chromewebdata/", "blob:https://example.com/abc"]) assert.equal(POLICY.topFrameRefusal(u), "", u);
  // the address Chrome says it connected to
  for (const ip of ["127.0.0.1", "[::1]", "::1", "10.1.2.3", "192.168.1.5", "169.254.169.254", "100.64.0.5", "fe80::1", "fd00::5", "::ffff:10.0.0.1"]) assert.notEqual(POLICY.remoteAddressRefusal(ip, {}), "", "remote " + ip);
  for (const ip of ["8.8.8.8", "2606:4700::1111", ""]) assert.equal(POLICY.remoteAddressRefusal(ip, {}), "", "remote " + JSON.stringify(ip));
  assert.notEqual(POLICY.remoteAddressRefusal("127.0.0.1", { allowLoopback: true, blockedPorts: [9222] }, 9222), "", "the debugging port through a connection to loopback");
});

test("SG-7: a name is resolved and EVERY answer must be public: one private answer, a mapped IPv4, an unresolvable name all refuse (unit, fake DNS)", async () => {
  const dns = { "evil.example": ["127.0.0.1"], "mixed.example": ["8.8.8.8", "10.0.0.5"], "mapped.example": ["::ffff:192.168.1.1"], "v6.example": ["fd00::1"], "meta.example": ["169.254.169.254"], "tail.example": ["100.127.255.255"], "good.example": ["93.184.216.34", "2606:2800:220:1::1"], "empty.example": [] };
  const asked = []; const lookup = async (h) => { asked.push(h); if (h === "boom.example") throw new Error("ENOTFOUND"); return (dns[h] || []).map((address) => ({ address })); };
  const O = { lookup, blockedPorts: [8601] };
  for (const h of ["evil.example", "mixed.example", "mapped.example", "v6.example", "meta.example", "tail.example", "empty.example", "boom.example", "nodns.example"]) { const r = await POLICY.checkUrlAsync("https://" + h + "/", O); assert.equal(r.ok, false, h); }
  assert.equal((await POLICY.checkUrlAsync("https://good.example/x", O)).ok, true);
  assert.equal((await POLICY.checkRequestAsync("https://evil.example/pixel.png", O)).ok, false, "a sub-resource too, not only the page address");
  assert.equal((await POLICY.checkRequestAsync("data:image/png;base64,AAAA", O)).ok, true, "a data: URL needs no DNS");
  asked.length = 0; await POLICY.checkUrlAsync("http://127.0.0.1/", O); await POLICY.checkUrlAsync("http://[::1]/", O); await POLICY.checkUrlAsync("http://10.0.0.1/", O); assert.deepEqual(asked, [], "an IP in any spelling is refused without a lookup");
  // opt-in: a name that points at loopback passes, a name that points at a PRIVATE address does not, and the protected port still wins over a name
  assert.equal((await POLICY.checkUrlAsync("http://evil.example:3000/", { ...O, allowLoopback: true })).ok, true);
  assert.equal((await POLICY.checkUrlAsync("http://evil.example:8601/", { ...O, allowLoopback: true })).ok, false, "a name that resolves to this computer cannot reach Byx's port");
  assert.equal((await POLICY.checkUrlAsync("http://mapped.example/", { ...O, allowLoopback: true })).ok, false);
});

test("SG-7: every paused request (first load, every redirect hop, every sub-resource) is judged again, and a check that throws is a refusal (guard, unit)", async () => {
  const dns = { "start.example": ["93.184.216.34"], "hop.example": ["10.0.0.7"], "rebind.example": ["8.8.8.8"] };
  const sent = [], blocked = []; let lookupBroken = false;
  const lookup = async (h) => { if (lookupBroken) throw new Error("dns down"); return (dns[h] || []).map((address) => ({ address })); };
  const guard = POLICY.createRequestGuard({ opts: () => ({ lookup }), send: (m, p) => sent.push([m, p.requestId]), onBlock: (u, why) => blocked.push([u, why]) });
  // a chain the browser would produce: the page, a 302 to a name that resolves to a private address, a 302 to a literal link-local address, a 302 to a public one
  await guard({ requestId: "1", request: { url: "https://start.example/login" } });
  await guard({ requestId: "2", redirectedRequestId: "1", request: { url: "https://hop.example/next" } });
  await guard({ requestId: "3", redirectedRequestId: "2", request: { url: "http://169.254.169.254/latest/meta-data/" } });
  await guard({ requestId: "4", request: { url: "http://2130706433:8601/api" } });
  await guard({ requestId: "5", request: { url: "https://rebind.example/ok" } });
  await guard({ requestId: "6", request: { url: "file:///C:/Windows/win.ini" } });
  await guard({ requestId: "7", request: { url: "chrome://settings" } });
  lookupBroken = true; await guard({ requestId: "8", request: { url: "https://rebind.example/again" } }); await guard({ requestId: "9" }); await guard({ requestId: "10", request: { url: 42 } });
  assert.deepEqual(sent, [["Fetch.continueRequest", "1"], ["Fetch.failRequest", "2"], ["Fetch.failRequest", "3"], ["Fetch.failRequest", "4"], ["Fetch.continueRequest", "5"], ["Fetch.failRequest", "6"], ["Fetch.failRequest", "7"], ["Fetch.failRequest", "8"], ["Fetch.failRequest", "9"], ["Fetch.failRequest", "10"]]);
  assert.equal(blocked.length, 8); const throwing = POLICY.createRequestGuard({ opts: () => ({ lookup }), send: (m, p) => sent.push([m, p.requestId]), onBlock: () => { throw new Error("listener bug"); } });
  sent.length = 0; await throwing({ requestId: "11", request: { url: "http://10.0.0.1/" } }); assert.deepEqual(sent, [["Fetch.failRequest", "11"]], "a broken listener never lets a request through");
  const code = read("v2/livebrowser.js"); assert.match(code, /createRequestGuard\(/, "the browser's request handler is this guard"); assert.match(code, /Fetch\.enable[^\n]*urlPattern: "\*"/, "every request is intercepted, not a pattern of them");
  assert.ok(!/POLICY\.checkUrl\(|POLICY\.checkRequest\(/.test(code), "livebrowser.js never uses the sync checks that skip DNS");
  assert.match(code, /Network\.responseReceived/); assert.match(code, /remoteAddressRefusal/, "the address Chrome really connected to is checked as well (rebinding)"); assert.match(code, /Page\.frameNavigated/);
});

test("SG-7: loopback is off unless the host opts in, the browser's debugging port is always blocked, and only read-only browser tools are pre-approved", () => {
  const lb = read("v2/livebrowser.js"); assert.match(lb, /BYX_BROWSER_ALLOW_LOCALHOST === "1"/, "opt-in, exactly 1"); assert.match(lb, /blockedPorts: \[\.\.\.\(o\.blockedPorts \|\| \[\]\), \.\.\.\(s && s\.port \? \[s\.port\] : \[\]\)\]/, "the session's own remote-debugging port is added to the blocked ports");
  assert.match(lb, /"--remote-debugging-pipe"/, "DevTools over a pipe (threat model T5)"); assert.ok(!/--remote-debugging-(port|address)/.test(lb), "never a debugging port another program could attach to");
  assert.match(read("server/server.js"), /const BLOCKED_PORTS = \[PORT\];/); assert.match(read("server/server.js"), /blockedPorts: BLOCKED_PORTS/);
  assert.match(read("server/server.js"), /boundPort = server\.address\(\)\.port; if \(!BLOCKED_PORTS\.includes\(boundPort\)\) BLOCKED_PORTS\.push\(boundPort\);/, "the port really listened on is blocked too (PORT=0 on the desktop profile)");
  const tm = read("server/terminals.js");
  assert.match(tm, /const BROWSER_READ_ONLY = \["snapshot", "screenshot", "scroll", "wait_for"\]\.map\(\(n\) => "mcp__byx-browser__" \+ n\)/, "exactly these four are pre-approved: they only look at the page");
  assert.ok(!/["']mcp__byx-browser["']/.test(tm.replace(/\/\/[^\n]*/g, "")), "the whole server is not pre-approved");
  assert.match(tm, /\.\.\.\(liveBrowser \? BROWSER_READ_ONLY : \[\]\)/);
});

// ===================================================================================================== SG-9
const FILES = require("../v2/files");
const link = (target, at) => { try { fs.symlinkSync(target, at, process.platform === "win32" ? "junction" : "dir"); return true; } catch { return false; } };
const put = (p, data = "x") => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); };
const errCode = (fn) => { try { fn(); } catch (e) { return e.code || String(e.message); } return null; };
// The explorer refuses anything in or above the HOME folder, and Windows keeps the temp folder inside the home: for these tests the home is another folder.
const withHome = (t) => { const home = tmp(t, "sg9-home-"), real = os.homedir; os.homedir = () => home; t.after(() => { os.homedir = real; }); return home; };

test("SG-9: the deny-list is case-insensitive and applies to every path segment: ssh/cloud/gpg/env/keys/credentials/npmrc/netrc/AppData/browser profiles/Byx data and secret stores (unit)", () => {
  const SECRET_PATHS = [
    ".ssh/id_rsa", ".SSH/config", "a/.Ssh/known_hosts", "deep/er/.ssh", ".aws/credentials", ".AWS/config", ".gnupg/private-keys-v1.d/x", ".GnuPG/trustdb.gpg",
    ".env", ".ENV", ".Env.Local", "app/.env.production", "web/.env.example", "k.pem", "a/B.PEM", "server.KEY", "cert.Pfx", "store.p12", "a.keystore", "x.JKS", "id_rsa", "ID_RSA.pub", "Id_Ed25519", "keys/id_ecdsa", "github_ed25519", "deploy_rsa",
    "credentials", "Credentials.json", "aws/CREDENTIALS", ".npmrc", ".NPMRC", "pkg/.npmrc", ".netrc", "_netrc", ".NetRC", ".yarnrc.yml", ".pypirc", ".git-credentials", ".pgpass", ".my.cnf", ".vault-token", ".kube/config", ".docker/config.json", ".azure/accessTokens.json",
    "AppData/Roaming/Code/x", "appdata/local/y", "APPDATA/z", "Application Data/q", "Local Settings/x",
    "Google/Chrome/User Data/Default/Login Data", "x/User Data/Default/Cookies", "Default/Login Data", "Default/Web Data", "Local State", ".mozilla/firefox/p/logins.json", "p/key4.db", "chrome-profiles/live1/Default/Cookies", "BraveSoftware/Brave-Browser/x", "brave-browser/y",
    ".byx/anything", ".byx/x", ".byx-totp", ".BYX-TOKEN", "data/audit.jsonl", "data/push-vapid.json", "data/push-subs.json", "data/custom-providers.json", "passkeys.json", "byx-totp", ".claude/settings.json", ".claude.json",
    "tokens.json", "token", "Token.txt", "api_key.json", "client_secret_123.json", "service-account-prod.json", "terraform.tfstate", "prod.tfvars", "keys.kdbx", "putty.ppk", "secrets.yml", "secret", "db.SECRETS", ".config/gh/hosts.yml", ".config/gcloud/credentials.db", "hosts.yml", ".git/config", "sub/.git/HEAD", "auth.json",
    "Library/Keychains/login.keychain-db", "library/keychains/x", "x.keychain-db", "Old.Keychain", "backup/login.KEYCHAIN-DB", "Keychains",
  ];
  for (const p of SECRET_PATHS) assert.equal(FILES.denied(FILES.cleanRel(p)), true, p + " must be denied");
  for (const p of ["README.md", "src/app.js", "env.js", "environment.txt", "keyboard.md", "monkey.txt", "docs/ssh-howto.md", "sshd.md", "tokenizer.js", "credentials-howto.md".replace("credentials-howto", "creds-howto"), ".gitignore", ".github/workflows/ci.yml", "package.json", "src/cookie-banner.js", "keys.md", "public/index.html", "aws-notes.md", "config/app.json", ".config/prettier/x.json", "Documents/notes.txt", "Library/notes.md", "src/library/index.js", "keychain.md", "docs/keychain-howto.md"]) assert.equal(FILES.denied(FILES.cleanRel(p)), false, p + " is an ordinary file");
  // the deny-list looks at each segment of what the page asked for, and cleanRel() refuses the tricks that would hide a name
  for (const bad of ["..\\.ssh\\id_rsa", ".ssh::$DATA", "id_rsa.", "id_rsa ", ".ssh./x", "a/./../.ssh", "%2e%73sh/x", ".ssh%2fid_rsa", "x\u0000.png", "COM1", "nul.txt", "~/.ssh", "/home/u/.ssh", "C:/Users/you/.ssh"]) assert.equal(errCode(() => FILES.cleanRel(bad)), "bad_path", JSON.stringify(bad));
});

test("SG-9: on a real folder: secrets are hidden from listings and unreadable, links and junctions cannot lead out or into a secret, the Byx data folder and browser profiles are protected wherever they are reached from", (t) => {
  withHome(t);
  const R = tmp(t, "sg9-root-"), OUT = tmp(t, "sg9-out-"), DATA = path.join(R, "data"), PROFILES = tmp(t, "sg9-profiles-");
  put(path.join(R, "src", "app.js"), "console.log(1)"); put(path.join(R, "README.md"), "# hi"); put(path.join(R, ".ENV"), "TOKEN=abc"); put(path.join(R, ".Ssh", "id_rsa"), "KEY"); put(path.join(R, "x", "Credentials.JSON"), "{}");
  put(path.join(R, "AppData", "Roaming", "t.json"), "{}"); put(path.join(R, "api", "server.PEM"), "PEM"); put(path.join(R, "id_ed25519"), "K");
  put(path.join(DATA, "audit.jsonl"), "{}"); put(path.join(DATA, "push-vapid.json"), "{}"); put(path.join(PROFILES, "live1", "Default", "Cookies"), "c"); put(path.join(PROFILES, "live1", "Default", "other.txt"), "o"); put(path.join(OUT, "outside.txt"), "OUTSIDE");
  const protect = [DATA, PROFILES];
  const names = (rel = "") => FILES.browse(R, rel, protect).entries.map((e) => e.name);
  assert.deepEqual(names().sort(), ["README.md", "api", "src", "x"], "the root lists only ordinary things: no .env, .ssh, AppData, id_ed25519, data/ (Byx's data folder, protected by place)");
  assert.deepEqual(names("x"), [], "Credentials.JSON is hidden by any case"); assert.deepEqual(names("api"), []);
  for (const p of [".ENV", ".env", ".Ssh/id_rsa", ".ssh", "x/Credentials.JSON", "x/credentials.json", "AppData/Roaming/t.json", "api/server.PEM", "id_ed25519", "ID_ED25519"]) assert.equal(errCode(() => FILES.readFile(R, p, protect)), "denied", p + " cannot be read");
  assert.equal(FILES.readFile(R, "README.md", protect).text, "# hi"); assert.equal(FILES.readFile(R, "src/app.js", protect).kind, "text");
  // protected by place: the data folder
  for (const p of ["data", "data/audit.jsonl", "data/push-vapid.json"]) assert.equal(errCode(() => (p === "data" ? FILES.browse(R, p, protect) : FILES.readFile(R, p, protect))), "denied", p);
  assert.equal(errCode(() => FILES.browse(DATA, "", protect)), "denied", "a terminal started IN the data folder cannot browse it");
  assert.equal(errCode(() => FILES.readFile(DATA, "audit.jsonl", protect)), "denied");
  assert.equal(errCode(() => FILES.browse(path.join(PROFILES, "live1"), "", protect)), "denied", "nor a terminal started in a browser profile folder");
  // links and junctions
  const made = { out: link(OUT, path.join(R, "escape")), data: link(DATA, path.join(R, "shortcut")), profile: link(PROFILES, path.join(R, "prof")), sshInside: link(path.join(R, ".Ssh"), path.join(R, "harmless")), src: link(path.join(R, "src"), path.join(R, "alias")) };
  if (made.out) { assert.equal(errCode(() => FILES.browse(R, "escape", protect)), "denied", "a junction out of the folder"); assert.equal(errCode(() => FILES.readFile(R, "escape/outside.txt", protect)), "denied"); assert.ok(!names().includes("escape"), "and it is not even listed"); }
  if (made.data) { assert.equal(errCode(() => FILES.browse(R, "shortcut", protect)), "denied", "a junction to the Byx data folder (it is inside the root, but protected by place)"); assert.equal(errCode(() => FILES.readFile(R, "shortcut/audit.jsonl", protect)), "denied"); assert.ok(!names().includes("shortcut")); }
  if (made.profile) { assert.equal(errCode(() => FILES.readFile(R, "prof/live1/Default/Cookies", protect)), "denied"); assert.equal(errCode(() => FILES.readFile(R, "prof/live1/Default/other.txt", protect)), "denied", "a link out of the folder into the browser profiles"); }
  if (made.sshInside) { assert.equal(errCode(() => FILES.browse(R, "harmless", protect)), "denied", "a harmless link name to a .ssh folder is judged by where it really goes"); assert.equal(errCode(() => FILES.readFile(R, "harmless/id_rsa", protect)), "denied"); assert.ok(!names().includes("harmless")); }
  if (made.src) { assert.equal(FILES.readFile(R, "alias/app.js", protect).text, "console.log(1)", "a link to an ordinary folder inside the root still works"); }
  assert.ok(made.out || made.data || process.platform !== "win32", "(a junction can be made on Windows without any privilege: the link cases above ran)");
  const fileLink = (() => { try { fs.symlinkSync(path.join(OUT, "outside.txt"), path.join(R, "readme-link.txt"), "file"); return true; } catch { return false; } })();
  if (fileLink) { assert.equal(errCode(() => FILES.readFile(R, "readme-link.txt", protect)), "denied", "a file link out of the folder"); assert.ok(!names().includes("readme-link.txt")); }
  // the same through the HTTP handler: a refusal carries a code and never the content
  const files = FILES.createFiles({ rootOf: (id) => (id === "t1" ? R : null), protect: () => protect, log: () => {} });
  return (async () => {
    const call = (q, p = "/api/v2/term/t1/file") => new Promise((resolve) => { let status = 0, body = ""; const res = { statusCode: 200, setHeader() {}, end(b) { body = String(b || ""); resolve({ status: status || res.statusCode, body }); } }; routesOf(files.routes, { send: (r, s, o) => { status = s; body = JSON.stringify(o); resolve({ status: s, body }); } })({ method: "GET" }, res, new URL("http://x" + p + "?" + q)); });
    for (const q of ["path=.ENV", "path=data%2Faudit.jsonl", "path=.Ssh%2Fid_rsa", "path=id_ed25519"]) { const r = await call(q); assert.equal(r.status, 403, q); assert.ok(!/TOKEN=abc|KEY|"\{\}"/.test(r.body), "no content in a refusal"); }
    const ok = await call("path=README.md"); assert.equal(ok.status, 200); assert.match(ok.body, /# hi/);
  })();
});

test("SG-9 (macOS layout, any OS): a home listing hides Library like AppData and dot-folders, Library and the Keychains cannot be opened, a project's own library folder is ordinary", (t) => {
  const home = withHome(t);
  put(path.join(home, "Library", "Keychains", "login.keychain-db"), "KC"); put(path.join(home, "Library", "Application Support", "App", "x", "state.json"), "{}");
  put(path.join(home, "AppData", "Roaming", "y.json"), "{}"); put(path.join(home, ".zshrc"), "x"); put(path.join(home, "Developer", "proj", "library", "index.js"), "LIB");
  const listed = FILES.browse(home, "", []); assert.equal(listed.broad, true, "the home folder is a wide folder");
  assert.deepEqual(listed.entries.map((e) => e.name), ["Developer"], "no Library, no AppData, no dot-file in a home listing");
  for (const rel of ["Library", "Library/Keychains", "Library/Application Support"]) assert.equal(errCode(() => FILES.browse(home, rel, [])), "denied", rel + " is not listed from the home folder");
  for (const rel of ["library", "LIBRARY/Keychains"]) assert.ok(["denied", "not_found"].includes(errCode(() => FILES.browse(home, rel, []))), rel + ": denied (or not found where the file system keeps case)");
  for (const p of ["Library", "Library/Application Support", "Library/Application Support/App/x"]) assert.equal(FILES.tooBroad(path.join(home, p)), true, "~/" + p + " is too broad to open as a terminal folder");
  assert.equal(errCode(() => FILES.readFile(path.join(home, "Library", "Application Support", "App", "x"), "state.json", [])), "too_broad", "so no file is read from it");
  const kc = tmp(t, "sg9-kc-"); put(path.join(kc, "Keychains", "login.keychain-db"), "KC"); put(path.join(kc, "a.keychain-db"), "KC"); put(path.join(kc, "ok.md"), "ok");
  assert.deepEqual(FILES.browse(kc, "", []).entries.map((e) => e.name), ["ok.md"], "a Keychains folder and a keychain file are hidden wherever they are");
  for (const p of ["Keychains/login.keychain-db", "a.keychain-db", "A.KEYCHAIN-DB"]) assert.equal(errCode(() => FILES.readFile(kc, p, [])), "denied", p);
  if (link(path.join(kc, "Keychains"), path.join(kc, "harmless"))) assert.equal(errCode(() => FILES.browse(kc, "harmless", [])), "denied", "a link to a Keychains folder is judged by where it goes");
  const proj = path.join(home, "Developer", "proj");
  assert.equal(FILES.tooBroad(proj), false); assert.deepEqual(FILES.browse(proj, "", []).entries.map((e) => e.name), ["library"], "a project's library folder is listed");
  assert.equal(FILES.readFile(proj, "library/index.js", []).text, "LIB");
});

test("SG-9: a short 8.3 name or a different letter case cannot get past the deny-list (Windows: the real path is what is judged)", (t) => {
  if (process.platform !== "win32") return t.skip("Windows file names only");
  withHome(t);
  const R = tmp(t, "sg9-short-"); put(path.join(R, ".ssh", "id_rsa"), "PRIVATE"); put(path.join(R, "README.md"), "ok");
  let short = ""; try { short = cp.execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "(New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:SG9_DIR).ShortName"], { encoding: "utf8", env: { ...process.env, SG9_DIR: path.join(R, ".ssh") } }).trim(); } catch { /* no powershell */ }
  if (!/~\d/.test(short)) return t.skip("8.3 names are switched off on this volume");
  assert.equal(errCode(() => FILES.readFile(R, short + "/id_rsa", [])), "denied", short + " is .ssh by another name");
  assert.ok(!FILES.browse(R, "", []).entries.some((e) => /ssh/i.test(e.name)), "and the listing hides the real one");
  for (const p of [".SSH/id_rsa", ".sSh/ID_RSA"]) assert.equal(errCode(() => FILES.readFile(R, p, [])), "denied", p + " (the file system ignores case, so must the list)");
});

test("SG-9: the explorer only reads: no write, rename, delete or create call in the code, and every method but GET is refused", async () => {
  const code = read("v2/files.js").replace(/\/\/[^\n]*/g, "");
  assert.ok(!/\b(writeFile|writeFileSync|appendFile|appendFileSync|unlink|unlinkSync|rm|rmSync|rmdir|rmdirSync|rename|renameSync|mkdir|mkdirSync|copyFile|copyFileSync|cp|cpSync|createWriteStream|truncate|truncateSync|chmod|chmodSync|symlink|symlinkSync|link|linkSync|utimes|utimesSync)\(/.test(code), "no fs call that changes anything");
  assert.ok(!/openSync\([^)]*,\s*["'](?:[wa]|r\+)/.test(code), "files are only ever opened for reading"); assert.match(code, /openSync\(rt, "r"\)/);
  const files = FILES.createFiles({ rootOf: () => "x", log: () => {} });
  for (const method of ["POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"]) { let got = null; await routesOf(files.routes, { send: (r, s, o) => { got = [s, o.code]; } })({ method }, { setHeader() {}, end() {} }, new URL("http://x/api/v2/term/t1/file?path=a")); assert.deepEqual(got, [405, "method_not_allowed"], method); }
  assert.match(read("v2/index.js"), /protect: protectDirs/, "the server hands the explorer its protected folders (data folder, browser profiles, home stores)");
  const idx = read("v2/index.js"); for (const must of ["protectedDirs({", "dataDir", "baseDir()", "env: process.env", "home })"]) assert.ok(idx.includes(must), "protected: " + must);      // the list itself is protectedDirs in v2/files.js
  const prot = FILES.protectedDirs({ dataDir: "/d", termsDir: "/t", chromeBase: "/cb", env: { BYX_TOTP: "/totp", BYX_PASSKEYS: "/pk" }, home: "/h" });      // the list itself (v2/files.js)
  for (const must of ["/d", "/t", "/cb", "/totp", "/totp.pending", "/pk", ...[".ssh", ".aws", ".gnupg", ".kube", ".azure", ".docker", ".config", ".byx", ".claude", "AppData", ".byx-totp", ".byx-totp.pending", ".byx-passkeys.json", ".byx-token", ".claude.json"].map((n) => path.join("/h", n))]) assert.ok(prot.includes(must), "protected: " + must);
});

// ===================================================================================================== SG-10
const CPROV = require("../v2/custom-providers");
const GOODP = { id: "deepseek", label: "DeepSeek", preset: "deepseek", baseUrl: "https://api.deepseek.com/anthropic", modelsUrl: "https://api.deepseek.com/models", models: { sonnet: "deepseek-chat" }, key: "sk-SG10-secret-1234567890" };
const SG10_PUBLIC_DNS = { "api.deepseek.com": ["104.18.1.1"], "good.example": ["93.184.216.34"], "evil.example": ["127.0.0.1"], "mixed.example": ["8.8.8.8", "10.1.1.1"], "meta.example": ["169.254.169.254"], "mapped.example": ["::ffff:192.168.0.9"], "tail.example": ["100.64.1.1"], "ula.example": ["fd00::7"] };
const sg10lookup = async (h) => { if (!SG10_PUBLIC_DNS[h]) throw new Error("ENOTFOUND"); return SG10_PUBLIC_DNS[h].map((address) => ({ address })); };
const sg10make = (t, o = {}) => { const dir = tmp(t, "sg10-"), file = path.join(dir, "custom-providers.json"), events = []; const ACCT = require("../server/accounts"); t.after(() => ACCT.setExtra([])); return { dir, file, events, p: CPROV.createCustomProviders({ file, lookup: sg10lookup, audit: (e) => events.push(e), ...o }) }; };

test("SG-10: a provider's endpoint or model-list address may not be a private, loopback, link-local, tailnet or 'here' address in any spelling, nor carry credentials, nor be plain http (unit)", () => {
  const off = (v) => { const old = process.env.BYX_PROVIDER_ALLOW_LOCALHOST; if (v === undefined) delete process.env.BYX_PROVIDER_ALLOW_LOCALHOST; else process.env.BYX_PROVIDER_ALLOW_LOCALHOST = v; return () => { if (old === undefined) delete process.env.BYX_PROVIDER_ALLOW_LOCALHOST; else process.env.BYX_PROVIDER_ALLOW_LOCALHOST = old; }; };
  const restore = off(undefined);
  try {
    for (const h of FORBIDDEN_HOSTS) for (const field of ["baseUrl", "modelsUrl"]) for (const scheme of ["https", "http"]) assert.throws(() => CPROV.clean({ ...GOODP, [field]: scheme + "://" + h + "/anthropic" }), (e) => e.code === "bad" && !e.message.includes(GOODP.key), scheme + "://" + h + " as " + field + " must be refused");
    for (const u of ["https://user@example.com/x", "https://user:pw@api.example.com", "https://example.com@10.0.0.1/", "ftp://example.com/x", "file:///C:/x", "javascript:alert(1)", "data:text/plain,x", "chrome://settings", "not a url", ""]) assert.throws(() => CPROV.clean({ ...GOODP, baseUrl: u }), (e) => e.code === "bad", JSON.stringify(u));
    assert.throws(() => CPROV.clean({ ...GOODP, baseUrl: "http://api.example.com/x" }), /https/, "plain http to a public host");
    for (const h of PUBLIC_HOSTS) assert.equal(typeof CPROV.checkUrl("https://" + h + "/anthropic", "x"), "string", h + " is public");
    // the opt-in: this machine only, and only loopback
    off("1");
    assert.equal(CPROV.checkUrl("http://127.0.0.1:4000", "x"), "http://127.0.0.1:4000"); assert.equal(CPROV.checkUrl("http://localhost:11434", "x"), "http://localhost:11434"); assert.equal(CPROV.checkUrl("http://[::1]:4000", "x"), "http://[::1]:4000");
    for (const h of ["10.0.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "[fd00::1]", "printer.local", "my-pc.example.ts.net", "[::ffff:10.0.0.1]"]) assert.throws(() => CPROV.checkUrl("http://" + h + "/", "x"), /not an address|https/, h + " stays refused with the opt-in");
    assert.throws(() => CPROV.checkUrl("http://example.com/", "x"), /https/, "the opt-in does not allow http to a public host");
  } finally { restore(); }
  assert.ok(!CPROV.PRESETS.some((p) => p.baseUrl && !/^https:\/\//.test(p.baseUrl)), "every preset is https");
  const code = read("v2/custom-providers.js"); assert.match(code, /require\("\.\.\/server\/netguard"\)/, "one address list: netguard.js, shared with the live browser"); assert.ok(!/169\.254|metadata\.google/.test(code.replace(/\/\/[^\n]*/g, "")), "no second, hand-written list in this file");
});

test("SG-10: the name is looked up on save and on Test, every answer must be public, and a refused provider is neither saved nor sent its key", async (t) => {
  let fetched = []; const fetchFn = async (url, init) => { fetched.push([url, JSON.stringify(init.headers)]); return { ok: true, status: 200, json: async () => ({ data: [{ id: "m1" }] }) }; };
  const { p, file, events } = sg10make(t, { fetchFn });
  for (const host of ["evil.example", "mixed.example", "meta.example", "mapped.example", "tail.example", "ula.example", "nxdomain.example"]) {
    for (const field of ["baseUrl", "modelsUrl"]) {
      const input = { ...GOODP, id: "p" + Math.floor(Math.random() * 1e6), [field]: "https://" + host + "/x" };
      await assert.rejects(() => p.saveProviderChecked(input, "me"), (e) => e.code === "bad" && !e.message.includes(GOODP.key) && !JSON.stringify(e).includes(GOODP.key), host + " as " + field + " refused on save");
      const r = await p.test(input); assert.equal(r.ok, false, host + " refused on test"); assert.ok(!JSON.stringify(r).includes(GOODP.key), "no key in the answer");
    }
  }
  assert.equal(fetched.length, 0, "no request was made, so the key went nowhere"); assert.equal(fs.existsSync(file), false, "nothing was saved"); assert.equal(p.list().length, 0); assert.equal(events.length, 0, "nothing audited as added");
  const saved = await p.saveProviderChecked({ ...GOODP, id: "good", baseUrl: "https://good.example/anthropic", modelsUrl: "" }, "me"); assert.equal(saved.id, "good");
  const ok = await p.test({ ...GOODP, id: "good2", baseUrl: "https://good.example/anthropic", modelsUrl: "" }); assert.equal(ok.ok, true); assert.equal(fetched.length, 1);
  const init = fetched[0][1]; assert.ok(init.includes(GOODP.key), "the key goes to the provider's own endpoint"); assert.equal(fetched[0][0].startsWith("https://good.example/"), true);
  const code = read("v2/custom-providers.js"); assert.match(code, /redirect: "error"/, "a redirect to another address is an error, not a hop"); assert.match(code, /saveProviderChecked\(m\.provider/, "the route saves through the DNS check");
});

test("SG-10: the key is stored owner-only through the ACL helper and the browser only ever learns 'set' or 'unset' (real files)", async (t) => {
  const { p, file, events } = sg10make(t, { fetchFn: async () => { throw Object.assign(new Error("connect failed with " + GOODP.key), { name: "FetchError" }); } });
  const row = await p.saveProviderChecked({ ...GOODP }, "me");
  assert.deepEqual(aclProblems(file), [], "custom-providers.json is owner-only (SG-6 helper)");
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).providers[0].key, GOODP.key, "the key is in the owner-only file");
  for (const shown of [row, p.list(), p.list()[0]]) { const s = JSON.stringify(shown); assert.ok(!s.includes(GOODP.key) && !/sk-SG10/.test(s), "the key is never returned: " + s.slice(0, 80)); }
  assert.equal(row.keyState, "set"); assert.equal(row.hasKey, true); assert.ok(!("key" in row), "no key field at all");
  assert.ok(!JSON.stringify(events).includes(GOODP.key), "the audit log has no key");
  const r = await p.test({ ...GOODP }); assert.equal(r.ok, false); assert.ok(!JSON.stringify(r).includes(GOODP.key), "an error that contained the key is turned into a plain sentence");
  // a key left empty on edit keeps the saved one and is still not shown; a hand-edited row without a key is 'unset'
  const again = await p.saveProviderChecked({ ...GOODP, key: "", label: "Renamed" }, "me"); assert.equal(again.keyState, "set"); assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).providers[0].key, GOODP.key);
  assert.deepEqual(aclProblems(file), [], "still owner-only after an edit");
  const code = read("v2/custom-providers.js"); assert.match(code, /keyState: r\.key \? "set" : "unset"/);
  assert.match(code, /writeSecretFile\(file/, "written through secure-file.js"); assert.ok(!/fs\.(writeFileSync|writeFile|appendFileSync|createWriteStream|renameSync)\(/.test(code), "no other way of writing a file in this module");
  // over HTTP, through the real server: the list is the same
  const s = await startServer(t, { prefix: "byx-sg10-", setup(home) { fs.mkdirSync(path.join(home, "data"), { recursive: true }); fs.writeFileSync(path.join(home, "data", "custom-providers.json"), JSON.stringify({ providers: [{ ...GOODP, models: { haiku: "deepseek-chat", sonnet: "deepseek-chat", opus: "deepseek-chat" }, modelList: [], color: "#ff9d5c" }] })); } });
  const lst = await s.req("GET", "/api/v2/custom-providers"); assert.equal(lst.status, 200); assert.equal(lst.json.providers.length, 1, "the saved provider is listed"); assert.equal(lst.json.providers[0].keyState, "set");
  assert.ok(!lst.body.includes(GOODP.key) && !/"key"\s*:/.test(lst.body), "no key in the list route's answer"); assert.ok(!s.output().includes(GOODP.key), "the server never logged the key");
});

// ===================================================================================================== XSS audit
const EVIL = '"><script>alert(1)</script><img src=x onerror=alert(2)>\'`';
const fakeDoc = () => {
  const mk = (tag) => { const el = { tag, attrs: {}, listeners: {}, children: [], style: {}, nodeType: 1, className: "", setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(k, f) { this.listeners[k] = f; }, append(...k) { this.children.push(...k); } }; if (tag === "template") { let html = ""; Object.defineProperty(el, "innerHTML", { get: () => html, set: (v) => { html = v; el.content = { firstChild: { tag: "svg", html: v } }; } }); } return el; };
  return { createElement: mk, createTextNode: (s) => ({ nodeType: 3, text: String(s) }) };
};

test("XSS: the page code has one markup parser (svgEl) and no other way to turn text into elements or script: no innerHTML/insertAdjacentHTML/outerHTML/document.write/eval/new Function/srcdoc/javascript: anywhere in web/src, public scripts or the server pages", () => {
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\s\/\/ .*$/gm, "");
  const files = [];
  const walk = (d) => { for (const e of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) { const rel = d + "/" + e.name; if (e.isDirectory()) { if (!/node_modules|^public\/vendor|^public\/v2$/.test(rel)) walk(rel); } else if (/\.js$/.test(e.name)) files.push(rel); } };
  for (const d of ["web/src", "public"]) walk(d);
  for (const f of fs.readdirSync(ROOT)) if (/\.js$/.test(f)) files.push(f);
  for (const f of fs.readdirSync(path.join(ROOT, "server"))) if (/\.js$/.test(f)) files.push("server/" + f);
  for (const f of fs.readdirSync(path.join(ROOT, "v2"))) if (/\.js$/.test(f)) files.push("v2/" + f);
  assert.ok(files.length > 80, "the scan covers the page code and the server (" + files.length + " files)");
  const hits = { innerHTML: [], other: [] };
  for (const f of files) {
    const src = strip(read(f));
    if (/\.innerHTML\s*=/.test(src)) hits.innerHTML.push(f);
    for (const re of [/insertAdjacentHTML/, /\.outerHTML\s*=/, /document\.write(ln)?\s*\(/, /\beval\s*\(/, /new\s+Function\s*\(/, /dangerouslySet/, /\.srcdoc\s*=/, /["']srcdoc["']\s*:/, /setAttribute\(\s*["']on/i, /createContextualFragment/, /\.setHTML(Unsafe)?\s*\(/, /\bimportScripts\s*\(/])
      if (re.test(src)) hits.other.push(f + " " + re);
    if (!/^(v2\/livebrowser|server\/netguard|test\/)/.test(f) && /["'`]javascript:/.test(src) && f !== "web/src/lib/dom.js") hits.other.push(f + " javascript: url");
  }
  assert.deepEqual(hits.other, [], "no unsafe sink anywhere");
  assert.deepEqual(hits.innerHTML, ["web/src/lib/dom.js"], "innerHTML is assigned in exactly one place: svgEl() in lib/dom.js");
  const dom = read("web/src/lib/dom.js"), line = /t\.innerHTML = (.*);/.exec(dom); assert.ok(line, "the one assignment");
  const parts = line[1].split(/\s\+\s/).map((x) => x.trim()).filter((x) => !/^(['"]).*\1$/.test(x));
  assert.deepEqual(parts, ["escapeHtml(cls)", "escapeHtml(box)", "Number(size)", "Number(size)", "attrs", "shapes"], "every piece that goes into the markup is escaped, a number, or the checked shape list");
  assert.ok(!/\.innerHTML\s*=\s*[^;]*(textContent|\.value|\.text\b|location|document\.cookie)/.test(dom));
  for (const f of ["web/src/lib/brand.js", "web/src/lib/icons.js"]) { assert.match(read(f), /svgEl\(/, f + " builds its markup through svgEl"); assert.ok(!/innerHTML/.test(strip(read(f))), f + " has no markup parser of its own"); }
  for (const f of ["web/src/ui/termChat.js", "web/src/ui/chat.js", "web/src/ui/files.js", "web/src/lib/markdown.js", "web/src/ui/webview.js", "web/src/ui/providers.js", "web/src/ui/addServer.js", "web/src/ui/fleet.js"]) assert.ok(!/innerHTML|insertAdjacentHTML/.test(strip(read(f))), f + " (terminal output, file names, transcript, provider and server names) is text only");
  // the pages the server writes: no inline script, and no value goes into them without esc()
  for (const f of ["server/unlock-page.js", "server/twofa-page.js"]) { const src = strip(read(f)); assert.ok(!/<script(?![^>]*\ssrc=)/.test(src), f + ": scripts are files, never inline"); }
});

test("XSS: h() puts text in as text nodes and refuses a script-carrying attribute; svgEl escapes what it is given and refuses non-drawing tags (unit, fake DOM)", async () => {
  const D = await import("../web/src/lib/dom.js"); const prev = globalThis.document; globalThis.document = fakeDoc();
  try {
    const el = D.h("div", { class: "a", title: EVIL, onClick: () => 1, onclick: "alert(1)", onerror: "alert(1)", ONLOAD: "x", srcdoc: "<script>1</script>", href: "javascript:alert(1)", id: "ok" }, EVIL, ["<b>x</b>"], null, 5);
    assert.deepEqual(Object.keys(el.attrs).sort(), ["id", "title"], "no handler, srcdoc or javascript: link was set: " + JSON.stringify(el.attrs)); assert.equal(el.attrs.title, EVIL, "an attribute VALUE is set as a value, which cannot break out");
    assert.ok(el.listeners.click, "a real function handler still works"); assert.deepEqual(el.children.map((c) => [c.nodeType, c.text]), [[3, EVIL], [3, "<b>x</b>"], [3, "5"]], "text is always a text node");
    for (const bad of ["javascript:alert(1)", " JaVaScRiPt:alert(1)", "java\tscript:alert(1)", "\u0001javascript:alert(1)", "vbscript:x", "data:text/html,<script>alert(1)</script>", "data:image/svg+xml;base64,PHN2Zz4=", "file:///C:/x", "blob:https://a/b", "chrome://settings", "devtools://x"])
      for (const k of ["href", "src", "action", "formaction", "poster", "xlink:href"]) assert.equal(Object.keys(D.h("a", { [k]: bad }).attrs).length, 0, k + "=" + JSON.stringify(bad) + " refused");
    for (const ok of ["#/sessions/abc", "/2fa", "https://example.com/x?a=1", "http://example.com", "mailto:a@b.c", "relative/path", "data:image/png;base64,AAAA"]) assert.equal(D.h("a", { href: ok, src: ok }).attrs.href, ok, ok + " is allowed");
    const bad = (fn) => assert.throws(fn, /svgEl/);
    bad(() => D.svgEl("x", 16, "0 0 24 24", "<script>alert(1)</script>")); bad(() => D.svgEl("x", 16, "0 0 24 24", '<path d="M0 0" onload="alert(1)"/>')); bad(() => D.svgEl("x", 16, "0 0 24 24", '<a href="javascript:1"><path/></a>'));
    bad(() => D.svgEl("x", 16, "0 0 24 24", "<foreignObject><div/></foreignObject>")); bad(() => D.svgEl("x", 16, "0 0 24 24", "<image href=x />")); bad(() => D.svgEl("x", 16, "0 0 24 24", "<style>*{}</style>")); bad(() => D.svgEl("x", 16, "0 0 24 24", "<!-- x --><path/>"));
    const good = D.svgEl(EVIL, '16"><script>', EVIL, '<path d="M1 2"/><circle cx="1" cy="1" r="1"/>'); assert.ok(!/<script|<img/.test(good.html), "class, box and size are escaped: " + good.html); assert.equal((good.html.match(/</g) || []).length, 4, "only the four tags that were drawn: svg, path, circle, /svg"); assert.match(good.html, /width="NaN"/, "a size that is not a number is not markup");
    assert.match(D.svgEl("c", 20, "0 0 24 24", '<path d="M1 2"/>').html, /^<svg class="c" viewBox="0 0 24 24" width="20" height="20"/);
    const I = await import("../web/src/lib/icons.js"); for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty", EVIL]) assert.ok(!/function|\[object/.test(I.icon(name).html), name + " is not an icon and draws nothing");
    assert.match(I.icon("plus", 18).html, /<path d="M12 5v14M5 12h14"\/>/);
    const Bnd = await import("../web/src/lib/brand.js"); assert.match(Bnd.mark(24).html, /<svg class="brand-mark"/);
    assert.equal(D.escapeHtml(EVIL).includes("<"), false); assert.equal(D.escapeHtml('&<>"\'`'), "&amp;&lt;&gt;&quot;&#39;&#96;");
  } finally { globalThis.document = prev; }
});

test("XSS: the pages the server renders escape every value that came from a person or a file (names, messages, tokens, passkey names, the setup key) and the CSP still forbids inline and eval script", () => {
  const { renderUnlock } = require("../server/unlock-page"), { renderTwofa, renderSetup } = require("../server/twofa-page");
  const pages = [renderUnlock({ message: EVIL }), renderUnlock({ message: EVIL, passkey: true, pending: true }),
    renderTwofa({ state: "on", message: EVIL, name: EVIL, totpOn: true, passkeys: [{ id: EVIL, name: EVIL, createdAt: EVIL, lastUsed: EVIL }] }), renderTwofa({ state: "pending", seed: "ABCDEFGHIJKLMNOP", name: EVIL, message: EVIL, passkeys: [{ id: EVIL, name: EVIL }] }),
    renderSetup({ state: "pending", seed: "ABCDEFGHIJKLMNOP", name: EVIL, token: EVIL, message: EVIL }), renderSetup({ state: "closed", message: EVIL })];
  for (const html of pages) {
    assert.ok(!html.includes("<script>alert") && !/<img src=x/.test(html) && !html.includes('"><script>'), "hostile text was escaped");
    assert.ok(!/<script(?![^>]*\ssrc=)/.test(html), "no inline script");
    assert.ok(!/<[a-z][^>]*\son[a-z]+\s*=/i.test(html.replace(/="[^"]*"/g, '=""')), "no real tag carries an event-handler attribute (attribute values are removed first: text inside a quoted value is not a handler)"); assert.ok(!html.includes("`") || !/="[^"]*`/.test(html), "a backtick is escaped too");
  }
  assert.ok(pages[2].includes("&lt;script&gt;"), "and what was written is still shown, as text");
  const { appCsp, API_CSP } = require("../server/security-headers"); const csp = appCsp("127.0.0.1:8601");
  assert.match(csp, /script-src 'self'(;|$)/); assert.ok(!/unsafe-inline|unsafe-eval|\*/.test(csp.split(";").find((x) => /script-src/.test(x))), "scripts: same origin only, no inline, no eval"); assert.match(csp, /default-src 'self'/); assert.match(csp, /object-src 'none'/); assert.match(csp, /frame-ancestors 'none'/); assert.match(csp, /base-uri 'none'/);
  assert.match(API_CSP, /default-src 'none'/);
});
