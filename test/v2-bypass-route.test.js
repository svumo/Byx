// "Allow Bypass perms" end to end: the real server.js on the desktop profile (GET/POST /api/v2/bypass, the live v2_term_list, term create, the audit log) and on a Server.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path");
const { WebSocket } = require("ws");
const { startServer, startDesktop, request, waitFor, sleep } = require("./helpers/server");

const ORIGIN = "tauri://localhost", BYPASS = "bypassPermissions";
const J = { "content-type": "application/json", "x-byx": "1" };

async function desktop(t, opts = {}) {
  const d = await startDesktop(t, { ...opts, env: { BYX_UI_ORIGIN: ORIGIN, ...(opts.env || {}) } });
  const app = { origin: ORIGIN, "x-byx-launch": d.secret };
  d.csrf = (await request(d.port, "GET", "/api/stepup", app)).json.csrf;
  d.get = (p) => request(d.port, "GET", p, app);
  d.post = (p, body, headers = {}) => request(d.port, "POST", p, { ...app, ...J, "x-csrf-token": d.csrf, ...headers }, JSON.stringify(body));
  d.socket = async () => {
    const ticket = (await d.post("/api/local/ws-ticket", {})).json.ticket;
    const ws = new WebSocket("ws://127.0.0.1:" + d.port + "/ws?ticket=" + ticket, { headers: { origin: ORIGIN, host: "127.0.0.1:" + d.port } }), got = [];
    ws.on("message", (x) => got.push(JSON.parse(String(x))));
    await new Promise((res, rej) => { ws.on("open", res); ws.on("error", rej); });
    t.after(() => ws.close());
    return { ws, got };
  };
  return d;
}
const auditOf = async (d) => (await d.get("/api/v2/security")).json.audit.filter((e) => /Bypass perms/.test(e.what));

test("Byx Desktop: off by default; the switch needs the CSRF token, changes every window's modes at once, is audited once per change and survives a restart", { timeout: 120000 }, async (t) => {
  const d = await desktop(t, { prefix: "byx-byp-" }), file = path.join(d.data, "bypass.json");
  assert.deepEqual((await d.get("/api/v2/bypass")).json, { ok: true, on: false, env: false, available: true });
  assert.equal(fs.existsSync(file), false);
  assert.ok(!(await d.get("/api/terminals")).json.modes.includes(BYPASS));
  const { ws, got } = await d.socket();
  const lists = () => got.filter((m) => m.type === "v2_term_list");
  ws.send(JSON.stringify({ type: "v2_term_list" }));
  assert.ok(await waitFor(() => lists().length === 1)); assert.ok(!lists()[0].modes.includes(BYPASS));

  const bad = await d.post("/api/v2/bypass", { on: true }, { "x-csrf-token": "wrong" });
  assert.equal(bad.status, 403); assert.equal(fs.existsSync(file), false);
  assert.equal((await d.post("/api/v2/bypass", { on: "yes" })).status, 400);

  const on = await d.post("/api/v2/bypass", { on: true });
  assert.equal(on.status, 200, on.body); assert.deepEqual(on.json, { ok: true, on: true, env: false, available: true });
  assert.ok(await waitFor(() => lists().length === 2), "a fresh list is pushed"); assert.ok(lists()[1].modes.includes(BYPASS)); assert.ok(Array.isArray(lists()[1].terminals) && Array.isArray(lists()[1].accounts));
  assert.ok((await d.get("/api/terminals")).json.modes.includes(BYPASS));
  assert.equal((await d.post("/api/v2/bypass", { on: true })).status, 200);
  assert.deepEqual((await auditOf(d)).map((e) => [e.what, e.who]), [["Bypass perms allowed", "you"]]);

  const off = await d.post("/api/v2/bypass", { on: false }); assert.equal(off.json.on, false);
  assert.ok(await waitFor(() => lists().length === 3)); assert.ok(!lists()[2].modes.includes(BYPASS));
  ws.send(JSON.stringify({ type: "v2_term_create", project: "~", account: "default", permissionMode: BYPASS, rid: 7, csrf: d.csrf }));
  const refused = await waitFor(() => got.find((m) => m.rid === 7)); assert.equal(refused.type, "v2_term_error"); assert.match(refused.error, /mode/);
  await sleep(50);
  assert.deepEqual((await auditOf(d)).map((e) => e.what), ["Bypass perms turned off", "Bypass perms allowed"]);

  await d.post("/api/v2/bypass", { on: true }); ws.close(); d.proc.kill(); await d.exited;
  const again = await desktop(t, { home: d.home });
  assert.equal((await again.get("/api/v2/bypass")).json.on, true, "the setting survives an engine restart");
});

test("Byx Desktop with BYX_ALLOW_BYPASS=1: on, locked, 409 env", { timeout: 60000 }, async (t) => {
  const d = await desktop(t, { prefix: "byx-byp-env-", env: { BYX_ALLOW_BYPASS: "1" } });
  assert.deepEqual((await d.get("/api/v2/bypass")).json, { ok: true, on: true, env: true, available: true });
  const r = await d.post("/api/v2/bypass", { on: false }); assert.equal(r.status, 409); assert.equal(r.json.code, "env"); assert.equal(r.json.on, true);
  assert.ok((await d.get("/api/terminals")).json.modes.includes(BYPASS));
});

test("a Server has no switch: available false, POST 501, and BYX_ALLOW_BYPASS=1 works as before", { timeout: 60000 }, async (t) => {
  const s = await startServer(t, { prefix: "byx-byp-srv-" });
  assert.deepEqual((await s.req("GET", "/api/v2/bypass")).json, { ok: true, on: false, env: false, available: false });
  assert.equal((await s.req("POST", "/api/v2/bypass", J, JSON.stringify({ on: true }))).status, 501);
  assert.ok(!(await s.req("GET", "/api/terminals")).json.modes.includes(BYPASS));
  const e = await startServer(t, { prefix: "byx-byp-srv-env-", env: { BYX_ALLOW_BYPASS: "1" } });
  assert.deepEqual((await e.req("GET", "/api/v2/bypass")).json, { ok: true, on: true, env: true, available: false });
  assert.ok((await e.req("GET", "/api/terminals")).json.modes.includes(BYPASS));
});
