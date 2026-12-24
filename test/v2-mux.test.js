// The multiplexer's rules (web/src/lib/mux.js): which windows are open, how a route change or a drop moves them, the grid.
const test = require("node:test"), assert = require("node:assert/strict"), path = require("path"), { pathToFileURL } = require("url");
const lib = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);

test("readMux: only real terminal ids, no duplicates, at most four, a bad focus falls back", async () => {
  const M = await lib("mux.js");
  assert.deepEqual(M.readMux("not json"), { ids: [], groups: [], focus: "", tree: null, tabs: {}, preview: "" });
  const m = M.readMux(JSON.stringify({ ids: ["t1", "t1", "x9", "t2", "t3", "t4", "t5"], focus: "t9", tree: { d: "c", k: ["t1", { d: "r", k: ["t2", "t3", "zz"] }, "t4"], s: [1, 2, 1] }, tabs: { t1: "files", t2: "nope", t7: "web" } }));
  assert.deepEqual(m.ids, ["t1", "t2", "t3", "t4"]); assert.equal(m.focus, "t1"); assert.deepEqual(m.tabs, { t1: "files" });
  assert.deepEqual(M.leaves(m.tree), ["t1", "t2", "t3", "t4"], "an unknown window in the saved layout is dropped");
  assert.deepEqual(M.readMux(M.saveMux(m)), m, "what is saved reads back the same");
  assert.equal(M.readMux(JSON.stringify({ ids: ["t1", "t2"], tree: "nonsense" })).tree, null);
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
  const tv = require("./helpers/web-src").viewSource("termView"), app = rd("web/src/app.js"), mx = rd("web/src/ui/mux.js"), sb = require("./helpers/web-src").viewSource("sidebar"), css = rd("web/src/split.css");
  const web = (f) => import(require("url").pathToFileURL(require("path").join(__dirname, "..", "web", "src", f)).href);
  const S = await web("lib/showing.js"), N = await web("lib/splitNav.js"), X = await web("lib/mux.js"), two = X.open(X.emptyMux(), "t2", "t1");
  const st = { route: { dest: "sessions", id: "t2" }, mux: two, v2terms: [{ id: "t1" }, { id: "t2" }, { id: "t3" }], termsLoaded: true, switching: false, machines: [], panelTabs: { def: [], chats: {} } };
  assert.equal(S.whatShows(st, { prevRouteId: "t2" }).key, "mux", "two chats open draw the split view"); assert.ok(app.includes("views.mux.update(st, st.mux)"));
  assert.ok(X.allIds(S.whatShows({ ...st, route: { dest: "sessions", id: "t3" } }, { prevRouteId: "t2" }).mux).includes("t3"), "the windows follow the route");
  assert.deepEqual(X.allIds(S.whatShows({ ...st, v2terms: [{ id: "t1" }] }, { prevRouteId: "t2" }).mux), [], "a chat that is gone closes its window (one left: the split ends)");
  assert.ok(app.includes("if (d.mux) { if (d.to) go(hashOf(d.to), d.mux); else setMux(d.mux); return; }"), "the draw applies the changed windows first");
  assert.ok(app.includes("onSplit: besideMenu") && app.includes("openBeside,") && sb.includes("openBeside(s.id)"), "the sidebar row and the chat header both open a chat beside");
  assert.ok(mx.includes("createTermView(") && mx.includes("createTabContent(") && mx.includes("onWinMove(") && mx.includes("onLayout(") && mx.includes('dropZone(w.el, "mux", w)'), "each window is a chat with its own tabs and can be dragged (lib/pointerDrag.js)");
  assert.ok(mx.includes("onTabSelect(") && mx.includes("onTabClose(") && mx.includes("onTabAdd("), "each window has a chat-tab strip");
  let cur = { ...st }; const loc = { hash: "" }, nav = N.createSplitNav({ state: { get: () => cur, set: (p) => { cur = { ...cur, ...p }; } }, storage: { getItem: () => null, setItem() {} }, location: loc });
  nav.openBeside("t3", "t1"); assert.deepEqual(X.groupsOf(cur.mux)[0].chats, ["t1", "t3"], "a chat added as a tab");
  nav.cb.onTabSelect("t1"); assert.equal(X.groupsOf(cur.mux)[0].active, "t1"); assert.equal(loc.hash, "#/sessions/t1", "a picked tab is the route");
  nav.cb.onTabClose("t3"); assert.deepEqual(X.allIds(cur.mux), ["t1", "t2"], "a closed tab leaves the state");
  assert.ok(app.includes("...split.cb, onTabAdd: (anchor, id) => besideMenu(anchor, id)") && app.includes("cb: muxCb"), "the split view gets those callbacks, and its + is the popover");
  assert.ok(sb.includes("muxAll(mx)"), "a chat behind a tab counts as open in the split (the sidebar marks it and the fold keeps it)");
  assert.ok(css.includes(".ctab.on") && css.includes(".mwin-ctabs"), "the strip is styled");
  assert.ok(css.includes(".mux--dragging .mwin-body { pointer-events: none; }"), "a picture inside a window cannot swallow the drop");
});

test("window bar: the empty space moves the window, tabs are outlined in their project colour, no grip", async () => {
  const fs = require("fs"), rd = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const mx = rd("web/src/ui/mux.js"), css = rd("web/src/split.css");
  assert.ok(!mx.includes("mwin-grip") && !css.includes(".mwin-grip"), "the window grip is gone");
  assert.ok(mx.includes("w.gap") && mx.includes("const fromEmpty = (e) => e.target === w.gap || e.target === w.ctabs;") && mx.includes("dragSource(x, pdrag("), "the empty bar and the empty tab strip start a window move; a press on a tab does not");
  assert.ok(mx.includes('t.style.setProperty("--tc", r.pc)') && rd("web/src/lib/chatRow.js").includes("r.pc = projColor(cp ? cp.key : r.cwd)") && mx.includes("chatRow(st, cid)"), "each tab carries its project colour as --tc");
  assert.match(mx, /const sig = [^\n]*\br\.pc\b/, "the strip signature includes the colour, so a colour change redraws the strip");
  const rule = (sel) => { const m = css.match(new RegExp("^" + sel.replace(/[.]/g, "\\.") + " \\{[^\\n]*", "m")); assert.ok(m, sel + " exists"); return m[0]; };
  assert.ok(!/margin:[^;]*-\d/.test(rule(".mwin-tabs")), ".mwin-tabs has no negative margin, so the divider between windows runs unbroken");
  assert.ok(!rule(".ctab.on").includes("inset"), "the open tab has no inset accent line");
  assert.ok(rule(".ctab").includes("var(--tc"), "a tab's outline is its project colour");
});

test("a Linked Server's tab takes its Server's colour for the project (pc, and the dot's who); with none it keeps the local lookup; the chip in the chat header uses it too", async () => {
  const fs = require("fs"), rd = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const saved = { document: globalThis.document, localStorage: globalThis.localStorage };
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  try {
    const CR = await lib("chatRow.js"), PC = await lib("projColor.js"), MA = await lib("machines.js");
    PC.setProjectColors({ projectColors: ["/srv/app=#123456"] }, [{ name: "app", path: "/srv/app" }]);
    const machines = MA.normalizeMachines([{ id: "a", name: "A", status: "connected", colors: { app: "#EF5B5B" }, chats: [{ id: "t1", project: "app", cwd: "/srv/app" }, { id: "t2", project: "plain", cwd: "/srv/plain" }, { id: "t3" }] }]);
    const row = (t) => CR.chatRow({ machines, v2terms: [] }, "a~" + t);
    assert.equal(row("t1").pc, "#ef5b5b", "the Server's colour, not this computer's #123456 for a project of the same name");
    assert.deepEqual([row("t1").who.pcolor, row("t1").who.project, !!row("t1").who.loc], ["#ef5b5b", "app", true]);
    assert.equal(row("t2").pc, PC.projColor("plain"), "no colour on the Server: today's behaviour"); assert.equal(row("t2").who.pcolor, null);
    assert.equal(row("t3").who.pcolor, null);
  } finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; } }
  assert.ok(rd("web/src/ui/mux.js").includes("chatDot(r.dot, r.who || r.s || r.cwd)") && rd("web/src/ui/phoneTabs.js").includes("chatDot(r.dot, r.who || r.s || r.cwd)"), "the tab dot goes by the Server's row");
  assert.ok(rd("web/src/ui/remoteChat.js").includes("dot: projectColorOn(m, c.project) || projColor(c.cwd)"), "the header chip's dot: the Server's colour, else projColor(c.cwd)");
  // a project head: only a Server's chats under it, that Server's colour; any chat here (a merged head) keeps this computer's colour. The sidebar's chat squares likewise.
  const sg = rd("web/src/ui/sidebarGroups.js");
  assert.ok(sg.includes("g.sessions.every((s) => s.loc)") && sg.includes(': projColor(g.path || g.name)') && sg.includes("background: headColour(g)"), "head colour: the Server's for a Server-only head, this computer's otherwise");
  assert.ok(rd("web/src/ui/sidebar.js").includes('s.loc ? s.pcolor || "var(--proj)" : projColor(g.path || g.name)'), "a Server's chat square: its Server's colour, a local one this computer's");
});

test("layout: up to three side by side and four as 2x2 at first, then shaped by drops on any side, sized by the dividers", async () => {
  const M = await lib("mux.js");
  assert.deepEqual(M.defaultTree(["a"]), "a"); assert.deepEqual(M.defaultTree(["a", "b", "c"]), { d: "r", k: ["a", "b", "c"], s: [1, 1, 1] });
  assert.deepEqual(M.defaultTree(["a", "b", "c", "d"]), { d: "c", k: [{ d: "r", k: ["a", "b"], s: [1, 1] }, { d: "r", k: ["c", "d"], s: [1, 1] }], s: [1, 1] });
  let t = M.defaultTree(["a", "b", "c"]);
  t = M.placeBeside(t, "c", "a", "b"); assert.deepEqual(t, { d: "r", k: [{ d: "c", k: ["a", "c"], s: [1, 1] }, "b"], s: [1, 1] }, "c stacked under a");
  t = M.placeBeside(t, "b", "c", "r"); assert.deepEqual(t, { d: "c", k: ["a", { d: "r", k: ["c", "b"], s: [1, 1] }], s: [1, 1] }, "b beside c: the single-child row folds away");
  assert.deepEqual(M.placeBeside({ d: "r", k: ["a", "b"], s: [1, 1] }, "c", "a", "l"), { d: "r", k: ["c", "a", "b"], s: [0.75, 0.75, 1.5] }, "same direction: it shares the target's space");
  assert.equal(M.placeBeside(t, "a", "a", "l"), t);
  assert.deepEqual(M.resize(t, [1], [3, 1]).k[1].s, [3, 1]);
  const m = { ...M.emptyMux(), ids: ["t1", "t2", "t3"], groups: [{ u: "t1", chats: ["t1"], active: "t1" }, { u: "t2", chats: ["t2", "t4"], active: "t2" }, { u: "t3", chats: ["t3"], active: "t3" }], focus: "t1" };
  let r = M.moveWin(m, "t3", "t1", "t"); assert.deepEqual(r.tree, { d: "r", k: [{ d: "c", k: ["t3", "t1"], s: [1, 1] }, "t2"], s: [1, 1] }); assert.equal(r.focus, "t3");
  r = M.splitTabAt(r, "t4", "t2", "b"); assert.equal(r.groups.length, 4); assert.deepEqual(M.layoutOf(r), { d: "r", k: [{ d: "c", k: ["t3", "t1"], s: [1, 1] }, { d: "c", k: ["t2", "t4"], s: [1, 1] }], s: [1, 1] });
  assert.equal(M.moveWin(m, "t1", "t1", "l"), m);
  assert.deepEqual(M.leaves(M.layoutOf({ ...r, tree: "t1" })).sort(), ["t1", "t2", "t3", "t4"], "a window the saved layout lacks is added");
  // a chat dragged in from the sidebar
  let o = M.openAt(m, "t9", "t1", "b"); assert.equal(o.focus, "t9"); assert.ok(JSON.stringify(M.layoutOf(o)).includes('{"d":"c","k":["t1","t9"]'), "t9 stacked under t1");
  o = M.openAt(m, "t4", "t1", "l"); assert.deepEqual(o.groups.find((g) => g.u === "t2").chats, ["t2"], "an open chat moves out of its window"); assert.deepEqual(M.leaves(M.layoutOf(o))[0], "t4");
  assert.equal(M.openAt(r, "t9", "t1", "r").groups.length, 4, "all four windows taken: it becomes a tab");
  assert.deepEqual(M.setTab({ ...M.emptyMux(), ids: ["t1"], focus: "t1" }, "t1", "web").tabs, { t1: "web" }); assert.equal(M.tabOf(M.emptyMux(), "t1"), "chat");
});

test("dragging tabs: reorder in a window, move to another window, split off beside a window, and windows merge; refusals leave the state alone", async () => {
  const M = await lib("mux.js");
  const chats = (m) => M.groupsOf(m).map((g) => g.chats.join(","));
  // two windows: [t1,t2,t3] and [t4]
  let m = M.open(M.emptyMux(), "t4", "t1"); m = M.addTab(m, "t2", "t1"); m = M.addTab(m, "t3", "t1");
  assert.deepEqual(chats(m), ["t1,t2,t3", "t4"]);
  // reorder inside the same window
  let r = M.moveTab(m, "t3", "t1", "t1"); assert.deepEqual(chats(r), ["t3,t1,t2", "t4"]); assert.equal(r.focus, "t3");
  assert.equal(M.moveTab(m, "t3", "t1", null), m, "dropped where it already is: no change");
  // move to the other window, at the end
  r = M.moveTab(m, "t2", "t4", null); assert.deepEqual(chats(r), ["t1,t3", "t4,t2"]); assert.deepEqual([r.ids, r.focus], [["t3", "t2"], "t2"], "the first window keeps showing t3");
  // the last tab of a window moved away: the window goes
  r = M.moveTab(m, "t4", "t1", "t2"); assert.deepEqual(chats(r), ["t1,t4,t2,t3"]); assert.equal(M.isMulti(r), true);
  // split off beside a window (after it), and before the first one
  r = M.splitTab(m, "t2", "t4", true); assert.deepEqual(chats(r), ["t1,t3", "t4", "t2"]); assert.equal(r.focus, "t2");
  r = M.splitTab(m, "t2", "t1", false); assert.deepEqual(chats(r), ["t2", "t1,t3", "t4"]);
  // a lone tab split beside another window just moves its window; onto itself does nothing
  r = M.splitTab(m, "t4", "t1", false); assert.deepEqual(chats(r), ["t4", "t1,t2,t3"]);
  assert.equal(M.splitTab(m, "t4", "t4", true), m);
  // four windows already: a split is refused
  let full = M.open(m, "t5"); full = M.open(full, "t6"); assert.equal(M.groupsOf(full).length, 4);
  assert.equal(M.splitTab(full, "t2", "t4", true), full);
  // merge a whole window (a stack) into another; its showing chat comes to the front
  r = M.mergeWindow(m, "t4", "t1"); assert.deepEqual(chats(r), ["t1,t2,t3,t4"]); assert.equal(r.focus, "t4"); assert.deepEqual(r.ids, ["t4"]);
  assert.equal(M.mergeWindow(m, "t1", "t1"), m, "a window onto itself");
  // the tab limit holds for moves and merges
  let big = M.open(M.emptyMux(), "t20", "t10"); for (let i = 11; i < 10 + M.TAB_MAX; i++) big = M.addTab(big, "t" + i, "t10");
  assert.equal(M.groupsOf(big)[0].chats.length, M.TAB_MAX);
  assert.equal(M.moveTab(big, "t20", "t10", null), big, "a full window takes no more tabs");
  assert.equal(M.mergeWindow(big, "t20", "t10"), big);
  const back = M.readMux(M.saveMux(r));
  assert.deepEqual(M.readMux(M.saveMux(back)), back, "a dragged state saves and reads back, and saving it again changes nothing");
  assert.deepEqual(M.groupsOf(back).map((g) => g.chats), M.groupsOf(r).map((g) => g.chats), "the same windows and tabs come back");
});

test("minSize: a window is 280 x 220, a row adds widths and the 6 px lines and takes the tallest, a stack the other way round", async () => {
  const M = await lib("mux.js");
  assert.deepEqual(M.minSize("a"), { w: 280, h: 220 });
  assert.deepEqual(M.minSize(M.defaultTree(["a", "b", "c"])), { w: 3 * 280 + 2 * 6, h: 220 });
  assert.deepEqual(M.minSize(M.defaultTree(["a", "b", "c", "d"])), { w: 2 * 280 + 6, h: 2 * 220 + 6 }, "two by two");
  assert.deepEqual(M.minSize({ d: "c", k: [{ d: "r", k: ["a", "b", "c"], s: [1, 1, 1] }, "d"], s: [1, 1] }), { w: 3 * 280 + 2 * 6, h: 2 * 220 + 6 }, "the widest row sets a stack's width");
  assert.deepEqual(M.minSize(null), { w: 0, h: 0 });
});

test("a window saved on the old Process tab shows the Overview (the end of which Process now is)", async () => {
  const M = await lib("mux.js");
  assert.deepEqual(M.panelOf("t1:process"), { id: "t1", tab: "context" });
  assert.equal(M.tabOf(M.emptyMux(), "t1:process"), "context"); assert.equal(M.chatOf("t1:process"), "t1");
  assert.deepEqual(M.panelOf("t1:files"), { id: "t1", tab: "files" });
});
