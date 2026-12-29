// R6 (spec 6.1, concept #new / #phone / #states): the redesigned sidebar and app shell. The pure rules (lib/group.js, lib/sidebarPrefs.js, lib/layout.js) and the
// sidebar itself built in the mini DOM (test/helpers/mini-dom.js): section order and fold, the cut-offs (8 recent, 3 per project), status words, the Link card rule,
// Machines per mode, no private destination without the capability (test/helpers/private-gate.js), Ctrl/⌘K and Esc in the search box, the drawer wiring.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const gate = require("./helpers/private-gate.js");

const ROOT = path.join(__dirname, "..");
const lib = (f) => import(pathToFileURL(path.join(ROOT, "web", "src", f)).href);
const rd = (f) => fs.readFileSync(path.join(ROOT, f), "utf8").replace(/\r\n/g, "\n");   // a Windows checkout has CRLF

// What the sidebar needs from a browser beyond the mini DOM: storage, window listeners, computed style and animation frames.
function browserBits(saved = {}) {
  const store = { ...saved }, listeners = {};
  const prev = { localStorage: globalThis.localStorage, addEventListener: globalThis.addEventListener, getComputedStyle: globalThis.getComputedStyle, requestAnimationFrame: globalThis.requestAnimationFrame };
  globalThis.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
  globalThis.addEventListener = (t, f) => { (listeners[t] = listeners[t] || []).push(f); };
  globalThis.getComputedStyle = () => ({ paddingTop: "0" });
  globalThis.requestAnimationFrame = () => 0;
  if (globalThis.document && !globalThis.document.__styleProp) {      // the mini DOM's style is a plain object: give it setProperty (a running chat's dot sets --pc)
    const doc = globalThis.document, ce = doc.createElement.bind(doc);
    doc.createElement = (t) => { const e = ce(t); if (!e.style.setProperty) e.style.setProperty = (k, v) => { e.style[k] = v; }; if (!e.select) e.select = () => {}; if (!e.blur) e.blur = () => {}; return e; };
    doc.__styleProp = true;
  }
  return { store, listeners, restore() { for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; } } };
}

const NOW = Date.now(), MIN = 60000;
const chat = (i, o = {}) => ({ id: "t" + i, name: "Chat " + i, cwd: "/w/demo-app", alive: true, cstatus: "idle", lastAt: NOW - i * MIN, started: NOW - i * MIN, ...o });
const baseState = (o = {}) => ({ route: { dest: "sessions", id: "" }, sessions: [], projects: [{ name: "demo-app", path: "/w/demo-app" }, { name: "notes", path: "/w/notes" }], servers: [], earlierChats: [],
  sidebar: { collapsed: [], order: [] }, account: "alice", mode: "server", linked: false, gate: { features: [], mode: "server" }, mux: null, termMax: 0, conn: "open", ...o });

/** Build the sidebar on a state; returns its element, the state holder and the helpers. */
async function build(st, saved) {
  const bits = browserBits(saved);
  const { createSidebar } = await lib("ui/sidebar.js");
  let cur = st;
  const layoutCalls = [];
  const sb = createSidebar({ store: { get: () => cur }, nav() {}, newChat: st.newChat || (() => {}), refreshLists() {}, setLayout: (p) => { layoutCalls.push(p); cur = { ...cur, sidebar: { ...cur.sidebar, ...p } }; sb.draw(cur); }, createProject() {}, extraNav: st.extraNav || [] });
  sb.draw(cur);
  return { sb, el: sb.el, bits, layoutCalls, set(next) { cur = next; sb.draw(cur); } };
}
const titles = (el) => el.querySelectorAll(".sec-title").map((n) => n.textContent);
const rowsIn = (el, block) => el.querySelectorAll(".sb-block--" + block + " .srow");
const click = (n) => n.dispatchEvent(dom.makeEvent("click"));

test("section order: the chat list, Spaces, Projects, Earlier chats, Archived (Machines moved to Fleet; its id stays for saved orders); a saved order from before Chats gets it above Projects", async () => {
  const L = await lib("lib/layout.js");
  assert.deepEqual(L.SECTIONS, ["servers", "recent", "spaces", "projects", "earlier", "archive"]);
  assert.deepEqual(L.sectionOrder(["servers", "projects", "earlier", "archive"]), L.SECTIONS);
  const settings = require("../v2/settings");
  assert.equal(settings.validate({ sidebar: { sectionOrder: L.SECTIONS } }).ok, true, "the server accepts the new id");
  const restore = dom.install();
  const r = await build(baseState({ sessions: [chat(1), chat(2, { cstatus: "stopped", alive: false, lastAt: NOW - 30 * 86400000 })], earlierChats: [{ id: "e1", name: "Old plan", at: NOW - 40 * 86400000, cwd: "/w/notes" }] }));
  try {
    assert.deepEqual(titles(r.el), ["Spaces", "Projects", "Earlier chats", "Archived"], "the chat list on top has no head of its own (the redesign)");
    assert.equal(r.el.querySelector(".sb-sec").getAttribute("class"), "sb-sec sb-sec--recent sb-sec--bare", "its place comes first, empty and hidden");
    const heads = r.el.querySelectorAll(".sb-sec").filter((x) => !x.classList.contains("sb-sec--bare"));
    assert.ok(heads.every((h) => h.querySelector(".sec-toggle")), "every head's label is the fold button");
    assert.doesNotMatch(r.el.querySelector(".sb-sec--recent").textContent, /by recent/, "no by recent note: the list says it");
    assert.match(r.el.querySelector(".sb-sec--earlier").textContent, /read only/);
  } finally { r.bits.restore(); restore(); }
});

test("fold: each section folds from its head (aria-expanded, a count bubble), the choice is kept per section, Earlier chats and Archived start folded", async () => {
  const P = await lib("lib/sidebarPrefs.js");
  assert.deepEqual([...P.readFolds(null)].sort(), ["archive", "earlier"]);
  assert.deepEqual([...P.readFolds('["servers","projects","nope"]')].sort(), ["archive", "earlier", "projects", "servers"], "the older list of folded ids still reads");
  assert.ok(!P.readFolds(null, "1").has("earlier"), "the old Earlier chats flag still opens it");
  const round = P.readFolds(P.saveFolds(new Set(["recent"])));
  assert.deepEqual([...round].sort(), ["recent"], "a kept choice wins over the default, also for Earlier chats and Archived");
  // The chat list (the redesign): no Chats head of its own; its groups (Running, Needs you, Recent) fold from their heads, kept in this browser.
  const restore = dom.install();
  const r = await build(baseState({ sessions: [chat(1), chat(2), chat(3)] }));
  try {
    assert.equal(r.el.querySelector(".sb-sec--recent .sec-toggle"), null, "no Chats head over the groups");
    const t = r.el.querySelector(".sb-ghead--recent");
    assert.equal(t.getAttribute("aria-expanded"), "true"); assert.equal(rowsIn(r.el, "recent").length, 3);
    click(t);
    const t2 = r.el.querySelector(".sb-ghead--recent");
    assert.equal(t2.getAttribute("aria-expanded"), "false"); assert.equal(rowsIn(r.el, "recent").length, 0, "folded: the rows go");
    assert.equal(t2.querySelector(".sb-ghead-n").textContent, "3", "folded: the count stays on the head");
    assert.deepEqual(JSON.parse(r.bits.store["byx.v2.sidebar.chatGroupsClosed"]), ["recent"], "kept in this browser");
    const saved = { ...r.bits.store };
    r.bits.restore();
    const again = await build(baseState({ sessions: [chat(1), chat(2), chat(3)] }), saved);
    assert.equal(again.el.querySelector(".sb-ghead--recent").getAttribute("aria-expanded"), "false", "a new page keeps it folded");
    again.bits.restore();
  } finally { restore(); }
});

test("Projects' count bubble counts every project listed, not only those with chats (a fresh install showed 0 next to its projects)", async () => {
  const restore = dom.install();
  const r = await build(baseState({ sessions: [] }));
  try {
    click(r.el.querySelector(".sb-sec--projects .sec-toggle"));
    assert.equal(r.el.querySelector(".sb-sec--projects .shc").textContent, "2", "no chats yet: both projects counted");
    r.set(baseState({ sessions: [chat(1)], sidebar: { collapsed: [], order: [] } }));
    assert.equal(r.el.querySelector(".sb-sec--projects .shc").textContent, "2", "one with a chat, one without: still 2");
  } finally { r.bits.restore(); restore(); }
});

test("cut-offs: Chats shows the 8 newest with \"Show N more\", each project its first 3 with \"N more\" (the chat on screen and one that needs you never hide)", async () => {
  const G = await lib("lib/group.js");
  assert.equal(G.RECENT_MAX, 8); assert.equal(G.PROJECT_MAX, 3);
  const list = Array.from({ length: 11 }, (_, i) => chat(i + 1));
  const rc = G.recentChats([...list].reverse());
  assert.deepEqual(rc.shown.map((s) => s.id), list.slice(0, 8).map((s) => s.id), "newest first"); assert.equal(rc.more, 3);
  assert.deepEqual(G.projectCut(list).shown.map((s) => s.id), ["t1", "t2", "t3"]); assert.equal(G.projectCut(list).hidden, 8);
  const kept = G.projectCut(list.map((s) => (s.id === "t9" ? { ...s, cstatus: "needs_you" } : s)), { openIds: ["t7"] });
  assert.deepEqual(kept.shown.map((s) => s.id), ["t1", "t2", "t3", "t7", "t9"]); assert.equal(kept.hidden, 6);
  const restore = dom.install();
  const r = await build(baseState({ sessions: list }));
  try {
    assert.equal(rowsIn(r.el, "recent").length, 8);
    const more = r.el.querySelector(".sb-block--recent .sb-more");
    assert.equal(more.textContent, "Show 3 more");
    click(more); assert.equal(rowsIn(r.el, "recent").length, 11, "Show N more shows them all");
    assert.equal(rowsIn(r.el, "projects").length, 3);
    const pm = r.el.querySelector(".sb-block--projects .sb-fold");
    assert.ok(rowsIn(r.el, "projects").concat([pm]).every((x) => x.parentNode.classList.contains("sb-tree")), "the chats and the N more line hang from the project by tree lines");
    assert.equal(pm.textContent, "8 more"); assert.equal(pm.getAttribute("aria-expanded"), "false");
    assert.equal(r.el.querySelector(".sb-block--recent .srow .srow-sub").textContent, "demo-app \u00b7 Idle", "a chat list row's second line: its project and status");
  } finally { r.bits.restore(); restore(); }
});

test("status words: running (green), needs you (amber), ready (blue), else the time", async () => {
  const G = await lib("lib/group.js");
  assert.deepEqual(G.statusWord("running"), { word: "running", cls: "run" });
  assert.deepEqual(G.statusWord("needs"), { word: "needs you", cls: "needs" });
  assert.deepEqual(G.statusWord("ready"), { word: "ready", cls: "ready" });
  assert.equal(G.statusWord("idle"), null); assert.equal(G.statusWord("stopped"), null);
  const restore = dom.install();
  const r = await build(baseState({ sessions: [chat(1, { cstatus: "running", running: true }), chat(2, { cstatus: "needs_you" }), chat(3)] }));
  try {
    // The chat list's rows (the redesign) say the status on their second line, after the project; the time always shows on the right. Projects' rows keep the words.
    const metas = rowsIn(r.el, "recent").map((row) => [row.querySelector(".srow-t").textContent, row.querySelector(".srow-sub").textContent, row.querySelector(".srow-sub").getAttribute("class")]);
    assert.deepEqual(metas[0], ["Chat 1", "demo-app \u00b7 Running", "srow-sub run"]);
    assert.deepEqual(metas[1], ["Chat 2", "demo-app \u00b7 Needs you", "srow-sub needs"]);
    assert.deepEqual(metas[2], ["Chat 3", "demo-app \u00b7 Idle", "srow-sub"]);
    assert.ok(rowsIn(r.el, "recent").every((row) => /\d/.test(row.querySelector(".srow-m").textContent)), "the time on every row");
    const pm = rowsIn(r.el, "projects").map((row) => row.querySelector(".srow-m").textContent);
    assert.deepEqual(pm.slice(0, 2), ["running", "needs you"], "Projects' rows keep the status words");
    const css = rd("web/src/sidebar.css");
    assert.match(css, /\.srow-m\.run \{ color: var\(--live\); \}/); assert.match(css, /\.srow-m\.needs \{ color: var\(--warn\); font-weight: 600; \}/); assert.match(css, /\.srow-m\.ready \{ color: var\(--info\); \}/);
  } finally { r.bits.restore(); restore(); }
});

test("the Link your Server card: Byx Desktop only, only while no Server is linked, and gone for good once dismissed", async () => {
  const P = await lib("lib/sidebarPrefs.js");
  assert.equal(P.showLinkCard({ mode: "desktop", linked: false, dismissed: false }), true);
  assert.equal(P.showLinkCard({ mode: "desktop", linked: true, dismissed: false }), false);
  assert.equal(P.showLinkCard({ mode: "desktop", linked: false, dismissed: true }), false);
  assert.equal(P.showLinkCard({ mode: "server", linked: false, dismissed: false }), false);
  const restore = dom.install();
  try {
    const web = await build(baseState()); assert.equal(web.el.querySelector(".sb-link"), null, "never on the Web console"); web.bits.restore();
    const r = await build(baseState({ mode: "desktop" }));
    const card = r.el.querySelector(".sb-link");
    assert.ok(card, "Desktop, not linked: shown");
    assert.deepEqual(card.querySelectorAll("button").map((b) => b.getAttribute("aria-label") || b.textContent), ["Dismiss", "Link a Server", "I don't have one"]);
    assert.match(card.textContent, /Settings \u203a Connections \u203a Servers/, "says where to find it once hidden");
    assert.ok(card.querySelector(".sb-link-acts"), "the two buttons sit in their own block, apart from the words");
    r.set(baseState({ mode: "desktop", linked: true })); assert.equal(r.el.querySelector(".sb-link"), null, "linked: gone");
    r.set(baseState({ mode: "desktop" })); assert.ok(r.el.querySelector(".sb-link"));
    click(r.el.querySelector(".sb-link-x"));
    assert.equal(r.el.querySelector(".sb-link"), null, "dismissed"); assert.equal(r.bits.store["byx.v2.sidebar.linkHidden"], "1", "and remembered");
    r.bits.restore();
    const again = await build(baseState({ mode: "desktop" }), { "byx.v2.sidebar.linkHidden": "1" });
    assert.equal(again.el.querySelector(".sb-link"), null, "still dismissed on the next start"); again.bits.restore();
  } finally { restore(); }
});

test("machines leave the sidebar (Fleet's tree has them); This computer on Byx Desktop, This machine on the Web console; the Server tag only on Desktop", async () => {
  const P = await lib("lib/sidebarPrefs.js");
  assert.equal(P.homeLabel("desktop"), "This computer"); assert.equal(P.homeLabel("server"), "This machine");
  const restore = dom.install();
  try {
    const remote = chat(5, { id: "srv~t5", loc: { name: "studio", reach: true } });
    const web = await build(baseState({ sessions: [chat(1), remote], servers: [{ alias: "build-box" }] }));
    assert.equal(web.el.querySelector(".srv--home"), null, "no Machines section in the sidebar"); assert.equal(web.el.querySelectorAll(".srv-t").length, 0);
    assert.equal(web.el.querySelector(".ph .tag"), null, "no Server tag on the Web console");
    web.bits.restore();
    const desk = await build(baseState({ mode: "desktop", linked: true, sessions: [chat(1), remote] }));
    assert.equal(desk.el.querySelector(".ph .tag").textContent, "Server", "a project with a Linked Server's chats is tagged");
    desk.bits.restore();
  } finally { restore(); }
});

test("private gate: no Tasks, Workflows, Automated or Security entry without the capability; a private destination shows only where featureOn allows it", async () => {
  const extra = [{ dest: "tasks", label: "Tasks", icon: "chat", gate: "tasks", before: "fleet" }];
  const results = await gate.matrix(async (ctx) => {
    const bits = browserBits();
    try {
      const { createSidebar } = await lib("ui/sidebar.js");
      const st = baseState({ mode: ctx.mode, linked: ctx.linked, gate: ctx, sessions: [chat(1)] });
      const sb = createSidebar({ store: { get: () => st }, nav() {}, newChat() {}, refreshLists() {}, setLayout() {}, createProject() {}, extraNav: extra });
      sb.draw(st); return sb.el;
    } finally { bits.restore(); }
  });
  for (const r of results) {
    await gate.assertNoTrace(r, "sidebar, " + r.name, r.ctx);
    assert.ok(!r.nav.includes("Security"), r.name + ": Security left the nav (it is in Settings)");
    assert.ok(!r.nav.some((n) => /workflow|automated/i.test(n)), r.name + ": no Workflows or Automated");
    assert.equal(r.nav.includes("Tasks"), r.allowed.includes("tasks"), r.name + ": Tasks only through featureOn");
  }
  assert.ok(results.find((r) => r.name === "publicServer").nav.some((n) => /^Fleet\b/.test(n)), "Fleet's tile (its label may carry its count: \"Fleet: 1 live\")");
  const src = rd("web/src/ui/sidebarNav.js") + rd("web/src/ui/sidebar.js");
  assert.ok(!/"(Tasks|Automated)"/.test(src), "public code names no private destination");
  assert.equal((src.match(/"Workflows"/g) || []).length, 1, "the one Workflows entry is this computer's own (FLOWS_NAV)");
});

test("Ctrl/⌘K focuses the search from anywhere (the kbd says which), Esc clears it", async () => {
  const P = await lib("lib/sidebarPrefs.js");
  assert.equal(P.searchKeyLabel("MacIntel"), "\u2318K"); assert.equal(P.searchKeyLabel("macOS"), "\u2318K"); assert.equal(P.searchKeyLabel("Win32"), "Ctrl K"); assert.equal(P.searchKeyLabel(""), "Ctrl K");
  assert.equal(P.isSearchKey({ ctrlKey: true, key: "k" }), true); assert.equal(P.isSearchKey({ metaKey: true, key: "K" }), true);
  assert.equal(P.isSearchKey({ ctrlKey: true, shiftKey: true, key: "k" }), false); assert.equal(P.isSearchKey({ key: "k" }), false); assert.equal(P.isSearchKey({ ctrlKey: true, key: "j" }), false);
  const restore = dom.install();
  const r = await build(baseState({ sessions: [chat(1), chat(2)] }));
  try {
    const search = r.el.querySelector(".sb-search");
    let asked = 0; document.addEventListener("byx:search-focus", () => { asked++; });
    let prevented = false;
    for (const f of r.bits.listeners.keydown || []) f({ ctrlKey: true, key: "k", preventDefault() { prevented = true; } });
    assert.equal(document.activeElement, search, "focused"); assert.ok(prevented, "the browser's own Ctrl+K is held back"); assert.equal(asked, 1, "app.js is asked to open the drawer or a folded sidebar");
    assert.match(r.el.querySelector(".sb-searchwrap kbd").textContent, /^(Ctrl K|\u2318K)$/);
    search.value = "Chat 1"; search.dispatchEvent(dom.makeEvent("input"));
    assert.deepEqual(rowsIn(r.el, "recent").map((n) => n.querySelector(".srow-t").textContent), ["Chat 1"], "searching filters the chat list");
    dom.key(search, "Escape");
    assert.equal(search.value, ""); assert.equal(rowsIn(r.el, "recent").length, 2, "Esc cleared the search");
  } finally { r.bits.restore(); restore(); }
});

test("the sidebar Search is not prose: no spellcheck, autocomplete, autocapitalize or autocorrect", async () => {
  const restore = dom.install();
  const r = await build(baseState({ sessions: [chat(1)] }));
  try {
    const search = r.el.querySelector(".sb-search");
    assert.deepEqual(["spellcheck", "autocomplete", "autocapitalize", "autocorrect"].map((a) => search.getAttribute(a)), ["false", "off", "off", "off"]);
  } finally { r.bits.restore(); restore(); }
});

test("shell: 248 px default sidebar, + New chat, the lockup starts a fresh chat, the drawer closes on Esc, navigation and the scrim, and Tab skips it while closed", async () => {
  const L = await lib("lib/layout.js");
  assert.equal(L.LIMITS.sidebar.def, 248);
  const app = rd("web/src/app.js"), sb = rd("web/src/ui/sidebar.js");
  assert.ok(sb.includes('"New chat")') && !sb.includes('"New session")'), "the button says New chat");
  assert.match(sb, /class: "sb-brand", href: "#\/new"[^\n]*onClick: freshNew \}, mark\(26/, "the lockup (mark + name) starts a fresh New chat");
  assert.ok(app.includes('if (e.key === "Escape" && app.classList.contains("app--drawer") && !e.defaultPrevented) setDrawer(false);'), "Esc closes the drawer");
  assert.ok(app.includes('class: "sb-scrim", onClick: () => setDrawer(false)'), "the scrim closes it");
  assert.match(app, /addEventListener\("hashchange", \(\) => \{ if \(app\.classList\.contains\("app--drawer"\)\) \{ app\.classList\.remove\("app--drawer"\)/, "navigation closes it");
  assert.ok(app.includes("sidebar.el.inert = !!phone.matches && !app.classList.contains(\"app--drawer\")"), "a closed drawer is inert");
  const css = rd("web/src/sidebar.css");
  assert.match(css, /@media \(max-width: 899px\) \{\n  \.sb-brand \{ min-height: 44px;[^}]*\}\n[^\n]*\n  \.srow, \.srv, \.ph-name, \.sb-more, \.nav-item, \.sb-new, \.sb-searchwrap, \.sec-toggle \{ min-height: 44px; \}/, "44 px rows in the drawer");
  assert.match(rd("web/src/shell.css"), /\.tb-brand \{[^}]*font: 700 13px\/1 var\(--brand\)/, "the title bar's lockup at 13 px");
});


test("a chat that needs you draws the amber \"needs you\" in its row, whether it runs here or on a connected Linked Server (and a Server that is not connected shows no such word)", async () => {
  const G = await lib("lib/group.js"), M = await lib("lib/machines.js");
  const rows = M.remoteRows(M.normalizeMachines([
    { id: "studio", name: "Studio", status: "connected", chats: [{ id: "t1", name: "Remote ask", status: "needs_you", lastAt: NOW }] },
    { id: "attic", name: "Attic", status: "offline", chats: [{ id: "t2", name: "Remote old", status: "needs_you", lastAt: NOW - MIN }] }]));
  const restore = dom.install();
  const r = await build(baseState({ sessions: [chat(1, { cstatus: "needs_you" }), ...rows] }));
  try {
    assert.equal(G.statusOf(rows[0]), "needs"); assert.deepEqual(G.statusWord(G.statusOf(rows[0])), { word: "needs you", cls: "needs" });
    assert.equal(G.statusOf(rows[1]), "stopped", "a Server that is not connected reads as stopped");
    const by = {};
    for (const row of r.el.querySelectorAll(".srow")) { const m = row.querySelector(".srow-m"); by[row.querySelector(".srow-t").textContent] = m ? [m.textContent, m.getAttribute("class")] : null; }
    assert.deepEqual(by["Chat 1"], ["needs you", "srow-m needs"]);
    assert.deepEqual(by["Remote ask"], ["needs you", "srow-m needs"]);
    assert.equal(by["Remote old"], null, "offline: dimmed, no status word");
  } finally { r.bits.restore(); restore(); }
});

// ---- Spaces (lib/spaces.js): the switcher by the Chats head, and "Move to space" in a chat's menu ----
const menuItem = (label) => document.body.querySelectorAll(".menu button").find((b) => b.querySelector(".menu-l").textContent === label);
const pickFrom = (anchor, label) => { click(anchor); click(menuItem(label)); };
const rowNames = (el, block) => rowsIn(el, block).map((row) => row.querySelector(".srow-t").textContent).sort();
const rowNamed = (el, name) => rowsIn(el, "recent").find((row) => row.querySelector(".srow-t").textContent === name);
const moveTo = (el, name, label) => { rowNamed(el, name).dispatchEvent(dom.makeEvent("contextmenu")); click(menuItem("Move to space")); click(menuItem(label)); };

const spaceRows = (el) => el.querySelectorAll(".sb-block--spaces .ph--space");
const spaceRow = (el, name) => spaceRows(el).find((x) => x.querySelector(".ph-t").textContent === name);
const openSpace = (el, name) => click(spaceRow(el, name).querySelector(".ph-name"));
const counts = (el) => spaceRows(el).map((x) => x.querySelector(".ph-t").textContent + " " + x.querySelector(".pc").textContent);

test("spaces: a section of their own under Chats; a row folds open to its chats, from any folder or none, and nothing else in the sidebar hides", async () => {
  const restore = dom.install();
  const sessions = [chat(1), chat(2, { cwd: "/w/notes" }), chat(3, { cwd: "" }), chat(4), chat(5)];
  const sidebar = { collapsed: [], order: [], spaces: ["s\ta\tClient", "s\tb\tEmpty", "c\tt1\ta", "c\tt2\ta", "c\tt3\ta", "c\tt4\ta"] };
  const r = await build(baseState({ sessions, sidebar }));
  try {
    assert.deepEqual(titles(r.el).slice(0, 2), ["Spaces", "Projects"], "the chat list on top has no head of its own (the redesign), Spaces right under it");
    assert.equal(r.el.querySelector(".sb-space"), null, "no switcher by the Chats heading");
    assert.deepEqual(counts(r.el), ["Client 4", "Empty 0"]);
    assert.equal(spaceRow(r.el, "Client").querySelector(".dot--sq"), null, "not a project: no colour square");
    assert.equal(rowsIn(r.el, "spaces").length, 0, "folded until clicked");
    openSpace(r.el, "Client");
    assert.deepEqual(rowNames(r.el, "spaces"), ["Chat 1", "Chat 2", "Chat 3"], "the first three, as a project");
    assert.ok(rowsIn(r.el, "spaces").every((x) => x.querySelector(".psq")), "each chat keeps its project's square");
    const more = r.el.querySelector(".sb-block--spaces .sb-fold");
    assert.ok(rowsIn(r.el, "spaces").concat([more]).every((x) => x.parentNode.classList.contains("sb-tree--space")), "the chats and the N more line hang from the space by tree lines");
    assert.equal(more.textContent, "1 more"); click(more); assert.equal(rowsIn(r.el, "spaces").length, 4);
    assert.equal(rowsIn(r.el, "recent").length, 5, "a chat in a space still shows in Chats");
    openSpace(r.el, "Empty");
    assert.match(r.el.querySelector(".sb-block--spaces").textContent, /No chats yet/);
    const saved = { ...r.bits.store };
    r.bits.restore();
    const again = await build(baseState({ sessions, sidebar }), saved);
    assert.equal(spaceRow(again.el, "Client").querySelector(".ph-name").getAttribute("aria-expanded"), "true", "a new page keeps it open");
    click(again.el.querySelector(".sb-sec--spaces .sec-toggle"));
    assert.equal(spaceRows(again.el).length, 0);
    assert.equal(again.el.querySelector(".sb-sec--spaces .shc").textContent, "2", "folded: the number of spaces");
    again.bits.restore();
  } finally { restore(); }
});

test("spaces: an order saved before Spaces existed gets it just under Chats, and Reorder moves it", async () => {
  const L = await lib("lib/layout.js");
  assert.deepEqual(L.sectionOrder(["projects", "recent", "earlier", "servers", "archive"]), ["projects", "recent", "spaces", "earlier", "servers", "archive"]);
  assert.deepEqual(L.sectionOrder(["spaces", "recent", "projects"]).slice(0, 3), ["spaces", "recent", "projects"], "a saved place is kept");
  const restore = dom.install();
  const r = await build(baseState({ sessions: [chat(1)] }));
  try {
    click(r.el.querySelector(".sb-reorder"));
    click(r.el.querySelector(".sb-sec--spaces .sec-dn"));
    assert.deepEqual(r.layoutCalls.at(-1).sectionOrder, ["servers", "recent", "projects", "spaces", "earlier", "archive"]);
    assert.deepEqual(titles(r.el), ["Chats", "Projects", "Spaces"]);
  } finally { r.bits.restore(); restore(); }
});

test("spaces: + names a new one in place, Esc cancels, and the hint shows from the first + until a chat is in a space", async () => {
  const restore = dom.install();
  const r = await build(baseState({ sessions: [chat(1), chat(2)], sidebar: { collapsed: [], order: [], spaces: [] } }));
  const HINT = /Right-click a chat \u203a Move to space\./;
  try {
    const block = () => r.el.querySelector(".sb-block--spaces");
    const plus = () => r.el.querySelector(".sb-sec--spaces .sb-plus");
    const input = () => r.el.querySelector(".sb-newspace-in");
    assert.equal(block().textContent, "Spaces", "empty: only the head");
    click(plus());
    assert.equal(input().getAttribute("placeholder"), "New space name"); assert.equal(document.activeElement, input()); assert.match(block().textContent, HINT);
    input().value = "Dropped"; dom.key(input(), "Escape");
    assert.equal(input(), null); assert.equal(block().textContent, "Spaces"); assert.equal(r.layoutCalls.length, 0);
    click(plus()); assert.equal(input().value, "");
    input().value = "Client"; dom.key(input(), "Enter");
    assert.equal(input(), null); assert.deepEqual(counts(r.el), ["Client 0"]);
    moveTo(r.el, "Chat 1", "Client");
    assert.deepEqual(counts(r.el), ["Client 1"]); assert.doesNotMatch(block().textContent, HINT);
    const saved = { ...r.bits.store };
    r.bits.restore();
    const again = await build(baseState({ sessions: [chat(1)] }), saved);
    click(again.el.querySelector(".sb-sec--spaces .sb-plus"));
    assert.doesNotMatch(again.el.querySelector(".sb-block--spaces").textContent, HINT, "only the first time");
    again.bits.restore();
  } finally { restore(); }
});

test("spaces: a row's menu renames and, after a second press, deletes; the chats stay", async () => {
  const restore = dom.install();
  const r = await build(baseState({ sessions: [chat(1), chat(2)], sidebar: { collapsed: [], order: [], spaces: ["s\ta\tClient", "c\tt1\ta"] } }));
  try {
    const rightClick = (name) => spaceRow(r.el, name).dispatchEvent(dom.makeEvent("contextmenu"));
    rightClick("Client"); click(menuItem("Rename"));
    const name = document.body.querySelector(".ft-in"); name.value = "Customer"; dom.key(name, "Enter");
    assert.deepEqual(counts(r.el), ["Customer 1"]);
    click(spaceRow(r.el, "Customer").querySelector(".pl"));
    const del = menuItem("Delete"), calls = r.layoutCalls.length;
    click(del);
    assert.equal(r.layoutCalls.length, calls, "the first press only arms it");
    assert.equal(del.querySelector(".menu-l").textContent, "Click again to delete");
    click(del);
    assert.deepEqual(r.layoutCalls.at(-1), { spaces: [] });
    assert.equal(spaceRows(r.el).length, 0); assert.equal(rowsIn(r.el, "recent").length, 2);
  } finally { r.bits.restore(); restore(); }
});

test("spaces: a row's menu has Colour (New chat, Colour, Rename, Delete); the folder icon takes it and Default brings back the theme's", async () => {
  const restore = dom.install();
  const r = await build(baseState({ sessions: [chat(1)], sidebar: { collapsed: [], order: [], spaces: ["s\ta\tClient", "k\ta\t#ef5b5b", "s\tb\tPlain", "c\tt1\ta"] } }));
  try {
    // the colour is the row's --sp (sidebar.css draws the icon from it, darker in the light theme); the real browser test is test/v2-space-colours-browser.test.js
    const spOf = (name) => { const s = spaceRow(r.el, name).style; return s.getPropertyValue ? s.getPropertyValue("--sp") : s["--sp"]; };
    const RED = "#ef5b5b";
    assert.equal(spOf("Client"), RED);
    assert.equal(spaceRow(r.el, "Client").dataset.colour, "#ef5b5b");
    assert.ok(!spOf("Plain"), "no colour variable: the theme's");
    assert.ok(!spaceRow(r.el, "Plain").querySelector(".ph-name svg").style.color, "and never an inline icon colour");
    assert.equal(spaceRow(r.el, "Plain").dataset.colour, undefined);
    click(spaceRow(r.el, "Plain").querySelector(".pl"));
    assert.deepEqual(document.body.querySelectorAll(".menu button").map((b) => b.querySelector(".menu-l").textContent), ["New chat", "Colour", "Rename", "Delete"]);
    click(menuItem("Colour"));
    assert.equal(document.body.querySelector(".menu-title").textContent, "Plain: colour");
    const labels = document.body.querySelectorAll(".menu button").map((b) => b.querySelector(".menu-l").textContent);
    assert.deepEqual(labels, ["Teal", "Green", "Blue", "Violet", "Pink", "Red", "Orange", "Yellow", "Slate", "Custom colour…", "Default"]);
    click(menuItem("Red"));
    assert.deepEqual(r.layoutCalls.at(-1), { spaces: ["s\ta\tClient", "s\tb\tPlain", "k\ta\t#ef5b5b", "k\tb\t#ef5b5b", "c\tt1\ta"] });
    assert.equal(spOf("Plain"), RED);
    spaceRow(r.el, "Client").dispatchEvent(dom.makeEvent("contextmenu")); click(menuItem("Colour"));
    assert.equal(document.body.querySelectorAll(".menu button").find((b) => b.querySelector(".menu-l").textContent === "Red").getAttribute("aria-selected"), "true", "the current colour is selected");
    click(menuItem("Default"));
    assert.deepEqual(r.layoutCalls.at(-1).spaces, ["s\ta\tClient", "s\tb\tPlain", "k\tb\t#ef5b5b", "c\tt1\ta"]);
    assert.ok(!spOf("Client"));
    openSpace(r.el, "Client");
    assert.ok(rowsIn(r.el, "spaces").every((x) => x.querySelector(".psq")), "chats in a space keep their project's square");
  } finally { r.bits.restore(); restore(); }
});

test("colours: a project head's menu and a space's offer the same colours, each other's custom ones too, and Custom colour… saves what the picker returns", async () => {
  const restore = dom.install();
  const r = await build(baseState({ sessions: [chat(1)], sidebar: { collapsed: [], order: [], spaces: ["s\ta\tClient", "k\ta\t#123abc", "s\tb\tPlain"], projectColors: ["/w/notes=#654321"] } }));
  try {
    const NAMES = ["Teal", "Green", "Blue", "Violet", "Pink", "Red", "Orange", "Yellow", "Slate"];
    const items = () => document.body.querySelectorAll(".menu button"), text = (b, s) => (b.querySelector(s) || { textContent: "" }).textContent;
    const labels = () => items().map((b) => text(b, ".menu-l")), customs = () => items().filter((b) => text(b, ".menu-l") === "Custom").map((b) => text(b, "small"));
    const tick = () => new Promise((res) => setTimeout(res, 0));
    const openProject = async () => { r.el.querySelectorAll(".sb-block--projects .ph").find((x) => /demo-app/.test(x.textContent)).dispatchEvent(dom.makeEvent("contextmenu")); click(menuItem("Colour")); await tick(); };
    const openSpaceColour = (name) => { click(spaceRow(r.el, name).querySelector(".pl")); click(menuItem("Colour")); };
    const picker = () => document.body.querySelector(".pc-pick");
    const choose = (hex) => { const inp = picker(); inp.value = hex; inp.dispatchEvent(dom.makeEvent("change")); };
    // a project head: the same list as a space, saved in projectColors only
    await openProject();
    assert.equal(document.body.querySelector(".menu-title").textContent, "demo-app: colour");
    assert.deepEqual(labels(), [...NAMES, "Custom", "Custom", "Custom colour…", "Default"]);
    assert.deepEqual(customs(), ["#654321", "#123abc"], "the projects' custom colours, then the spaces'");
    click(menuItem("Red"));
    assert.deepEqual(r.layoutCalls.at(-1), { projectColors: ["/w/notes=#654321", "/w/demo-app=#ef5b5b"] });
    await openProject(); click(menuItem("Default"));
    assert.deepEqual(r.layoutCalls.at(-1), { projectColors: ["/w/notes=#654321"] });
    // a space: the project's custom colour is offered, and the picker starts from the colour now (or the accent) and is gone after the choice
    openSpaceColour("Plain"); assert.deepEqual(customs(), ["#654321", "#123abc"]);
    click(menuItem("Custom colour…")); assert.equal(picker().getAttribute("value"), "#46d6c8"); choose("#ABCDEF");
    assert.deepEqual(r.layoutCalls.at(-1), { spaces: ["s\ta\tClient", "s\tb\tPlain", "k\ta\t#123abc", "k\tb\t#abcdef"] });
    assert.equal(picker(), null, "the picker's input is removed");
    openSpaceColour("Client"); assert.deepEqual(customs(), ["#654321", "#123abc", "#abcdef"]);
    click(menuItem("Custom colour…")); assert.equal(picker().getAttribute("value"), "#123abc");
  } finally { r.bits.restore(); restore(); }
});

test("spaces: Move to space keeps a chat in one space, a Linked Server's chat saves only through setLayout, and the machine filter is Chats' own, with icons", async () => {
  const restore = dom.install();
  const remote = chat(5, { id: "studio~t5", name: "Far chat", loc: { id: "studio", name: "Studio", reach: true } });
  const machines = [{ id: "studio", name: "Studio", status: "connected", chats: [] }];
  const r = await build(baseState({ mode: "desktop", linked: true, switching: true, machines, sessions: [chat(1), remote], sidebar: { collapsed: [], order: [], spaces: ["s\ta\tClient", "s\tb\tOther"] } }));
  try {
    moveTo(r.el, "Far chat", "Client");
    assert.deepEqual(r.layoutCalls, [{ spaces: ["s\ta\tClient", "s\tb\tOther", "c\tstudio/t5\ta"] }]);
    moveTo(r.el, "Chat 1", "Client"); moveTo(r.el, "Chat 1", "Other");
    assert.deepEqual(r.layoutCalls.at(-1).spaces.filter((l) => l.startsWith("c\t")), ["c\tstudio/t5\ta", "c\tt1\tb"]);
    openSpace(r.el, "Client");
    assert.deepEqual(rowNames(r.el, "spaces"), ["Far chat"]);
    click(r.el.querySelector(".sb-filter"));
    const entries = document.body.querySelectorAll(".menu button");
    assert.deepEqual(entries.map((b) => b.querySelector(".menu-l").textContent), ["All", "This computer", "Studio"], "machines only");
    assert.ok(entries.every((b) => b.querySelectorAll("svg").length >= 1), "each has an icon");
    click(menuItem("This computer"));
    assert.deepEqual(rowNames(r.el, "spaces"), ["Far chat"], "the filter does not narrow a space");
    pickFrom(r.el.querySelector(".sb-filter"), "All");
    moveTo(r.el, "Far chat", "No space");
    assert.deepEqual(r.layoutCalls.at(-1).spaces.filter((l) => l.startsWith("c\t")), ["c\tt1\tb"]);
    assert.ok(r.layoutCalls.every((c) => Object.keys(c).join() === "spaces"), "nothing but this login's spaces is written");
  } finally { r.bits.restore(); restore(); }
});

test("spaces: Fleet's folders never show as spaces, and placing a chat never writes Fleet's tree or its shared copy", async () => {
  const restore = dom.install();
  const fleet = ["f\tf1\t\tLab", "i\tsrv:studio\tf1"];
  const r = await build(baseState({ sessions: [chat(1)], sidebar: { collapsed: [], order: [], machineTree: fleet, fleetTree: fleet, spaces: ["s\ta\tClient"] } }));
  try {
    assert.deepEqual(spaceRows(r.el).map((x) => x.querySelector(".ph-t").textContent), ["Client"]);
    assert.doesNotMatch(r.el.querySelector(".sb-block--spaces").textContent, /Lab/);
    moveTo(r.el, "Chat 1", "Client");
    assert.deepEqual(r.layoutCalls, [{ spaces: ["s\ta\tClient", "c\tt1\ta"] }]);
  } finally { r.bits.restore(); restore(); }
});

// ---- New chat in the right-click menus, and New chat into a Space ----
const menuLabels = () => document.body.querySelectorAll(".menu button").map((b) => b.querySelector(".menu-l").textContent);
const newChatCalls = () => { const calls = []; return { calls, f: (...a) => { calls.push(a); } }; };

test("Section menus: every section head lists its own actions first (Spaces: New space; Projects: New project, Live only, Reorder), then Collapse all, Expand all", async (t) => {
  const restore = dom.install(), nc = newChatCalls();
  const P = Object.getPrototypeOf(document.createElement("div"));
  if (!("closest" in P)) { P.closest = function (sel) { for (let n = this; n && n.nodeType === 1; n = n.parentNode) if (n.matches(sel)) return n; return null; }; t.after(() => { delete P.closest; }); }
  const r = await build(baseState({ sessions: [chat(1)], earlierChats: [{ id: "e1", title: "Old", at: NOW - 9e6, cwd: "/w/demo-app" }], sidebar: { collapsed: [], order: [], spaces: ["s\ta\tClient"], archived: ["t:t9"] }, newChat: nc.f }));
  try {
    const heads = () => r.el.querySelectorAll(".sb-sec").filter((x) => !x.classList.contains("sb-sec--bare"));      // the chat list has no head of its own (the redesign)
    const count = heads().length;
    assert.ok(count >= 3, "several section heads");
    for (let i = 0; i < count; i++) {
      const head = heads()[i];      // the sidebar is drawn again after each pick
      head.dispatchEvent(dom.makeEvent("contextmenu", { bubbles: true }));
      const title = head.querySelector(".sec-title").textContent;
      const own = title === "Spaces" ? ["New space"] : title === "Projects" ? ["New project", "Live only", "Reorder"] : [];
      assert.deepEqual(menuLabels(), [...own, "Collapse all", "Expand all"], title);
      click(menuItem("Expand all"));
    }
    assert.deepEqual(nc.calls, [], "no section menu starts a chat");
  } finally { r.bits.restore(); restore(); }
});

test("New chat menus: a Space's menu (right click and the ... button) starts with New chat that carries the Space", async () => {
  const restore = dom.install(), nc = newChatCalls();
  const r = await build(baseState({ sessions: [chat(1)], sidebar: { collapsed: [], order: [], spaces: ["s\ta\tClient"] }, newChat: nc.f }));
  try {
    spaceRow(r.el, "Client").dispatchEvent(dom.makeEvent("contextmenu"));
    assert.deepEqual(menuLabels(), ["New chat", "Colour", "Rename", "Delete"]);
    click(menuItem("New chat"));
    click(spaceRow(r.el, "Client").querySelector(".pl"));
    assert.deepEqual(menuLabels(), ["New chat", "Colour", "Rename", "Delete"], "the ... button too");
    click(menuItem("New chat"));
    assert.deepEqual(nc.calls, [["", { space: "a" }], ["", { space: "a" }]]);
  } finally { r.bits.restore(); restore(); }
});

test("New chat menus: a project head offers New chat here, then Colour, which opens the colours as their own menu", async () => {
  const restore = dom.install(), nc = newChatCalls();
  const r = await build(baseState({ sessions: [chat(1)], sidebar: { collapsed: [], order: [] }, newChat: nc.f }));
  try {
    const head = r.el.querySelectorAll(".sb-block--projects .ph").find((x) => x.querySelector(".ph-t").textContent === "demo-app");
    head.dispatchEvent(dom.makeEvent("contextmenu"));
    assert.deepEqual(menuLabels(), ["New chat here", "Colour"], "a short menu, not a long list of colours");
    click(menuItem("New chat here"));
    assert.deepEqual(nc.calls, [["/w/demo-app"]]);
  } finally { r.bits.restore(); restore(); }
});

test("New chat menus: a heading Byx has no folder for (a project that is not in the list) offers no New chat", async () => {
  const restore = dom.install(), nc = newChatCalls();
  const { startsHere } = await lib("lib/group.js");
  assert.equal(startsHere({ project: "ghost", path: "" }), false);
  const r = await build(baseState({ sessions: [chat(1), chat(2, { project: "ghost", cwd: "/elsewhere/ghost" })], sidebar: { collapsed: [], order: [] }, newChat: nc.f }));
  try {
    const head = r.el.querySelectorAll(".sb-block--projects .ph").find((x) => x.querySelector(".ph-t").textContent === "ghost");
    assert.ok(head, "the heading shows");
    head.dispatchEvent(dom.makeEvent("contextmenu"));
    assert.equal(menuLabels().includes("New chat here"), false, "no New chat here");
    assert.equal(head.querySelector(".pl"), null, "and no + either");
    assert.deepEqual(nc.calls, []);
  } finally { r.bits.restore(); restore(); }
});

test("New chat menus: a chat's menu starts with New chat in that chat's folder and Space; a Linked Server's chat starts on that Server, in its project there", async () => {
  const restore = dom.install(), nc = newChatCalls();
  const remote = chat(5, { id: "studio~t5", name: "Far chat", loc: { id: "studio", name: "Studio", reach: true } });
  const remoteIn = chat(6, { id: "studio~t6", name: "Far project chat", project: "api", loc: { id: "studio", name: "Studio", reach: true } });
  const machines = [{ id: "studio", name: "Studio", status: "connected", chats: [] }];
  const r = await build(baseState({ mode: "desktop", linked: true, switching: true, machines, sessions: [chat(1), chat(2, { cwd: "/w/notes" }), remote, remoteIn], newChat: nc.f,
    sidebar: { collapsed: [], order: [], spaces: ["s\ta\tClient", "c\tt1\ta", "c\tstudio/t5\ta"] } }));
  try {
    const rightClick = (name) => rowNamed(r.el, name).dispatchEvent(dom.makeEvent("contextmenu"));
    rightClick("Chat 1"); assert.equal(menuLabels()[0], "New chat"); click(menuItem("New chat"));
    rightClick("Chat 2"); click(menuItem("New chat"));
    rightClick("Far chat"); click(menuItem("New chat"));
    rightClick("Far project chat"); click(menuItem("New chat"));
    assert.deepEqual(nc.calls, [["/w/demo-app", { space: "a" }], ["/w/notes", {}], ["", { space: "a", on: "studio" }], ["api", { on: "studio" }]]);
  } finally { r.bits.restore(); restore(); }
});

test("New chat menus: a chat that is in no listed project keeps its own folder when the server would start a chat there, else it starts in the default folder", async () => {
  const restore = dom.install(), nc = newChatCalls();
  const sessions = [chat(1), chat(7, { project: "ghost", cwd: "/w/demo-app/wt" }), chat(8, { cwd: "/elsewhere/x" }), chat(9, { project: "ghost", cwd: "/elsewhere/ghost" })];
  const r = await build(baseState({ sessions, sidebar: { collapsed: [], order: [] }, newChat: nc.f }));
  try {
    const rightClick = (name) => rowNamed(r.el, name).dispatchEvent(dom.makeEvent("contextmenu"));
    rightClick("Chat 7"); click(menuItem("New chat"));
    rightClick("Chat 8"); click(menuItem("New chat"));
    rightClick("Chat 9"); click(menuItem("New chat"));
    assert.deepEqual(nc.calls, [["/w/demo-app/wt", {}], ["", {}], ["", {}]], "a project that is not listed: the folder inside a listed project is kept; a folder outside every project is not");
  } finally { r.bits.restore(); restore(); }
});
