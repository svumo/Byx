// Byx Desktop with a Linked Server: Chats and Projects group per machine (ui/sidebarMachineGroups.js), This computer first, then each Linked Server in the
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

test("with a Linked Server: This computer's group comes first and holds exactly this computer's chats, in the old order, with Show N more", async () => {
  const restore = dom.install(), bits = browserBits();
  try {
    const [S, G] = await Promise.all([lib("ui/sidebar.js"), lib("lib/group.js")]);
    const old = make(S, state({ switching: false, machines: [], sessions: LOCALS }));
    const before = body(old, "recent").querySelectorAll(".srow").map(hrefId);
    const sb = make(S, state());
    const groups = byMachine(body(sb, "recent"));
    assert.deepEqual(groups.map((g) => g[0]), ["local", "s1", "s2"], "This computer, then the Servers");
    const mine = groups[0][1].filter((n) => /\bsrow\b/.test(cls(n))).map(hrefId);
    assert.deepEqual(mine, before, "the same rows as the list with no Server linked");
    assert.deepEqual(mine, G.recentChats(LOCALS, 8).shown.map((s) => s.id), "by recent");
    const head = body(sb, "recent").querySelector('.sb-mgroup--local');
    assert.match(head.textContent, /This computer/); assert.equal(head.querySelector(".sb-mgroup-n").textContent, "11");
    assert.equal(head.querySelector(".tag"), null, "no tag while the PC's name is unknown (the name says This computer)");
    assert.equal(head.querySelectorAll("svg").length, 2, "chevron and computer icon");
    const more = groups[0][1].find((n) => /sb-mgroup-more/.test(cls(n))); assert.equal(more.textContent, "Show 3 more"); click(more);
    const all = byMachine(body(sb, "recent"))[0][1].filter((n) => /\bsrow\b/.test(cls(n))).map(hrefId);
    assert.deepEqual(all, G.recentChats(LOCALS, 8).all.map((s) => s.id), "all of them, still in order");
    assert.ok(byMachine(body(sb, "recent"))[1][1].every((n) => !/\bsrow\b/.test(cls(n)) || hrefId(n).startsWith("s1~")), "a Server's group holds its own chats");
    // the PC's name as the tag once Byx Desktop knows it
    const named = make(S, state({ deviceName: "Desk-7" }));
    assert.ok(named.el.querySelector(".sb-mgroup--local .tag").textContent === "Desk-7");
    assert.ok(named.el.querySelector(".sb-mgroup--server .tag").textContent === "Server");
    // a long name: the name and the tag carry their whole text in a title (the CSS ends them in …: test/v2-sidebar-layout-browser.test.js measures it), the count is the section heads' badge
    const long = "a-very-long-server-name-on-the-tailnet", wide = make(S, state({ deviceName: "DESKTOP-WITH-A-VERY-LONG-NAME", machines: [{ ...machine("s1"), name: long }, machine("s2")] }));
    const sh = wide.el.querySelectorAll(".sb-mgroup--server").find((g) => g.dataset.machine === "s1"), lh = wide.el.querySelector(".sb-mgroup--local");
    assert.ok(sh.querySelector(".srv-hid-t").textContent === long && sh.querySelector(".srv-hid-t").getAttribute("title") === long + " · Server");
    assert.ok(lh.querySelector(".tag-l").textContent === "DESKTOP-WITH-A-VERY-LONG-NAME" && /^DESKTOP-WITH-A-VERY-LONG-NAME \(this computer\)/.test(lh.querySelector(".tag").getAttribute("title")));
    for (const g of [sh, lh]) { const kids = g.querySelector(".sb-mgroup-h").childNodes; assert.ok(/\bshc\b/.test(cls(kids[3])) && /sb-mgroup-tag/.test(cls(kids[4])), "name, then the count badge, then the tag slot"); }
    const fallback = make(S, state({ deviceName: "Byx Desktop" })).el.querySelector(".sb-mgroup--local .tag");
    assert.ok(fallback.textContent === "Byx Desktop" && fallback.querySelector(".byx").textContent === "Byx", "a name with Byx in it goes through byxText");
  } finally { bits.restore(); restore(); }
});

test("with a Linked Server: Projects groups per machine (This computer, then the Servers in the Machines order), each machine's projects inside", async () => {
  const restore = dom.install(), bits = browserBits();
  try {
    const S = await lib("ui/sidebar.js");
    const sb = make(S, state({ sidebar: { collapsed: [], order: [], machineOrder: ["s2", "s1"] } }));
    const groups = byMachine(body(sb, "projects"));
    assert.deepEqual(groups.map((g) => g[0]), ["local", "s2", "s1"], "the saved Machines order");
    assert.deepEqual(byMachine(body(sb, "recent")).map((g) => g[0]), ["local", "s2", "s1"], "Chats too");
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

test("machine groups: each fold is kept in this browser (Chats and Projects apart) and comes back after a reload", async () => {
  const restore = dom.install(), bits = browserBits();
  try {
    const S = await lib("ui/sidebar.js");
    const st = state(), sb = make(S, st);
    click(sb.el.querySelector('.sb-mgroup--chats[data-machine="local"] button'));
    assert.deepEqual(JSON.parse(bits.store[S.SERVER_CHATS_CLOSED_KEY]), ["local"]);
    assert.equal(byMachine(body(sb, "recent"))[0][1].length, 0, "folded: no rows");
    click(sb.el.querySelector('.sb-mgroup--projects[data-machine="s2"] button'));
    assert.deepEqual(JSON.parse(bits.store[S.MACHINE_PROJECTS_CLOSED_KEY]), ["s2"]);
    assert.equal(byMachine(body(sb, "projects")).find((g) => g[0] === "s2")[1].length, 0);
    const again = make(S, st);
    assert.equal(again.el.querySelector('.sb-mgroup--chats[data-machine="local"] button').getAttribute("aria-expanded"), "false", "remembered");
    assert.equal(again.el.querySelector('.sb-mgroup--chats[data-machine="s2"] button').getAttribute("aria-expanded"), "true");
    assert.equal(again.el.querySelector('.sb-mgroup--projects[data-machine="local"] button').getAttribute("aria-expanded"), "true", "Projects keeps its own");
    assert.equal(again.el.querySelector('.sb-mgroup--projects[data-machine="s2"] button').getAttribute("aria-expanded"), "false");
    click(again.el.querySelector('.sb-mgroup--chats[data-machine="local"] button'));
    assert.deepEqual(JSON.parse(bits.store[S.SERVER_CHATS_CLOSED_KEY]), [], "opened again");
  } finally { bits.restore(); restore(); }
});

test("one head for every group: Chats and Projects draw it from ui/sidebarMachineGroups.js; app.js passes this computer's name from the shell", () => {
  const src = fs.readFileSync(path.join(ROOT, "web", "src", "ui", "sidebar.js"), "utf8");
  assert.equal((src.match(/machineHead\(/g) || []).length, 2, "both sections use the one head");
  assert.ok(!src.includes("sb-srvchats"), "the old Server-only group is gone");
  const app = fs.readFileSync(path.join(ROOT, "web", "src", "app.js"), "utf8");
  assert.ok(app.includes('typeof r.deviceName === "string"') && app.includes("dn = pcNameOf(r)"));
});

test("oneListChats: mixed This computer and Linked Server rows newest first, the tie by terminal number, the 8 cut-off with more, empty input", async () => {
  const G = await lib("lib/group.js");
  const row = (id, lastAt, loc) => ({ id, lastAt, ...(loc ? { loc: { id: loc } } : {}) });
  const one = G.oneListChats([row("t1", 100), row("t2", 300), row("t3", 200)], [{ id: "s1", all: [row("s1~t1", 250, "s1"), row("s1~t9", 100, "s1")] }, { id: "s2", all: [row("s2~t4", 400, "s2")] }]);
  assert.deepEqual(one.all.map((s) => s.id), ["s2~t4", "t2", "s1~t1", "t3", "s1~t9", "t1"], "newest first, ties (100) by the later terminal number");
  assert.equal(one.more, 0);
  const many = G.oneListChats(Array.from({ length: 6 }, (_, i) => row("t" + i, 1000 - i)), [{ id: "s1", all: Array.from({ length: 5 }, (_, i) => row("s1~t" + i, 500 - i, "s1")) }]);
  assert.equal(many.all.length, 11); assert.equal(many.shown.length, 8); assert.equal(many.more, 3);
  assert.deepEqual(G.oneListChats([], []), { all: [], shown: [], more: 0 });
  assert.deepEqual(G.oneListChats(undefined, undefined), { all: [], shown: [], more: 0 });
});

test("One list: the choice is kept in this browser (default off, \"1\" on, a storage that throws is off)", async () => {
  const restore = dom.install(), bits = browserBits();
  try {
    const T = await import(pathToFileURL(path.join(ROOT, "web", "src", "ui", "sidebarToggles.js")).href);
    assert.equal(T.CHATS_ONE_LIST_KEY, "byx.v2.sidebar.chatsOneList");
    const mk = () => T.createSidebarToggles({ q: () => "", redraw() {} });
    let t = mk(); assert.equal(t.oneList(), false, "default off");
    t.setOneList(true); assert.equal(bits.store[T.CHATS_ONE_LIST_KEY], "1"); assert.equal(mk().oneList(), true, "a new sidebar starts on");
    t.setOneList(false); assert.equal(bits.store[T.CHATS_ONE_LIST_KEY], "0"); assert.equal(mk().oneList(), false);
    const real = globalThis.localStorage; globalThis.localStorage = { getItem() { throw new Error("no"); }, setItem() { throw new Error("no"); } };
    try { t = mk(); assert.equal(t.oneList(), false); t.setOneList(true); assert.equal(t.oneList(), true, "this visit still works"); } finally { globalThis.localStorage = real; }
  } finally { bits.restore(); restore(); }
});

test("with a Linked Server: the One list button turns Chats into one list, newest first across machines, 8 then Show N more, kept after a reload", async () => {
  const restore = dom.install(), bits = browserBits();
  try {
    const [S, G] = await Promise.all([lib("ui/sidebar.js"), lib("lib/group.js")]);
    assert.equal(S.CHATS_ONE_LIST_KEY, "byx.v2.sidebar.chatsOneList", "re-exported next to the other keys");
    const st = state(), sb = make(S, st), rowsOf = () => body(sb, "recent").querySelectorAll(".srow");
    const btn = () => sb.el.querySelector(".sb-block--recent .sb-onelist");
    assert.ok(btn() && btn().textContent === "One list" && btn().getAttribute("aria-pressed") === "false", "in the Chats header, off");
    assert.ok(body(sb, "recent").querySelectorAll(".sb-mgroup").length === 3, "the groups by default");
    click(btn());
    assert.equal(bits.store[S.CHATS_ONE_LIST_KEY], "1");
    assert.equal(btn().getAttribute("aria-pressed"), "true"); assert.ok(/\bon\b/.test(cls(btn())), "lit");
    assert.equal(body(sb, "recent").querySelectorAll(".sb-mgroup").length, 0, "no machine heads");
    const want = G.recentChats([...LOCALS, ...REMOTES], 8);
    assert.deepEqual(rowsOf().map(hrefId), want.shown.map((s) => s.id), "the 8 newest of all machines, newest first");
    assert.ok(rowsOf().some((r) => r.querySelector(".loc")) && rowsOf().some((r) => !r.querySelector(".loc")), "mixed");
    for (const r of rowsOf()) assert.equal(!!r.querySelector(".loc"), hrefId(r).includes("~"), "only a Linked Server's rows carry the tag");
    const more = body(sb, "recent").querySelector(".sb-more");
    assert.equal(more.textContent, "Show " + want.more + " more"); click(more);
    assert.deepEqual(rowsOf().map(hrefId), want.all.map((s) => s.id), "all of them");
    assert.equal(body(sb, "recent").querySelector(".sb-more").textContent, "Show fewer"); click(body(sb, "recent").querySelector(".sb-more"));
    assert.equal(rowsOf().length, 8);
    assert.equal(byMachine(body(sb, "projects")).length, 3, "Projects still groups per machine");
    assert.equal(make(S, st).el.querySelectorAll(".sb-block--recent .sb-mgroup").length, 0, "a new sidebar starts in one list");
    click(btn());
    assert.equal(bits.store[S.CHATS_ONE_LIST_KEY], "0"); assert.equal(body(sb, "recent").querySelectorAll(".sb-mgroup").length, 3, "the groups are back");
  } finally { bits.restore(); restore(); }
});

test("One list: Live only drops the chats that are not live, search hides Chats, no button without a Linked Server", async () => {
  const restore = dom.install(), bits = browserBits();
  try {
    const S = await lib("ui/sidebar.js");
    bits.store[S.CHATS_ONE_LIST_KEY] = "1";
    const dead = (s) => ({ ...s, alive: false });
    const st = state({ sessions: [...LOCALS.slice(0, 2).map(dead), ...LOCALS.slice(2), ...REMOTES.slice(0, 2).map(dead), ...REMOTES.slice(2)] });
    const sb = make(S, st), ids = () => body(sb, "recent").querySelectorAll(".srow").map(hrefId);
    const live = sb.el.querySelector(".sb-live");
    click(live);
    const after = ids(); assert.ok(after.length >= 1);
    for (const id of ["t1", "t2", "s1~t1", "s1~t2"]) assert.ok(!after.includes(id), id + " is not live");
    assert.equal(body(sb, "recent").querySelectorAll(".sb-mgroup").length, 0, "still one list");
    click(sb.el.querySelector(".sb-live"));
    const input = sb.el.querySelector(".sb-search"); input.value = "Here"; input.dispatchEvent(dom.makeEvent("input"));
    assert.equal(sb.el.querySelector(".sb-block--recent .sb-onelist"), null, "Chats is hidden while searching");
    assert.equal(sb.el.querySelectorAll(".sb-block--recent .srow").length, 0);
    for (const st2 of [state({ switching: false, machines: [] }), state({ mode: "server", linked: false, switching: false, machines: [], sessions: LOCALS })]) {
      const plain = make(S, st2);
      assert.equal(plain.el.querySelector(".sb-onelist"), null, "no button");
      assert.equal(body(plain, "recent").querySelectorAll(".srow").length, 8, "the plain list");
    }
  } finally { bits.restore(); restore(); }
});
