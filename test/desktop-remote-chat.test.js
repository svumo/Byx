"use strict";
// Byx Desktop opening a chat on its Linked Server (ui/remoteChat.js's session): the console's own code (web/src/lib/linkedServers.js createLinkedProvider, its session and
// remote net, lib/machines.js) against the real server.js as a Server, the shell played by test/helpers/desktop-shell.js, the webview's fetch and WebSocket pointed at the
// test Server from the Desktop's tailnet machine with the app's Origin (as test/desktop-pairing.test.js does).
// Covers: Full control (a device paired before scopes: no scope in devices.json) opens a chat's transcript over the Server's socket, sends, stops and resumes, reads the
// transcript over HTTP, types in the Terminal over a ticketed /term-ws, and starts a chat there; Read only is told so (access) and refused (read_only); Revoke closes the
// live Terminal stream.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path"), http = require("http");
const { pathToFileURL } = require("url");
const { WebSocket: NodeWs } = require("ws");
const { startServer, request, waitFor } = require("./helpers/server");
const { createFakeShell, invokeOf } = require("./helpers/desktop-shell");
const { newDevice } = require("./helpers/device-client");

const LIB = path.join(__dirname, "..", "web", "src", "lib");
const load = (f) => import(pathToFileURL(path.join(LIB, f)).href);
const ORIGIN = "https://byx.example.ts.net", APP = "http://tauri.localhost";
const J = { "content-type": "application/json", "x-byx": "1" };
const AGENT = path.join(__dirname, "fixtures", "parity-agent.js");
function agentBin(dir) {
  fs.mkdirSync(dir, { recursive: true });
  if (process.platform === "win32") { const f = path.join(dir, "claude.cmd"); fs.writeFileSync(f, "@\"" + process.execPath + "\" \"" + AGENT + "\" %*\r\n"); return f; }
  const f = path.join(dir, "claude"); fs.copyFileSync(AGENT, f); fs.chmodSync(f, 0o755); return f;
}
function webview(port, who) {
  global.fetch = (url, init = {}) => new Promise((resolve, reject) => {
    const u = new URL(url);
    if (u.origin !== ORIGIN) return reject(new TypeError("the webview asked " + u.origin));
    assert.equal(init.credentials, "omit", "never a cookie");
    const headers = { ...(init.headers || {}), ...who, origin: APP, host: "127.0.0.1:" + port };
    const r = http.request({ host: "127.0.0.1", port, method: init.method || "GET", path: u.pathname + u.search, headers }, (res) => {
      const chunks = []; res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve(new Response(res.statusCode === 204 ? null : Buffer.concat(chunks), { status: res.statusCode, headers: Object.entries(res.headers).filter(([, v]) => typeof v === "string") })));
    });
    r.on("error", reject); if (init.body) r.write(init.body); r.end();
  });
  global.WebSocket = class extends NodeWs {
    constructor(url) { const u = new URL(url); assert.equal(u.protocol, "wss:"); super("ws://127.0.0.1:" + port + u.pathname + u.search, { headers: { ...who, origin: APP, host: "127.0.0.1:" + port } }); }
  };
}
const shellSend = (port, who) => async (method, origin, p, body) => {
  const r = await request(port, method, p, { ...who, ...(body !== undefined ? J : {}) }, body === undefined ? undefined : JSON.stringify(body));
  return { status: r.status, json: r.json };
};

async function linked(t, scope) {
  const dev = newDevice(), deviceId = "devRemoteChat1", who = { "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.3.3.3" };
  const s = await startServer(t, { prefix: "byx-rchat-", env: (home) => ({ BYX_CLAUDE_BIN: agentBin(path.join(home, "bin")), BYX_PROJECTS: path.join(home, "projects"), BYX_TMUX: "0", BYX_IDLE_CLOSE_MIN: "0" }), setup(home) {
    fs.mkdirSync(path.join(home, "data"), { recursive: true }); fs.mkdirSync(path.join(home, "projects", "app", ".git"), { recursive: true }); fs.writeFileSync(path.join(home, "projects", "app", ".git", "HEAD"), "ref: refs/heads/main\n");
    const d = { id: deviceId, name: "Laptop", os: "windows", publicKey: dev.publicKey, login: "me@example.com", tailnetDevice: "d-100-3-3-3", pairedAt: Date.now(), confirmedAt: Date.now(), lastSeen: null };
    if (scope) d.scope = scope;      // none: paired before scopes existed
    fs.writeFileSync(path.join(home, "data", "devices.json"), JSON.stringify({ v: 1, devices: [d] }));
  } });
  const L = await load("linkedServers.js"), M = await load("machines.js");
  webview(s.port, who);
  const fake = createFakeShell({ send: shellSend(s.port, who) });
  fake.keys.set(ORIGIN, dev); fake.entries.set(ORIGIN, { origin: ORIGIN, name: "byx", state: "linked", deviceId, requestId: null, code: null, since: Date.now() });
  const provider = L.createLinkedProvider({ shell: L.shellOf({ __TAURI_INTERNALS__: { invoke: invokeOf(fake) } }), prefs: L.memorySyncPrefs() });
  let list = [];
  const store = M.createMachines({ provider, onChange: (l) => { list = l; } });
  store.start(); t.after(() => store.stop());
  const on = () => M.machineOf(list, "byx");
  await waitFor(() => on() && on().status === "connected" && on().projects.length && provider.session("byx") && provider.session("byx").open(), 15000);
  return { s, store, M, on, session: store.session("byx") };
}

test("Full control: a chat on the Server opened from the Desktop: transcript, send, Stop, Resume, the Terminal, New chat, then Revoke cuts the Terminal", { timeout: 120000 }, async (t) => {
  const { s, store, M, session } = await linked(t, "");
  assert.ok(session, "a session for the linked Server");
  await waitFor(() => session.access() === "full", 5000);
  // New chat on that Server (the "+" target picker's Where: byx)
  const started = await store.startChat("byx", { text: "", name: "Remote one", project: "app" });
  assert.equal(started.ok, true, JSON.stringify(started)); const term = M.parseRemoteId(started.id).term;
  await waitFor(() => session.terms().some((x) => x.id === term), 10000);
  // the chat view's own calls, over the Server's socket
  const got = []; const off = session.on((m) => got.push(m));
  assert.equal(session.send({ type: "v2_term_open", id: term, limit: 300 }), true);
  await waitFor(() => got.some((m) => m.type === "v2_term_snapshot" && m.id === term), 15000);
  const sent = await session.call({ type: "v2_term_send", id: term, text: "hello from the desktop" });
  assert.notEqual(sent.type, "v2_denied", JSON.stringify(sent)); assert.notEqual(sent.ok, false, JSON.stringify(sent));
  const stop = await session.call({ type: "v2_term_interrupt", id: term }); assert.notEqual(stop.type, "v2_denied", JSON.stringify(stop));
  assert.equal((await session.call({ type: "v2_term_stop", id: term })).type, "v2_term_ack");
  await waitFor(() => (session.terms().find((x) => x.id === term) || {}).status === "stopped", 15000);
  const back = await session.call({ type: "v2_term_resume", id: term }); assert.notEqual(back.type, "v2_denied", JSON.stringify(back));
  await waitFor(() => (session.terms().find((x) => x.id === term) || {}).status !== "stopped", 15000);
  // the transcript over HTTP (Show earlier), through the device's token
  const tr = await session.net.getJson("/api/v2/term/" + term + "/transcript?limit=10"); assert.equal(tr && tr.ok, true, JSON.stringify(tr));
  // Show all on that Server: one call in full, from this chat's own session file only, through the device's token
  const kept = path.join(s.home, "projects", "app", ".parity"), sess = fs.readdirSync(kept).find((f) => f.endsWith(".jsonl")), whole = "line\n".repeat(4000) + "the end";
  const row = (o) => fs.appendFileSync(path.join(kept, sess), JSON.stringify({ timestamp: new Date().toISOString(), ...o }) + "\n");
  row({ type: "assistant", uuid: "long1", message: { id: "mlong", role: "assistant", content: [{ type: "tool_use", id: "calllong", name: "Bash", input: { command: "cat big.txt" } }] } });
  row({ type: "user", uuid: "long2", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "calllong", content: whole }] } });
  const full = await session.net.request("/api/v2/term/" + term + "/call?call=calllong", { cache: "no-store" }), fullJson = await full.json();
  assert.equal(full.status, 200, JSON.stringify(fullJson).slice(0, 300)); assert.equal(fullJson.output, whole); assert.deepEqual(fullJson.input, { command: "cat big.txt" });
  const two = await store.startChat("byx", { text: "", name: "Remote two", project: "app" }); assert.equal(two.ok, true, JSON.stringify(two));
  const second = M.parseRemoteId(two.id).term, other = await session.net.request("/api/v2/term/" + second + "/call?call=calllong");
  assert.equal(other.status, 404); assert.equal((await other.json()).code, "no_such_call", "a call of another chat is not found");
  await s.req("POST", "/api/terminals/kill", J, JSON.stringify({ id: second }));
  // the Terminal tab: a ticketed /term-ws through the remote net, typing with that socket's own CSRF token
  const tws = await new Promise((resolve, reject) => session.net.openSocket("/term-ws?id=" + term, resolve, () => reject(new Error("no ticket"))));
  const out = []; let csrf = ""; tws.on("message", (d) => { const m = JSON.parse(String(d)); if (m.type === "csrf") csrf = m.token; out.push(m); });
  const closed = new Promise((ok) => tws.on("close", (code) => ok(code)));
  await waitFor(() => csrf, 10000);
  tws.send(JSON.stringify({ type: "in", data: "zzdesktopzz", csrf }));
  await waitFor(() => out.some((m) => m.type === "out" && String(m.data).includes("zzdesktopzz")), 15000);
  const audit = (await s.req("GET", "/api/v2/security")).json.audit.map((e) => e.what);
  for (const re of [/'Laptop' \(Full control\): v2_term_create/, /'Laptop' \(Full control\): v2_term_send/, /'Laptop' \(Full control\): typed in the Terminal/]) assert.ok(audit.some((w) => re.test(w)), re + " in " + JSON.stringify(audit.slice(0, 20)));
  // Revoke: the live Terminal stream ends at once
  const id = (await s.req("GET", "/api/v2/security")).json.devices.list[0].id;
  assert.equal((await s.req("POST", "/api/v2/security/devices/revoke", J, JSON.stringify({ id }))).status, 200);
  assert.equal(await closed, 4401, "the Terminal stream is cut");
  off();
  await s.req("POST", "/api/terminals/kill", J, JSON.stringify({ id: term }));
});

test("Read only: the Desktop is told (access), and the Server refuses its send, Stop and New chat", { timeout: 120000 }, async (t) => {
  const { s, store, session } = await linked(t, "read");
  await waitFor(() => session.access() === "read", 5000);
  const made = await (await s.req("GET", "/api/terminals")).json.terminals.length;
  const no = await session.call({ type: "v2_term_send", id: "t1", text: "hello" });
  assert.deepEqual([no.type, no.code], ["v2_denied", "read_only"]);
  assert.equal((await session.call({ type: "v2_term_interrupt", id: "t1" })).code, "read_only");
  const st = await store.startChat("byx", { name: "Nope", project: "app" }); assert.equal(st.ok, false); assert.match(st.error, /Read only/);
  assert.equal((await s.req("GET", "/api/terminals")).json.terminals.length, made, "nothing started");
  const up = await session.net.postJson("/api/terminals/kill", { id: "t1" }); assert.equal(up.code, "read_only");
});
