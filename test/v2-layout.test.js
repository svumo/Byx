// Sidebar / details panel sizing (web/src/lib/layout.js): pure clamping and drag maths, so the drag handles are tested without a browser.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const lib = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);
const settings = require("../v2/settings.js");

test("limits match the server's validator, so a saved width is never refused", async () => {
  const L = await lib("layout.js");
  assert.deepEqual([L.LIMITS.sidebar.min, L.LIMITS.sidebar.max], [200, 420]); assert.deepEqual([L.LIMITS.panel.min, L.LIMITS.panel.max], [280, 1200]);
  for (const [kind, key] of [["sidebar", "width"], ["panel", "panelWidth"]]) {
    assert.equal(settings.validate({ sidebar: { [key]: L.LIMITS[kind].min } }).ok, true); assert.equal(settings.validate({ sidebar: { [key]: L.LIMITS[kind].max } }).ok, true);
    assert.equal(settings.validate({ sidebar: { [key]: L.LIMITS[kind].min - 1 } }).ok, false); assert.equal(settings.validate({ sidebar: { [key]: L.LIMITS[kind].max + 1 } }).ok, false);
  }
});

test("clampWidth: whole numbers inside the limits; junk falls back to the default", async () => {
  const L = await lib("layout.js");
  assert.equal(L.clampWidth("sidebar", 300), 300); assert.equal(L.clampWidth("sidebar", 50), 200); assert.equal(L.clampWidth("sidebar", 9999), 420); assert.equal(L.clampWidth("sidebar", 300.6), 301);
  for (const v of [undefined, null, "300", NaN, Infinity, {}]) assert.equal(L.clampWidth("sidebar", v), 248, String(v));      // R6: the concept's 248 px default (was 264)
  assert.equal(L.clampWidth("panel", undefined), 320); assert.equal(L.clampWidth("panel", 100), 280);
});

test("dragWidth: the sidebar's handle is on its right edge (drag right = wider), the panel's on its left edge (drag left = wider); always clamped", async () => {
  const L = await lib("layout.js");
  assert.equal(L.dragWidth("sidebar", 248, 40), 288); assert.equal(L.dragWidth("sidebar", 248, -40), 208); assert.equal(L.dragWidth("sidebar", 248, 900), 420); assert.equal(L.dragWidth("sidebar", 248, -900), 200);
  assert.equal(L.dragWidth("panel", 340, -60), 400); assert.equal(L.dragWidth("panel", 340, 60), 280); assert.equal(L.dragWidth("panel", 340, -900), 1200); assert.equal(L.dragWidth("panel", 340, -500), 840);
});

test("keyWidth: arrows nudge the way the handle moves, Shift is a bigger step, Home resets, other keys do nothing", async () => {
  const L = await lib("layout.js");
  assert.equal(L.keyWidth("sidebar", 248, "ArrowRight", false), 264); assert.equal(L.keyWidth("sidebar", 248, "ArrowLeft", false), 232); assert.equal(L.keyWidth("sidebar", 248, "ArrowRight", true), 312);
  assert.equal(L.keyWidth("panel", 340, "ArrowLeft", false), 356, "the panel's handle is on its left edge: left is wider"); assert.equal(L.keyWidth("panel", 340, "ArrowRight", false), 324);
  assert.equal(L.keyWidth("sidebar", 400, "Home", false), 248); assert.equal(L.keyWidth("panel", 400, "Home", false), 320);
  assert.equal(L.keyWidth("sidebar", 420, "ArrowRight", false), 420, "stays at the limit"); assert.equal(L.keyWidth("sidebar", 248, "a", false), null);
});

test("readLayout: what the sidebar setting means for the shell, with defaults for anything missing or wrong", async () => {
  const L = await lib("layout.js");
  assert.deepEqual(L.readLayout({}), { width: 248, panelWidth: 320, hidden: false });
  assert.deepEqual(L.readLayout({ width: 300, panelWidth: 400, hidden: true }), { width: 300, panelWidth: 400, hidden: true });
  assert.deepEqual(L.readLayout({ width: "x", panelWidth: 5, hidden: "yes" }), { width: 248, panelWidth: 280, hidden: false });
  assert.deepEqual(L.readLayout(null), { width: 248, panelWidth: 320, hidden: false });
});

test("sections: the saved order is cleaned (unknown and repeated ids dropped, missing ones appended in the default order)", async () => {
  const L = await lib("layout.js");
  assert.deepEqual(L.SECTIONS, ["servers", "recent", "spaces", "projects", "earlier", "archive"]);      // R6: Chats by recent ("recent") joined, between Machines and Projects; Spaces under it
  assert.deepEqual(L.sectionOrder(undefined), L.SECTIONS); assert.deepEqual(L.sectionOrder([]), L.SECTIONS); assert.deepEqual(L.sectionOrder("x"), L.SECTIONS);
  assert.deepEqual(L.sectionOrder(["projects", "servers"]), ["recent", "spaces", "projects", "servers", "earlier", "archive"], "an order saved before Chats existed gets it just above Projects");
  assert.deepEqual(L.sectionOrder(["archive", "nope", "archive", "projects"]), ["archive", "recent", "spaces", "projects", "servers", "earlier"]);
});

test("sections: the server's validator accepts exactly the section ids the page knows", async () => {
  const L = await lib("layout.js");
  assert.equal(settings.validate({ sidebar: { sectionOrder: L.SECTIONS } }).ok, true);
  assert.deepEqual(settings.validate({ sidebar: { sectionOrder: ["projects", "servers"] } }).value, { sidebar: { sectionOrder: ["projects", "servers"] } });
  for (const bad of [["nav"], ["projects", "projects"], "projects", [1], ["servers", "projects", "earlier", "archive", "servers"], [{}]]) assert.equal(settings.validate({ sidebar: { sectionOrder: bad } }).ok, false, JSON.stringify(bad));
});

test("moveSection: a step skips sections that are not showing; a drop lands after a lower target and before a higher one", async () => {
  const L = await lib("layout.js");
  const order = ["servers", "projects", "earlier", "archive"];
  assert.deepEqual(L.moveSection(order, ["servers", "projects", "archive"], "projects", -1), ["projects", "servers", "earlier", "archive"]);
  assert.deepEqual(L.moveSection(order, ["servers", "projects", "archive"], "projects", 1), ["servers", "earlier", "archive", "projects"], "earlier is hidden, so one step down passes archive");
  assert.deepEqual(L.moveSection(order, order, "servers", -1), order, "the first cannot go up"); assert.deepEqual(L.moveSection(order, order, "archive", 1), order);
  assert.deepEqual(L.moveSection(order, order, "nope", 1), order);
  assert.deepEqual(L.dropSection(order, "servers", "earlier"), ["projects", "earlier", "servers", "archive"], "dragged down: after the target");
  assert.deepEqual(L.dropSection(order, "archive", "projects"), ["servers", "archive", "projects", "earlier"], "dragged up: before the target");
  assert.deepEqual(L.dropSection(order, "servers", "servers"), order);
});

test("dragHides: only the sidebar, and only well past its smallest width", async () => {
  const L = await lib("layout.js"), past = L.LIMITS.sidebar.min - L.HIDE_PAST;
  assert.equal(L.dragHides("sidebar", 264, -100), false); assert.equal(L.dragHides("sidebar", 264, -(264 - past)), false, "exactly at the line is still a resize");
  assert.equal(L.dragHides("sidebar", 264, -(264 - past) - 1), true); assert.equal(L.dragHides("panel", 340, -900), false);
});

test("navHeight and dragNav: the destinations list tucks away to its first row and comes back to all of it", async () => {
  const L = await lib("layout.js"), min = 44, full = 180;
  assert.equal(L.navHeight(null, min, full), null); assert.equal(L.navHeight(NaN, min, full), null); assert.equal(L.navHeight(180, min, full), null, "all of it: no limit, so a new row still shows");
  assert.equal(L.navHeight(300, min, full), null, "a list that has since got shorter"); assert.equal(L.navHeight(10, min, full), min, "never less than the first row");
  assert.equal(L.navHeight(100, min, full), 100);
  assert.equal(L.dragNav(180, -500, min, full), min); assert.equal(L.dragNav(min, 500, min, full), null); assert.equal(L.dragNav(180, -50, min, full), 130); assert.equal(L.dragNav(100, 80, min, full), null);
});
