"use strict";
// Per-device scope (devices.js SCOPES): a paired device is "Full control" (the default) or "Read only", chosen on the approval card, and gate.js enforces it on every request
// and socket message that could change something; every change a device makes is in the audit log with its name. The real server.js as a Server, two paired devices played by
// helpers/device-client.js (one written to devices.json before scopes existed, so it has none: Full control; one Read only), their access tokens, socket tickets, /ws and /term-ws.
// Covers: Full control can start a chat, send, Stop, stop the terminal, Resume, type in the Terminal and upload; Read only is refused on each (and still reads); Revoke cuts a live
// Terminal stream; the owner-only routes stay refused for both; an entry without a scope reads as Full control; the approval's scope is kept.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path"), os = require("os");
const { startServer, request, wsConnect, waitFor } = require("./helpers/server");
const { newDevice } = require("./helpers/device-client");
const { createPairing, SCOPES, scopeOf } = require("../server/devices");
const P = require("../src/protocol.ts");

const R = P.DEVICE_ROUTES, APP = "http://tauri.localhost";
const J = { "content-type": "application/json", "x-byx": "1" };
const MACHINE = { full: { "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.3.3.3" }, read: { "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.5.5.5" } };      // helpers/whois-stub.js: d-100-3-3-3, d-100-5-5-5
const AGENT = path.join(__dirname, "fixtures", "parity-agent.js");
function agentBin(dir) {
  fs.mkdirSync(dir, { recursive: true });
  if (process.platform === "win32") { const f = path.join(dir, "claude.cmd"); fs.writeFileSync(f, "@\"" + process.execPath + "\" \"" + AGENT + "\" %*\r\n"); return f; }
  const f = path.join(dir, "claude"); fs.copyFileSync(AGENT, f); fs.chmodSync(f, 0o755); return f;
}

test("devices.json: an entry with no scope (paired before scopes) reads as Full control; the approval's scope is kept; anything else is Full control", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-scope-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "devices.json");
  fs.writeFileSync(file, JSON.stringify({ v: 1, devices: [
    { id: "oldDevice001", name: "Old one", os: "windows", publicKey: newDevice().publicKey, login: "me@example.com", tailnetDevice: "desk", pairedAt: 1, confirmedAt: Date.now(), lastSeen: null },
    { id: "oddDevice002", name: "Odd one", os: "linux", publicKey: newDevice().publicKey, login: "me@example.com", tailnetDevice: "box", pairedAt: 1, confirmedAt: Date.now(), lastSeen: null, scope: "admin" },
    { id: "readDevice03", name: "Watcher", os: "macos", publicKey: newDevice().publicKey, login: "me@example.com", tailnetDevice: "mac", pairedAt: 1, confirmedAt: Date.now(), lastSeen: null, scope: "read" }] }));
  const p = createPairing({ file });
  assert.deepEqual(p.list().map((d) => [d.name, d.scope]), [["Old one", "full"], ["Odd one", "full"], ["Watcher", "read"]]);
  assert.equal(p.get("oldDevice001").scope, "full", "the owner's device from before this change keeps working with Full control, no re-pairing");
  assert.deepEqual(SCOPES, { full: "Full control", read: "Read only" }); assert.equal(scopeOf({}), "full"); assert.equal(scopeOf(null), "full");
  const who = { login: "me@example.com", device: "newbox" };
  const a = p.start({ name: "New A", os: "linux", publicKey: newDevice().publicKey }, who), b = p.start({ name: "New B", os: "linux", publicKey: newDevice().publicKey }, { ...who, device: "other" });
  assert.equal(p.approve(a.requestId, "you", { scope: "read" }).device.scope, "read");
  assert.equal(p.approve(b.requestId, "you", { scope: "everything" }).device.scope, "full", "an unknown scope is the default");
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).devices.find((d) => d.name === "New A").scope, "read", "saved with the device");
});

test("Full control does everything a console can; Read only is refused on every change; Revoke cuts a live Terminal; owner-only routes stay closed", { timeout: 120000 }, async (t) => {
  const devs = { full: newDevice(), read: newDevice() }, ids = { full: "devFullCtl01", read: "devReadOnly1" };
  const s = await startServer(t, { prefix: "byx-scope-", env: (home) => ({ BYX_CLAUDE_BIN: agentBin(path.join(home, "bin")), BYX_PROJECTS: path.join(home, "projects"), BYX_TMUX: "0", BYX_IDLE_CLOSE_MIN: "0" }), setup(home) {
    fs.mkdirSync(path.join(home, "data"), { recursive: true }); fs.mkdirSync(path.join(home, "projects"), { recursive: true });
    fs.writeFileSync(path.join(home, "data", "devices.json"), JSON.stringify({ v: 1, devices: [
      { id: ids.full, name: "Laptop", os: "windows", publicKey: devs.full.publicKey, login: "me@example.com", tailnetDevice: "d-100-3-3-3", pairedAt: Date.now(), confirmedAt: Date.now(), lastSeen: null },      // no scope: paired before scopes existed
      { id: ids.read, name: "Tablet", os: "linux", publicKey: devs.read.publicKey, login: "me@example.com", tailnetDevice: "d-100-5-5-5", pairedAt: Date.now(), confirmedAt: Date.now(), lastSeen: null, scope: "read" }] }));
  } });
  const as = (k) => (method, p, headers = {}, body) => request(s.port, method, p, { ...MACHINE[k], ...headers }, body);
  async function token(k) {
    const c = await as(k)("POST", R.challenge, J, JSON.stringify({ deviceId: ids[k] })); assert.equal(c.status, 200, c.body);
    const tk = await as(k)("POST", R.token, J, JSON.stringify({ deviceId: ids[k], challenge: c.json.challenge, signature: devs[k].sign("token", ids[k], c.json.challenge) })); assert.equal(tk.status, 200, tk.body);
    return { authorization: "Bearer " + tk.json.token };
  }
  const auth = { full: await token("full"), read: await token("read") };
  const open = async (k, p) => {
    const tic = (await as(k)("POST", R.wsTicket, { ...auth[k], ...J }, "{}")).json.ticket;
    return new Promise((resolve, reject) => {
      const ws = wsConnect(s.port, p + (p.includes("?") ? "&" : "?") + "ticket=" + tic, { origin: APP, cookie: "", headers: MACHINE[k] }), got = [];
      ws.on("message", (d) => got.push(JSON.parse(String(d)))); ws.on("open", () => resolve({ ws, got, closed: new Promise((ok) => ws.on("close", (code) => ok(code))) })); ws.on("unexpected-response", () => reject(new Error("refused"))); ws.on("error", reject);
    });
  };
  let rid = 0;
  const call = async (sock, msg) => { const r = ++rid; const csrf = sock.got.find((m) => m.type === "csrf").token; sock.ws.send(JSON.stringify({ ...msg, rid: r, csrf })); await waitFor(() => sock.got.some((m) => m.rid === r), 20000); return sock.got.find((m) => m.rid === r); };
  const audit = async () => (await s.req("GET", "/api/v2/security")).json.audit.map((e) => e.what);

  // what each device is told it may do (its app says Read only before anything is refused)
  assert.equal((await as("full")("GET", "/api/stepup", auth.full)).json.access, "full", "no scope in devices.json: Full control");
  assert.equal((await as("read")("GET", "/api/stepup", auth.read)).json.access, "read");
  assert.deepEqual((await s.req("GET", "/api/v2/security")).json.devices.list.map((d) => [d.name, d.scope]), [["Laptop", "full"], ["Tablet", "read"]]);

  const full = await open("full", "/ws"), read = await open("read", "/ws");
  await waitFor(() => full.got.some((m) => m.type === "csrf") && read.got.some((m) => m.type === "csrf"));
  // both read: the chat list
  assert.equal((await call(read, { type: "v2_term_list" })).type, "v2_term_list", "Read only still reads");

  // Full control: New chat on the Server
  const made = await call(full, { type: "v2_term_create", project: "~", permissionMode: "default", name: "Remote one" });
  assert.equal(made.type, "v2_term_created", JSON.stringify(made)); const term = made.terminal.id;
  // Read only: New chat refused, nothing started
  const before = (await s.req("GET", "/api/terminals")).json.terminals.length;
  const noMade = await call(read, { type: "v2_term_create", project: "~", permissionMode: "default", name: "Nope" });
  assert.deepEqual([noMade.type, noMade.ok, noMade.code], ["v2_denied", false, "read_only"]); assert.match(noMade.error, /Read only/);
  assert.equal((await s.req("GET", "/api/terminals")).json.terminals.length, before, "nothing started");
  // the chat can be read by both
  assert.ok((await call(read, { type: "v2_term_open", id: term })), "Read only opens a chat to watch it");

  // send, Stop (interrupt), stop the terminal, Resume: refused for Read only, carried out for Full control
  for (const msg of [{ type: "v2_term_send", id: term, text: "hello there" }, { type: "v2_term_interrupt", id: term }, { type: "v2_term_stop", id: term }, { type: "v2_term_resume", id: term }, { type: "v2_term_model", id: term, model: "sonnet" }, { type: "v2_term_attach_image", id: term, images: [] }]) {
    const no = await call(read, msg); assert.deepEqual([no.type, no.code], ["v2_denied", "read_only"], msg.type + " refused for Read only");
  }
  const sent = await call(full, { type: "v2_term_send", id: term, text: "hello there" });
  assert.notEqual(sent.type, "v2_denied", JSON.stringify(sent));
  const stop = await call(full, { type: "v2_term_interrupt", id: term }); assert.notEqual(stop.type, "v2_denied", JSON.stringify(stop));
  const halt = await call(full, { type: "v2_term_stop", id: term }); assert.equal(halt.type, "v2_term_ack", JSON.stringify(halt));
  await waitFor(async () => ((await s.req("GET", "/api/terminals")).json.terminals.find((x) => x.id === term) || {}).status === "stopped", 15000).catch(() => {});
  const back = await call(full, { type: "v2_term_resume", id: term }); assert.notEqual(back.type, "v2_denied", JSON.stringify(back));
  await waitFor(async () => ((await s.req("GET", "/api/terminals")).json.terminals.find((x) => x.id === term) || {}).status !== "stopped", 15000);

  // upload: a file for the chat over HTTP (the composer's attachment)
  const up = (k) => as(k)("POST", "/api/v2/term-files?chat=" + term + "&name=notes.txt", { ...auth[k], "content-type": "application/octet-stream", "x-byx": "1", origin: APP }, "some notes");
  const upNo = await up("read"); assert.equal(upNo.status, 403); assert.deepEqual([upNo.json.code, upNo.json.device], ["read_only", true]);
  const upOk = await up("full"); assert.equal(upOk.status, 200, upOk.body); assert.equal(upOk.json.ok, true);
  // any other change over HTTP, too (a terminal action)
  assert.equal((await as("read")("POST", "/api/terminals/kill", { ...auth.read, ...J, origin: APP }, JSON.stringify({ id: term }))).json.code, "read_only");
  // Workflows: Read only looks, and every press is refused before it reaches them (no id is needed for that)
  const flow = (k, body) => as(k)("POST", "/api/v2/flows", { ...auth[k], ...J, origin: APP }, JSON.stringify(body));
  for (const op of ["enable", "save", "start", "approve", "refuse", "allow", "deny", "continue", "sendBack", "addMore", "stop", "addKey", "testKey", "removeKey", "price", "removeWorktree", "deleteRun"]) {
    const no = await flow("read", { op, on: true, id: "r-abcdefgh" }); assert.deepEqual([no.status, no.json.code], [403, "read_only"], op + " refused for Read only");
  }
  assert.equal((await flow("full", { op: "enable", on: true })).json.enabled, true);
  const seen = await as("read")("GET", "/api/v2/flows", auth.read); assert.equal(seen.status, 200, seen.body); assert.equal(seen.json.defs.length, 1, "Read only still reads the list");
  assert.equal((await as("read")("GET", "/api/v2/flows/run?id=r-abcdefgh", auth.read)).status, 404, "and may ask for a run");
  // reads over HTTP stay open for Read only
  assert.equal((await as("read")("GET", "/api/v2/term/" + term + "/transcript?limit=10", auth.read)).status, 200);

  // the Terminal tab: both watch the stream; Full control types, Read only's keystrokes and resizes go nowhere
  const tFull = await open("full", "/term-ws?id=" + term), tRead = await open("read", "/term-ws?id=" + term);
  await waitFor(() => tFull.got.some((m) => m.type === "csrf") && tRead.got.some((m) => m.type === "csrf"));
  const typeIn = (sock, data) => sock.ws.send(JSON.stringify({ type: "in", data, csrf: sock.got.find((m) => m.type === "csrf").token }));
  typeIn(tRead, "zzreadonlyzz"); tRead.ws.send(JSON.stringify({ type: "resize", cols: 33, rows: 11 }));
  typeIn(tFull, "zzfullcontrolzz");
  await waitFor(() => tFull.got.some((m) => m.type === "out" && String(m.data).includes("zzfullcontrolzz")), 15000);
  assert.ok(!tFull.got.some((m) => m.type === "out" && String(m.data).includes("zzreadonlyzz")), "Read only's keystrokes never reached the terminal");
  assert.ok(tRead.got.some((m) => m.type === "out"), "Read only still watches the stream");

  // owner-only routes: refused for both scopes, exactly as before
  for (const k of ["full", "read"]) {
    for (const p of ["/api/v2/security", "/api/v2/synced", "/2fa"]) { const r = await as(k)("GET", p, auth[k]); assert.equal(r.status, 403, k + " " + p); assert.equal(r.json.code, "console_only", k + " " + p); }
    for (const p of ["/api/v2/security/devices/revoke", "/api/v2/security/devices/approve", "/api/v2/security/panic"]) assert.equal((await as(k)("POST", p, { ...auth[k], ...J, origin: APP }, JSON.stringify({ id: ids.read }))).status, 403, k + " " + p);
  }

  // the audit log: every change with the device's name, and every refusal
  const lines = await audit();
  for (const re of [/'Laptop' \(Full control\): v2_term_create/, /'Laptop' \(Full control\): v2_term_send t\d+/, /'Laptop' \(Full control\): v2_term_interrupt/, /'Laptop' \(Full control\): v2_term_resume/, /'Laptop' \(Full control\): POST \/api\/v2\/term-files/, /'Laptop' \(Full control\): typed in the Terminal of t\d+/, /Device refused: it is Read only on this Server.*'Tablet'/])
    assert.ok(lines.some((w) => re.test(w)), re + " in " + JSON.stringify(lines.slice(0, 30)));
  assert.ok(!lines.some((w) => /'Tablet' \(/.test(w)), "Read only made no change");

  // Revoke: a live Terminal stream is cut at once
  const rv = await s.req("POST", "/api/v2/security/devices/revoke", J, JSON.stringify({ id: ids.full })); assert.equal(rv.status, 200, rv.body);
  assert.equal(await tFull.closed, 4401, "the Terminal stream closes on Revoke"); assert.equal(await full.closed, 4401);
  assert.equal((await as("full")("GET", "/api/servers", auth.full)).json.code, "device_removed");
  for (const x of [read, tRead]) x.ws.close();
  await s.req("POST", "/api/terminals/kill", J, JSON.stringify({ id: term }));
});
