// The real server.js with the terminal bridge and push wired in: the HTTP routes sit behind the identity gate and the write guard, and
// the ws messages answer on /ws. No claude is started (no terminal is created), so this runs anywhere.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { startServer, request, wsConnect, ID } = require("./helpers/server");

const req = (port, method, p, headers = ID, body) => request(port, method, p, headers, body);
async function boot(t) { const { port, data } = await startServer(t, { prefix: "byx-tb-" }); return { port, data }; }

test("HTTP: the term and push routes are behind the identity gate, POSTs need the write guard, and they answer", async (t) => {
  const { port, data } = await boot(t), same = (extra = {}) => ({ ...ID, "content-type": "application/json", "x-byx": "1", origin: "http://127.0.0.1:" + port, ...extra });
  for (const p of ["/api/v2/term", "/api/v2/push/key", "/api/v2/term/t1/transcript", "/api/v2/term/t1/call?call=x"]) assert.equal((await req(port, "GET", p, { "tailscale-user-login": "evil@example.com", "x-forwarded-for": "100.1.1.1" })).status, 403, p + " wrong login");
  const list = await req(port, "GET", "/api/v2/term"); assert.equal(list.status, 200); assert.equal(list.json.ok, true); assert.ok(Array.isArray(list.json.terminals)); assert.ok(Array.isArray(list.json.accounts));
  const tr = await req(port, "GET", "/api/v2/term/t1/transcript"); assert.equal(tr.status, 404); assert.equal(tr.json.code, "no_such_terminal");
  const call = await req(port, "GET", "/api/v2/term/t1/call?call=x"); assert.equal(call.status, 404); assert.equal(call.json.code, "no_such_terminal"); assert.match(call.headers["cache-control"], /no-store/);
  assert.equal((await req(port, "GET", "/api/v2/term/t1/call")).status, 400); assert.notEqual((await req(port, "GET", "/api/v2/term/..%2Ft1/call?call=x")).status, 200, "a chat id is all it takes");
  const sw = await req(port, "POST", "/api/v2/term/t1/swap", same(), JSON.stringify({ to: "work" })); assert.equal(sw.status, 404, "the swap route is gone"); assert.notEqual(sw.json && sw.json.code, "no_such_terminal");
  const key = await req(port, "GET", "/api/v2/push/key"); assert.equal(key.status, 200); assert.equal(Buffer.from(key.json.publicKey, "base64url").length, 65);
  assert.ok(fs.existsSync(path.join(data, "push-vapid.json")), "keys are kept under the data folder");
  assert.equal((await req(port, "POST", "/api/v2/push/subscribe", ID, "{}")).status, 403);
  const bad = await req(port, "POST", "/api/v2/push/subscribe", same(), JSON.stringify({ subscription: { endpoint: "https://127.0.0.1/x", keys: { p256dh: "a".repeat(20), auth: "b".repeat(20) } } })); assert.equal(bad.status, 400);
  const st = await req(port, "GET", "/api/v2/push/status"); assert.deepEqual(st.json.prefs, { needsYou: true, failed: true, review: true, anyFinish: false });
  const set = await req(port, "POST", "/api/v2/settings", same(), JSON.stringify({ notify: { anyFinish: true } })); assert.equal(set.status, 200); assert.equal(set.json.settings.notify.anyFinish, true);
});

test("ws: v2_term_* messages answer on /ws with the request's rid; unknown terminals and bad input get a coded error; v2_sync still works", async (t) => {
  const { port } = await boot(t);
  const ws = wsConnect(port);
  const got = []; ws.on("message", (raw) => got.push(JSON.parse(raw)));
  await new Promise((res, rej) => { ws.on("open", res); ws.on("error", rej); t.after(() => ws.close()); });
  const csrfTok = async () => { for (let i = 0; i < 100; i++) { const c = got.find((x) => x.type === "csrf"); if (c) return c.token; await new Promise((r) => setTimeout(r, 30)); } assert.fail("the server sent no csrf token on connect (SG-3)"); };
  const ask = async (m, type) => { const n = got.length; const csrf = await csrfTok(); ws.send(JSON.stringify({ ...m, csrf })); for (let i = 0; i < 100; i++) { const hit = got.slice(n).find((x) => x.type === type && (m.rid === undefined || x.rid === m.rid)); if (hit) return hit; await new Promise((r) => setTimeout(r, 30)); } assert.fail("no " + type + " for " + JSON.stringify(m)); };
  { const n = got.length; ws.send(JSON.stringify({ type: "v2_term_send", id: "t1", text: "x", rid: 99 })); for (let i = 0; i < 100 && !got.slice(n).some((x) => x.type === "v2_denied"); i++) await new Promise((r) => setTimeout(r, 30)); assert.ok(got.slice(n).some((x) => x.type === "v2_denied" && x.rid === 99), "an input message with no CSRF token is refused (SG-3)"); }
  const list = await ask({ type: "v2_term_list", rid: 1 }, "v2_term_list"); assert.deepEqual(list.terminals, []); assert.ok(Array.isArray(list.accounts));
  const e1 = await ask({ type: "v2_term_open", id: "t5", rid: 2 }, "v2_term_error"); assert.deepEqual([e1.code, e1.op, e1.id], ["no_such_terminal", "open", "t5"]);
  const e2 = await ask({ type: "v2_term_send", id: "../x", text: "x", rid: 3 }, "v2_term_error"); assert.equal(e2.code, "bad_request");
  const e3 = await ask({ type: "v2_term_create", project: "nope", account: "default", rid: 4 }, "v2_term_error"); assert.equal(e3.code, "bad_request");
  const e4 = await ask({ type: "v2_term_create", project: "~", account: "root", rid: 5 }, "v2_term_error"); assert.equal(e4.code, "unknown_account");
  const sync = await ask({ type: "v2_sync" }, "v2_settings"); assert.ok(sync.settings);
});

test("HTTP: GET /api/v2/term-images/<name> serves a saved chat image, behind the identity gate, and only names the bridge could have made", async (t) => {
  const { port, data } = await boot(t);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16, 1)]);
  fs.mkdirSync(path.join(data, "term-images"), { recursive: true });
  fs.writeFileSync(path.join(data, "term-images", "t1-1700000000000-a1b2c3.png"), png);
  fs.writeFileSync(path.join(data, "term-images", "t1-1700000000000-a1b2c3.txt"), "not an image");
  fs.writeFileSync(path.join(data, "outside.png"), png);
  const ok = await req(port, "GET", "/api/v2/term-images/t1-1700000000000-a1b2c3.png");
  assert.equal(ok.status, 200); assert.equal(ok.headers["content-type"], "image/png"); assert.equal(ok.headers["x-content-type-options"], "nosniff");
  assert.equal((await req(port, "GET", "/api/v2/term-images/t1-1700000000000-a1b2c3.png", { "tailscale-user-login": "evil@example.com", "x-forwarded-for": "100.1.1.1" })).status, 403);
  for (const bad of ["t1-1700000000000-ffffff.png", "t1-1700000000000-a1b2c3.txt", "..%2Foutside.png", "%2e%2e%5coutside.png", "a.png", "t1-1700000000000-a1b2c3.png%00.txt", "T1-1-a1b2c3.svg"]) {
    const r = await req(port, "GET", "/api/v2/term-images/" + bad); assert.equal(r.status, 404, bad + " -> " + r.status);
  }
});

test("HTTP: the file explorer routes sit behind the identity gate, are GET only, and a terminal that does not exist has nothing to browse", async (t) => {
  const { port } = await boot(t), same = (extra = {}) => ({ ...ID, "content-type": "application/json", "x-byx": "1", origin: "http://127.0.0.1:" + port, ...extra });
  for (const p of ["/api/v2/term/t1/files", "/api/v2/term/t1/file?path=a.txt"]) assert.equal((await req(port, "GET", p, { "tailscale-user-login": "evil@example.com", "x-forwarded-for": "100.1.1.1" })).status, 403, p);
  const a = await req(port, "GET", "/api/v2/term/t1/files"); assert.deepEqual([a.status, a.json.code], [404, "no_such_terminal"]);
  const b = await req(port, "GET", "/api/v2/term/t1/file?path=..%2F..%2Fetc%2Fpasswd"); assert.deepEqual([b.status, b.json.code], [404, "no_such_terminal"], "no terminal, so the path is never even looked at");
  const c = await req(port, "POST", "/api/v2/term/t1/files", same(), "{}"); assert.equal(c.status, 405);
});
