// Panel tabs drag out of a split window (owner feedback 2026-11-29): in one chat a details panel tab drags into a pane of its own; in the split view a window's
// panel tab (Context, Browser, Terminals, Files, Process) drags onto any side of any window and opens there as a window of its own (a panel window, lib/mux.js
// panelRef), with the same drop preview as a dragged chat tab. The row's menu has the same move for the keyboard and touch. A chat's hidden tabs never open.
// The pure rules first, then the split view (web/src/ui/mux.js) driven with pointer events in the mini DOM (test/helpers/mini-dom.js).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");

const ROOT = path.join(__dirname, "..");
const lib = (f) => import(pathToFileURL(path.join(ROOT, "web", "src", f)).href);
const rd = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

// two windows: t1 and t2, side by side
async function twoWins() { const M = await lib("lib/mux.js"); return { M, m: M.open(M.emptyMux(), "t2", "t1") }; }

test("panel refs: a terminal chat's panel tab has one, Chat and a Linked Server chat do not; the chat it stands for", async () => {
  const M = await lib("lib/mux.js");
  assert.equal(M.panelRef("t1", "files"), "t1:files");
  assert.equal(M.panelRef("t1", "chat"), "", "Chat is the chat itself");
  assert.equal(M.panelRef("box~t3", "files"), "", "a Linked Server chat shows its Chat tab only");
  assert.equal(M.panelRef("t1", "nope"), "");
  assert.deepEqual(M.panelOf("t1:web"), { id: "t1", tab: "web" }); assert.equal(M.panelOf("t1"), null); assert.equal(M.panelOf("t1:chat"), null);
  assert.equal(M.chatOf("t7:process"), "t7"); assert.equal(M.chatOf("t7"), "t7");
});

test("openPanel on each side: the panel opens as a window of its own beside the target, the source window goes back to Chat", async () => {
  const { M, m: m0 } = await twoWins();
  const m = { ...m0, tabs: { t1: "files" } };
  // t1 and t2 are a row: left and right join that row next to t2, top and bottom stack with t2 in its place
  const want = { l: ["r", ["t1", "t1:files", "t2"]], r: ["r", ["t1", "t2", "t1:files"]], t: ["c", ["t1:files", "t2"]], b: ["c", ["t2", "t1:files"]] };
  for (const [side, [d, order]] of Object.entries(want)) {
    const r = M.openPanel(m, "t1", "files", "t2", side);
    assert.notEqual(r, m, side + ": something happened");
    assert.deepEqual(r.ids, ["t1", "t2", "t1:files"], side + ": a third window"); assert.equal(r.focus, "t1:files", side + ": it takes focus");
    const tree = M.layoutOf(r), node = d === "r" ? tree : tree.k.find((k) => typeof k === "object");
    assert.equal(node.d, d, side + ": beside for left and right, stacked for top and bottom"); assert.deepEqual(node.k, order, side + ": on that side of t2");
    assert.equal(M.tabOf(r, "t1"), "chat", side + ": the window that showed Files shows Chat now"); assert.equal(M.tabOf(r, "t1:files"), "files");
  }
  const own = M.openPanel(m0, "t1", "web", "t1", "r");
  assert.deepEqual(M.leaves(M.layoutOf(own)), ["t1", "t1:web", "t2"], "onto a side of its own window: right beside it");
});

test("openPanel: a tab strip takes it as a tab, an open one moves, four windows make it a tab, hidden tabs and one chat refuse", async () => {
  const { M, m } = await twoWins();
  const strip = M.openPanel(m, "t1", "process", "t2", "");
  assert.deepEqual(M.groupsOf(strip).map((g) => g.chats), [["t1"], ["t2", "t1:process"]], "dropped on t2's tab strip: a tab of t2");
  const open = M.openPanel(M.openPanel(m, "t1", "files", "t2", "r"), "t1", "files", "t1", "l");
  assert.deepEqual(M.leaves(M.layoutOf(open)), ["t1:files", "t1", "t2"], "already open: its window moves (no second one)");
  assert.equal(M.allIds(open).filter((x) => x === "t1:files").length, 1);
  let full = M.open(M.open(m, "t3"), "t4");
  const r = M.openPanel(full, "t1", "files", "t3", "r");
  assert.equal(M.groupsOf(r).length, 4, "four windows: no fifth"); assert.ok(M.groupsOf(r).find((g) => g.chats.includes("t3")).chats.includes("t1:files"), "it joins that window as a tab");
  assert.ok(M.openPanel(m, "t1", "files", "t2", "r", { hidden: ["files"] }) === m, "a tab the chat hides never opens");
  assert.ok(M.openPanel(m, "t1", "chat", "t2", "r") === m, "Chat does not drag out");
  const none = M.emptyMux(); assert.ok(M.openPanel(none, "t1", "files", "t1", "r") === none, "no split: nothing (one chat drags tabs between its panes)");
  assert.ok(M.setTab(strip, "t1:process", "chat") === strip, "a panel window always shows its panel");
});

test("a panel window lives with its chat: closes when the chat goes or hides that tab, keeps the focus, saves and reads back", async () => {
  const { M, m } = await twoWins();
  const r = M.openPanel(M.open(m, "t3"), "t1", "files", "t2", "b");
  assert.deepEqual(M.readMux(M.saveMux(r)), r, "saved and read back the same");
  assert.ok(M.prune(r, ["t1", "t2", "t3"]).mux === r, "its chat is there: it stays");
  assert.ok(!M.allIds(M.prune(r, ["t2", "t3"]).mux).includes("t1:files"), "its chat is gone: so is it");
  assert.ok(!M.allIds(M.prune(r, ["t1", "t2", "t3"], (id) => (id === "t1" ? ["files"] : [])).mux).includes("t1:files"), "the chat hides Files: it closes");
  assert.ok(M.follow(r, "t1") === r, "the route names its chat (t1) while it has focus: the focus stays on the panel window");
  const one = M.close(M.close(r, "t2").mux, "t3");
  assert.equal(M.chatOf(one.last), "t1", "closing down to it: the page shows its chat");
});

// ---- the split view, drawn

function setup(t, prefs = null) {
  const restore = dom.install();
  // the views' own timers (a chat view ticks while it is open) end with the test: on a slow machine one fired after the DOM was gone and failed the file
  const real = { setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval }, timers = [];
  for (const k of ["setTimeout", "setInterval"]) globalThis[k] = (...a) => { const h = real[k](...a); timers.push(h); return h; };
  t.after(() => { Object.assign(globalThis, real); for (const h of timers) clearTimeout(h); });
  const store = {}, prev = { localStorage: globalThis.localStorage, addEventListener: globalThis.addEventListener, removeEventListener: globalThis.removeEventListener, requestAnimationFrame: globalThis.requestAnimationFrame, getComputedStyle: globalThis.getComputedStyle, CSS: globalThis.CSS, window: globalThis.window, matchMedia: globalThis.matchMedia };
  globalThis.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
  globalThis.addEventListener = () => {}; globalThis.removeEventListener = () => {}; globalThis.requestAnimationFrame = () => 0; globalThis.getComputedStyle = () => ({});
  globalThis.CSS = { escape: (s) => s }; globalThis.window = globalThis; globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  const ce = document.createElement.bind(document);
  document.createElement = (n) => { const e = ce(n); if (!e.style.setProperty) e.style.setProperty = (k, v) => { e.style[k] = v; }; if (!e.select) e.select = () => {}; if (!e.blur) e.blur = () => {}; return e; };
  const EP = Object.getPrototypeOf(ce("div"));
  const had = { rc: EP.replaceChildren, si: EP.scrollIntoView, gb: EP.getBoundingClientRect, cl: EP.closest };
  if (!EP.closest) EP.closest = function (sel) { for (let x = this; x && x.nodeType === 1; x = x.parentNode) if (x.matches(sel)) return x; return null; };
  if (!EP.replaceChildren) EP.replaceChildren = function (...n) { while (this.childNodes.length) this.childNodes[0].remove(); this.append(...n); };
  if (!EP.scrollIntoView) EP.scrollIntoView = () => {};
  EP.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100 });      // every box 100 x 100: the pointer's x and y pick the side
  t.after(() => { Object.assign(EP, { replaceChildren: had.rc, scrollIntoView: had.si, getBoundingClientRect: had.gb, closest: had.cl }); for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; } restore(); });
  const st = { route: { dest: "sessions", id: "t1" }, v2terms: [{ id: "t1", status: "idle", title: "Alpha", cwd: "/w/demo-app" }, { id: "t2", status: "idle", title: "Beta", cwd: "/w/notes" }, { id: "t3", status: "idle", title: "Gamma", cwd: "/w/site" }],
    projects: [], machines: [], attach: null, conn: "open", features: [], mode: "server", termStats: null, panelTabs: prefs || { def: [], chats: {} } };
  return st;
}
const pe = (type, init = {}) => dom.makeEvent(type, { pointerId: 1, pointerType: "mouse", button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: 0, clientY: 0, ...init });
const AT = { l: [5, 50], r: [95, 50], t: [50, 5], b: [50, 95] };
function dragTo(src, dst, side, { release = true } = {}) {
  const [x, y] = AT[side];
  src.dispatchEvent(pe("pointerdown", { clientX: 50, clientY: 50 }));
  dst.dispatchEvent(pe("pointermove", { clientX: x, clientY: y }));
  if (release) dst.dispatchEvent(pe("pointerup", { clientX: x, clientY: y }));
}

async function view(t, { prefs = null } = {}) {
  const st = setup(t, prefs);
  const { createMux } = await lib("ui/mux.js"), M = await lib("lib/mux.js"), PT = await lib("lib/panelTabs.js");
  const calls = [];
  let mux = M.open(M.emptyMux(), "t2", "t1");
  const tabPrefs = { get: () => st.panelTabs, set() {}, toggle() {}, reset() {}, openSettings() {} };
  const cb = new Proxy({}, { get: (_, k) => (...a) => { calls.push([k, ...a]); if (k === "onPanel") { const [id, tab, toId, side, before] = a; mux = M.openPanel(mux, id, tab, toId, side, { hidden: PT.hiddenFor(st.panelTabs, id), before }); mx.update(st, mux); }
    if (k === "onTabSplit") { mux = M.splitTabAt(mux, a[0], a[1], a[2]); mx.update(st, mux); } } });
  const mx = createMux({ session: require("./helpers/fake-session.js").fakeSession({ terms: () => st.v2terms || [] }).session, getState: () => st, nav() {}, refreshTerms() {}, openAttach() {}, web: null, cb, tabPrefs });
  document.body.append(mx.el); mx.update(st, mux);
  const win = (id) => mx.el.querySelectorAll(".mwin").find((w) => (w.querySelector(".ctab.on") || { dataset: {} }).dataset.id === id);
  const mtab = (id, label) => win(id).querySelectorAll(".mtab").find((b) => b.textContent === label);
  return { st, M, mx, calls, win, mtab, get mux() { return mux; }, set mux(v) { mux = v; mx.update(st, v); } };
}

test("split view: a panel tab dragged onto each side of another window opens there as its own window, with the drop preview while it moves", async (t) => {
  for (const side of ["l", "r", "t", "b"]) {
    await t.test(side, async (tt) => {
      const v = await view(tt);
      const files = v.mtab("t1", "Files"), target = v.win("t2").querySelector(".mwin-body");
      assert.equal(files.getAttribute("data-dnd"), "mux", "a panel tab is a source of the split view's own drag");
      assert.equal(v.mtab("t1", "Chat").getAttribute("data-dnd"), null, "Chat is not (it is the chat)");
      dragTo(files, target, side, { release: false });
      assert.ok(v.mx.el.classList.contains("mux--drag-panel"), "the split view knows what is moving");
      assert.ok(v.win("t2").classList.contains("mwin--drop-" + side), "that half of the window lights up (the same preview as a chat tab)");
      target.dispatchEvent(pe("pointerup", { clientX: AT[side][0], clientY: AT[side][1] }));
      assert.deepEqual(v.calls.find((c) => c[0] === "onPanel"), ["onPanel", "t1", "files", "t2", side, null]);
      assert.ok(!v.win("t2").classList.contains("mwin--drop-" + side), "the preview goes with the drop");
      const pw = v.win("t1:files");
      assert.ok(pw, "a window of its own"); assert.equal(pw.querySelector(".ctab-t").textContent, "Files \u00b7 Alpha", "its tab names the panel and the chat");
      assert.equal(pw.querySelector(".mwin-tabs").hidden, true, "no panel tab row in a panel window"); assert.equal(pw.querySelector(".mwin-tab").hidden, false, "the panel shows");
      assert.equal(pw.querySelector(".mwin-chat").hidden, true, "no chat view");
      const order = v.M.leaves(v.M.layoutOf(v.mux)), at = order.indexOf("t1:files"), t2 = order.indexOf("t2");
      assert.equal(at === t2 - 1, side === "l" || side === "t", "before t2 for left and top, after it for right and bottom");
    });
  }
});

test("split view: from a panel window, its tab drags on like any chat tab; a split window's own body takes its panel beside it", async (t) => {
  const v = await view(t);
  dragTo(v.mtab("t2", "Files"), v.win("t2").querySelector(".mwin-body"), "r");
  assert.deepEqual(v.calls.find((c) => c[0] === "onPanel").slice(1), ["t2", "files", "t2", "r", null], "onto its own window: beside it");
  const ctab = v.win("t2:files").querySelector(".ctab");
  assert.equal(ctab.getAttribute("data-dnd"), "mux");
  dragTo(ctab, v.win("t1").querySelector(".mwin-body"), "b");
  assert.deepEqual(v.calls.find((c) => c[0] === "onTabSplit").slice(1), ["t2:files", "t1", "b"], "the panel window's tab moves the window (the chat tab rules)");
  const node = v.M.layoutOf(v.mux).k.find((k) => typeof k === "object");
  assert.deepEqual(node, { d: "c", k: ["t1", "t2:files"], s: [1, 1] }, "now under t1");
});

test("split view: a hidden tab has no drag and no window; hiding the tab of an open panel window closes it", async (t) => {
  const v = await view(t, { prefs: { def: [], chats: { t1: ["files"] } } });
  assert.equal(v.mtab("t1", "Files"), undefined, "Files is hidden in t1: nothing to drag");
  assert.ok(v.mtab("t2", "Files"), "t2 still shows it");
  const before = v.mux; v.calls.length = 0;
  v.mx.update(v.st, v.M.openPanel(v.mux, "t1", "files", "t2", "r", { hidden: ["files"] }));
  assert.ok(v.M.openPanel(before, "t1", "files", "t2", "r", { hidden: ["files"] }) === before, "refused");
  v.mux = v.M.openPanel(v.mux, "t2", "files", "t1", "l");
  assert.ok(v.win("t2:files"));
  v.st.panelTabs = { def: [], chats: { t1: ["files"], t2: ["files"] } };
  v.mux = v.M.prune(v.mux, ["t1", "t2", "t3"], (id) => v.st.panelTabs.chats[id] || []).mux;
  assert.equal(v.win("t2:files"), undefined, "its window closed");
});

test("keyboard and touch: the tab row's menu has \"Move this tab to\" with a window on each side, for the tab that shows or the one pressed", async (t) => {
  const v = await view(t);
  v.mux = v.M.setTab(v.mux, "t1", "terminals");
  v.win("t1").querySelector(".mwin-tmore").click();
  const m = document.body.querySelector(".menu");
  assert.ok(m, "the ⋯ button opens the row's menu");
  const titles = m.querySelectorAll(".menu-title").map((x) => x.textContent);
  assert.ok(titles.includes("Show in this chat") && titles.includes("Move this tab to"), titles.join(" | "));
  const rows = m.querySelectorAll('[role="menuitem"]').map((b) => b.querySelector(".menu-l").textContent);
  for (const s of ["A window on the left", "A window on the right", "A window above", "A window below"]) assert.ok(rows.includes(s), s);
  m.querySelectorAll('[role="menuitem"]').find((b) => b.querySelector(".menu-l").textContent === "A window below").click();
  assert.deepEqual(v.calls.find((c) => c[0] === "onPanel").slice(1), ["t1", "terminals", "t1", "b", null]);
  assert.ok(v.win("t1:terminals"), "the same window a drag below makes");
  // a right click on another tab moves that one
  const ctx = dom.makeEvent("contextmenu", { clientX: 10, clientY: 10 }); v.mtab("t2", "Overview").dispatchEvent(ctx);
  const m2 = document.body.querySelector(".menu");
  m2.querySelectorAll('[role="menuitem"]').find((b) => b.querySelector(".menu-l").textContent === "A window on the left").click();
  assert.deepEqual(v.calls.filter((c) => c[0] === "onPanel").pop().slice(1), ["t2", "context", "t2", "l", null], "the tab right clicked, not the one showing");
  // Chat showing: the menu has no move rows (Chat is the chat)
  v.win("t2").querySelector(".mwin-tmore").click();
  assert.ok(!document.body.querySelector(".menu").querySelectorAll(".menu-title").some((x) => x.textContent === "Move this tab to"));
});

test("one code path: the details panel and the split window share the menu rows and the drag helper; app.js wires the drop to openPanel with the hidden tabs", async () => {
  const panel = rd("web/src/ui/panel.js"), mux = rd("web/src/ui/mux.js"), app = rd("web/src/app.js");
  assert.match(panel, /moveItems\(SLOTS/); assert.match(mux, /moveItems\(tab && tab !== "chat" \? moveRows\(w, tab\)/);
  assert.match(mux, /dragSource\(b, pdrag\(\(\) => \(\{ kind: "panel", id: panelRef\(id, t\)/, "the split view's own pointer drag (lib/pointerDrag.js)");
  // the drop (lib/splitNav.js cb.onPanel): openPanel with the chat's hidden tabs, then the route goes to the chat of the window that opened
  const { M, m } = await twoWins(), N = await lib("lib/splitNav.js"), S = await lib("lib/showing.js");
  assert.match(app, /createSplitNav\(\{[^\n]*hidden: \(id\) => hiddenFor\(store\.get\(\)\.panelTabs, id\) \}\)/);
  let cur = { mux: m, route: { dest: "sessions", id: "t2" } }; const loc = { hash: "" };
  const nav = N.createSplitNav({ state: { get: () => cur, set: (p) => { cur = { ...cur, ...p }; } }, storage: { getItem: () => null, setItem() {} }, location: loc, hidden: (id) => (id === "t1" ? ["web"] : []) });
  nav.cb.onPanel("t1", "web", "t2", "r"); assert.equal(cur.mux, m, "a hidden tab never opens");
  nav.cb.onPanel("t1", "files", "t2", "r", null); assert.ok(M.allIds(cur.mux).includes("t1:files")); assert.equal(loc.hash, "#/sessions/t1", "a panel window routes to its chat"); assert.equal(N.hashOf("t1:files"), "#/sessions/t1");
  const st = { route: cur.route, mux: cur.mux, v2terms: [{ id: "t1" }, { id: "t2" }], termsLoaded: true, panelTabs: { def: [], chats: { t1: ["files"] } } };
  assert.deepEqual(M.allIds(S.whatShows(st, { prevRouteId: "t1" }).mux), ["t1", "t2"], "a panel window of a tab just hidden closes");
  assert.doesNotMatch(mux.match(/SIDE_LABEL = \{[^}]*\}/)[0], /\bByx\b/);
});
