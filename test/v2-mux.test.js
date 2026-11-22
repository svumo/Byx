// The multiplexer's rules (web/src/lib/mux.js): which windows are open, how a route change or a drop moves them, the grid.
const test = require("node:test"), assert = require("node:assert/strict"), path = require("path"), { pathToFileURL } = require("url");
const lib = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);

test("readMux: only real terminal ids, no duplicates, at most four, a bad focus falls back", async () => {
  const M = await lib("mux.js");
  assert.deepEqual(M.readMux("not json"), { ids: [], focus: "", mode: "auto", tabs: {} });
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
  const f = M.follow(m, "t5"); assert.deepEqual([f.ids, f.focus, f.tabs], [["t5", "t2"], "t5", {}]);
  const one = { ...M.emptyMux(), ids: ["t1"], focus: "t1" }; assert.equal(M.follow(one, "t5"), one); assert.equal(M.follow(m, "#/fleet"), m);
});

test("wiring: the split view's pieces are connected", async () => {
  const fs = require("fs"), rd = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const tv = rd("web/src/ui/termView.js"), app = rd("web/src/app.js"), mx = rd("web/src/ui/mux.js"), sb = rd("web/src/ui/sidebar.js"), css = rd("web/src/app.css");
  assert.ok(app.includes('key = "mux"') && app.includes("views.mux.update(st, st.mux)") && app.includes("muxFollow(") && app.includes("muxPrune("));
  assert.ok(app.includes("onSplit: besideMenu") && app.includes("openBeside,") && sb.includes("openBeside(s.id)"), "the sidebar row and the chat header both open a chat beside");
  assert.ok(mx.includes("createTermView(") && mx.includes("createTabContent(") && mx.includes("dropBefore(") && mx.includes('draggable: "true"'), "each window is a chat with its own tabs and can be dragged");
  assert.ok(css.includes(".mux--dragging .mwin-body { pointer-events: none; }"), "a picture inside a window cannot swallow the drop");
});

test("gridFor: up to three side by side, four as 2x2, and the two forced modes", async () => {
  const M = await lib("mux.js");
  assert.deepEqual([1, 2, 3, 4].map((n) => M.gridFor(n)), [{ cols: 1, rows: 1 }, { cols: 2, rows: 1 }, { cols: 3, rows: 1 }, { cols: 2, rows: 2 }]);
  assert.deepEqual(M.gridFor(4, "cols"), { cols: 4, rows: 1 }); assert.deepEqual(M.gridFor(3, "rows"), { cols: 1, rows: 3 }); assert.deepEqual(M.gridFor(9), { cols: 2, rows: 2 });
  assert.deepEqual(M.setTab({ ...M.emptyMux(), ids: ["t1"], focus: "t1" }, "t1", "web").tabs, { t1: "web" }); assert.equal(M.tabOf(M.emptyMux(), "t1"), "chat");
});
