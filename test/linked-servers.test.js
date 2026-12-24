"use strict";
// web/src/lib/linkedServers.js (the console's side of Linked Servers, spec 7) and the Linked Server half of web/src/lib/transport.js, without a browser or a Server:
// the address rule (the same as the shell's device.rs server_origin), the hello check against the protocol levels, the shell's commands through Tauri's invoke,
// Link a Server (code, waiting, approved / denied / cancelled), one Server's API (the token as a Bearer header, a fresh one after a 401, the revoked and re-confirm
// refusals) and the machines provider. The full flow against a real Server is test/desktop-pairing.test.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const P = require("../src/protocol.ts");
const { createFakeShell, invokeOf, serverOrigin } = require("./helpers/desktop-shell");

const LIB = path.join(__dirname, "..", "web", "src", "lib");
const load = (f) => import(pathToFileURL(path.join(LIB, f)).href);
const O = "https://byx.example.ts.net";
const TOKEN = "byxd1.dev12345678.1.n." + "m".repeat(43);
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// the addresses device.rs's test checks (server_addresses_are_ts_net_https_origins), so the console and the shell agree
const GOOD = [["byx.example.ts.net", O], ["  https://BYX.Example.ts.net/ ", O], ["https://byx.example.ts.net:443", O], ["byx.example.ts.net:8443", O + ":8443"]];
const BAD = ["", "ts.net", "example.ts.net", "http://byx.example.ts.net", "wss://byx.example.ts.net", "https://byx.example.ts.net/api", "https://byx.example.ts.net?x=1",
  "https://me@byx.example.ts.net", "byx.example.ts.net.evil.example", "byx.example.com", "byx..example.ts.net", "-a.example.ts.net", "byx.example.ts.net:0", "byx.example.ts.net:99999",
  "byx.example.ts.net:+1", "byx.example.ts.net:", "b_x.example.ts.net", "100.64.0.1", "[::1]"];

test("addresses: *.ts.net https origins only, the same rule as the shell's (device.rs) and its test vectors", async () => {
  const L = await load("linkedServers.js");
  for (const [a, o] of GOOD) { assert.equal(L.normalizeAddress(a), o, a); assert.equal(serverOrigin(a), o, "the test shell: " + a); }
  for (const a of BAD) { assert.equal(L.normalizeAddress(a), null, a); assert.equal(serverOrigin(a), null, "the test shell: " + a); }
  const rs = fs.readFileSync(path.join(__dirname, "..", "desktop", "src-tauri", "src", "device.rs"), "utf8");
  for (const a of BAD) if (a) assert.ok(rs.includes(JSON.stringify(a)), "device.rs tests " + a + " too");
  assert.equal(L.serverName(O + ":8443"), "byx");
  const taken = new Set();
  assert.deepEqual([L.machineId(O, taken), L.machineId("https://byx.other.example.ts.net", taken), L.machineId("https://local.example.ts.net", taken)], ["byx", "byx-2", "local-server"]);
});

test("the hello: this console's level is the protocol's, and a Server too old or too new is named before anything is sent", async () => {
  const L = await load("linkedServers.js");
  assert.equal(L.CLIENT_LEVEL, P.PROTOCOL_LEVEL, "web/src/lib/linkedServers.js CLIENT_LEVEL is src/protocol.ts PROTOCOL_LEVEL");
  assert.equal(L.helloProblem(P.hello({ version: "1.3.0", features: ["pairing"] })), "");
  assert.match(L.helloProblem(null), /did not answer like a Server/);
  assert.match(L.helloProblem({ ok: true }), /did not answer like a Server/);
  assert.match(L.helloProblem({ level: 9, minLevel: L.CLIENT_LEVEL + 1, features: ["pairing"] }), /newer version of this app/);
  assert.match(L.helloProblem({ level: 1, minLevel: 1, features: [] }), /too old to link/, "a desktop engine's hello, or a Server without pairing");
});

test("transport: a Linked Server request carries the token as Bearer, never the launch secret or a cookie; bad origins and tokens are refused; the socket has the ticket", async () => {
  const T = await load("transport.js");
  const calls = [];
  global.fetch = async (url, init) => { calls.push({ url, init }); return json(200, { ok: true }); };
  class WS { constructor(u) { this.url = u; } }
  global.WebSocket = WS;
  await T.serverRequest(O, "/api/servers", TOKEN, { headers: { "X-Byx-Launch": "secret", Cookie: "a=b", Authorization: "Basic x", "x-byx": "1" } });
  assert.deepEqual(calls[0], { url: O + "/api/servers", init: { headers: { "x-byx": "1", authorization: "Bearer " + TOKEN }, credentials: "omit", redirect: "error" } });
  await T.serverHello(O);
  assert.deepEqual(calls[1], { url: O + "/api/hello", init: { cache: "no-store", credentials: "omit", redirect: "error", headers: {} } }, "the hello has no token");
  for (const o of ["http://byx.example.ts.net", "https://evil.example", "https://byx.example.ts.net/", "https://ts.net", "https://byx.example.ts.net:70000"]) await assert.rejects(T.serverRequest(o, "/api/x", TOKEN), /not a Linked Server address/, o);
  await assert.rejects(T.serverRequest(O, "//evil.example/x", TOKEN), /must start with one \//);
  await assert.rejects(T.serverRequest(O, "/api/x", "Bearer x\r\nX: y"), /not an access token/);
  assert.equal(calls.length, 2, "nothing refused was sent");
  assert.equal(T.serverSocket(O + ":8443", "/term-ws?id=t1", "tick_et-123").url, "wss://byx.example.ts.net:8443/term-ws?id=t1&ticket=tick_et-123");
  assert.throws(() => T.serverSocket(O, "/ws", "a b"), /not a socket ticket/);
});

test("shellOf: the six commands through Tauri's invoke; a refusal comes back as a LinkError with its code; none outside Byx Desktop", async () => {
  const L = await load("linkedServers.js");
  assert.equal(L.shellOf({}), null);
  const log = [], inner = { links: async () => ({ servers: [], deviceName: "PC" }), linkStart: async () => { throw Object.assign(new Error("x"), { refusal: { code: "device_limit", error: "this Server already has 10 paired devices" } }); },
    linkStatus: async () => ({ state: "pending" }), accessToken: async () => ({ token: TOKEN }), reconfirm: async () => ({}), unlink: async () => ({ ok: true }) };
  const sh = L.shellOf({ __TAURI_INTERNALS__: { invoke: invokeOf(inner, log) } });
  assert.deepEqual(await sh.links(), { servers: [], deviceName: "PC" });
  const e = await sh.linkStart(O, "Laptop").catch((x) => x);
  assert.ok(e instanceof L.LinkError); assert.equal(e.code, "device_limit"); assert.match(e.message, /10 paired devices/);
  await sh.accessToken(O); await sh.accessToken(O, true); await sh.reconfirm(O, 123456); await sh.unlink(O); await sh.linkStatus(O);
  assert.deepEqual(log, [["server_links", {}], ["server_link_start", { address: O, name: "Laptop" }], ["server_access_token", { origin: O, fresh: false }], ["server_access_token", { origin: O, fresh: true }],
    ["server_reconfirm", { origin: O, code: "123456" }], ["server_unlink", { origin: O }], ["server_link_status", { origin: O }]]);
  const plain = L.shellOf({ __TAURI_INTERNALS__: { invoke: async () => { throw "command not allowed"; } } });
  const pe = await plain.links().catch((x) => x); assert.equal(pe.code, "failed"); assert.equal(pe.message, "command not allowed");
  const rs = fs.readFileSync(path.join(__dirname, "..", "desktop", "src-tauri", "src", "linked.rs"), "utf8");
  for (const c of ["server_links", "server_link_start", "server_link_status", "server_access_token", "server_reconfirm", "server_unlink"]) assert.match(rs, new RegExp("pub async fn " + c + "\\("), c + " is a command in linked.rs");
});

// A Server that answers what a test sets, and a shell whose answers are counted.
function world() {
  const w = { hello: P.hello({ version: "1.3.0", features: ["pairing"] }), state: "pending", api: [], tokens: 0, refuse: null, refuseShell: null };
  const shell = {
    links: async () => ({ servers: w.servers || [], deviceName: "LAPTOP" }),
    linkStart: async (o, n) => ({ origin: o, code: "4F7-K2Q", name: n || "LAPTOP" }),
    linkStatus: async () => ({ state: w.state }),
    accessToken: async (o, fresh) => { if (w.refuseShell) throw { code: w.refuseShell, error: w.refuseShell }; w.tokens++; return { token: "byxd1.t" + w.tokens + (fresh ? "f" : ""), expiresAt: 1, reconfirmBy: 2 }; },
    reconfirm: async () => { w.refuseShell = null; return { token: "byxd1.re" }; },
    unlink: async () => { w.unlinked = (w.unlinked || 0) + 1; return { ok: true }; },
  };
  global.fetch = async (url, init = {}) => {
    const u = new URL(url), auth = (init.headers || {}).authorization || "";
    if (u.pathname === "/api/hello") return json(200, w.hello);
    w.api.push(u.pathname + " " + auth);
    if (w.refuse) { const code = typeof w.refuse === "function" ? w.refuse(auth) : w.refuse; if (code) return json(code === "reconfirm_required" ? 403 : 401, { ok: false, device: true, code }); }
    if (u.pathname === "/api/devices/ws-ticket") return json(200, { ok: true, ticket: "ticket-0001" });
    return json(200, { ok: true, auth });
  };
  return { w, shell };
}

test("Link a Server: the hello, the code, waiting, then linked; denied and too-old Servers stop with words; cancel forgets the waiting request", async () => {
  const L = await load("linkedServers.js");
  const { w, shell } = world();
  const steps = []; let polls = 0;
  const flow = L.createLinkFlow({ shell, sleep: async () => { if (++polls === 3) w.state = "linked"; }, onUpdate: (s) => steps.push(s) });
  const end = await flow.start("BYX.example.ts.net", "");
  assert.deepEqual(steps.map((s) => s.step), ["checking", "code", "linked"]);
  assert.equal(steps[1].code, "4F7-K2Q"); assert.equal(steps[1].name, "LAPTOP"); assert.equal(end.step, "linked"); assert.equal(polls, 3);
  steps.length = 0; w.state = "denied";
  assert.equal((await flow.start(O, "Laptop")).step, "denied");
  steps.length = 0;
  assert.equal((await flow.start("byx.example.com", "")).step, "error"); assert.match(steps[0].error, /tailnet address/);
  w.hello = { level: 1, minLevel: 1, features: [] };
  assert.match((await flow.start(O, "")).error, /too old to link/);
  w.hello = P.hello({ version: "1", features: ["pairing"] }); w.state = "pending";
  const f2 = L.createLinkFlow({ shell, sleep: () => new Promise((r) => setTimeout(r, 5)), onUpdate: () => {} });
  const p = f2.start(O, ""); await new Promise((r) => setTimeout(r, 20)); await f2.cancel();
  assert.equal((await p).step, "cancelled"); assert.equal(w.unlinked, 1, "the waiting request is forgotten in the shell");
  // a Server that stops answering while the request waits: given up after the Server's own 10 minutes, the waiting request forgotten
  let t = 0; const unreachable = { ...shell, linkStatus: async () => { throw { code: "unreachable", error: "Could not reach the Server" }; } };
  assert.equal((await L.createLinkFlow({ shell: unreachable, now: () => t, sleep: async () => { t += 60000; }, onUpdate: () => {} }).start(O, "")).step, "expired");
  assert.equal(w.unlinked, 2); assert.ok(t > 10 * 60000 && t < 13 * 60000);
  global.fetch = async () => { throw new TypeError("failed to fetch"); };
  assert.match((await L.createLinkFlow({ shell, onUpdate: () => {} }).start(O, "")).error, /Could not reach .*Tailscale/);
});

test("a Linked Server's API: the token as Bearer; token_expired gets one fresh token; device_removed and reconfirm_required are told; the socket uses a ticket", async () => {
  const L = await load("linkedServers.js");
  const { w, shell } = world(); const told = [];
  global.WebSocket = class { constructor(u) { this.url = u; } };
  const c = L.createServerClient({ shell, origin: O, onRefusal: (code) => told.push(code) });
  assert.equal((await c.json("/api/servers")).json.auth, "Bearer byxd1.t1");
  w.refuse = (auth) => (auth.endsWith("f") ? null : "token_expired");
  assert.equal((await c.json("/api/servers")).json.auth, "Bearer byxd1.t3f", "asked once more with fresh: true");
  w.refuse = "device_removed"; w.refuseShell = null;
  const r = await c.request("/api/servers"); assert.equal(r.status, 401);
  w.refuseShell = "device_removed";
  await assert.rejects(c.request("/api/servers"), (e) => e.code === "device_removed");
  assert.deepEqual(told, ["device_removed", "device_removed"]);
  w.refuse = "reconfirm_required"; w.refuseShell = null; told.length = 0;
  assert.equal((await c.request("/api/servers")).status, 403); assert.deepEqual(told, ["reconfirm_required"]);
  w.refuse = null;
  const ws = await c.socket("/ws"); assert.equal(ws.url, "wss://byx.example.ts.net/ws?ticket=ticket-0001");
  assert.throws(() => L.createServerClient({ shell, origin: "https://evil.example" }), /not a Linked Server/);
});

test("the machines provider: linked Servers as machines (connected, offline, revoked, re-confirm due), the waiting ones apart, no timer", async () => {
  const L = await load("linkedServers.js");
  const { w, shell } = world();
  w.servers = [{ origin: O, name: "byx", state: "linked", since: 1, code: null }, { origin: "https://pi.example.ts.net", name: "pi", state: "pending", since: 2, code: "AAA-BBB" },
    { origin: "https://old.example.ts.net", name: "old", state: "revoked", since: 3, code: null }, { origin: "https://evil.example", name: "x", state: "linked" }];
  const pushes = [], socks = [];
  // the Server's /ws as the provider reads it: hello, csrf, then the list it asks for
  global.WebSocket = class { constructor(u) { this.url = u; this.l = {}; socks.push(this); setImmediate(() => this.emit("open")); }
    addEventListener(t, fn) { (this.l[t] = this.l[t] || []).push(fn); } emit(t, ev = {}) { for (const fn of this.l[t] || []) fn(ev); }
    send(d) { const m = JSON.parse(d); if (m.type === "hello") { this.emit("message", { data: JSON.stringify({ type: "csrf", token: "c1" }) }); } if (m.type === "v2_term_list") this.emit("message", { data: JSON.stringify({ type: "v2_term_list", terminals: [] }) }); }
    close() { if (!this.closed) { this.closed = true; setImmediate(() => this.emit("close", { code: 1000 })); } } };
  const pr = L.createLinkedProvider({ shell, now: () => 42 });
  pr.start((l) => pushes.push(l)); await pr.refresh();
  const last = pushes.at(-1);
  assert.deepEqual(last.map((m) => [m.id, m.status, m.level, m.version, m.lastSeen, m.baseUrl]), [["byx", "connected", P.PROTOCOL_LEVEL, "1.3.0", 42, O], ["old", "revoked", 0, "", 0, "https://old.example.ts.net"]]);
  assert.deepEqual(last[0].chats, []); assert.equal(pr.entries().length, 3, "the waiting one is in entries, not in the machines");
  assert.equal(L.linkText({ ...pr.entries()[1] }), "Waiting for approval on pi · code AAA-BBB");
  assert.equal(L.linkText(last[1]), "This Server removed this device");
  w.refuseShell = "reconfirm_required"; pr.retry("byx"); await new Promise((r) => setTimeout(r, 10));
  const m = pr.machines()[0]; assert.equal(m.status, "offline"); assert.equal(m.reconfirm, true); assert.match(L.linkText(m), /30 days have passed: enter a fresh code from byx/);
  await pr.reconfirm(O, "123456"); assert.equal(pr.machines()[0].status, "connected");
  w.refuseShell = "device_removed"; await pr.refresh(O); assert.equal(pr.machines()[0].status, "revoked");
  global.fetch = async () => { throw new TypeError("offline"); }; w.refuseShell = null; w.servers[0].state = "linked";
  await pr.refresh(O); assert.equal(pr.machines()[0].status, "offline", "no hello: offline, not revoked");
  const src = fs.readFileSync(path.join(LIB, "linkedServers.js"), "utf8");
  assert.ok(!/setInterval|setTimeout\(\s*refresh|localStorage|sessionStorage|indexedDB|document\.cookie/.test(src), "no polling timer, nothing stored in the page");
  assert.equal(socks[0].url, "wss://byx.example.ts.net/ws?ticket=ticket-0001", "one socket, with a ticket, once the switching UI started the provider");
  assert.ok(socks[0].closed, "revoked: the socket is closed and nothing of that Server is kept");
  pr.stop();
});

test("a Sync state change before the shell's links are read pushes no list: an empty one would read as no Server linked (windows closed, ready marks and baselines forgotten)", async () => {
  const L = await load("linkedServers.js"), M = await load("machines.js");
  const { w, shell } = world();
  w.servers = [{ origin: O, name: "byx", state: "linked", since: 1, code: null }];
  let answer = () => {}; const gate = new Promise((ok) => { answer = ok; });
  const links = shell.links, slow = { ...shell, links: async () => { await gate; return links(); } };
  const prefs = L.engineSyncPrefs({ get: async () => ({ ok: true, servers: [] }), post: async () => ({ ok: true, servers: [] }) });
  global.fetch = async () => { throw new TypeError("offline"); };
  const pushes = [], pr = L.createLinkedProvider({ shell: slow, prefs });
  const store = M.createMachines({ provider: pr, onChange: (l) => { pushes.push(l.map((m) => m.id)); } });
  store.start();
  await prefs.load(); prefs.apply([]);      // the engine's Sync state answers first
  assert.deepEqual(pushes, [], "nothing is known about the links yet");
  answer(); await pr.refresh();
  assert.ok(pushes.length > 0); assert.ok(pushes.every((ids) => ids.join() === "byx"), "the first list is the real one");
  const n = pushes.length; prefs.apply([{ origin: O, on: true, state: "synced" }]);
  assert.equal(pushes.length, n + 1, "once the links are read a Sync change is drawn at once, as before");
  store.stop();
});

test("a Linked Server is labelled with the name its hello gives (its host name), over the address label the link was stored under; a hello without one keeps that", async () => {
  const L = await load("linkedServers.js");
  const { w, shell } = world();
  w.servers = [{ origin: O, name: "byx", state: "linked", since: 1, code: null }];
  w.hello = { ...P.hello({ version: "1.3.0", features: ["pairing"] }), name: "home-box" };
  const pr = L.createLinkedProvider({ shell, now: () => 42 });
  await pr.refresh(); assert.equal(pr.machines()[0].name, "home-box", "the Server's own name, as its hello gives it");
  w.hello = P.hello({ version: "1.3.0", features: ["pairing"] }); await pr.refresh(O); assert.equal(pr.machines()[0].name, "home-box", "an older hello with no name: the last name it gave stays");
  assert.equal(L.helloName({ name: "a\u0007b " + "x".repeat(80) }).length, 60); assert.equal(L.helloName({ name: 5 }), ""); assert.equal(L.helloName(null), "");
  const fresh = L.createLinkedProvider({ shell, now: () => 42 }); await fresh.refresh(); assert.equal(fresh.machines()[0].name, "byx", "never named by the Server: the address label");
  pr.stop(); fresh.stop();
});

test("protocol levels and a dropped socket: a Server too new or too old says what to update (nothing works from here), a newer one that still serves this level works with a note; reconnecting, then offline until Retry", async () => {
  const L = await load("linkedServers.js"), M = await load("machines.js");
  const C = L.CLIENT_LEVEL;      // the levels below are this app's own and the ones around it, so the test holds when the protocol level is raised
  const hello = (o) => ({ level: C, minLevel: 1, version: "1.3.0", features: ["pairing", "sync"], ...o });
  assert.deepEqual(L.levelWords(hello({}), "byx"), { problem: "", note: "" });
  assert.match(L.levelWords(hello({ level: C + 2, minLevel: C + 1 }), "byx").problem, new RegExp("^byx runs a newer version \\(protocol level " + (C + 2) + "\\) that no longer serves this app's level " + C + "\\. Update this app.*Local sessions are not affected"));
  const older = L.levelWords(hello({ level: 1, features: ["pairing"] }), "byx"); assert.equal(older.problem, ""); assert.match(older.note, new RegExp("older version \\(protocol level 1, this app speaks " + C + "\\)"), "a Server from before Sync: it works, without what the later levels add");
  assert.match(L.levelWords(hello({ level: 0, minLevel: 0 }), "byx").problem, /too old to serve a linked device.*its own Web console still works/);
  assert.match(L.levelWords(hello({ features: [] }), "byx").problem, /too old/, "no pairing: too old");
  const newer = L.levelWords(hello({ level: C + 1 }), "byx"); assert.equal(newer.problem, ""); assert.match(newer.note, new RegExp("newer version \\(protocol level " + (C + 1) + ", this app speaks " + C + "\\)\\. Its chats, status and New chat work from here"));
  const { w, shell } = world();
  w.servers = [{ origin: O, name: "byx", state: "linked", since: 1, code: null }];
  let answer = hello({ level: C + 2, minLevel: C + 1 });
  global.fetch = async (url) => (String(url).endsWith("/api/hello") ? json(200, answer) : String(url).endsWith("/ws-ticket") ? json(200, { ok: true, ticket: "ticket-0002" }) : json(200, { ok: true, servers: [], projects: [] }));
  const socks = [];
  global.WebSocket = class { constructor(u) { this.url = u; this.l = {}; socks.push(this); setImmediate(() => this.emit("open")); }
    addEventListener(t, fn) { (this.l[t] = this.l[t] || []).push(fn); } emit(t, ev = {}) { for (const fn of this.l[t] || []) fn(ev); }
    send(d) { const m = JSON.parse(d); if (m.type === "v2_term_list") this.emit("message", { data: JSON.stringify({ type: "v2_term_list", terminals: [{ id: "t1", name: "x", cwd: "/srv/app", project: "app", status: "running" }] }) }); }
    close() { this.emit("close", { code: 1000 }); } };
  const timers = [], pr = L.createLinkedProvider({ shell, setTimer: (fn, ms) => { if (ms !== L.CONNECT_MS) timers.push(fn); return timers.length; }, clearTimer: () => {} });      // the waits between tries (not one try's own limit)
  let list = []; const store = M.createMachines({ provider: pr, onChange: (l) => { list = l; } });
  store.start(); await pr.refresh();
  assert.deepEqual([list[0].status, M.statusText(list[0])], ["offline", "Version mismatch"]); assert.match(list[0].problem, /Update this app/);
  assert.match(M.startRefusal(list[0]), /Update this app/, "New chat there says the same");
  assert.equal(socks.length, 0, "no socket to a Server this app can't use, and its token is not asked for");
  assert.equal(pr.session("byx").dropped(), false, "no socket was ever open: waiting for the first one is not a drop");
  answer = hello({ level: C + 1 }); store.retry("byx"); await new Promise((r) => setTimeout(r, 20));
  assert.equal(list[0].status, "connected"); assert.match(list[0].note, /newer version/); assert.equal(list[0].chats.length, 1);
  const sess = pr.session("byx"); assert.deepEqual([sess.listed(), sess.dropped()], [true, false]);
  // the socket drops: reconnecting (the last copies kept), tried again after each wait, then offline until Retry
  socks.at(-1).emit("close", { code: 1006 }); await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual([list[0].status, list[0].chats.length], ["reconnecting", 1]);
  assert.deepEqual([sess.listed(), sess.dropped()], [false, true], "the socket that was open went: not connected (New chat says so, not Waiting)");
  global.WebSocket = class { constructor() { throw new Error("no network"); } };
  for (let i = 0; i < L.RECONNECT_MS.length; i++) { assert.equal(timers.length, i + 1, "one wait at a time"); timers[i](); await new Promise((r) => setTimeout(r, 20)); }
  assert.equal(list[0].status, "offline", "given up after the waits: offline, no more timers"); assert.equal(timers.length, L.RECONNECT_MS.length);
  assert.equal(list[0].chats[0].term, "t1", "the last copy stays"); assert.equal(sess.dropped(), true, "still not connected once given up");
  store.stop();
});

test("carries the Server project colours by name", async () => {
  const L = await load("linkedServers.js"), M = await load("machines.js");
  const { w, shell } = world();
  w.servers = [{ origin: O, name: "byx", state: "linked", since: 1, code: null }];
  const seenPaths = []; let settings = { ok: true, settings: { sidebar: { archived: [], projectColors: ["/srv/app=#EF5B5B", "c:/work/web=#3b82f6", "/srv/app/x=red"], secret: "no" }, other: "no" } };
  const projects = { ok: true, projects: [{ name: "app", path: "/srv/app" }, { name: "web", path: "C:\\Work\\Web" }, { name: "bare", path: "/srv/bare" }] };
  global.fetch = async (url, init = {}) => {
    const u = new URL(url); if (u.pathname === "/api/hello") return json(200, w.hello);
    seenPaths.push(u.pathname + " " + ((init.headers || {}).authorization || ""));
    if (u.pathname === "/api/devices/ws-ticket") return json(200, { ok: true, ticket: "ticket-0009" });
    if (u.pathname === "/api/v2/settings") return settings instanceof Error ? json(500, { ok: false }) : json(200, settings);
    if (u.pathname === "/api/projects") return json(200, projects);
    return json(200, { ok: true, servers: [] });
  };
  global.WebSocket = class { constructor() { this.l = {}; setImmediate(() => this.emit("open")); } addEventListener(t, fn) { (this.l[t] = this.l[t] || []).push(fn); } emit(t, ev = {}) { for (const fn of this.l[t] || []) fn(ev); }
    send(d) { if (JSON.parse(d).type === "v2_term_list") this.emit("message", { data: JSON.stringify({ type: "v2_term_list", terminals: [{ id: "t1", name: "x", cwd: "/srv/app", project: "app", status: "idle" }] }) }); } close() {} };
  const pr = L.createLinkedProvider({ shell, now: () => 42 });
  let list = []; const store = M.createMachines({ provider: pr, onChange: (l) => { list = l; } });
  store.start(); await pr.refresh();
  assert.deepEqual(list[0].colors, { app: "#ef5b5b", web: "#3b82f6" }, "the Server's colours by project name; a malformed entry and an uncoloured project are left out");
  assert.deepEqual(M.remoteRows(list).map((r) => r.pcolor), ["#ef5b5b"]);
  assert.deepEqual([...new Set(seenPaths.map((p) => p.split(" ")[0]))].sort(), ["/api/devices/ws-ticket", "/api/projects", "/api/servers", "/api/stepup", "/api/v2/settings"], "only the paths read today");
  assert.ok(seenPaths.every((p) => /Bearer byxd1\.t/.test(p)), "the same device token as every other read");
  store.stop(); pr.stop();
  // a settings reply with no projectColors, a malformed one, or one that fails: {} and the link still connects with its projects and chats
  for (const bad of [{ ok: true, settings: { sidebar: { archived: [] } } }, { ok: true, settings: { sidebar: { projectColors: "nope" } } }, { ok: true }, new Error("down")]) {
    settings = bad;
    const p2 = L.createLinkedProvider({ shell, now: () => 42 }); const s2 = M.createMachines({ provider: p2, onChange: (l) => { list = l; } });
    s2.start(); await p2.refresh();
    assert.deepEqual([list[0].status, list[0].colors, list[0].projects, list[0].chats.length], ["connected", {}, ["app", "web", "bare"], 1], JSON.stringify(bad));
    s2.stop(); p2.stop();
  }
});

test("review fixes: machine ids never move to another Server; Sync is off again after a revoke or unlink; a socket try that fails waits for the next one", async () => {
  const L = await load("linkedServers.js"), M = await load("machines.js");
  const { w, shell } = world(), A = "https://byx.example.ts.net", B = "https://byx.other.example.ts.net";
  w.servers = [{ origin: A, name: "byx", state: "linked", since: 1, code: null }, { origin: B, name: "byx", state: "linked", since: 2, code: null }];
  let ticket = 503;
  global.fetch = async (url) => (String(url).endsWith("/api/hello") ? json(200, { level: 1, minLevel: 1, version: "1.3.0", features: ["pairing"] }) : String(url).endsWith("/ws-ticket") ? json(ticket, ticket === 200 ? { ok: true, ticket: "ticket-0003" } : { ok: false }) : json(200, { ok: true }));
  global.WebSocket = class { constructor() { this.l = {}; setImmediate(() => this.emit("open")); } addEventListener(t, fn) { (this.l[t] = this.l[t] || []).push(fn); } emit(t, ev = {}) { for (const fn of this.l[t] || []) fn(ev); }
    send(d) { if (JSON.parse(d).type === "v2_term_list") this.emit("message", { data: JSON.stringify({ type: "v2_term_list", terminals: [] }) }); } close() {} };
  const timers = [], prefs = L.memorySyncPrefs(), pr = L.createLinkedProvider({ shell, prefs, setTimer: (fn, ms) => { if (ms !== L.CONNECT_MS) timers.push(fn); return timers.length; }, clearTimer: () => {} });
  let list = []; const store = M.createMachines({ provider: pr, onChange: (l) => { list = l; } });
  store.start(); await pr.refresh();
  assert.deepEqual(list.map((m) => [m.id, m.status]), [["byx", "reconnecting"], ["byx-2", "reconnecting"]]);
  assert.equal(timers.length, 2, "no ticket: each Server waits for its next try, none spins forever");
  ticket = 200; for (const fn of timers.splice(0)) fn();
  for (let i = 0; i < 100 && !list.every((m) => m.status === "connected"); i++) await new Promise((r) => setTimeout(r, 20));      // until both sockets brought their lists (a fixed 30 ms flaked on a busy machine)
  assert.deepEqual(list.map((m) => m.status), ["connected", "connected"]);
  store.setSync("byx-2", true); assert.equal(prefs.get(B).on, true);
  // the first Server is unlinked elsewhere: the second keeps its id (its chats' ids, open tabs and routes stay its own)
  w.servers = w.servers.slice(1); await pr.refresh();
  assert.deepEqual(list.map((m) => m.id), ["byx-2"]);
  // revoked: the Sync choice goes with it, so a new link asks again
  w.refuseShell = "device_removed"; await pr.refresh(B);
  assert.equal(list[0].status, "revoked"); assert.deepEqual(prefs.get(B), { on: false, images: true, backfill: false, ready: false });
  store.stop();
});

test("a Linked Server's socket as an engine session: its list, an unknown terminal asks for the whole list, calls by rid, a lost socket, and a held session lives through a reconnect", async () => {
  const L = await load("linkedServers.js");
  const { w, shell } = world();
  w.servers = [{ origin: O, name: "byx", state: "linked", since: 1, code: null }];
  const socks = [];
  global.WebSocket = class { constructor() { this.l = {}; this.sent = []; socks.push(this); setImmediate(() => this.emit("open")); }
    addEventListener(t, fn) { (this.l[t] = this.l[t] || []).push(fn); } emit(t, ev = {}) { for (const fn of this.l[t] || []) fn(ev); }
    say(m) { this.emit("message", { data: JSON.stringify(m) }); }
    send(d) { const m = JSON.parse(d); this.sent.push(m);
      if (m.type === "hello") this.say({ type: "csrf", token: "c1" });
      if (m.type === "v2_term_list" && !this.listed) { this.listed = true; this.say({ type: "v2_term_list", terminals: [{ id: "t1", name: "One", status: "idle" }], accounts: [{ name: "a" }], modes: ["default", "plan"] }); } }
    close() {} };
  const timers = [], pr = L.createLinkedProvider({ shell, now: () => 42, setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => {} });
  let list = []; pr.start((l) => { list = l; }); await pr.refresh();
  const sess = pr.session("byx"), heard = []; sess.on((m) => heard.push(m.type));
  assert.deepEqual([sess.open(), sess.listed(), sess.terms().map((t) => t.id), sess.accounts(), sess.modes()], [true, true, ["t1"], [{ name: "a" }], ["default", "plan"]]);
  const sock = socks[0]; sock.sent.length = 0;
  sock.say({ type: "v2_term_state", id: "t1", status: "running" }); assert.deepEqual(sock.sent, [], "a chat it lists: no ask");
  assert.equal(list[0].chats[0].status, "running", "the machine's chats follow the session's list");
  sock.say({ type: "v2_term_state", id: "t7", status: "running" }); assert.deepEqual(sock.sent, [{ type: "v2_term_list", csrf: "c1" }], "a chat its list does not have yet: the whole list is asked for");
  assert.deepEqual(heard, ["v2_term_state", "v2_term_state"]);
  // a call: sent with that socket's CSRF token and a request id, answered by the message that echoes it, which no listener hears
  const p = sess.call({ type: "v2_term_send", id: "t1", text: "hi" }), ask = sock.sent.at(-1);
  assert.deepEqual([ask.type, ask.csrf, ask.rid], ["v2_term_send", "c1", "rs1-" + (42).toString(36)]);
  sock.say({ type: "v2_term_ack", rid: ask.rid, ok: true }); assert.equal((await p).type, "v2_term_ack"); assert.equal(heard.length, 2);
  // an answer that carries a summary is still read into that Server's list (and its chats), though no listener hears it
  const made = sess.call({ type: "v2_term_resume", id: "t1" }), rid2 = sock.sent.at(-1).rid; assert.match(rid2, /^rs2-/);
  sock.say({ type: "v2_term_created", rid: rid2, terminal: { id: "t8", name: "Eight", status: "idle" } }); assert.equal((await made).type, "v2_term_created");
  assert.ok(sess.terms().some((t) => t.id === "t8"), "read into the list"); assert.ok(list[0].chats.some((c) => c.id.endsWith("t8")), "and into the machine's chats"); assert.equal(heard.length, 2);
  // one nobody answers: the Server's name, and timeout (the outbox then says to check the transcript)
  const slow = sess.call({ type: "v2_term_send", id: "t1", text: "again" }, 777); timers.find((t) => t.ms === 777).fn();
  assert.deepEqual(await slow, { ok: false, error: "byx did not answer", timeout: true });
  // the socket goes: a call still waiting is told at once, the last list stays, and nothing can be sent
  const cut = sess.call({ type: "v2_term_stop", id: "t1" }); sock.emit("close", { code: 1006 });
  assert.deepEqual(await cut, { ok: false, error: "Lost the connection to that Server before it answered." });
  assert.deepEqual([sess.open(), sess.listed(), sess.dropped(), sess.terms().length], [false, false, true, 3]);
  assert.deepEqual(await sess.call({ type: "v2_term_send", id: "t1" }), { ok: false, error: "not connected" }); assert.equal(sess.send({ type: "v2_term_open", id: "t1" }), false);
  // it reconnects: the session a view held is that Server's again, and still hears it
  const again = timers.find((t) => t.ms === L.RECONNECT_MS[0]); assert.ok(again, "a reconnect is waiting"); again.fn();
  for (let i = 0; i < 100 && !sess.open(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual([sess.open(), sess.terms().map((t) => t.id)], [true, ["t1"]]); assert.equal(socks.length, 2);
  socks[1].say({ type: "v2_term_status", summary: { id: "t1", status: "idle" } }); assert.equal(heard.at(-1), "v2_term_status");
  // unlinked: nothing of it is kept
  w.servers = []; await pr.refresh();
  assert.deepEqual([sess.open(), sess.terms(), sess.accounts(), sess.modes()], [false, [], [], []]);
  pr.stop();
});

test("startChat on a Linked Server sends the picked account, model and permission mode, only when that Server offers them; plan always wins", async () => {
  const L = await load("linkedServers.js");
  const { w, shell } = world();
  w.servers = [{ origin: O, name: "byx", state: "linked", since: 1, code: null }];
  const sent = [];
  global.WebSocket = class { constructor() { this.l = {}; setImmediate(() => this.emit("open")); }
    addEventListener(t, fn) { (this.l[t] = this.l[t] || []).push(fn); } emit(t, ev = {}) { for (const fn of this.l[t] || []) fn(ev); }
    send(d) { const m = JSON.parse(d); sent.push(m);
      if (m.type === "hello") this.emit("message", { data: JSON.stringify({ type: "csrf", token: "c1" }) });
      if (m.type === "v2_term_list") this.emit("message", { data: JSON.stringify({ type: "v2_term_list", terminals: [], accounts: [{ name: "a" }, { name: "b" }, { name: "c", modes: ["plan", "acceptEdits", "auto", "default"] }, { name: "d", modes: ["plan", "default"] }], modes: ["default", "acceptEdits", "auto"] }) });
      if (m.type === "v2_term_create") this.emit("message", { data: JSON.stringify({ type: "v2_term_created", rid: m.rid, terminal: { id: "t9", name: m.name, cwd: "/srv", project: "~", status: "running" } }) }); }
    close() {} };
  const pr = L.createLinkedProvider({ shell, now: () => 42 });
  pr.start(() => {}); await pr.refresh();
  const sess = pr.session("byx");
  assert.equal(sess.listed(), true, "the Server's list has arrived");
  assert.deepEqual(sess.accounts().map((a) => a.name), ["a", "b", "c", "d"]);
  const create = async (o) => { sent.length = 0; const r = await pr.startChat("byx", o); assert.equal(r.ok, true, JSON.stringify(r)); return sent.find((m) => m.type === "v2_term_create"); };
  const ok = await create({ account: "b", model: "opus", permission: "acceptEdits" });
  assert.deepEqual([ok.account, ok.model, ok.permissionMode], ["b", "opus", "acceptEdits"]);
  const bad = await create({ account: "zzz", model: "", permission: "bypassPermissions" });
  assert.ok(!("account" in bad), "an account the Server did not list is not sent"); assert.ok(!("model" in bad), "no model: the Server's default");
  assert.equal(bad.permissionMode, "default", "a mode the Server does not offer becomes default");
  const plan = await create({ account: "a", plan: true, permission: "acceptEdits" });
  assert.equal(plan.permissionMode, "plan"); assert.equal(plan.account, "a");
  assert.equal((await create({})).permissionMode, "default");
  assert.equal((await create({ account: "c", permission: "auto" })).permissionMode, "auto", "the Server lists Auto for this account");
  assert.equal((await create({ account: "d", permission: "auto" })).permissionMode, "default", "its own list decides, not the Server's whole list");
  assert.equal((await create({ account: "d", plan: true })).permissionMode, "plan");
  pr.stop();
});

test("startChat on a Linked Server whose every account lists its modes: a pick that is none of them (or no account) never sends Auto", async () => {
  const L = await load("linkedServers.js");
  const { w, shell } = world();
  w.servers = [{ origin: O, name: "byx", state: "linked", since: 1, code: null }];
  const sent = [];
  global.WebSocket = class { constructor() { this.l = {}; setImmediate(() => this.emit("open")); }
    addEventListener(t, fn) { (this.l[t] = this.l[t] || []).push(fn); } emit(t, ev = {}) { for (const fn of this.l[t] || []) fn(ev); }
    send(d) { const m = JSON.parse(d); sent.push(m);
      if (m.type === "hello") this.emit("message", { data: JSON.stringify({ type: "csrf", token: "c1" }) });
      if (m.type === "v2_term_list") this.emit("message", { data: JSON.stringify({ type: "v2_term_list", terminals: [], accounts: [{ name: "c", modes: ["plan", "acceptEdits", "auto", "default"] }, { name: "d", modes: ["plan", "default"] }], modes: ["default", "acceptEdits", "auto"] }) });
      if (m.type === "v2_term_create") this.emit("message", { data: JSON.stringify({ type: "v2_term_created", rid: m.rid, terminal: { id: "t9", name: m.name, cwd: "/srv", project: "~", status: "running" } }) }); }
    close() {} };
  const pr = L.createLinkedProvider({ shell, now: () => 42 });
  pr.start(() => {}); await pr.refresh();
  const create = async (o) => { sent.length = 0; const r = await pr.startChat("byx", o); assert.equal(r.ok, true, JSON.stringify(r)); return sent.find((m) => m.type === "v2_term_create"); };
  assert.equal((await create({ account: "c", permission: "auto" })).permissionMode, "auto", "the picked account lists it");
  assert.equal((await create({ account: "zzz", permission: "auto" })).permissionMode, "default", "the account is none of the rows: Auto is dropped");
  assert.equal((await create({ permission: "auto" })).permissionMode, "default", "no account given: Auto is dropped");
  assert.equal((await create({ permission: "acceptEdits" })).permissionMode, "acceptEdits", "the rest of the Server's list still applies");
  pr.stop();
});

test("New chat's remembered picks go with the link: unlinking a Server, or a list that no longer has it, removes its picks (and old keys made by machine id); the others stay", async () => {
  const L = await load("linkedServers.js"), C = await import(new URL("../web/src/lib/remoteChoices.js", "file://" + __filename).href);
  const { w, shell } = world(), A = "https://byx.example.ts.net", B = "https://byx.other.example.ts.net";
  w.servers = [{ origin: A, name: "byx", state: "linked", since: 1, code: null }, { origin: B, name: "byx", state: "linked", since: 2, code: null }];
  const mem = { [C.remoteKey(A)]: "{\"account\":\"a\"}", [C.remoteKey(B)]: "{\"account\":\"b\"}", "byx.v2.newChatRemote.byx": "{}", "byx.v2.newChatRemote.byx-2": "{}", "byx.v2.unrelated": "1" };
  const prev = globalThis.localStorage;
  globalThis.localStorage = { get length() { return Object.keys(mem).length; }, key: (i) => Object.keys(mem)[i] ?? null, getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } };
  try {
    global.fetch = async () => json(500, { ok: false });
    const pr = L.createLinkedProvider({ shell, now: () => 42, setTimer: () => 0, clearTimer: () => {} });
    await pr.refresh();
    assert.deepEqual(Object.keys(mem).sort(), [C.remoteKey(A), C.remoteKey(B), "byx.v2.unrelated"].sort(), "both Servers are linked: their picks stay; the keys by machine id are gone");
    await pr.unlink(B);
    assert.ok(!(C.remoteKey(B) in mem) && C.remoteKey(A) in mem, "unlinked: its picks are removed, the other Server's stay");
    mem[C.remoteKey(B)] = "{}"; w.servers = w.servers.filter((s) => s.origin === A); await pr.refresh();
    assert.ok(!(C.remoteKey(B) in mem), "a Server the list no longer has: no picks kept");
    assert.equal(mem["byx.v2.unrelated"], "1");
  } finally { if (prev) globalThis.localStorage = prev; else delete globalThis.localStorage; }
});
