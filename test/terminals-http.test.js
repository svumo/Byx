// End-to-end: boots the real server.js with a temp HOME and checks the Terminals API and /term-ws sit behind the same gates as everything else
// (identity, second factor, same-origin / CSRF), and that bad input is refused without starting anything.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path"), http = require("http"), net = require("net");
const { spawn } = require("child_process");
const { WebSocket } = require("ws");
const { hotp, b32encode } = require("../stepup");

const SECRET = Buffer.from("term-secret-0123456789");
const ID = { "tailscale-user-login": "me@x.com", "x-forwarded-for": "100.1.1.1" };
const free = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const req = (port, method, p, headers = {}, body) => new Promise((resolve, reject) => {
  const r = http.request({ host: "127.0.0.1", port, method, path: p, headers: { host: "127.0.0.1:" + port, ...ID, ...headers } }, (res) => { let d = ""; res.on("data", (c) => (d += c)); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: d })); });
  r.on("error", reject); if (body) r.write(body); r.end();
});
const J = (extra = {}) => ({ "content-type": "application/json", "x-pi-web": "1", "sec-fetch-site": "same-origin", ...extra });
// Resolves "open" | "refused" | a close code (the server closes with 4404 when the terminal id is unknown).
const wsTry = (port, p, { cookie = "", origin } = {}) => new Promise((resolve) => {
  const ws = new WebSocket("ws://127.0.0.1:" + port + p, { headers: { ...ID, origin: origin === undefined ? "http://127.0.0.1:" + port : origin, host: "127.0.0.1:" + port, cookie } });
  let opened = false;
  ws.on("open", () => { opened = true; });
  ws.on("close", (code) => resolve(opened ? "closed:" + code : "refused"));
  ws.on("error", () => {}); ws.on("unexpected-response", () => resolve("refused"));
});

test("terminals API and /term-ws are behind identity, second factor and CSRF checks", async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "piweb-term-")); fs.writeFileSync(path.join(home, ".pi-web-token"), "tok-" + "x".repeat(30));
  fs.mkdirSync(path.join(home, ".pi/agent"), { recursive: true });
  const port = await free(), totp = path.join(home, "totp");
  const p = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env: { ...process.env, USERPROFILE: home, APPDATA: home, HOME: home, PORT: String(port), PI_WEB_ALLOWED: "me@x.com", PI_WEB_TOTP: totp, PI_PROJECTS: path.join(home, "none"), PI_LIBRARY: path.join(home, "lib"), PI_SSH_DIR: path.join(home, "ssh") }, stdio: "ignore" });
  t.after(() => { p.kill(); try { fs.rmSync(home, { recursive: true, force: true }); } catch {} });
  for (let i = 0; i < 50; i++) { try { await req(port, "GET", "/ver"); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }

  // identity gate comes first
  assert.equal((await req(port, "GET", "/api/terminals", { "tailscale-user-login": "evil@x.com" })).status, 403);
  // step-up off: the list works and exposes only what the UI needs
  const list = JSON.parse((await req(port, "GET", "/api/terminals")).body);
  assert.equal(list.ok, true); assert.deepEqual(list.accounts, ["spare", "work", "personal"]); assert.deepEqual(list.terminals, []);
  assert.ok(!list.modes.includes("bypassPermissions"), "bypassPermissions is never offered");
  assert.equal(await wsTry(port, "/term-ws?id=t1"), "closed:4404", "unknown terminal id is closed with 4404");
  assert.equal(await wsTry(port, "/term-ws?id=../../x"), "closed:4404", "malformed id is refused as unknown");

  // turn the second factor on and get a cookie
  fs.writeFileSync(totp + ".pending", b32encode(SECRET));
  await new Promise((r) => setTimeout(r, 2200));
  const code = hotp(SECRET, Math.floor(Date.now() / 30000));
  const ok = await req(port, "POST", "/unlock", { "content-type": "application/x-www-form-urlencoded" }, "code=" + code);
  assert.equal(ok.status, 303); const cookie = String(ok.headers["set-cookie"]).split(";")[0];
  await new Promise((r) => setTimeout(r, 2200));

  // locked without the cookie
  for (const [m, u] of [["GET", "/api/terminals"], ["POST", "/api/terminals/new"], ["POST", "/api/terminals/send"], ["POST", "/api/terminals/kill"]]) {
    const r = await req(port, m, u, m === "POST" ? J() : {}, m === "POST" ? "{}" : undefined); assert.equal(r.status, 401, m + " " + u);
  }
  assert.equal(await wsTry(port, "/term-ws?id=t1"), "refused", "ws refused without the cookie");

  // unlocked: GET works; every POST still needs a same-origin JSON request
  assert.equal((await req(port, "GET", "/api/terminals", { cookie })).status, 200);
  const body = JSON.stringify({ project: "nope" });
  assert.equal((await req(port, "POST", "/api/terminals/new", { cookie, ...J({ "sec-fetch-site": "cross-site" }) }, body)).status, 403, "cross-site refused");
  assert.equal((await req(port, "POST", "/api/terminals/new", { cookie, ...J({ "sec-fetch-site": "same-site" }) }, body)).status, 403, "sibling site refused");
  assert.equal((await req(port, "POST", "/api/terminals/new", { cookie, "content-type": "application/json", "sec-fetch-site": "same-origin" }, body)).status, 403, "missing X-Pi-Web header refused");
  assert.equal((await req(port, "POST", "/api/terminals/new", { cookie, ...J({ "content-type": "text/plain" }) }, body)).status, 403, "non-JSON content type refused");
  assert.equal((await req(port, "POST", "/api/terminals/new", { cookie, ...J({ origin: "http://evil.example" }) }, body)).status, 403, "wrong Origin refused");
  assert.equal((await req(port, "PUT", "/api/terminals/new", { cookie, ...J() }, body)).status, 405);

  // bad input is refused before anything is started
  const post = async (u, o) => { const r = await req(port, "POST", u, { cookie, ...J() }, typeof o === "string" ? o : JSON.stringify(o)); return { status: r.status, j: (() => { try { return JSON.parse(r.body); } catch { return {}; } })() }; };
  let r = await post("/api/terminals/new", { project: "nope" }); assert.equal(r.status, 400); assert.match(r.j.error, /unknown project/);
  r = await post("/api/terminals/new", { project: "C:\\Windows" }); assert.equal(r.status, 400, "a client-supplied path is not a project name");
  r = await post("/api/terminals/new", { project: "~", account: "root" }); assert.equal(r.status, 400); assert.match(r.j.error, /unknown account/);
  r = await post("/api/terminals/new", { project: "~", permissionMode: "bypassPermissions" }); assert.equal(r.status, 400, "bypassPermissions is refused");
  r = await post("/api/terminals/new", { project: "~", model: "x; calc" }); assert.equal(r.status, 400, "model must match the safe pattern");
  r = await post("/api/terminals/new", "{not json"); assert.equal(r.status, 400); assert.match(r.j.error, /bad json/);
  for (const a of ["send", "kill", "remove", "resume"]) { r = await post("/api/terminals/" + a, { id: "t99", text: "hi" }); assert.equal(r.status, 404, a + " unknown id"); }
  r = await post("/api/terminals/send", { id: "../../etc", text: "hi" }); assert.equal(r.status, 404, "malformed id");
  r = await post("/api/terminals/login", { account: "root" }); assert.equal(r.status, 400); assert.match(r.j.error, /unknown account/);
  r = await post("/api/terminals/login", { id: "t99" }); assert.equal(r.status, 404, "login on an unknown terminal");
  r = await post("/api/terminals/login-code", { id: "t99", code: "abcdefgh1234" }); assert.equal(r.status, 404, "code for an unknown terminal");
  r = await post("/api/terminals/login-code", { id: "../x", code: "abcdefgh1234" }); assert.equal(r.status, 404, "malformed id");
  const st = JSON.parse((await req(port, "GET", "/api/terminals", { cookie })).body); assert.ok(Array.isArray(st.accountStatus), "per-account login status is reported");
  for (const u of ["/api/terminals/login", "/api/terminals/login-code"]) assert.equal((await req(port, "POST", u, { cookie, ...J({ "sec-fetch-site": "cross-site" }) }, "{}")).status, 403, u + " is CSRF-guarded");
  assert.deepEqual(JSON.parse((await req(port, "GET", "/api/terminals", { cookie })).body).terminals, [], "nothing was started");

  // ws with the cookie: same-origin required, unknown id still closed
  assert.equal(await wsTry(port, "/term-ws?id=t1", { cookie }), "closed:4404");
  assert.equal(await wsTry(port, "/term-ws?id=t1", { cookie, origin: "http://evil.example" }), "refused", "cross-origin ws refused");
  assert.equal(await wsTry(port, "/term-ws?id=t1", { cookie, origin: "" }), "refused", "ws without an Origin refused");
  assert.equal(await wsTry(port, "/nope-ws", { cookie }), "refused", "unknown ws path refused");
});
