// The multiplexer's rules (web/src/lib/mux.js): which windows are open, how a route change or a drop moves them, the grid.
const test = require("node:test"), assert = require("node:assert/strict"), path = require("path"), { pathToFileURL } = require("url");
const lib = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);

test("readMux: only real terminal ids, no duplicates, at most four, a bad focus falls back", async () => {
  const M = await lib("mux.js");
  assert.deepEqual(M.readMux("not json"), { ids: [], groups: [], focus: "", mode: "auto", tabs: {} });
  const m = M.readMux(JSON.stringify({ ids: ["t1", "t1", "x9", "t2", "t3", "t4", "t5"], focus: "t9", mode: "cols", tabs: { t1: "files", t2: "nope", t7: "web" } }));
  assert.deepEqual(m.ids, ["t1", "t2", "t3", "t4"]); assert.equal(m.focus, "t1"); assert.equal(m.mode, "cols"); assert.deepEqual(m.tabs, { t1: "files" });
  assert.deepEqual(M.readMux(M.saveMux(m)), m, "what is saved reads back the same");
  assert.equal(M.readMux(JSON.stringify({ mode: "weird" })).mode, "auto");
});

test("open: the current chat becomes the first window, an open chat only takes focus, a full view replaces the focused window", async () => {
  const M = await lib("mux.js");
  let m = M.open(M.emptyMux(), "t2", "t1"); assert.deepEqual([m.ids, m.focus], [["t1", "t2"], "t2"]); assert.equal(M.isMulti(m), true);
  assert.deepEqual(M.open(M.emptyMux(), "t1", "t1").ids, [], "opening the chat that is already showing does nothing alone"); assert.equal(M.isMulti(M.emptyMux()), false);
  m = M.open(m, "t3"); m = M.open(m, "t4"); assert.deepEqual(m.ids, ["t1", "t2", "t3", "t4"]);
  assert.deepEqual([M.open(m, "t2").ids, M.open(m, "t2").focus], [["t1", "t2", "t3", "t4"], "t2"]);
  m = M.follow(m, "t3"); const full = M.open(m, "t9"); assert.deepEqual(full.ids, ["t1", "t2", "t9", "t4"], "the focused window (t3) gives way"); assert.equal(full.focus, "t9");
  assert.equal(M.open(m, "junk"), m);
});

test("close: focus moves to a neighbour; two windows become one chat and the split ends", async () => {
  const M = await lib("mux.js");
  let m = M.open(M.open(M.emptyMux(), "t2", "t1"), "t3"); m = { ...m, focus: "t2", tabs: { t2: "files", t3: "web" } };
  const a = M.close(m, "t2"); assert.deepEqual([a.mux.ids, a.mux.focus, a.last], [["t1", "t3"], "t3", "t3"]); assert.deepEqual(a.mux.tabs, { t3: "web" }, "a closed window's tab is forgotten");
  const b = M.close(a.mux, "t3"); assert.deepEqual([b.mux.ids, b.last], [[], "t1"], "one window left: the split is over and that chat is shown");
  assert.equal(M.close(m, "t9").mux, m);
});

test("prune: a window whose terminal is gone closes; the split ends when one is left", async () => {
  const M = await lib("mux.js");
  const m = { ...M.emptyMux(), ids: ["t1", "t2", "t3"], focus: "t2" };
  assert.deepEqual(M.prune(m, ["t1", "t2", "t3"]).mux, m); assert.equal(M.prune(m, ["t1", "t2", "t3"]).mux, m, "nothing gone: the same object");
  const a = M.prune(m, ["t1", "t3"]); assert.deepEqual([a.mux.ids, a.mux.focus], [["t1", "t3"], "t3"]);
  const b = M.prune(m, ["t3"]); assert.deepEqual([b.mux.ids, b.last], [[], "t3"]);
  assert.deepEqual(M.open({ ...M.emptyMux(), ids: ["t7"] }, "t2", "t1").ids, ["t1", "t2"], "a stale single id is not carried into a new split");
});

test("move: a dragged window goes before another or last; dropBefore reads the pointer side", async () => {
  const M = await lib("mux.js");
  const m = { ...M.emptyMux(), ids: ["t1", "t2", "t3"], focus: "t1" };
  assert.deepEqual(M.move(m, "t3", "t1").ids, ["t3", "t1", "t2"]); assert.deepEqual(M.move(m, "t1", null).ids, ["t2", "t3", "t1"]); assert.deepEqual(M.move(m, "t1", "t2"), m, "already there");
  assert.equal(M.move(m, "t2", "t2"), m); assert.equal(M.move(m, "t9", "t1"), m);
  assert.equal(M.dropBefore(m.ids, "t2", false), "t2"); assert.equal(M.dropBefore(m.ids, "t2", true), "t3"); assert.equal(M.dropBefore(m.ids, "t3", true), null); assert.equal(M.dropBefore(m.ids, "zz", true), null);
});

test("follow: picking another chat while split puts it in the focused window; an open chat is just focused; a single chat is untouched", async () => {
  const M = await lib("mux.js");
  const m = { ...M.emptyMux(), ids: ["t1", "t2"], focus: "t1", tabs: { t1: "files" } };
  assert.deepEqual(M.follow(m, "t2").focus, "t2"); assert.equal(M.follow(m, "t1"), m, "no change, same object (no redraw)");
  const f = M.follow(m, "t5"); assert.deepEqual([f.ids, f.focus, f.tabs], [["t5", "t2"], "t5", { t1: "files" }], "t5 is a new tab of the focused window; t1 waits behind it and keeps its panel tab");
  assert.deepEqual(M.groupsOf(f).map((g) => g.chats), [["t1", "t5"], ["t2"]]);
  const one = { ...M.emptyMux(), ids: ["t1"], focus: "t1" }; assert.equal(M.follow(one, "t5"), one); assert.equal(M.follow(m, "#/fleet"), m);
});

test("chat tabs: a window holds several chats; one shows, the others wait behind their tab", async () => {
  const M = await lib("mux.js");
  let m = M.open(M.emptyMux(), "t2", "t1");                                               // two windows
  m = M.addTab(m, "t3", "t1"); assert.deepEqual(M.groupsOf(m).map((g) => g.chats), [["t1", "t3"], ["t2"]]); assert.deepEqual([m.ids, m.focus], [["t3", "t2"], "t3"], "the new tab shows and takes focus");
  assert.deepEqual(M.allIds(m), ["t1", "t3", "t2"]);
  const back = M.activate(m, "t1"); assert.deepEqual([back.ids, back.focus], [["t1", "t2"], "t1"]); assert.equal(M.activate(back, "t1"), back, "already showing: same object"); assert.equal(M.activate(m, "t9"), m);
  assert.deepEqual(M.open(m, "t1").ids, ["t1", "t2"], "opening a chat that waits behind a tab brings it forward, not a second copy");
  assert.deepEqual(M.groupsOf(M.open(m, "t4")).map((g) => g.chats), [["t1", "t3"], ["t2"], ["t4"]], "a new window of its own");
  const one = { ...M.emptyMux(), ids: ["t1"], focus: "t1" }; assert.equal(M.isMulti(one), false); assert.equal(M.addTab(one, "t2"), one, "tabs only exist inside the split view");
  assert.equal(M.isMulti(M.addTab(M.open(M.emptyMux(), "t2", "t1"), "t3", "t1")), true);
  // a full set of windows: a new chat becomes a tab of the focused window
  let full = M.open(M.open(M.open(M.emptyMux(), "t2", "t1"), "t3"), "t4"); assert.equal(full.ids.length, 4); full = M.activate(full, "t3");
  const more = M.open(full, "t9"); assert.deepEqual(M.groupsOf(more).map((g) => g.chats), [["t1"], ["t2"], ["t3", "t9"], ["t4"]]); assert.equal(more.focus, "t9");
  // a window holds at most TAB_MAX chats; a chat past that replaces the showing one
  let big = M.open(M.emptyMux(), "t2", "t1"); for (let i = 3; i <= 12; i++) big = M.addTab(big, "t" + i, "t1");
  assert.equal(M.groupsOf(big)[0].chats.length, M.TAB_MAX); assert.equal(big.ids[0], "t12"); assert.equal(M.allIds(big).includes("t11"), false, "the chat that was showing gave way");
});

test("chat tabs: closing a tab shows its neighbour; the last tab closes the window; one chat left ends the split", async () => {
  const M = await lib("mux.js");
  let m = M.addTab(M.open(M.emptyMux(), "t2", "t1"), "t3", "t1"); m = M.addTab(m, "t4", "t1");        // window 1: t1 t3 t4 (t4 showing), window 2: t2
  m = { ...m, tabs: { t3: "files", t2: "web" } };
  const a = M.closeTab(m, "t4"); assert.deepEqual(M.groupsOf(a.mux)[0].chats, ["t1", "t3"]); assert.equal(a.mux.ids[0], "t3", "the neighbour comes forward"); assert.equal(a.last, "t3");
  const mid = M.closeTab(M.activate(m, "t3"), "t3"); assert.deepEqual(M.groupsOf(mid.mux)[0].chats, ["t1", "t4"]); assert.equal(mid.mux.ids[0], "t4"); assert.equal(mid.mux.tabs.t3, undefined, "a closed tab's panel tab is forgotten");
  const behind = M.closeTab(m, "t1"); assert.equal(behind.mux.ids[0], "t4", "closing a tab that waits does not change what shows"); assert.equal(behind.mux.focus, m.focus);
  const w = M.closeTab(a.mux, "t2"); assert.deepEqual([M.groupsOf(w.mux).length, w.mux.ids], [1, ["t3"]], "closing the last tab of a window closes it; one window with two chats is still a split");
  assert.equal(M.isMulti(w.mux), true);
  const end = M.closeTab(w.mux, "t1"); assert.deepEqual([end.mux.ids, end.last], [[], "t3"], "one chat left anywhere: the split ends and that chat is shown");
  assert.deepEqual([M.closeTab(M.open(M.emptyMux(), "t2", "t1"), "t1").mux.ids, M.closeTab(M.open(M.emptyMux(), "t2", "t1"), "t1").last], [[], "t2"]);
  // close() takes the whole window with its tabs
  const wc = M.close(m, "t4"); assert.deepEqual([wc.mux.ids, wc.last], [[], "t2"], "one window left with one chat: the split ends");
});

test("chat tabs: prune drops a chat behind a tab; follow opens a new chat as a tab; saving keeps the tabs", async () => {
  const M = await lib("mux.js");
  let m = M.addTab(M.open(M.emptyMux(), "t2", "t1"), "t3", "t1");               // window 1: t1 t3 (showing), window 2: t2
  const p = M.prune(m, ["t1", "t2"]); assert.deepEqual(M.groupsOf(p.mux).map((g) => g.chats), [["t1"], ["t2"]]); assert.deepEqual(p.mux.ids, ["t1", "t2"]);
  assert.equal(M.prune(m, ["t1", "t2", "t3"]).mux, m, "nothing gone: the same object");
  const f = M.follow(m, "t7"); assert.deepEqual(M.groupsOf(f).map((g) => g.chats), [["t1", "t3", "t7"], ["t2"]], "a chat picked in the sidebar is a new tab of the focused window"); assert.equal(f.focus, "t7");
  const g = M.follow(f, "t1"); assert.deepEqual([g.ids, g.focus], [["t1", "t2"], "t1"], "a chat behind a tab comes forward"); assert.equal(M.follow(g, "t1"), g);
  const saved = M.readMux(M.saveMux(f)); assert.deepEqual(saved, f);
  assert.deepEqual(M.readMux(JSON.stringify({ ids: ["t1", "t2"], focus: "t2" })).groups.map((x) => x.chats), [["t1"], ["t2"]], "an older save of just ids reads as one chat per window");
  const dup = M.readMux(JSON.stringify({ groups: [{ u: "a", chats: ["t1", "t2", "x9", "t1"], active: "t2" }, { u: "a", chats: ["t2", "t3"], active: "t3" }, { chats: [] }], focus: "t3" }));
  assert.deepEqual(dup.groups.map((x) => [x.chats, x.active]), [[["t1", "t2"], "t2"], [["t3"], "t3"]], "a chat is in one window only; bad ids and empty windows are dropped");
  assert.notEqual(dup.groups[0].u, dup.groups[1].u, "window keys stay unique"); assert.equal(dup.focus, "t3");
  assert.equal(M.move(m, "t3", "t2"), m, "already before it");
  assert.deepEqual(M.move(m, "t1", null).ids, ["t2", "t3"], "dragging by a chat that waits behind a tab moves its whole window");
  assert.deepEqual(M.groupsOf(M.move(m, "t1", null)).map((x) => x.chats), [["t2"], ["t1", "t3"]]);
  assert.deepEqual(M.endSplit(m), { ...m, ids: [], groups: [], focus: "", tabs: {} });
});

test("wiring: the split view's pieces are connected", async () => {
  const fs = require("fs"), rd = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const tv = require("./helpers/web-src").viewSource("termView"), app = rd("web/src/app.js"), mx = rd("web/src/ui/mux.js"), sb = require("./helpers/web-src").viewSource("sidebar"), css = rd("web/src/app.css");
  assert.ok(app.includes('key = "mux"') && app.includes("views.mux.update(st, st.mux)") && app.includes("muxFollow(") && app.includes("muxPrune("));
  assert.ok(app.includes("onSplit: besideMenu") && app.includes("openBeside,") && sb.includes("openBeside(s.id)"), "the sidebar row and the chat header both open a chat beside");
  assert.ok(mx.includes("createTermView(") && mx.includes("createTabContent(") && mx.includes("dropBefore(") && mx.includes('draggable: "true"'), "each window is a chat with its own tabs and can be dragged");
  assert.ok(mx.includes("onTabSelect(") && mx.includes("onTabClose(") && mx.includes("onTabAdd(") && app.includes("muxAddTab(") && app.includes("muxCloseTab(") && app.includes("muxActivate("), "each window has a chat-tab strip wired to the state");
  assert.ok(sb.includes("muxAll(mx)"), "a chat behind a tab counts as open in the split (the sidebar marks it and the fold keeps it)");
  assert.ok(css.includes(".ctab.on") && css.includes(".mwin-ctabs"), "the strip is styled");
  assert.ok(css.includes(".mux--dragging .mwin-body { pointer-events: none; }"), "a picture inside a window cannot swallow the drop");
});

test("gridFor: up to three side by side, four as 2x2, and the two forced modes", async () => {
  const M = await lib("mux.js");
  assert.deepEqual([1, 2, 3, 4].map((n) => M.gridFor(n)), [{ cols: 1, rows: 1 }, { cols: 2, rows: 1 }, { cols: 3, rows: 1 }, { cols: 2, rows: 2 }]);
  assert.deepEqual(M.gridFor(4, "cols"), { cols: 4, rows: 1 }); assert.deepEqual(M.gridFor(3, "rows"), { cols: 1, rows: 3 }); assert.deepEqual(M.gridFor(9), { cols: 2, rows: 2 });
  assert.deepEqual(M.setTab({ ...M.emptyMux(), ids: ["t1"], focus: "t1" }, "t1", "web").tabs, { t1: "web" }); assert.equal(M.tabOf(M.emptyMux(), "t1"), "chat");
});
