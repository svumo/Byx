// End-to-end (the real server.js): how request intake answers. Pins the PR 3 behaviour changes:
//   - a body over a route's limit now gets 413 (it used to be a silent socket destroy),
//   - /api/new with bad JSON now gets 400 (it used to carry on with {} and start a chat); it starts a Claude Code terminal and needs a first message,
//   - the earlier chat ws messages are gone (no answer),
//   - /hook keeps its plain-text fallback.
const test = require("node:test");
const assert = require("node:assert");
const path = require("path"), fs = require("fs");
const { startServer, request, wsConnect, waitFor, ID } = require("./helpers/server");

const J = { "content-type": "application/json", "x-byx": "1", "sec-fetch-site": "same-origin" };
const big = (n) => JSON.stringify({ pad: "x".repeat(n) });

test("oversize bodies get 413 on every route that reads one, and the server keeps answering", async (t) => {
  const s = await startServer(t, { prefix: "byx-intake-", env: { BYX_HOSTS: "127.0.0.1" } });   // the passkey routes only read a body on a host they accept
  const post = (p, body, headers = J) => s.req("POST", p, headers, body);
  const cases = [
    ["/api/terminals/new", 120000], ["/api/servers/check", 20000], ["/api/passkey/auth-options", 20000],
    ["/api/v2/settings", 65536], ["/api/v2/attachments", 65536],
  ];
  for (const [p, limit] of cases) {
    const over = await post(p, big(limit + 10)); assert.equal(over.status, 413, p + " over its limit " + limit); assert.equal(over.json.ok, false); assert.match(over.json.error, /too large/);
  }
  // an oversize form post (the unlock page's code box is limited to 500 bytes)
  const form = await s.req("POST", "/unlock", { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" }, "code=" + "1".repeat(600)); assert.equal(form.status, 413);
  // the same routes still take a normal body afterwards
  assert.equal((await s.req("GET", "/ver")).status, 200);
  assert.equal((await post("/api/terminals/new", JSON.stringify({ project: "nope" }))).status, 400);
});

test("a terminal chat starts only through /api/terminals/new: a project name or home, never a client path; /api/new and /hook are gone", async (t) => {
  const s = await startServer(t, { prefix: "byx-intake-", setup(home) {                  // the test server's project root is <home>/none (BYX_PROJECTS)
    fs.mkdirSync(path.join(home, "none", "regproj", ".git"), { recursive: true });
  } });
  const post = (p, body) => s.req("POST", p, J, body);
  const bad = await post("/api/terminals/new", "{not json"); assert.equal(bad.status, 400); assert.match(bad.json.error, /bad json/);
  for (const project of ["C:\\Windows", "/etc", "..", path.join(s.home, "none", "regproj"), "regproj-evil"]) { const r = await post("/api/terminals/new", JSON.stringify({ project })); assert.equal(r.status, 400, project); assert.match(r.json.error, /unknown project/, project); }
  const acct = await post("/api/terminals/new", JSON.stringify({ project: "regproj", account: "nobody" })); assert.equal(acct.status, 400); assert.match(acct.json.error, /unknown account/, "a listed project passes the folder rule, then the account is checked");
  for (const p of ["/api/new", "/hook/nothing"]) { assert.equal((await post(p, "{}")).status, 404, p + " is gone for a signed-in browser"); assert.equal((await request(s.port, "POST", p, { authorization: "Bearer tok-" + "x".repeat(30) }, "{}")).status, 403, p + " has no token door"); }
  assert.equal((await s.req("GET", "/api/terminals")).json.terminals.length, 0, "no terminal was started by any of the refused calls");
});

test("ws: the earlier chat messages (create, open, send, abort, usage, models, set_model, close) are gone: no answer, no chat, no process", async (t) => {
  const s = await startServer(t, { prefix: "byx-intake-" });
  const ws = wsConnect(s.port), got = []; ws.on("message", (d) => got.push(JSON.parse(String(d)))); await new Promise((res, rej) => { ws.on("open", res); ws.on("error", rej); }); t.after(() => ws.close());
  const badImage = { mimeType: "image/png", data: Buffer.from("not a png").toString("base64") };
  for (const type of ["create", "open", "send", "abort", "usage", "models", "set_model", "close"]) ws.send(JSON.stringify({ type, id: "1", cwd: s.home, message: "hi", images: [badImage] }));
  ws.send(JSON.stringify({ type: "v2_sync" }));                // answered last: when it arrives the earlier messages have been handled
  assert.ok(await waitFor(() => got.find((m) => m.type === "attach_pending")), "the socket still works");
  assert.deepEqual(got.filter((m) => ["created", "error", "snapshot", "sessions", "usage", "models", "msg"].includes(m.type)), [], "nothing came back for any of them");
});
