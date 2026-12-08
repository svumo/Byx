"use strict";
// Byx Desktop's side of device pairing end to end (spec 7, M4): the real server.js as a Server (the Tailscale identity from the whois stub, as test/devices-http.test.js),
// the console's own code (web/src/lib/linkedServers.js and the Linked Server half of lib/transport.js) as the webview runs it, and the shell played by
// test/helpers/desktop-shell.js (the same six commands as desktop/src-tauri/src/linked.rs, whose flow is a Rust unit test) behind a stand-in for Tauri's invoke.
// The webview's fetch and WebSocket go to the test Server as if to https://byx.example.ts.net, from the Desktop's tailnet machine, with the app's Origin.
// Covers: Link a Server (hello, code shown on both sides, approval with a fresh code), the access token and the WS ticket, Revoke (the socket closes, the next request
// is refused, the shell deletes the key, "This Server removed this device", Link again), the 30-day re-confirm with a fresh code from the Server's authenticator,
// and the Server switching UI's store (web/src/lib/machines.js createMachines) on the real provider: the Server's chats over its socket, grouped by project with
// the location tag, a "needs you" toast from its own state events, New chat there, an ssh host refused with what works instead, the Sync choice, Revoke.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), http = require("http");
const { pathToFileURL } = require("url");
const { WebSocket: NodeWs } = require("ws");
const { hotp } = require("../server/stepup");
const { startServer, request, SECRET, sleep, waitFor } = require("./helpers/server");
const { createFakeShell, invokeOf } = require("./helpers/desktop-shell");
const { newDevice } = require("./helpers/device-client");
const P = require("../src/protocol.ts");

const LIB = path.join(__dirname, "..", "web", "src", "lib");
const load = (f) => import(pathToFileURL(path.join(LIB, f)).href);
const ORIGIN = "https://byx.example.ts.net", APP = "http://tauri.localhost";
const DESK = { "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.3.3.3" };      // the Desktop's machine: d-100-3-3-3 (helpers/whois-stub.js)
const J = { "content-type": "application/json", "x-byx": "1" };
// The linked machine's id is the address's first label ("byx"); its name is the one the Server's hello gives: this computer's host name, first label (server.js).
const NAME = os.hostname().split(".")[0].slice(0, 60), NAME_RE = NAME.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

async function freshCode(s) {
  const step = (s.lastStep || 0) + 1;
  while (step > Math.floor(Date.now() / 30000) + 1) await sleep(500);
  s.lastStep = step; return hotp(SECRET, step);
}

// The webview's network, pointed at the test Server: what reached it is kept in `seen`.
function webview(port, seen) {
  global.fetch = (url, init = {}) => new Promise((resolve, reject) => {
    const u = new URL(url);
    if (u.origin !== ORIGIN) return reject(new TypeError("the webview asked " + u.origin));
    assert.equal(init.credentials, "omit", "never a cookie");
    const headers = { ...(init.headers || {}), ...DESK, origin: APP, host: "127.0.0.1:" + port };
    seen.push({ path: u.pathname, headers: { ...(init.headers || {}) } });
    const r = http.request({ host: "127.0.0.1", port, method: init.method || "GET", path: u.pathname + u.search, headers }, (res) => {
      const chunks = []; res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve(new Response(res.statusCode === 204 ? null : Buffer.concat(chunks), { status: res.statusCode, headers: Object.entries(res.headers).filter(([, v]) => typeof v === "string") })));
    });
    r.on("error", reject); if (init.body) r.write(init.body); r.end();
  });
  global.WebSocket = class extends NodeWs {
    constructor(url) { const u = new URL(url); assert.equal(u.protocol, "wss:"); assert.equal(u.host, "byx.example.ts.net"); super("ws://127.0.0.1:" + port + u.pathname + u.search, { headers: { ...DESK, origin: APP, host: "127.0.0.1:" + port } }); }
  };
}
// The shell's own requests (no Origin: it is not a page), from the same tailnet machine.
const shellSend = (port) => async (method, origin, p, body) => {
  assert.equal(origin, ORIGIN);
  const r = await request(port, method, p, { ...DESK, ...(body !== undefined ? J : {}) }, body === undefined ? undefined : JSON.stringify(body));
  return { status: r.status, json: r.json };
};

test("Desktop: Link a Server, use it with tokens and a socket ticket, then Revoke and Link again", { timeout: 120000 }, async (t) => {
  const s = await startServer(t, { prefix: "byx-dpair-", env: { BYX_DEVICES: "d-100-1-1-1" } });
  const L = await load("linkedServers.js"), seen = [];
  webview(s.port, seen);
  const fake = createFakeShell({ send: shellSend(s.port), computer: "LAPTOP" }), invoked = [];
  const shell = L.shellOf({ __TAURI_INTERNALS__: { invoke: invokeOf(fake, invoked) } });

  // Link a Server: the hello passes, the shell asks to pair, both sides show one code
  const steps = [];
  const flow = L.createLinkFlow({ shell, pollMs: 100, onUpdate: (st) => steps.push(st) });
  const linking = flow.start("BYX.example.ts.net/", "Laptop");
  const code = await waitFor(() => (steps.find((x) => x.step === "code") || {}).code, 10000);
  assert.match(code, /^[2-9A-Z]{3}-[2-9A-Z]{3}$/, JSON.stringify(steps));
  const sec = await s.req("GET", "/api/v2/security");
  const pend = sec.json.devices.pending; assert.equal(pend.length, 1);
  assert.deepEqual([pend[0].name, pend[0].osName, pend[0].code, pend[0].tailnetDevice], ["Laptop", "Linux", code, "d-100-3-3-3"], "the Server shows the same code");
  const ok = await s.req("POST", "/api/v2/security/devices/approve", J, JSON.stringify({ id: pend[0].id, code: await freshCode(s) }));
  assert.equal(ok.status, 200, ok.body);
  assert.equal((await linking).step, "linked");
  assert.deepEqual(steps.map((x) => x.step), ["checking", "code", "linked"]);
  assert.equal(fake.entries.get(ORIGIN).state, "linked"); assert.ok(fake.keys.get(ORIGIN), "the key is the shell's");

  // the machines provider: one connected machine at the Server's level
  const pushes = [], pr = L.createLinkedProvider({ shell });
  pr.start((l) => pushes.push(l)); await pr.refresh();
  assert.deepEqual(pushes.at(-1).map((m) => [m.id, m.status, m.level, m.baseUrl]), [["byx", "connected", P.PROTOCOL_LEVEL, ORIGIN]]);

  // the Server's API with the token; a socket with a ticket
  const told = [], c = L.createServerClient({ shell, origin: ORIGIN, onRefusal: (x) => told.push(x) });
  const g = await c.json("/api/servers"); assert.equal(g.status, 200, JSON.stringify(g.json));
  const used = seen.filter((x) => x.path === "/api/servers");
  assert.ok(used.length && used.every((x) => /^Bearer byxd1\./.test(x.headers.authorization) && !("x-byx-launch" in x.headers) && !("cookie" in x.headers)), "the token as Bearer, nothing else of this computer's");
  const ws = await c.socket("/ws"), got = [];
  ws.on("message", (d) => got.push(JSON.parse(String(d))));
  await new Promise((ok2, no) => { ws.on("open", ok2); ws.on("error", no); });
  await waitFor(() => got.some((m) => m.type === "csrf"));
  assert.equal(got[0].type, "hello"); assert.equal(got[0].level, P.PROTOCOL_LEVEL);
  const closed = new Promise((ok2) => ws.on("close", (cd) => ok2(cd)));
  // the token expired (here: the Server restarted its key would do the same): one fresh token, the request goes through
  fake.tokens.set(ORIGIN, { token: "byxd1.AAAAAAAA.1.n." + "x".repeat(43), expiresAt: Date.now() + 600000, reconfirmBy: 0 });
  assert.equal((await c.json("/api/servers")).status, 200, "a refused token is replaced once");

  // Revoke on the Server's console: the socket closes at once, the next request is refused, the shell deletes the key, the console says so
  const id = (await s.req("GET", "/api/v2/security")).json.devices.list[0].id;
  assert.equal((await s.req("POST", "/api/v2/security/devices/revoke", J, JSON.stringify({ id }))).status, 200);
  assert.equal(await closed, 4401, "the open socket is closed");
  await assert.rejects(c.request("/api/servers"), (e) => e.code === "device_removed");
  assert.deepEqual(told, ["device_removed"]);
  assert.equal(fake.keys.get(ORIGIN), undefined, "the key is deleted"); assert.equal(fake.tokens.get(ORIGIN), undefined);
  await pr.refresh();
  const gone = pr.machines()[0]; assert.equal(gone.status, "revoked"); assert.deepEqual(gone.chats, []);
  assert.equal(L.linkText(gone), "This Server removed this device");
  // Link again: a new key and a new request the Server shows
  const steps2 = [], again = L.createLinkFlow({ shell, pollMs: 100, onUpdate: (st) => steps2.push(st) });
  const p2 = again.start(ORIGIN, "Laptop");
  await waitFor(() => steps2.some((x) => x.step === "code"), 10000);
  assert.equal((await s.req("GET", "/api/v2/security")).json.devices.pending.length, 1);
  await again.cancel(); assert.equal((await p2).step, "cancelled");
  assert.equal(fake.entries.get(ORIGIN), undefined, "cancel forgets the waiting request here");
  // every shell command the console used is one of the six
  assert.ok(invoked.every(([cmd]) => /^server_(links|link_start|link_status|access_token|reconfirm|unlink)$/.test(cmd)));
  pr.stop();
});

test("Desktop: the 30-day re-confirm with a fresh code from the Server's authenticator", { timeout: 120000 }, async (t) => {
  const dev = newDevice(), deviceId = "devReconfirm01", old = Date.now() - 31 * 24 * 3600 * 1000;
  const s = await startServer(t, { prefix: "byx-dreconf-", setup(home) {
    fs.mkdirSync(path.join(home, "data"), { recursive: true });
    fs.writeFileSync(path.join(home, "data", "devices.json"), JSON.stringify({ v: 1, devices: [{ id: deviceId, name: "Laptop", os: "linux", publicKey: dev.publicKey, login: "me@example.com", tailnetDevice: "d-100-3-3-3", autoAdded: false, pairedAt: old, confirmedAt: old, lastSeen: null }] }));
  } });
  const L = await load("linkedServers.js"), seen = [];
  webview(s.port, seen);
  const fake = createFakeShell({ send: shellSend(s.port) });
  fake.keys.set(ORIGIN, dev); fake.entries.set(ORIGIN, { origin: ORIGIN, name: "byx", state: "linked", deviceId, requestId: null, code: null, since: old });
  const shell = L.shellOf({ __TAURI_INTERNALS__: { invoke: invokeOf(fake) } });
  const pr = L.createLinkedProvider({ shell });
  pr.start(() => {}); await pr.refresh();
  const m = pr.machines()[0];
  assert.equal(m.reconfirm, true, "30 days have passed"); assert.equal(m.status, "offline");
  assert.match(L.linkText(m), new RegExp("fresh code from " + NAME_RE + "'s authenticator"));
  await assert.rejects(pr.reconfirm(ORIGIN, "000000"), (e) => e.code === "fresh_code_required", "a wrong code");
  assert.equal(fake.keys.get(ORIGIN), dev, "a wrong code keeps the link");
  await pr.reconfirm(ORIGIN, await freshCode(s));
  assert.equal(pr.machines()[0].status, "connected"); assert.equal(pr.machines()[0].reconfirm, false);
  const c = L.createServerClient({ shell, origin: ORIGIN });
  assert.equal((await c.json("/api/servers")).status, 200);
  const list = (await s.req("GET", "/api/v2/security")).json.devices.list;
  assert.ok(list[0].confirmedAt > old, "the Server started the 30 days again");
  pr.stop();
});

test("Desktop: an approval the app missed (closed while waiting, the Server's answer dropped) is found again with the same key", { timeout: 120000 }, async (t) => {
  const s = await startServer(t, { prefix: "byx-dmissed-" });
  const L = await load("linkedServers.js");
  webview(s.port, []);
  const fake = createFakeShell({ send: shellSend(s.port) });
  const shell = L.shellOf({ __TAURI_INTERNALS__: { invoke: invokeOf(fake) } });
  const steps = [];
  L.createLinkFlow({ shell, sleep: () => new Promise(() => {}), onUpdate: (st) => steps.push(st) }).start(ORIGIN, "Laptop");      // the app closes while it waits
  await waitFor(() => steps.some((x) => x.step === "code"), 10000);
  const pend = (await s.req("GET", "/api/v2/security")).json.devices.pending[0];
  assert.equal((await s.req("POST", "/api/v2/security/devices/approve", J, JSON.stringify({ id: pend.id, code: await freshCode(s) }))).status, 200);
  const key = fake.keys.get(ORIGIN);
  fake.entries.get(ORIGIN).requestId = "requestTheServerLost0";      // the answered request is gone on the Server (10 minutes, or a restart): pair/status says not_found
  // the same key from another machine learns nothing more than "already paired"
  const other = await request(s.port, "POST", "/api/devices/pair/start", { "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.4.4.4", ...J }, JSON.stringify({ name: "X", os: "linux", publicKey: key.publicKey }));
  assert.equal(other.status, 409); assert.equal(other.json.code, "already_paired"); assert.equal(other.json.deviceId, undefined);
  // the app opens again: Settings' refresh asks about the waiting request, the shell asks again with the same key and is told its device id
  const pr = L.createLinkedProvider({ shell });
  pr.start(() => {}); await pr.refresh();
  assert.equal(fake.entries.get(ORIGIN).state, "linked"); assert.equal(fake.keys.get(ORIGIN), key, "the key was kept");
  assert.equal(pr.machines()[0].status, "connected");
  assert.equal((await L.createServerClient({ shell, origin: ORIGIN }).json("/api/servers")).status, 200);
  assert.equal((await s.req("GET", "/api/v2/security")).json.devices.list.length, 1, "one device on the Server, not an orphan and a second one");
  pr.stop();
});

// A stand-in for claude the Server's PTY can start: test/fixtures/parity-agent.js ("perm" asks for a permission through Byx's own hook, so the chat needs you).
function agentBin(dir) {
  const AGENT = path.join(__dirname, "fixtures", "parity-agent.js");
  fs.mkdirSync(dir, { recursive: true });
  if (process.platform === "win32") { const f = path.join(dir, "claude.cmd"); fs.writeFileSync(f, "@\"" + process.execPath + "\" \"" + AGENT + "\" %*\r\n"); return f; }
  const f = path.join(dir, "claude"); fs.copyFileSync(AGENT, f); fs.chmodSync(f, 0o755); return f;      // (test only: an executable stand-in for claude)
}

test("Desktop: the Server switching store on a real Linked Server: its chats by project with the location, needs-you from its events, New chat there, ssh hosts, Sync choice, Revoke", { timeout: 120000 }, async (t) => {
  const dev = newDevice(), deviceId = "devSwitching01";
  const s = await startServer(t, { prefix: "byx-dswitch-", env: (home) => ({ BYX_CLAUDE_BIN: agentBin(path.join(home, "bin")), BYX_PROJECTS: path.join(home, "projects"), BYX_TMUX: "0", BYX_IDLE_CLOSE_MIN: "0" }), setup(home) {
    fs.mkdirSync(path.join(home, "data"), { recursive: true }); fs.mkdirSync(path.join(home, "projects", "app", ".git"), { recursive: true }); fs.writeFileSync(path.join(home, "projects", "app", ".git", "HEAD"), "ref: refs/heads/main\n"); fs.mkdirSync(path.join(home, "ssh"), { recursive: true });
    fs.writeFileSync(path.join(home, "ssh", "config"), "Host gpu-box\n  HostName 192.0.2.10\n");
    fs.writeFileSync(path.join(home, "data", "devices.json"), JSON.stringify({ v: 1, devices: [{ id: deviceId, name: "Laptop", os: "linux", publicKey: dev.publicKey, login: "me@example.com", tailnetDevice: "d-100-3-3-3", autoAdded: false, pairedAt: Date.now(), confirmedAt: Date.now(), lastSeen: null }] }));
  } });
  const L = await load("linkedServers.js"), M = await load("machines.js");
  webview(s.port, []);
  const fake = createFakeShell({ send: shellSend(s.port) });
  fake.keys.set(ORIGIN, dev); fake.entries.set(ORIGIN, { origin: ORIGIN, name: "byx", state: "linked", deviceId, requestId: null, code: null, since: Date.now() });
  const shell = L.shellOf({ __TAURI_INTERNALS__: { invoke: invokeOf(fake) } });
  const prefs = L.memorySyncPrefs(), provider = L.createLinkedProvider({ shell, prefs });
  let list = []; const toasts = [];
  const store = M.createMachines({ provider, onChange: (l, arrivals) => { list = l; toasts.push(...arrivals); } });
  store.start();
  const on = () => M.machineOf(list, "byx");
  await waitFor(() => on() && on().status === "connected" && on().projects.length, 15000);
  assert.deepEqual([on().name, on().level, on().sshHosts, on().projects, on().chats], [NAME, P.PROTOCOL_LEVEL, ["gpu-box"], ["app"], []], "connected over its socket: its SSH hosts and projects, no chats yet");
  assert.equal(M.startRefusal(on()), "", "a connected Server can start a chat");

  // New chat there, in its project "app" (by name): the Server starts it, the store lists it as a remote chat in that project with the Server's location tag
  const started = await store.startChat("byx", { text: "perm", name: "Remote one", project: "app" });
  assert.equal(started.ok, true, JSON.stringify(started)); assert.match(started.id, /^byx~t\d+$/);
  const term = M.parseRemoteId(started.id).term;
  const onServer = (await s.req("GET", "/api/terminals")).json.terminals.find((x) => x.id === term);
  assert.ok(onServer && onServer.cwd === path.join(s.home, "projects", "app"), "the chat runs on the Server, in its own project folder");
  const row = M.remoteRows(list).find((r) => r.id === started.id);
  assert.deepEqual([row.project, row.loc.name, row.loc.reach], ["app", NAME, true], "grouped by its project, tagged with its machine");
  // its own state events: the chat asks for a permission, so it needs you, and the store hands that over once as a toast
  await waitFor(() => toasts.some((x) => x.chat.id === started.id), 30000);
  assert.equal(M.needsCount(on()), 1); assert.equal(toasts.filter((x) => x.chat.id === started.id).length, 1, "one toast for one needs-you");
  // a folder that is not one of its projects is refused here, nothing sent
  assert.match((await store.startChat("byx", { project: "elsewhere" })).error, new RegExp("not a project on " + NAME_RE));
  // the ssh host: refused with what works instead, and nothing reaches the Server
  const before = (await s.req("GET", "/api/terminals")).json.terminals.length;
  const ssh = await store.startChat("byx", { ssh: "gpu-box" });
  assert.equal(ssh.ok, false); assert.match(ssh.error, new RegExp("can't start a chat on its SSH host gpu-box: .*New session \\(where: " + NAME_RE + "\\)"));
  assert.equal((await s.req("GET", "/api/terminals")).json.terminals.length, before);

  // the Sync choice: kept per Server once the dialog was answered (Sync itself is M6: on, but nothing is copied yet)
  assert.equal(M.syncNeedsConfirm(on(), true), true, "switching it on asks first");
  store.setSync("byx", true); store.setImages("byx", false);
  assert.deepEqual(prefs.get(ORIGIN), { on: true, images: false, backfill: false, ready: false }); assert.deepEqual([on().sync.on, on().sync.images], [true, false]);
  assert.equal(M.syncText(on()), "Sync on · copying starts with a later update");

  // Revoke on the Server: the socket drops, the Server shows as revoked here, nothing of it is kept, and starting there is refused
  const id = (await s.req("GET", "/api/v2/security")).json.devices.list[0].id;
  assert.equal((await s.req("POST", "/api/v2/security/devices/revoke", J, JSON.stringify({ id }))).status, 200);
  await waitFor(() => on() && on().status === "revoked", 15000);
  assert.deepEqual([on().chats, on().sshHosts, on().projects], [[], [], []]);
  assert.match((await store.startChat("byx", {})).error, /no longer paired/);
  store.stop();
  await s.req("POST", "/api/terminals/kill", J, JSON.stringify({ id: term }));
});
