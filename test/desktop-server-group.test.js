"use strict";
// Byx Desktop's group for a Linked Server at the top of Chats mirrors that Server's own Chats section: the same chats (what its console archived stays out, unless
// it runs or waits on you), in the same order (newest activity first, its lastActiveAt), with the same words (running, needs you, else how long ago), and it follows
// the Server live (an archive or a restore there, a new chat, a status change). Before, the group read the Server's raw terminal list: every chat it ever ran, the
// first 200 of it (the oldest), and nothing of its Archived list.
// The console's side is computed with the console's own code (lib/termData.js termRows, lib/archive.js visibleChats, lib/group.js recentChats, ui/sidebar.js),
// the Desktop's with the provider (lib/linkedServers.js) against the real server.js, the shell played by test/helpers/desktop-shell.js (as test/desktop-remote-chat.test.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), http = require("http");
const { pathToFileURL } = require("url");
const { WebSocket: NodeWs } = require("ws");
const dom = require("./helpers/mini-dom.js");
const { startServer, request, wsConnect, sleep } = require("./helpers/server");
const { createFakeShell, invokeOf } = require("./helpers/desktop-shell");
const { newDevice } = require("./helpers/device-client");

const SRC = path.join(__dirname, "..", "web", "src");
const lib = (f) => import(pathToFileURL(path.join(SRC, f)).href);
const ORIGIN = "https://byx.example.ts.net", APP = "http://tauri.localhost";
const J = { "content-type": "application/json", "x-byx": "1" };
// The real Server's group has the id "byx" (the address's first label) and the name its hello gives: this computer's host name, first label (server.js).
const NAME_RE = os.hostname().split(".")[0].slice(0, 60).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const AGENT = path.join(__dirname, "fixtures", "parity-agent.js");
const NOW = Date.now(), MIN = 60000, DAY = 86400000;
const until = async (fn, ms = 8000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return null; await sleep(50); } };

// ---- the Server's chats: 230 old records (a year back, oldest first, as a Server lists them), 12 of this week out of id order, one old chat used a minute ago
function serverTerms() {
  const out = [];
  for (let i = 1; i <= 230; i++) out.push({ id: "t" + i, name: "Old chat " + i, cwd: "/w/app", createdAt: NOW - 400 * DAY + i * 1000, lastActiveAt: NOW - 400 * DAY + i * 1000 + 500 });
  for (let i = 0; i < 12; i++) out.push({ id: "t" + (231 + i), name: "Current " + (231 + i), cwd: "/w/app", createdAt: NOW - 3 * DAY + i * 1000, lastActiveAt: NOW - (((i * 7) % 12) + 2) * MIN });
  out[204].lastActiveAt = NOW - MIN;      // t205: an old chat resumed a minute ago comes first
  return out;
}
const ARCHIVED = ["t:t233", "t:t237", ...Array.from({ length: 50 }, (_, i) => "t:t" + (i + 1)), "p:an-earlier-chat"];

/** The Server's console: its Chats, by its own code. terms: TermSummary[] */
async function consoleChats(terms, archived) {
  const [D, A, G] = await Promise.all([lib("lib/termData.js"), lib("lib/archive.js"), lib("lib/group.js")]);
  return G.recentChats(A.visibleChats(D.termRows(terms), archived), G.RECENT_MAX);
}
/** The Desktop's group for that Server, from the provider's machines. */
async function desktopGroup(list) {
  const [M, G] = await Promise.all([lib("lib/machines.js"), lib("lib/group.js")]);
  const g = G.serverChatGroups(M.remoteRows(list), list, G.RECENT_MAX)[0];
  return g;
}
const termOf = (id) => String(id).replace(/^.*~/, "");
const view = (rows) => rows.map((s) => [termOf(s.id), s.name, s.cstatus, s.lastAt]);

test("the group's rows are the Server's Chats: archived left out (unless running or waiting), newest first past the old 200, Show N more the same", async () => {
  const [M, L, G] = await Promise.all([lib("lib/machines.js"), lib("lib/linkedServers.js"), lib("lib/group.js")]);
  const terms = serverTerms().map((t) => ({ ...t, status: "stopped" }));
  terms[232].status = "running"; terms[232].lastActiveAt = NOW - 90000;      // t233 is archived but runs: it stays, as on the Server
  terms[240].status = "needs_you";                                                // t241
  const machine = M.normalizeMachine({ id: "byx", name: "byx", status: "connected", chats: [...L.chatsOf(terms).values()], archived: ARCHIVED });
  const want = await consoleChats(terms, ARCHIVED), got = await desktopGroup([machine]);
  assert.equal(want.all.length, 242 - 51, "the Server's Chats: 242 chats, 51 archived (t233 runs, so it stays)");
  assert.deepEqual(view(got.all), view(want.all), "the same chats, in the same order");
  assert.deepEqual(view(got.shown), view(want.shown)); assert.equal(got.more, want.more);
  assert.equal(termOf(got.all[0].id), "t205", "an old chat used a minute ago first");
  assert.equal(termOf(got.all[1].id), "t233", "then the archived one that runs");
  assert.ok(got.all.some((s) => termOf(s.id) === "t242"), "a recent chat past the first 200 the Server lists is there");
  assert.ok(!got.all.some((s) => ["t237", "t1", "t50"].includes(termOf(s.id))), "archived ones are not");
  assert.deepEqual(got.all.map((s) => G.statusOf(s)), want.all.map((s) => G.statusOf(s)), "the same status words");
  // offline: the last copy, every row stopped, so an archived one that ran is left out too
  const off = await desktopGroup([{ ...machine, status: "offline" }]);
  assert.ok(!off.all.some((s) => termOf(s.id) === "t233"));
});

// ---- the real Server and the provider
function agentBin(dir) {
  fs.mkdirSync(dir, { recursive: true });
  if (process.platform === "win32") { const f = path.join(dir, "claude.cmd"); fs.writeFileSync(f, "@\"" + process.execPath + "\" \"" + AGENT + "\" %*\r\n"); return f; }
  const f = path.join(dir, "claude"); fs.copyFileSync(AGENT, f); fs.chmodSync(f, 0o755); return f;
}
function webview(port, who) {
  global.fetch = (url, init = {}) => new Promise((resolve, reject) => {
    const u = new URL(url);
    if (u.origin !== ORIGIN) return reject(new TypeError("the webview asked " + u.origin));
    const headers = { ...(init.headers || {}), ...who, origin: APP, host: "127.0.0.1:" + port };
    const r = http.request({ host: "127.0.0.1", port, method: init.method || "GET", path: u.pathname + u.search, headers }, (res) => {
      const chunks = []; res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve(new Response(res.statusCode === 204 ? null : Buffer.concat(chunks), { status: res.statusCode, headers: Object.entries(res.headers).filter(([, v]) => typeof v === "string") })));
    });
    r.on("error", reject); if (init.body) r.write(init.body); r.end();
  });
  global.WebSocket = class extends NodeWs {
    constructor(url) { const u = new URL(url); super("ws://127.0.0.1:" + port + u.pathname + u.search, { headers: { ...who, origin: APP, host: "127.0.0.1:" + port } }); }
  };
}
const shellSend = (port, who) => async (method, origin, p, body) => {
  const r = await request(port, method, p, { ...who, ...(body !== undefined ? J : {}) }, body === undefined ? undefined : JSON.stringify(body));
  return { status: r.status, json: r.json };
};
function browserBits() {
  const store = {}, prev = { localStorage: globalThis.localStorage, addEventListener: globalThis.addEventListener, getComputedStyle: globalThis.getComputedStyle, requestAnimationFrame: globalThis.requestAnimationFrame };
  globalThis.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
  globalThis.addEventListener = () => {}; globalThis.getComputedStyle = () => ({ paddingTop: "0" }); globalThis.requestAnimationFrame = () => 0;
  const doc = globalThis.document, ce = doc.createElement.bind(doc);
  doc.createElement = (t) => { const e = ce(t); if (!e.style.setProperty) e.style.setProperty = (k, v) => { e.style[k] = v; }; if (!e.select) e.select = () => {}; if (!e.blur) e.blur = () => {}; return e; };
  return { restore() { for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; } } };
}

async function linkedServer(t) {
  const dev = newDevice(), deviceId = "devGroupMirror1", who = { "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.3.3.3" };
  const s = await startServer(t, { prefix: "byx-sgm-", env: (home) => ({ BYX_CLAUDE_BIN: agentBin(path.join(home, "bin")), BYX_PROJECTS: path.join(home, "projects"), BYX_TMUX: "0", BYX_IDLE_CLOSE_MIN: "0" }), setup(home) {
    fs.mkdirSync(path.join(home, "data"), { recursive: true }); fs.mkdirSync(path.join(home, "projects", "app", ".git"), { recursive: true }); fs.writeFileSync(path.join(home, "projects", "app", ".git", "HEAD"), "ref: refs/heads/main\n");
    fs.writeFileSync(path.join(home, "data", "devices.json"), JSON.stringify({ v: 1, devices: [{ id: deviceId, name: "Laptop", os: "windows", publicKey: dev.publicKey, login: "me@example.com", tailnetDevice: "d-100-3-3-3", pairedAt: Date.now(), confirmedAt: Date.now(), lastSeen: null, scope: "full" }] }));
    // its chats (every one comes back stopped after a restart) and its console's Archived list (per login, as the console saves it)
    fs.mkdirSync(path.join(home, "terminals"), { recursive: true });
    fs.writeFileSync(path.join(home, "terminals", "terminals.json"), JSON.stringify({ v: 1, terminals: serverTerms().map((x) => ({ ...x, cwd: path.join(home, "projects", "app"), sid: "00000000-0000-4000-8000-" + String(x.id.slice(1)).padStart(12, "0") })) }));
    fs.writeFileSync(path.join(home, "data", "settings.json"), JSON.stringify({ "me@example.com": { sidebar: { archived: ARCHIVED } } }));
  } });
  const L = await lib("lib/linkedServers.js"), M = await lib("lib/machines.js");
  webview(s.port, who);
  const fake = createFakeShell({ send: shellSend(s.port, who) });
  fake.keys.set(ORIGIN, dev); fake.entries.set(ORIGIN, { origin: ORIGIN, name: "byx", state: "linked", deviceId, requestId: null, code: null, since: Date.now() });
  const provider = L.createLinkedProvider({ shell: L.shellOf({ __TAURI_INTERNALS__: { invoke: invokeOf(fake) } }), prefs: L.memorySyncPrefs() });
  let list = [];
  const store = M.createMachines({ provider, onChange: (l) => { list = l; } });
  store.start(); t.after(() => store.stop());
  const on = () => M.machineOf(list, "byx");
  assert.ok(await until(() => on() && on().status === "connected" && on().chats.length >= 242, 15000), "the Desktop has the Server's chats");
  // the Server's console, as its page reads it: its terminals and its own settings
  const serverSide = async () => {
    const [tl, st] = await Promise.all([s.req("GET", "/api/v2/term"), s.req("GET", "/api/v2/settings")]);
    return consoleChats(tl.json.terminals, st.json.settings.sidebar.archived || []);
  };
  return { s, store, list: () => list, on, serverSide };
}

/** Both sidebars drawn (ui/sidebar.js): the Server's Web console with its own chats, and Byx Desktop with that Server linked. Rows as [terminal, title, word or time]. */
async function drawBoth(serverTermsNow, archived, machines) {
  const restore = dom.install(), bits = browserBits();
  try {
    const [{ createSidebar }, D, M] = await Promise.all([lib("ui/sidebar.js"), lib("lib/termData.js"), lib("lib/machines.js")]);
    const base = { route: { dest: "sessions", id: "" }, projects: [], servers: [], earlierChats: [], account: "me", gate: { features: [] }, mux: null, termMax: 0, conn: "open" };
    const srv = { ...base, sessions: D.termRows(serverTermsNow), sidebar: { collapsed: [], order: [], archived }, mode: "server", linked: false, switching: false, machines: [] };
    const desk = { ...base, sessions: M.remoteRows(machines), sidebar: { collapsed: [], order: [], archived: [] }, mode: "desktop", linked: true, switching: true, machines };
    const make = (st) => { const sb = createSidebar({ store: { get: () => st }, nav() {}, newChat() {}, refreshLists() {}, setLayout() {}, createProject() {} }); sb.draw(st); return sb; };
    const a = make(srv), b = make(desk);
    const rowsOf = (sb, sel) => sb.el.querySelector(".sb-block--recent").querySelectorAll(".srow").filter(sel).map((r) => [termOf(decodeURIComponent(r.getAttribute("href").replace("#/sessions/", ""))), r.querySelector(".srow-t").textContent, (r.querySelector(".srow-m") || { textContent: "" }).textContent]);
    const firstA = rowsOf(a, () => true), firstB = rowsOf(b, (r) => r.getAttribute("href").includes("byx~"));
    const countB = b.el.querySelector('.sb-mgroup--chats[data-machine="byx"] .sb-mgroup-n').textContent, countA = a.el.querySelector(".sb-sec--recent").textContent;
    const moreA = a.el.querySelector(".sb-block--recent .sb-more"), moreB = b.el.querySelectorAll(".sb-mgroup-more").find((x) => new RegExp("on " + NAME_RE + "$").test(x.getAttribute("aria-label")));
    const moreText = [moreA && moreA.textContent, moreB && moreB.textContent];
    if (moreA) moreA.dispatchEvent(dom.makeEvent("click")); if (moreB) moreB.dispatchEvent(dom.makeEvent("click"));
    return { firstA, firstB, allA: rowsOf(a, () => true), allB: rowsOf(b, (r) => r.getAttribute("href").includes("byx~")), countA, countB, moreText };
  } finally { bits.restore(); restore(); }
}

test("against the real Server: the Desktop's group lists what the Server's console lists, in its order, drawn the same; archive, restore, a new chat and Stop there show within seconds", { timeout: 120000 }, async (t) => {
  const { s, list, on, serverSide } = await linkedServer(t);
  const same = async () => { const [want, got] = [await serverSide(), await desktopGroup(list())]; return JSON.stringify(view(got.all)) === JSON.stringify(view(want.all)) ? { want, got } : null; };
  const first = await until(same, 8000);
  assert.ok(first, "the same chats in the same order: " + JSON.stringify([view((await serverSide()).all).slice(0, 4), view((await desktopGroup(list())).all).slice(0, 4)]));
  assert.equal(first.got.all.length, 242 - 52, "every chat but the 52 archived (none runs after the restart)");
  assert.equal(first.got.all[0].name, "Old chat 205", "newest activity first");
  assert.ok(first.got.all.some((s) => s.name === "Current 242"), "past the first 200");
  assert.deepEqual(on().archived.slice(0, 2), ["t:t233", "t:t237"], "the Server's Archived list, terminal chats only");
  assert.ok(!on().archived.includes("p:an-earlier-chat"));

  // drawn: the console's Chats and the Desktop's group, row by row, the count and Show N more
  {
    const terms = (await s.req("GET", "/api/v2/term")).json.terminals;
    const d = await drawBoth(terms, ARCHIVED, list());
    assert.equal(d.firstB.length, 8); assert.deepEqual(d.firstB, d.firstA, "the first 8, the same titles and words");
    assert.deepEqual(d.allB, d.allA, "all of them after Show N more");
    assert.equal(d.countB, "190", "the group's count is the Server's Chats count");
    assert.deepEqual(d.moreText, ["Show 182 more", "Show 182 more"]);
    assert.ok(d.firstB.every((r) => /^(\d+[mhd]|now)$/.test(r[2])), "how long ago, as the Server says it: " + JSON.stringify(d.firstB.map((r) => r[2])));
  }

  // archived on the Server: gone from the group at once; restored: back
  const sock = wsConnect(s.port), heard = []; sock.on("message", (raw) => heard.push(JSON.parse(raw))); await new Promise((ok, no) => { sock.on("open", ok); sock.on("error", no); }); t.after(() => sock.close());
  const setArchived = (archived) => s.req("POST", "/api/v2/settings", J, JSON.stringify({ sidebar: { archived } }));
  const t0 = Date.now();
  assert.equal((await setArchived([...ARCHIVED, "t:t205"])).status, 200);
  assert.ok(await until(async () => !(await desktopGroup(list())).all.some((x) => x.name === "Old chat 205"), 5000), "archived on the Server: out of the group");
  assert.ok(Date.now() - t0 < 5000);
  assert.ok(await until(same, 5000), "still the Server's list");
  const told = heard.find((m) => m.type === "v2_sidebar_archived"); assert.ok(told, "that login's sockets are told"); assert.ok(told.archived.includes("t:t205") && !told.archived.includes("p:an-earlier-chat"), "terminal chats only");
  const nTold = heard.filter((m) => m.type === "v2_sidebar_archived").length;
  assert.equal((await s.req("POST", "/api/v2/settings", J, JSON.stringify({ theme: "dark" }))).status, 200);
  await sleep(300); assert.equal(heard.filter((m) => m.type === "v2_sidebar_archived").length, nTold, "a change that is not the Archived list tells nothing");
  assert.equal((await setArchived(ARCHIVED)).status, 200);
  assert.ok(await until(async () => (await desktopGroup(list())).all[0].name === "Old chat 205", 5000), "restored: back on top");

  // a new chat on the Server: on top of the group; then Stop there: the group says so
  const made = await s.req("POST", "/api/terminals/new", J, JSON.stringify({ project: "app", name: "Fresh one" }));
  assert.equal(made.status, 200, JSON.stringify(made.json)); const id = made.json.terminal.id;
  assert.ok(await until(async () => { const g = await desktopGroup(list()); return g.all[0] && termOf(g.all[0].id) === id; }, 8000), "the new chat heads the group");
  assert.ok(await until(same, 8000), "and the order is still the Server's");
  assert.equal((await s.req("POST", "/api/terminals/kill", J, JSON.stringify({ id }))).status, 200);
  assert.ok(await until(async () => { const r = (await desktopGroup(list())).all.find((x) => termOf(x.id) === id); return r && r.cstatus === "stopped"; }, 8000), "stopped there: stopped here");
  assert.ok(await until(same, 8000), "the same list after the Stop");
});
