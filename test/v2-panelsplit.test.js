// The details panel as a grid of up to four panes (top left/right, bottom left/right): which tab sits where, the layout that results, the drop zones,
// the dividers' range, and that a bad saved value cannot break the panel.
const test = require("node:test"), assert = require("node:assert");
const fs = require("fs"), path = require("path");
let M;
const IDS = ["context", "files", "process", "terminals", "browser"];
const D = { tl: [], tr: [], bl: [], br: [] };
test.before(async () => { M = await import("../web/src/lib/panelSplit.js"); });

test("readSplit makes any saved value whole: known tabs once, valid slots only, every ratio in range", () => {
  const fresh = { place: {}, ratio: 0.5, cols: { top: 0.5, bottom: 0.5 } };
  assert.deepEqual(M.readSplit("", IDS), fresh); assert.deepEqual(M.readSplit("not json", IDS), fresh); assert.deepEqual(M.readSplit(null, IDS), fresh);
  assert.deepEqual(M.readSplit({ place: { files: "br", nope: "tr", process: "middle", context: "tl", terminals: 5 }, ratio: 0.3, cols: { top: 0.4, bottom: 9 } }, IDS), { place: { files: "br" }, ratio: 0.3, cols: { top: 0.4, bottom: 0.8 } });
  assert.equal(M.readSplit({ ratio: 5 }, IDS).ratio, 0.8); assert.equal(M.readSplit({ ratio: -1 }, IDS).ratio, 0.2); assert.equal(M.readSplit({ ratio: "x" }, IDS).ratio, 0.5);
  assert.deepEqual(M.readSplit(JSON.stringify({ place: { browser: "tr", files: "tr" } }), IDS).place, { files: "tr", browser: "tr" });
});

test("the first version of the panel saved { bottom, ratio }: it still loads, those tabs are the bottom left", () => {
  assert.deepEqual(M.readSplit({ bottom: ["files", "files", "nope"], ratio: 0.3 }, IDS), { place: { files: "bl" }, ratio: 0.3, cols: { top: 0.5, bottom: 0.5 } });
  assert.deepEqual(M.readSplit(JSON.stringify({ bottom: ["browser", "files"], ratio: 0.4 }), IDS).place, { files: "bl", browser: "bl" });
  assert.deepEqual(M.panesOf(M.readSplit({ bottom: ["files"], ratio: 0.4 }, IDS), IDS), { ...D, tl: ["context", "process", "terminals", "browser"], bl: ["files"] });
});

test("moveTab: any tab can go to any of the four slots, a pane left empty disappears, a move that changes nothing returns the same object", () => {
  let s = M.readSplit("", IDS);
  assert.deepEqual(M.panesOf(s, IDS), { ...D, tl: IDS });
  s = M.moveTab(s, "files", "bl", IDS); assert.deepEqual(M.panesOf(s, IDS), { ...D, tl: ["context", "process", "terminals", "browser"], bl: ["files"] });
  assert.equal(M.moveTab(s, "files", "bl", IDS), s, "already there"); assert.equal(M.moveTab(s, "nope", "bl", IDS), s); assert.equal(M.moveTab(s, "context", "sideways", IDS), s); assert.equal(M.moveTab(s, "context", "tl", IDS), s);
  s = M.moveTab(s, "browser", "tr", IDS); s = M.moveTab(s, "process", "br", IDS); s = M.moveTab(s, "terminals", "tr", IDS);
  assert.deepEqual(M.panesOf(s, IDS), { tl: ["context"], tr: ["terminals", "browser"], bl: ["files"], br: ["process"] }, "a 2x2: the default tab order inside each pane");
  assert.equal(M.slotOf(s, "process"), "br"); assert.equal(M.slotOf(s, "context"), "tl");
  const empty = M.moveTab(s, "context", "br", IDS); assert.deepEqual(M.panesOf(empty, IDS).tl, [], "the last tab may leave the top left");
  const back = M.moveTab(empty, "context", "tl", IDS); assert.deepEqual(back.place.context, undefined, "back in the top left: nothing saved for it");
  assert.deepEqual(M.moveTab(s, "browser", "tl", IDS).place, { files: "bl", process: "br", terminals: "tr" });
});

test("layoutOf: only the rows and panes that have a tab are shown; a lone pane fills its row, a lone row fills the panel", () => {
  const L = (place) => M.layoutOf({ place, ratio: 0.5, cols: { top: 0.5, bottom: 0.5 } }, IDS).rows;
  assert.deepEqual(L({}), [{ row: "top", cells: ["tl"] }]);
  assert.deepEqual(L({ files: "tr" }), [{ row: "top", cells: ["tl", "tr"] }]);
  assert.deepEqual(L({ files: "bl" }), [{ row: "top", cells: ["tl"] }, { row: "bottom", cells: ["bl"] }]);
  assert.deepEqual(L({ files: "tr", process: "bl", browser: "br" }), [{ row: "top", cells: ["tl", "tr"] }, { row: "bottom", cells: ["bl", "br"] }]);
  assert.deepEqual(L({ context: "br", files: "br", process: "br", terminals: "br", browser: "br" }), [{ row: "bottom", cells: ["br"] }], "everything in the bottom right: that one pane, full size");
  assert.deepEqual(L({ context: "tr", files: "tr", process: "tr", terminals: "tr", browser: "tr" }), [{ row: "top", cells: ["tr"] }]);
});

test("zonesOf: four drop targets that follow the layout, a row or column not split yet is cut in half", () => {
  const split = (place, ratio, top, bottom) => ({ place, ratio, cols: { top, bottom } });
  assert.deepEqual(M.zonesOf(split({}, 0.3, 0.7, 0.2), IDS), {
    tl: { left: 0, top: 0, width: 50, height: 50 }, tr: { left: 50, top: 0, width: 50, height: 50 }, bl: { left: 0, top: 50, width: 50, height: 50 }, br: { left: 50, top: 50, width: 50, height: 50 },
  }, "one pane: an even cross");
  const full = M.zonesOf(split({ files: "tr", process: "bl", browser: "br" }, 0.6, 0.3, 0.75), IDS);
  assert.deepEqual(full.tl, { left: 0, top: 0, width: 30, height: 60 }); assert.deepEqual(full.tr, { left: 30, top: 0, width: 70, height: 60 });
  assert.deepEqual(full.bl, { left: 0, top: 60, width: 75, height: 40 }); assert.deepEqual(full.br, { left: 75, top: 60, width: 25, height: 40 });
});

test("the dividers: a drag gives the first part's share, clamped, in either direction; the arrow keys step it (up/down for rows, left/right for columns); Home resets", () => {
  assert.equal(M.dragRatio(300, 100, 400), 0.5); assert.equal(M.dragRatio(110, 100, 400), 0.2); assert.equal(M.dragRatio(900, 100, 400), 0.8); assert.equal(M.dragRatio(50, 0, 0), 0.5);
  assert.equal(M.keyRatio(0.5, "ArrowDown", false), 0.55); assert.equal(M.keyRatio(0.5, "ArrowUp", true), 0.35); assert.equal(M.keyRatio(0.78, "ArrowDown", true), 0.8); assert.equal(M.keyRatio(0.3, "Home", false), 0.5);
  assert.equal(M.keyRatio(0.5, "ArrowLeft", false), null, "left/right do nothing on a row divider");
  assert.equal(M.keyRatio(0.5, "ArrowRight", false, true), 0.55); assert.equal(M.keyRatio(0.5, "ArrowLeft", true, true), 0.35); assert.equal(M.keyRatio(0.5, "ArrowUp", false, true), null, "up/down do nothing on a column divider");
  assert.equal(M.keyRatio(0.4, "Home", false, true), 0.5);
});

test("the panel wiring: tabs are draggable, four drop zones, a menu moves a tab for keyboard and touch, three focusable dividers, a narrow panel is widened for a side-by-side split", () => {
  const rd = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8"), s = rd("web/src/ui/panel.js"), css = rd("web/src/details.css"), app = rd("web/src/app.js");
  assert.ok(s.includes("dragSource(b, tabDrag(id, label))") && s.includes("dropZone(z, group, s)") && s.includes('tabindex: "0"'), "tabs are dragged by pointer (lib/pointerDrag.js; test/v2-drag.test.js drives it)");
  assert.equal((s.match(/role: "separator"/g) || []).length, 1, "one helper builds all three dividers"); assert.ok(s.includes('sep("pane-div", "horizontal"') && s.includes('sep("pane-vdiv", "vertical"'));
  assert.ok(s.includes("for (const s of SLOTS)") && s.includes("zonesOf(split, vis)"), "a drop zone per slot (vis: the tabs this chat shows, test/v2-panel-tabs-hide.test.js)");
  assert.ok(s.includes('"aria-haspopup": "menu"') && s.includes("menu(anchor,") && s.includes("Move this tab to"));
  assert.ok(s.includes("if (dragging) { pending = true; return; }"), "no redraw while a tab is mid-drag");
  assert.ok(s.includes("byx:panel-min") && app.includes("byx:panel-min") && app.includes("setLayout({ panelWidth: want })"));
  assert.ok(s.includes('localStorage.setItem(KEY, JSON.stringify(split))') && s.includes('KEY = "byx.v2.panelSplit"'), "the saved key is unchanged, so an old split carries over");
  assert.match(css, /\.pane\[hidden\][^{]*\{ display: none/); assert.match(css, /\.pane-div \{[^}]*row-resize/); assert.match(css, /\.pane-vdiv \{[^}]*col-resize/); assert.match(css, /\.prow \{[^}]*flex-direction: row/);
  // R10: the drawer's close button moved from over the top-right pane into the drawer's own header row (panel.head), so the tab row keeps its full width
  assert.ok(s.includes('h("div", { class: "panel-dh" }') && app.includes("panel.head.append(sheetClose)") && css.includes(".app--sheet .panel-dh { display: flex"), "the close button sits in the drawer's header");
});

test("clampPx: a divider never leaves a pane smaller than its minimum when there is room, and never fights a container that is too small", () => {
  assert.equal(M.clampPx(0.2, 560, 160), 160 / 560, "a 560 wide row: the left pane stops at 160px"); assert.equal(M.clampPx(0.9, 560, 160), 1 - 160 / 560, "the right pane stops at 160px too (tighter than the 0.8 cap here)"); assert.equal(M.clampPx(0.9, 2000, 160), 0.8, "on a wide row the 0.8 cap applies"); assert.equal(M.clampPx(0.5, 560, 160), 0.5);
  assert.equal(M.clampPx(0.8, 400, 160), 0.6, "400 wide: 240 left, 160 right at most"); assert.equal(M.clampPx(0.2, 300, 160), 0.2, "300 is too small for two 160s: left as asked"); assert.equal(M.clampPx(0.3, 0, 160), 0.3);
  assert.deepEqual(M.MIN_PANE, { w: 200, h: 120 });
  assert.ok(fs.readFileSync(path.join(__dirname, "..", "web/src/ui/panel.js"), "utf8").includes("clampPx(r, b.width, MIN_PANE.w)"));
});
