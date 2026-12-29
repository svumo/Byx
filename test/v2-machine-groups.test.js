// Byx Desktop with a Linked Server: Chats is one list across machines with a machine filter; Projects groups per machine (ui/sidebarMachineGroups.js), This computer first, then each Linked Server in the
// Machines order, each with the same head (fold chevron, computer or server icon, name, count, tag) and its fold kept in this browser. With no Linked Server, and
// on a Server's own Web console, neither section has a group. Neutral names only.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");

const ROOT = path.join(__dirname, "..");
const lib = (f) => import(pathToFileURL(path.join(ROOT, "web", "src", f)).href);
const click = (n) => n.dispatchEvent(dom.makeEvent("click"));

function browserBits() {
  const store = {}, prev = { localStorage: globalThis.localStorage, addEventListener: globalThis.addEventListener, getComputedStyle: globalThis.getComputedStyle, requestAnimationFrame: globalThis.requestAnimationFrame };
  globalThis.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
  globalThis.addEventListener = () => {}; globalThis.getComputedStyle = () => ({ paddingTop: "0" }); globalThis.requestAnimationFrame = () => 0;
  const doc = globalThis.document, ce = doc.createElement.bind(doc);
  doc.createElement = (t) => { const e = ce(t); if (!e.style.setProperty) e.style.setProperty = (k, v) => { e.style[k] = v; }; if (!e.select) e.select = () => {}; if (!e.blur) e.blur = () => {}; return e; };
  return { store, restore() { doc.createElement = ce; for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; } } };
}
const NOW = Date.now(), MIN = 60000;
// this computer's chats: some in demo-app, some in a folder that is no project; out of order on purpose
const local = (i, o = {}) => ({ id: "t" + i, name: "Here " + i, cwd: i % 3 ? "/w/demo-app" : "/w/scratch", alive: true, cstatus: "idle", lastAt: NOW - ((i * 7) % 13) * MIN - i, started: NOW - i * MIN, ...o });
const NAMES = { s1: "Studio", s2: "Build box" };
const remote = (m, i, o = {}) => ({ id: m + "~t" + i, name: NAMES[m] + " chat " + i, cwd: "~remote/w", project: i % 2 ? "site" : "tools", alive: true, cstatus: "idle", lastAt: NOW - i * MIN, started: NOW - i * MIN, loc: { id: m, name: NAMES[m], status: "connected", reach: true }, ...o });
const machine = (id) => ({ id, name: NAMES[id], status: "connected", chats: [], sshHosts: [], projects: [], sync: { on: false, images: true } });
const LOCALS = Array.from({ length: 11 }, (_, i) => local(i + 1));
const REMOTES = [remote("s1", 1), remote("s1", 2), remote("s1", 3), remote("s2", 1)];
const state = (o = {}) => ({ route: { dest: "sessions", id: "" }, sessions: [...LOCALS, ...REMOTES], projects: [{ name: "demo-app", path: "/w/demo-app" }, { name: "empty-one", path: "/w/empty-one" }], servers: [], earlierChats: [],
  sidebar: { collapsed: [], order: [], machineOrder: [] }, account: "me", mode: "desktop", linked: true, switching: true, machines: [machine("s1"), machine("s2")],
  gate: { features: [], mode: "desktop" }, mux: null, termMax: 0, conn: "open", ...o });
const make = (S, st) => { const sb = S.createSidebar({ store: { get: () => st }, nav() {}, newChat() {}, refreshLists() {}, setLayout() {}, createProject() {} }); sb.draw(st); return sb; };
const body = (sb, sec) => { const b = sb.el.querySelector(".sb-block--" + sec); return b ? b.querySelector(".sb-body") || b : null; };
const cls = (n) => (n.getAttribute && n.getAttribute("class")) || "";
const hrefId = (n) => decodeURIComponent(String(n.getAttribute("href")).replace("#/sessions/", ""));
/** The children of a section split by machine head: [[machine id, [children after it]]...] */
function byMachine(box) {
  const out = []; let cur = null;
  for (const n of box.childNodes) { if (/(^| )sb-mgroup( |$)/.test(cls(n))) { cur = [n.dataset.machine, []]; out.push(cur); } else if (cur) cur[1].push(n); }
  for (const g of out) g[1] = g[1].flatMap((n) => (/(^| )sb-tree( |$)/.test(cls(n)) ? [...n.childNodes] : [n]));      // and a project's chats in its tree
  return out;
}

test("no Linked Server: Chats and Projects have no machine group (switching off, switching on with none linked, a Server's Web console)", async () => {
  const restore = dom.install(), bits = browserBits();
  try {
    const S = await lib("ui/sidebar.js");
    for (const st of [state({ switching: false, machines: [] }), state({ machines: [] }), state({ mode: "server", linked: false, switching: false, machines: [], sessions: LOCALS })]) {
      const sb = make(S, st);
      assert.equal(sb.el.querySelectorAll(".sb-mgroup").length, 0, "no group heads");
      const rows = body(sb, "recent").querySelectorAll(".srow").map(hrefId);
      assert.equal(rows.length, 8, "the 8 newest, as before");
      assert.ok(body(sb, "projects").querySelectorAll(".ph").length >= 2, "the projects list as before");
    }
  } finally { bits.restore(); restore(); }
});

test("a Server's Web console draws the same sidebar whatever Byx Desktop's fold memory holds (no group, nothing read from it)", async () => {
  const restore = dom.install(), bits = browserBits();
  try {
    const S = await lib("ui/sidebar.js");
    const st = state({ mode: "server", linked: false, switching: false, machines: [], sessions: LOCALS });
    const shape = (sb) => sb.el.querySelectorAll(".sb-block--recent .srow, .sb-block--projects .ph, .sb-block--projects .srow, .sb-block--projects .sb-more").map((n) => cls(n) + "|" + n.textContent);
    const a = shape(make(S, st));
    bits.store[S.SERVER_CHATS_CLOSED_KEY] = JSON.stringify(["local", "s1"]); bits.store[S.MACHINE_PROJECTS_CLOSED_KEY] = JSON.stringify(["local"]);
    assert.deepEqual(shape(make(S, st)), a, "unchanged");
  } finally { bits.restore(); restore(); }
});

test("with a Linked Server: Chats is one list across machines, newest first, a Server's row tagged; the filter picks All, This computer or one Server and is kept", async () => {
  const restore = dom.install(), bits = browserBits();
  try {
    const [S, G] = await Promise.all([lib("ui/sidebar.js"), lib("lib/group.js")]);
    const sb = make(S, state());
    const box = body(sb, "recent");
    assert.equal(box.querySelectorAll(".sb-mgroup").length, 0, "no machine groups in Chats");
    assert.doesNotMatch(sb.el.querySelector(".sb-block--recent").textContent, /by recent/, "no by recent note");
    const ids = () => body(sb, "recent").querySelectorAll(".srow").map(hrefId);
    assert.deepEqual(ids(), G.recentChats([...LOCALS, ...REMOTES], 8).shown.map((s) => s.id), "every machine's chats in one list, newest first");
    const r = body(sb, "recent").querySelectorAll(".srow").find((n) => hrefId(n).startsWith("s1~"));
    assert.ok(r.querySelector(".loc--icon"), "a Server's row has its machine tag"); assert.match(r.querySelector(".loc--icon").getAttribute("title"), /Studio/);
    assert.ok(body(sb, "recent").querySelectorAll(".srow").filter((n) => /^t\d+$/.test(hrefId(n))).every((n) => !n.querySelector(".loc")), "this computer's rows carry none");
    const more = body(sb, "recent").querySelector(".sb-more"); assert.equal(more.textContent, "Show 7 more");
    const head = (x) => x.el.querySelector(".sb-block--recent .sb-sec"); const btn = head(sb).querySelector(".sb-filter"); assert.equal(btn.textContent, "All");
    // pick This computer, then Studio (the handler is the menu's: drive it through the stored choice and a redraw, as a pick does)
    bits.store[S.CHATS_FILTER_KEY] = "local"; const loc = make(S, state());
    assert.deepEqual(body(loc, "recent").querySelectorAll(".srow").map(hrefId), G.recentChats(LOCALS, 8).shown.map((s) => s.id), "This computer only");
    assert.equal(head(loc).querySelector(".sb-filter").textContent, "This computer");
    bits.store[S.CHATS_FILTER_KEY] = "s1"; const one = make(S, state());
    assert.deepEqual(body(one, "recent").querySelectorAll(".srow").map(hrefId), ["s1~t1", "s1~t2", "s1~t3"], "Studio only");
    bits.store[S.CHATS_FILTER_KEY] = "gone"; const back = make(S, state());
    assert.equal(head(back).querySelector(".sb-filter").textContent, "All", "a Server no longer linked falls back to All");
  } finally { bits.restore(); restore(); }
});

test("with a Linked Server: Projects groups per machine (This computer, then the Servers in the Machines order), each machine's projects inside", async () => {
  const restore = dom.install(), bits = browserBits();
  try {
    const S = await lib("ui/sidebar.js");
    const sb = make(S, state({ sidebar: { collapsed: [], order: [], machineOrder: ["s2", "s1"] } }));
    const groups = byMachine(body(sb, "projects"));
    assert.deepEqual(groups.map((g) => g[0]), ["local", "s2", "s1"], "the saved Machines order");
    const heads = (i) => groups[i][1].filter((n) => cls(n).startsWith("ph")).map((n) => n.querySelector(".ph-t").textContent);
    assert.deepEqual(heads(0), ["demo-app", "empty-one", "scratch"], "this computer's projects as before (its chats-first projects, the empty one, other folders)");
    assert.deepEqual(heads(1), ["site"], "Build box: the projects its chats name");
    assert.deepEqual(heads(2), ["site", "tools"]);
    const rowsIn = (i) => groups[i][1].filter((n) => /\bsrow\b/.test(cls(n))).map(hrefId);
    assert.ok(rowsIn(0).every((id) => /^t\d+$/.test(id)), "only this computer's chats under This computer");
    assert.ok(rowsIn(2).length && rowsIn(2).every((id) => id.startsWith("s1~")), "only Studio's under Studio");
    assert.ok(groups[2][1].filter((n) => cls(n).startsWith("ph")).every((n) => !n.querySelector(".tag")), "no Server tag on a project inside a Server's group");
    const head = body(sb, "projects").querySelector('.sb-mgroup--projects[data-machine="s1"]');
    assert.ok(head.querySelector(".tag").textContent === "Server"); assert.equal(head.querySelector(".sb-mgroup-n").textContent, "2");
  } finally { bits.restore(); restore(); }
});

test("machine groups: each Projects fold is kept in this browser and comes back after a reload", async () => {
  const restore = dom.install(), bits = browserBits();
  try {
    const S = await lib("ui/sidebar.js");
    const st = state(), sb = make(S, st);
    click(sb.el.querySelector('.sb-mgroup--projects[data-machine="s2"] button'));
    assert.deepEqual(JSON.parse(bits.store[S.MACHINE_PROJECTS_CLOSED_KEY]), ["s2"]);
    assert.equal(byMachine(body(sb, "projects")).find((g) => g[0] === "s2")[1].length, 0);
    const again = make(S, st);
    assert.equal(again.el.querySelector('.sb-mgroup--projects[data-machine="local"] button').getAttribute("aria-expanded"), "true");
    assert.equal(again.el.querySelector('.sb-mgroup--projects[data-machine="s2"] button').getAttribute("aria-expanded"), "false", "remembered");
  } finally { bits.restore(); restore(); }
});

test("one head for every machine group: Projects draws it from ui/sidebarMachineGroups.js; app.js passes this computer's name from the shell", () => {
  const src = fs.readFileSync(path.join(ROOT, "web", "src", "ui", "sidebar.js"), "utf8");
  assert.equal((src.match(/machineHead\(/g) || []).length, 1, "Projects uses the one head (Chats is one list)");
  assert.ok(!src.includes("sb-srvchats"), "the old Server-only group is gone");
  const app = fs.readFileSync(path.join(ROOT, "web", "src", "app.js"), "utf8");
  assert.ok(app.includes('typeof r.deviceName === "string"') && app.includes("dn = pcNameOf(r)"));
});
