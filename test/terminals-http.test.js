// End-to-end: boots the real server.js with a temp HOME and checks the Terminals API and /term-ws sit behind the same gates as everything else
// (identity, second factor, same-origin / CSRF), and that bad input is refused without starting anything.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path");
const { hotp, b32encode } = require("../stepup");
const { startServer, request, wsConnect, ID } = require("./helpers/server");

const SECRET = Buffer.from("term-secret-0123456789");
const req = (port, method, p, headers = {}, body) => request(port, method, p, { ...ID, ...headers }, body);
const J = (extra = {}) => ({ "content-type": "application/json", "x-pi-web": "1", "sec-fetch-site": "same-origin", ...extra });
// Resolves "open" | "refused" | a close code (the server closes with 4404 when the terminal id is unknown).
const wsTry = (port, p, { cookie = "", origin } = {}) => new Promise((resolve) => {
  const ws = wsConnect(port, p, { cookie, origin });
  let opened = false;
  ws.on("open", () => { opened = true; });
  ws.on("close", (code) => resolve(opened ? "closed:" + code : "refused"));
  ws.on("error", () => {}); ws.on("unexpected-response", () => resolve("refused"));
});

test("terminals API and /term-ws are behind identity, second factor and CSRF checks", async (t) => {
  const { port, home } = await startServer(t, { prefix: "piweb-term-" }), totp = path.join(home, "totp");

  // identity gate comes first
  assert.equal((await req(port, "GET", "/api/terminals", { "tailscale-user-login": "evil@x.com" })).status, 403);
  // step-up off: the list works and exposes only what the UI needs
  const list = JSON.parse((await req(port, "GET", "/api/terminals")).body);
  assert.equal(list.ok, true); assert.deepEqual(list.accounts, ["spare", "work", "personal"]); assert.deepEqual(list.terminals, []);
  assert.ok(list.modes.includes("bypassPermissions"), "bypassPermissions is offered for interactive terminals");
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
  for (const [m, u] of [["GET", "/api/terminals"], ["POST", "/api/terminals/new"], ["POST", "/api/terminals/send"], ["POST", "/api/terminals/kill"], ["POST", "/api/terminals/browser"]]) {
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
  r = await post("/api/terminals/new", { project: "~", permissionMode: "yolo" }); assert.equal(r.status, 400, "an unknown permission mode is refused");
  r = await post("/api/terminals/new", { project: "~", model: "x; calc" }); assert.equal(r.status, 400, "model must match the safe pattern");
  r = await post("/api/terminals/new", "{not json"); assert.equal(r.status, 400); assert.match(r.j.error, /bad json/);
  for (const a of ["send", "kill", "remove", "resume"]) { r = await post("/api/terminals/" + a, { id: "t99", text: "hi" }); assert.equal(r.status, 404, a + " unknown id"); }
  r = await post("/api/terminals/send", { id: "../../etc", text: "hi" }); assert.equal(r.status, 404, "malformed id");
  for (const bad of ["root", "../x", "spare;calc", "", "SPARE"]) { r = await post("/api/terminals/browser", { account: bad }); assert.equal(r.status, 400, "browser open refuses " + JSON.stringify(bad)); assert.match(r.j.error, /unknown account/); }
  r = await post("/api/terminals/login", { account: "root" }); assert.equal(r.status, 400); assert.match(r.j.error, /unknown account/);
  r = await post("/api/terminals/login", { id: "t99" }); assert.equal(r.status, 404, "login on an unknown terminal");
  r = await post("/api/terminals/login-code", { id: "t99", code: "abcdefgh1234" }); assert.equal(r.status, 404, "code for an unknown terminal");
  r = await post("/api/terminals/login-code", { id: "../x", code: "abcdefgh1234" }); assert.equal(r.status, 404, "malformed id");
  const st = JSON.parse((await req(port, "GET", "/api/terminals", { cookie })).body); assert.ok(Array.isArray(st.accountStatus), "per-account login status is reported");
  assert.ok(Array.isArray(st.usage) && st.usage.length === 3 && st.usage.every((u) => typeof u.name === "string" && "ok" in u), "per-account usage for the move card"); assert.equal(st.stopAt, 93);
  assert.ok(st.browsers && Array.isArray(st.browsers.accounts) && st.browsers.accounts.map((x) => x.name).join() === "spare,work,personal", "per-account Chrome status is reported");
  for (const u of ["/api/terminals/login", "/api/terminals/login-code", "/api/terminals/browser"]) assert.equal((await req(port, "POST", u, { cookie, ...J({ "sec-fetch-site": "cross-site" }) }, "{}")).status, 403, u + " is CSRF-guarded");
  assert.deepEqual(JSON.parse((await req(port, "GET", "/api/terminals", { cookie })).body).terminals, [], "nothing was started");

  // ws with the cookie: same-origin required, unknown id still closed
  assert.equal(await wsTry(port, "/term-ws?id=t1", { cookie }), "closed:4404");
  assert.equal(await wsTry(port, "/term-ws?id=t1", { cookie, origin: "http://evil.example" }), "refused", "cross-origin ws refused");
  assert.equal(await wsTry(port, "/term-ws?id=t1", { cookie, origin: "" }), "refused", "ws without an Origin refused");
  assert.equal(await wsTry(port, "/nope-ws", { cookie }), "refused", "unknown ws path refused");
});
