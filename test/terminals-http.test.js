// End-to-end: boots the real server.js with a temp HOME and checks the Terminals API and /term-ws sit behind the same gates as everything else
// (identity, second factor, same-origin / CSRF), and that bad input is refused without starting anything.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path");
const { hotp, b32encode } = require("../server/stepup");
const { startServer, request, wsConnect, ID } = require("./helpers/server");

const SECRET = Buffer.from("term-secret-0123456789");
const req = (port, method, p, headers = {}, body) => request(port, method, p, { ...ID, ...headers }, body);
let CSRF = "";      // the per-session token of the unlocked browser the test plays (set once the server is up)
const J = (extra = {}) => ({ "content-type": "application/json", "x-byx": "1", "x-csrf-token": CSRF, "sec-fetch-site": "same-origin", ...extra });
// Resolves "open" | "refused" | a close code (the server closes with 4404 when the terminal id is unknown).
const wsTry = (port, p, { cookie = "", origin } = {}) => new Promise((resolve) => {
  const ws = wsConnect(port, p, { cookie, origin });
  let opened = false;
  ws.on("open", () => { opened = true; });
  ws.on("close", (code) => resolve(opened ? "closed:" + code : "refused"));
  ws.on("error", () => {}); ws.on("unexpected-response", () => resolve("refused"));
});

test("terminals API and /term-ws are behind identity, second factor and CSRF checks", async (t) => {
  const { port, cookie, csrf } = await startServer(t, { prefix: "byx-term-" }); CSRF = csrf;

  // identity gate comes first
  assert.equal((await req(port, "GET", "/api/terminals", { "tailscale-user-login": "evil@example.com" })).status, 403);
  // unlocked (the helper already did the second factor): the list works and exposes only what the UI needs
  const list = JSON.parse((await req(port, "GET", "/api/terminals", { cookie })).body);
  assert.equal(list.ok, true); assert.deepEqual(list.accounts, ["default", "copilot", "codex"], "the default Claude account, plus the Copilot and Codex CLIs"); assert.deepEqual(list.terminals, []);
  assert.ok(list.modes.includes("plan") && !list.modes.includes("bypassPermissions"), "bypassPermissions is not offered unless BYX_ALLOW_BYPASS=1");
  assert.equal(await wsTry(port, "/term-ws?id=t1", { cookie }), "closed:4404", "unknown terminal id is closed with 4404");
  assert.equal(await wsTry(port, "/term-ws?id=../../x", { cookie }), "closed:4404", "malformed id is refused as unknown");


  // locked without the cookie
  for (const [m, u] of [["GET", "/api/terminals"], ["POST", "/api/terminals/new"], ["POST", "/api/terminals/send"], ["POST", "/api/terminals/kill"]]) {
    const r = await req(port, m, u, { cookie: "", ...(m === "POST" ? J() : {}) }, m === "POST" ? "{}" : undefined); assert.equal(r.status, 401, m + " " + u);
  }
  assert.equal(await wsTry(port, "/term-ws?id=t1"), "refused", "ws refused without the cookie");
  assert.equal((await req(port, "POST", "/api/terminals/new", { cookie, ...J({ "x-csrf-token": "" }) }, "{}")).status, 403, "and a write without the per-session CSRF token is refused (SG-3)");

  // unlocked: GET works; every POST still needs a same-origin JSON request
  assert.equal((await req(port, "GET", "/api/terminals", { cookie })).status, 200);
  const body = JSON.stringify({ project: "nope" });
  assert.equal((await req(port, "POST", "/api/terminals/new", { cookie, ...J({ "sec-fetch-site": "cross-site" }) }, body)).status, 403, "cross-site refused");
  assert.equal((await req(port, "POST", "/api/terminals/new", { cookie, ...J({ "sec-fetch-site": "same-site" }) }, body)).status, 403, "sibling site refused");
  assert.equal((await req(port, "POST", "/api/terminals/new", { cookie, "content-type": "application/json", "sec-fetch-site": "same-origin" }, body)).status, 403, "missing X-Byx header refused");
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
  r = await post("/api/terminals/new", { project: "~", permissionMode: "bypassPermissions" }); assert.equal(r.status, 400, "bypass is refused while BYX_ALLOW_BYPASS is off"); assert.match(r.j.error, /permission mode/);
  for (const gone of ["login", "login-code", "browser"]) { r = await post("/api/terminals/" + gone, { id: "t99" }); assert.equal(r.status, 404, "/api/terminals/" + gone + " no longer exists"); }
  assert.deepEqual(JSON.parse((await req(port, "GET", "/api/terminals", { cookie })).body).terminals, [], "nothing was started");

  // ws with the cookie: same-origin required, unknown id still closed
  assert.equal(await wsTry(port, "/term-ws?id=t1", { cookie }), "closed:4404");
  assert.equal(await wsTry(port, "/term-ws?id=t1", { cookie, origin: "http://evil.example" }), "refused", "cross-origin ws refused");
  assert.equal(await wsTry(port, "/term-ws?id=t1", { cookie, origin: "" }), "refused", "ws without an Origin refused");
  assert.equal(await wsTry(port, "/nope-ws", { cookie }), "refused", "unknown ws path refused");
});

test("/api/terminals/send answers a message that is held back with the code busy", { skip: process.platform === "win32" && "the stand-in CLI is a script with a #! line" }, async (t) => {
  const os = require("os"), dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-held-")), bin = path.join(dir, "claude"); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // a session that has started and shows no input box
  fs.writeFileSync(bin, "#!" + process.execPath + "\nconst m = /([^\"\\\\]+\\.events\\.jsonl)/.exec(process.argv.join(' '));\nif (m) require('fs').appendFileSync(m[1], JSON.stringify({ t: Date.now(), hook_event_name: 'SessionStart' }) + '\\n');\nprocess.stdout.write('working'); setInterval(() => {}, 1e6);\n", { mode: 0o755 });
  const { port, cookie, csrf } = await startServer(t, { prefix: "byx-held-", env: { BYX_CLAUDE_BIN: bin, BYX_TMUX: "0" } }); CSRF = csrf;
  const post = async (u, o) => { const r = await req(port, "POST", u, { cookie, ...J() }, JSON.stringify(o)); return { status: r.status, j: JSON.parse(r.body) }; };
  const made = await post("/api/terminals/new", { project: "~" }); assert.equal(made.status, 200, JSON.stringify(made.j));
  const r = await post("/api/terminals/send", { id: made.j.terminal.id, text: "hi" }); assert.equal(r.status, 400); assert.equal(r.j.ok, false); assert.equal(r.j.code, "busy", JSON.stringify(r.j));
  await post("/api/terminals/kill", { id: made.j.terminal.id });
});
