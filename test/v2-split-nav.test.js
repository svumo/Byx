"use strict";
// Split navigation (web/src/lib/splitNav.js): every step that changes the open chats and the page with them. Driven through its interface with a plain
// app state, storage and location: what is saved, what is put in the app state in one step, and when the shared tabs are told.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const lib = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);

async function rig(mux, { route = "#/sessions/t1", saved = {}, hidden = {}, extra = {} } = {}) {
  const N = await lib("splitNav.js"), M = await lib("mux.js"), G = await lib("group.js");
  const mem = { ...saved }, storage = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); } };
  const location = { hash: route }, sets = [], shared = [];
  let st = { mux: mux || M.emptyMux(), route: G.parseRoute(route), switching: false, v2terms: [], ...extra };
  const nav = N.createSplitNav({ state: { get: () => st, set: (p) => { sets.push(p); st = { ...st, ...p }; } }, storage, location, onShared: () => shared.push(N.MUX_KEY), hidden: (id) => hidden[id] || [] });
  return { N, M, G, nav, mem, location, sets, shared, get st() { return st; }, quiet() { return sets.length === 0 && shared.length === 0 && !(N.MUX_KEY in mem); } };
}
const two = async () => { const M = await lib("mux.js"); return M.open(M.emptyMux(), "t2", "t1"); };      // two windows: t1 and t2, t2 focused

test("the split view as this browser saved it is what the app state starts from; a panel window routes to its chat", async () => {
  const N = await lib("splitNav.js"), M = await lib("mux.js"), m = await two();
  assert.deepEqual(N.savedMux({ getItem: () => M.saveMux(m) }), m);
  assert.deepEqual(N.savedMux({ getItem: () => null }), M.emptyMux()); assert.deepEqual(N.savedMux({ getItem() { throw new Error("blocked"); } }), M.emptyMux());
  assert.equal(N.hashOf("t1"), "#/sessions/t1"); assert.equal(N.hashOf("t1:files"), "#/sessions/t1", "a panel window routes to its chat"); assert.equal(N.hashOf("studio~t1"), "#/sessions/studio~t1");
});

test("setMux: the whole state is kept per browser, sizes too; the shared tabs are told only when the shared part changed", async () => {
  const r = await rig(await two());
  const sized = { d: "r", k: ["t1", "t2"], s: [1.5, 0.5] };
  r.nav.cb.onLayout({ d: "r", k: ["t1", "t2"], s: [1, 1] }); r.shared.length = 0;      // the layout itself (which window is where) is shared
  r.nav.cb.onLayout(sized);
  assert.deepEqual(JSON.parse(r.mem[r.N.MUX_KEY]).tree, sized, "a divider drag is saved in this browser");
  assert.deepEqual(r.st.mux.tree, sized); assert.deepEqual(r.shared, [], "window sizes are not shared, so nothing is sent");
  r.nav.cb.onTab("t1", "files");
  assert.equal(r.M.tabOf(r.st.mux, "t1"), "files"); assert.equal(r.shared.length, 1, "what a window shows is shared");
  const n = r.sets.length;
  r.nav.setMux(r.st.mux);
  assert.equal(r.sets.length, n, "the same state again: nothing is saved or drawn"); assert.equal(r.shared.length, 1);
  r.nav.cb.onTab("t1", "files"); assert.equal(r.sets.length, n, "a tab that already shows: nothing");
});

test("go: the page moves and the windows change in one step, so nothing draws a half-changed state", async () => {
  const r = await rig(await two());
  r.nav.cb.onFocus("t1");
  assert.equal(r.location.hash, "#/sessions/t1");
  assert.equal(r.sets.length, 1, "one change of the app state"); assert.deepEqual(Object.keys(r.sets[0]).sort(), ["mux", "route"]);
  assert.equal(r.sets[0].mux.focus, "t1"); assert.deepEqual(r.sets[0].route, r.G.parseRoute("#/sessions/t1"));
  assert.equal(JSON.parse(r.mem[r.N.MUX_KEY]).focus, "t1", "saved"); assert.equal(r.shared.length, 1);
  r.nav.cb.onFocus("t1"); assert.equal(r.sets.length, 1, "the window that has the focus already: nothing");
  const solo = await rig(null); solo.nav.cb.onFocus("t1"); assert.ok(solo.quiet(), "one chat on screen has no window to focus");
});

test("a refused drop changes nothing: no route, no save, nothing sent", async () => {
  const r = await rig(await two(), { route: "#/sessions/t2" });
  r.nav.cb.onTabMove("t9", "t1", null); r.nav.cb.onMerge("t1", "t1"); r.nav.cb.onWinMove("t1", "t1", "r"); r.nav.cb.onTabSplit("t9", "t1", "r"); r.nav.cb.onChatDrop("t1", "t9", "r"); r.nav.cb.onTabSelect("t9"); r.nav.cb.onPanel("t1", "chat", "t2", "r");
  assert.ok(r.quiet()); assert.equal(r.location.hash, "#/sessions/t2");
});

test("moves: the moved chat takes the focus and the route follows it", async () => {
  const r = await rig(await two(), { route: "#/sessions/t2" });
  r.nav.cb.onMerge("t1", "t2");      // t1's window becomes a tab of t2's
  assert.equal(r.M.groupsOf(r.st.mux).length, 1); assert.equal(r.location.hash, "#/sessions/" + r.st.mux.focus); assert.deepEqual(r.st.route.id, r.st.mux.focus);
  r.nav.cb.onTabSplit("t1", "t2", "r");
  assert.equal(r.M.groupsOf(r.st.mux).length, 2); assert.equal(r.st.mux.focus, "t1"); assert.equal(r.location.hash, "#/sessions/t1");
  r.nav.cb.onChatDrop("t3", "t2", "");      // a chat from the sidebar dropped on a window: another of its tabs
  assert.ok(r.M.allIds(r.st.mux).includes("t3")); assert.equal(r.location.hash, "#/sessions/t3", "the page goes to the dropped chat");
  r.nav.cb.onTabSelect("t2"); assert.equal(r.location.hash, "#/sessions/t2"); assert.equal(r.st.route.id, "t2");
});

test("closing: with one chat left the split ends and the page goes to that chat; with more left only the windows change", async () => {
  const r = await rig(await two(), { route: "#/sessions/t2" });
  r.nav.cb.onChatDrop("t3", "t2", "");
  r.nav.cb.onTabClose("t3");
  assert.deepEqual(r.M.allIds(r.st.mux), ["t1", "t2"]);
  r.location.hash = "#/sessions/t2"; const n = r.sets.length;
  r.nav.cb.onClose("t2");
  assert.equal(r.M.isMulti(r.st.mux), false, "the split ended"); assert.equal(r.location.hash, "#/sessions/t1"); assert.deepEqual(Object.keys(r.sets[n]).sort(), ["mux", "route"]);
  const e = await rig(await two(), { route: "#/sessions/t2" });
  e.nav.cb.onExit();
  assert.equal(e.M.isMulti(e.st.mux), false); assert.equal(e.location.hash, "#/sessions/t2", "Exit split keeps the focused chat on screen");
});

test("a panel tab opens as a window of its own beside the target and the page stays on its chat; a tab the chat hides never opens", async () => {
  const r = await rig(await two(), { route: "#/sessions/t2", hidden: { t1: ["web"] } });
  r.nav.cb.onPanel("t1", "web", "t2", "r");
  assert.ok(r.quiet(), "hidden for that chat: refused");
  r.nav.cb.onPanel("t1", "files", "t2", "r");
  assert.ok(r.M.allIds(r.st.mux).includes("t1:files")); assert.equal(r.st.mux.focus, "t1:files");
  assert.equal(r.location.hash, "#/sessions/t1", "the route names the chat, not the panel window"); assert.equal(r.st.route.id, "t1");
});

test("a panel tab just hidden: a split window that was showing it goes back to Chat; any other window is left alone", async () => {
  const hidden = { t1: [] }, r = await rig(await two(), { hidden });
  r.nav.cb.onTab("t1", "files"); r.nav.cb.onTab("t2", "files");
  hidden.t1 = ["web"]; r.nav.tabHidden("t1", "web");
  assert.equal(r.M.tabOf(r.st.mux, "t1"), "files", "another tab was hidden: the window keeps what it shows");
  hidden.t1 = ["web", "files"]; r.nav.tabHidden("t1", "files");
  assert.equal(r.M.tabOf(r.st.mux, "t1"), "chat"); assert.equal(r.M.tabOf(r.st.mux, "t2"), "files", "the other chat's window is not touched");
  assert.equal(r.M.tabOf(JSON.parse(r.mem[r.N.MUX_KEY]), "t1"), "chat", "saved");
});

test("phone tabs: a tab picks its chat (a chat open only as a panel window too), the X closes the chat with its panel windows", async () => {
  const M = await lib("mux.js"), r = await rig(M.openPanel(await two(), "t1", "files", "t2", "r"), { route: "#/sessions/t2" });
  r.nav.phone.onSelect("t1");
  assert.equal(r.location.hash, "#/sessions/t1"); assert.equal(r.st.mux.focus, "t1"); assert.equal(r.st.route.id, "t1");
  r.nav.phone.onClose("t1");
  assert.deepEqual(r.M.allIds(r.st.mux).filter((id) => r.M.chatOf(id) === "t1"), [], "the chat and its Files window are gone");
  assert.equal(r.location.hash, "#/sessions/t2", "one chat left: the page goes to it"); assert.equal(r.M.isMulti(r.st.mux), false);
});

test("Open and Open beside: from one chat on screen the chat joins it; a toast's Open beside uses the last chat when no chat is on screen", async () => {
  const r = await rig(null, { route: "#/sessions/t1" });
  assert.equal(r.nav.curChat(), "t1");
  r.nav.openBeside("t2");
  assert.equal(r.M.groupsOf(r.st.mux).length, 2, "a window of its own beside the chat on screen"); assert.equal(r.location.hash, "#/sessions/t2"); assert.equal(r.st.route.id, "t2");
  r.nav.openBeside("t3", "t1");
  assert.deepEqual(r.M.groupsOf(r.st.mux).find((g) => g.chats.includes("t1")).chats, ["t1", "t3"], "into: another tab of that window");
  const h = await rig(null, { route: "#/sessions/t1" });
  h.nav.openHere("t2");
  assert.equal(h.M.groupsOf(h.st.mux).length, 1, "Open: one window holding both"); assert.deepEqual(h.M.allIds(h.st.mux), ["t1", "t2"]); assert.equal(h.location.hash, "#/sessions/t2");
  const off = await rig(null, { route: "#/fleet", saved: { "byx.v2.last": "t4" }, extra: { v2terms: [{ id: "t4" }] } });
  assert.equal(off.nav.curChat(), "", "no chat on a page that is not a chat");
  off.nav.besideLast("t5");
  assert.deepEqual(off.M.allIds(off.st.mux), ["t4", "t5"], "beside the last chat that was open"); assert.equal(off.location.hash, "#/sessions/t5");
  const none = await rig(null, { route: "#/fleet", saved: { "byx.v2.last": "t4" } });      // the last chat is gone
  none.nav.besideLast("t5");
  assert.equal(none.location.hash, "#/sessions/t5", "it just opens"); assert.ok(none.quiet());
});

test("the chat the page is on: a chat here, or one on a Linked Server only while Server switching is on", async () => {
  const off = await rig(null, { route: "#/sessions/studio~t1" }); assert.equal(off.nav.curChat(), "");
  const on = await rig(null, { route: "#/sessions/studio~t1", extra: { switching: true } }); assert.equal(on.nav.curChat(), "studio~t1");
  const fresh = await rig(null, { route: "#/new" }); assert.equal(fresh.nav.curChat(), "");
});

test("Keep: the chat in preview is kept (its mark goes), and keeping one that is not in preview changes nothing", async () => {
  const M = await lib("mux.js"), r = await rig(M.soloPreview(M.emptyMux(), "t1", true));
  r.nav.keepChat("t2"); assert.ok(r.quiet(), "another chat: nothing");
  r.nav.keepChat("t1"); assert.equal(r.st.mux.preview, ""); assert.equal(JSON.parse(r.mem[r.N.MUX_KEY]).preview || "", "");
  const n = r.sets.length; r.nav.keepChat("t1"); assert.equal(r.sets.length, n);
});

test("phone tabs: a chat that is open only as a panel window is picked through that window", async () => {
  const M = await lib("mux.js"), m = { ...M.openPanel(await two(), "t3", "files", "t2", "r"), focus: "t1" }, r = await rig(m, { route: "#/sessions/t1" });
  assert.ok(!M.allIds(m).includes("t3"), "t3 has no window of its own");
  r.nav.phone.onSelect("t3");
  assert.equal(r.st.mux.focus, "t3:files", "its Files window comes forward"); assert.equal(r.location.hash, "#/sessions/t3"); assert.equal(r.st.route.id, "t3");
});

test("Open into a named window: the chat becomes a tab of that window, not of the focused one", async () => {
  const r = await rig(await two(), { route: "#/sessions/t2" });      // t2 has the focus
  r.nav.openHere("t3", "t1");
  assert.deepEqual(r.M.groupsOf(r.st.mux).map((g) => g.chats), [["t1", "t3"], ["t2"]]); assert.equal(r.location.hash, "#/sessions/t3");
});

test("a panel window dropped on a tab row lands before the tab it was dropped on", async () => {
  const M = await lib("mux.js"), r = await rig(M.openPanel(await two(), "t1", "files", "t2", "r"), { route: "#/sessions/t1" });
  r.nav.cb.onPanel("t1", "files", "t2", "", "t2");
  assert.deepEqual(r.M.groupsOf(r.st.mux).find((g) => g.chats.includes("t2")).chats, ["t1:files", "t2"], "before t2, not at the end of the row");
});

test("a browser that refuses to store: the windows still change, the page still moves and the shared tabs are still told", async () => {
  const N = await lib("splitNav.js"), M = await lib("mux.js"), G = await lib("group.js");
  let st = { mux: await two(), route: G.parseRoute("#/sessions/t2"), v2terms: [] }, told = 0; const location = { hash: "" };
  const nav = N.createSplitNav({ state: { get: () => st, set: (p) => { st = { ...st, ...p }; } }, storage: { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } }, location, onShared: () => told++ });
  assert.doesNotThrow(() => nav.cb.onFocus("t1"));
  assert.equal(st.mux.focus, "t1"); assert.equal(location.hash, "#/sessions/t1"); assert.equal(told, 1);
  assert.doesNotThrow(() => nav.setMux(M.setTab(st.mux, "t1", "files"))); assert.equal(M.tabOf(st.mux, "t1"), "files");
  assert.doesNotThrow(() => nav.besideLast("t3")); assert.ok(M.allIds(st.mux).includes("t3"), "no last chat can be read: beside the chat on screen");
});

test("a window that showed a sub-agent shows it again when the focus moves to it; the shared layout does not name it", async () => {
  const { agentMemory } = await lib("agents.js"), r = await rig(await two());
  agentMemory.set("t2", "a1");
  try {
    assert.equal(r.N.hashOf("t2"), "#/sessions/t2?agent=a1"); assert.equal(r.N.hashOf("t1"), "#/sessions/t1");
    r.nav.go(r.N.hashOf("t2"), r.st.mux); assert.equal(r.st.route.agent, "a1");
    r.nav.cb.onTab("t1", "files"); assert.ok(!String(r.mem[r.N.MUX_KEY]).includes("a1"));
    // from elsewhere (a toast, Back to chat, Open beside) it is the main chat, where its question is
    assert.equal(r.N.chatHash("t2"), "#/sessions/t2"); r.nav.openBeside("t2"); assert.equal(r.st.route.agent || "", "");
  } finally { agentMemory.set("t2", ""); }
  assert.equal(r.N.hashOf("t2"), "#/sessions/t2");
});
