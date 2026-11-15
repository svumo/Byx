// The real server.js with the terminal bridge and push wired in: the HTTP routes sit behind the identity gate and the write guard, and
// the ws messages answer on /ws. No claude is started (no terminal is created), so this runs anywhere.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { startServer, request, wsConnect, ID } = require("./helpers/server");

const req = (port, method, p, headers = ID, body) => request(port, method, p, headers, body);
async function boot(t) { const { port, data } = await startServer(t, { prefix: "piweb-tb-" }); return { port, data }; }

test("HTTP: the term and push routes are behind the identity gate, POSTs need the write guard, and they answer", async (t) => {
  const { port, data } = await boot(t), same = (extra = {}) => ({ ...ID, "content-type": "application/json", "x-pi-web": "1", origin: "http://127.0.0.1:" + port, ...extra });
  for (const p of ["/api/v2/term", "/api/v2/push/key", "/api/v2/term/t1/transcript"]) assert.equal((await req(port, "GET", p, { "tailscale-user-login": "evil@x.com", "x-forwarded-for": "100.1.1.1" })).status, 403, p + " wrong login");
  const list = await req(port, "GET", "/api/v2/term"); assert.equal(list.status, 200); assert.equal(list.json.ok, true); assert.ok(Array.isArray(list.json.terminals)); assert.ok(Array.isArray(list.json.accounts));
  const tr = await req(port, "GET", "/api/v2/term/t1/transcript"); assert.equal(tr.status, 404); assert.equal(tr.json.code, "no_such_terminal");
  const sw = await req(port, "POST", "/api/v2/term/t1/swap", ID, "{}"); assert.equal(sw.status, 403, "no write guard headers");
  const sw2 = await req(port, "POST", "/api/v2/term/t1/swap", same(), JSON.stringify({ to: "work" })); assert.equal(sw2.status, 404, JSON.stringify(sw2.json)); assert.equal(sw2.json.code, "no_such_terminal");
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
  const ask = async (m, type) => { const n = got.length; ws.send(JSON.stringify(m)); for (let i = 0; i < 100; i++) { const hit = got.slice(n).find((x) => x.type === type && (m.rid === undefined || x.rid === m.rid)); if (hit) return hit; await new Promise((r) => setTimeout(r, 30)); } assert.fail("no " + type + " for " + JSON.stringify(m)); };
  const list = await ask({ type: "v2_term_list", rid: 1 }, "v2_term_list"); assert.deepEqual(list.terminals, []); assert.ok(Array.isArray(list.accounts));
  const e1 = await ask({ type: "v2_term_open", id: "t5", rid: 2 }, "v2_term_error"); assert.deepEqual([e1.code, e1.op, e1.id], ["no_such_terminal", "open", "t5"]);
  const e2 = await ask({ type: "v2_term_send", id: "../x", text: "x", rid: 3 }, "v2_term_error"); assert.equal(e2.code, "bad_request");
  const e3 = await ask({ type: "v2_term_create", project: "nope", account: "personal", rid: 4 }, "v2_term_error"); assert.equal(e3.code, "bad_request");
  const e4 = await ask({ type: "v2_term_create", project: "~", account: "root", rid: 5 }, "v2_term_error"); assert.equal(e4.code, "unknown_account");
  const sync = await ask({ type: "v2_sync" }, "v2_settings"); assert.ok(sync.settings);
});
