// Every drag the console has, driven with pointer events in the mini DOM (test/helpers/mini-dom.js), so a move that stops working fails here:
// the drag helper (web/src/lib/pointerDrag.js), the sidebar's projects, sections, SSH hosts, folders, This computer and Linked Servers, the details panel's
// tabs between panes, and the split view's wiring. Chat rows stay out of manual ordering (they follow their filter, by recent). A real browser run of the
// same drags is test/v2-drag-browser.test.js.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");

const ROOT = path.join(__dirname, "..");
const lib = (f) => import(pathToFileURL(path.join(ROOT, "web", "src", f)).href);
const rd = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

// A mouse press on src, a move onto dst (top half: y 0, bottom half: y 10; the mini DOM's boxes are all 0 high, so y > 0 is "after"), a release there.
const pe = (type, init = {}) => dom.makeEvent(type, { pointerId: 1, pointerType: "mouse", button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: 0, clientY: 0, ...init });
function drag(src, dst, { after = false, release = true, type = "mouse" } = {}) {
  const y = after ? 10 : 0;
  src.dispatchEvent(pe("pointerdown", { clientY: 100, pointerType: type }));
  dst.dispatchEvent(pe("pointermove", { clientY: y, pointerType: type }));
  if (release) dst.dispatchEvent(pe("pointerup", { clientY: y, pointerType: type }));
}

function browserBits(saved = {}) {
  const store = { ...saved }, listeners = {};
  const prev = { localStorage: globalThis.localStorage, addEventListener: globalThis.addEventListener, removeEventListener: globalThis.removeEventListener, getComputedStyle: globalThis.getComputedStyle, requestAnimationFrame: globalThis.requestAnimationFrame };
  globalThis.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
  globalThis.addEventListener = (t, f) => { (listeners[t] = listeners[t] || []).push(f); };
  globalThis.removeEventListener = (t, f) => { listeners[t] = (listeners[t] || []).filter((x) => x !== f); };
  globalThis.getComputedStyle = () => ({ paddingTop: "0" });
  globalThis.requestAnimationFrame = () => 0;
  const doc = globalThis.document, ce = doc.createElement.bind(doc);
  doc.createElement = (t) => { const e = ce(t); if (!e.style.setProperty) e.style.setProperty = (k, v) => { e.style[k] = v; }; if (!e.select) e.select = () => {}; if (!e.blur) e.blur = () => {}; return e; };
  return { store, listeners, restore() { for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; } } };
}

const NOW = Date.now(), MIN = 60000;
const chat = (i, cwd, o = {}) => ({ id: "t" + i, name: "Chat " + i, cwd, alive: true, cstatus: "idle", lastAt: NOW - i * MIN, started: NOW - i * MIN, ...o });
const PROJECTS = [{ name: "demo-app", path: "/w/demo-app" }, { name: "notes", path: "/w/notes" }, { name: "site", path: "/w/site" }];
const baseState = (o = {}) => ({ route: { dest: "sessions", id: "" }, sessions: [chat(1, "/w/demo-app"), chat(2, "/w/notes"), chat(3, "/w/site")], projects: PROJECTS, servers: [], earlierChats: [],
  sidebar: { collapsed: [], order: [] }, account: "alice", mode: "server", linked: false, gate: { features: [], mode: "server" }, mux: null, termMax: 0, conn: "open", ...o });

async function build(t, st) {
  const restore = dom.install(), bits = browserBits();
  t.after(() => { bits.restore(); restore(); });
  const { createSidebar } = await lib("ui/sidebar.js");
  let cur = st; const calls = [];
  const sb = createSidebar({ store: { get: () => cur }, nav() {}, newChat() {}, refreshLists() {}, setLayout: (p) => { calls.push(p); cur = { ...cur, sidebar: { ...cur.sidebar, ...p } }; sb.draw(cur); }, createProject() {}, machines: { link() {}, list: () => cur.machines || [] } });
  sb.draw(cur);
  return { sb, el: sb.el, calls, get: () => cur };
}
const heads = (el) => el.querySelectorAll(".ph--movable");
const headNamed = (el, name) => heads(el).find((h) => h.querySelector(".ph-t").textContent === name);
const names = (el) => heads(el).map((h) => h.querySelector(".ph-t").textContent);

test("the drag helper: a press that moves under 5 px stays a click; past it the zone under the pointer gets the drop, with its half", async (t) => {
  const restore = dom.install(); t.after(restore);
  const P = await lib("lib/pointerDrag.js");
  const box = document.createElement("div"), a = document.createElement("div"), b = document.createElement("div"); box.append(a, b); document.body.append(box);
  const got = [], ends = [];
  P.dropZone(a, "g", "A"); P.dropZone(b, "g", "B");
  P.dragSource(a, { group: "g", scope: "s", payload: "A", label: () => "A", drop: (info, p, at) => got.push([p, info, at.after]), end: (d) => ends.push(d) });
  assert.equal(a.getAttribute("draggable"), "false", "no native drag can start on it");
  a.dispatchEvent(pe("pointerdown", { clientY: 100 })); b.dispatchEvent(pe("pointermove", { clientY: 102 })); assert.equal(P.dragging(), false, "2 px: not a drag yet");
  b.dispatchEvent(pe("pointerup", { clientY: 102 })); assert.deepEqual(got, []); assert.deepEqual(ends, [], "a click is not a drag");
  drag(a, b, { release: false });
  assert.equal(P.dragging("s"), true); assert.equal(P.dragging("other"), false, "dragging(scope) names whose drag it is");
  assert.ok(b.classList.contains("dnd-over") && b.classList.contains("dnd-over--before"), "the zone shows where it lands");
  assert.ok(document.documentElement.classList.contains("dnd-on")); assert.ok(document.body.querySelector(".dnd-ghost"), "a chip with the name follows the pointer");
  b.dispatchEvent(pe("pointerup", { clientY: 0 }));
  assert.deepEqual(got, [["A", "B", false]]); assert.deepEqual(ends, [true]); assert.equal(P.dragging(), false);
  assert.ok(!b.classList.contains("dnd-over") && !document.body.querySelector(".dnd-ghost") && !document.documentElement.classList.contains("dnd-on"), "everything is tidied away");
  drag(a, b, { after: true }); assert.deepEqual(got[1], ["A", "B", true], "the bottom half: after");
  drag(a, a); assert.equal(got.length, 2, "its own zone: no drop by default");
});

test("the drag helper: Esc, a release outside the window and touch never drop; a press on an excluded control never starts", async (t) => {
  const restore = dom.install(); t.after(restore);
  const P = await lib("lib/pointerDrag.js");
  const a = document.createElement("div"), btn = document.createElement("button"), b = document.createElement("div"); btn.className = "srv-i"; a.append(btn); document.body.append(a, b);
  const got = [];
  P.dropZone(b, "g", "B");
  P.dragSource(a, { group: "g", payload: "A", not: ".srv-i", drop: (info) => got.push(info) });
  drag(a, b, { release: false }); dom.key(b, "Escape"); b.dispatchEvent(pe("pointerup")); assert.deepEqual(got, [], "Esc cancels");
  drag(a, b, { release: false }); b.dispatchEvent(pe("pointermove", { buttons: 0 })); b.dispatchEvent(pe("pointerup")); assert.deepEqual(got, [], "a move with no button down: the release was outside");
  drag(a, b, { type: "touch" }); assert.deepEqual(got, [], "a finger scrolls the list, it does not drag");
  btn.dispatchEvent(pe("pointerdown", { clientY: 100 })); b.dispatchEvent(pe("pointermove")); b.dispatchEvent(pe("pointerup")); assert.deepEqual(got, [], "the (i) stays a button");
  drag(a, b); assert.deepEqual(got, ["B"]);
});

test("projects: drag a project above or below another; the order is saved; sidebar redraws wait for the drag", async (t) => {
  const r = await build(t, baseState());
  const start = names(r.el); assert.deepEqual(start, ["demo-app", "notes", "site"]);
  const site = headNamed(r.el, "site");
  drag(site, headNamed(r.el, "demo-app"), { release: false });
  r.sb.draw(r.get());
  assert.ok(headNamed(r.el, "site") === site, "a redraw while dragging leaves the rows in place");
  headNamed(r.el, "demo-app").dispatchEvent(pe("pointerup", { clientY: 0 }));
  assert.deepEqual(r.calls.at(-1).order, ["/w/site", "/w/demo-app", "/w/notes"], "on top of demo-app's upper half: above it");
  assert.deepEqual(names(r.el), ["site", "demo-app", "notes"]);
  drag(headNamed(r.el, "site"), headNamed(r.el, "notes"), { after: true });
  assert.deepEqual(names(r.el), ["demo-app", "notes", "site"], "below the last one: last (a plain 'before' could never get there)");
  assert.ok(heads(r.el).every((h) => h.getAttribute("data-dnd") === "project"), "every project head can be dragged");
});

test("projects: with a mouse, ordering is drag only (Reorder shows on phone widths and touch screens); a project new since the last move goes on top", async (t) => {
  const css = rd("web/src/sidebar.css");
  assert.match(css, /@media \(min-width: 900px\) \{ \.sb-reorder:not\(\.on\) \{ display: none; \} \}/, "no Reorder button on a desktop-wide window");
  assert.match(css, /@media \(min-width: 900px\) and \(pointer: coarse\) \{ \.sb-reorder:not\(\.on\) \{ display: inline-block; \} \}/, "unless it is a touch screen");
  const { applyOrder, placeKey } = await lib("lib/group.js");
  const items = ["a", "b", "new"].map((key) => ({ key }));
  assert.deepEqual(applyOrder(items, ["b", "a"]).map((i) => i.key), ["new", "b", "a"], "a key the saved order does not know is new: on top");
  assert.deepEqual(placeKey(["a", "b", "c"], "a", "c", true), ["b", "c", "a"]); assert.deepEqual(placeKey(["a", "b", "c"], "c", "a", false), ["c", "a", "b"]);
  assert.deepEqual(placeKey(["a", "b"], "a", "zz", true), ["a", "b"], "an unknown target changes nothing");
  const r = await build(t, baseState({ sidebar: { collapsed: [], order: ["/w/notes", "/w/demo-app", "/w/site"] }, projects: [...PROJECTS, { name: "fresh", path: "/w/fresh" }] }));
  assert.equal(names(r.el)[0], "fresh", "a project folder made on the Server since the last drag shows first, not folded away at the bottom");
  const app = rd("web/src/app.js");
  assert.match(app, /order: \[key, \.\.\.keys\.filter\(\(k\) => k !== key\)\]/, "the sidebar's + puts the project it made first");
});

test("chats are never reordered by hand: their rows follow the filter (by recent), carry no reorder handle and are no drop target", async (t) => {
  const r = await build(t, baseState());
  const rows = r.el.querySelectorAll(".srow");
  assert.ok(rows.length >= 3);
  assert.ok(rows.every((x) => !x.hasAttribute("data-dnd") && !x.hasAttribute("data-dnd-zone")), "no pointer-drag source or zone on a chat row");
  const before = r.el.querySelectorAll(".sb-block--recent .srow").map((x) => x.textContent);
  drag(rows[2], rows[0]);
  assert.deepEqual(r.el.querySelectorAll(".sb-block--recent .srow").map((x) => x.textContent), before, "dragging a chat row changes no order");
  assert.ok(r.calls.every((c) => !("order" in c)));
});

test("sections: a section's head is dragged onto another head (mouse), above or below; buttons inside the head stay buttons", async (t) => {
  const r = await build(t, baseState());
  const head = (id) => r.el.querySelector(".sb-sec--" + id);
  drag(head("projects"), head("machines"));
  assert.deepEqual(r.calls.at(-1).sectionOrder.slice(0, 3), ["projects", "servers", "recent"]);
  drag(head("projects"), head("recent"), { after: true });
  assert.deepEqual(r.calls.at(-1).sectionOrder.slice(0, 3), ["servers", "recent", "projects"]);
  const n = r.calls.length;
  drag(r.el.querySelector(".sb-sec--projects .sb-live"), head("machines"));
  assert.equal(r.calls.length, n, "a press on Live only never moves the section");
});

const SERVERS = [{ alias: "build-box" }, { alias: "lab-a" }, { alias: "lab-b" }];
const srv = (el, alias) => el.querySelectorAll(".srv-row").find((x) => x.querySelector(".srv-t").textContent === alias);
const srvOrder = (el) => el.querySelectorAll(".sb-block--servers .srv-t, .sb-block--servers .srv-hid-t").map((x) => x.textContent);

test("Machines: SSH hosts and This machine move above or below each other, into a folder by its head, and folders move too; the order is saved", async (t) => {
  const r = await build(t, baseState({ servers: SERVERS }));
  assert.deepEqual(srvOrder(r.el), ["This machine", "build-box", "lab-a", "lab-b"]);
  drag(srv(r.el, "lab-b"), srv(r.el, "build-box"));
  assert.deepEqual(srvOrder(r.el), ["This machine", "lab-b", "build-box", "lab-a"]);
  drag(r.el.querySelector(".srv--home"), srv(r.el, "lab-a"), { after: true });
  assert.deepEqual(srvOrder(r.el), ["lab-b", "build-box", "lab-a", "This machine"], "This machine below the last host");
  assert.ok(Array.isArray(r.get().sidebar.serverOrder) && r.get().sidebar.serverOrder.length, "saved in the sidebar layout (serverOrder)");
  r.sb.draw({ ...r.get(), sidebar: { ...r.get().sidebar, serverFolders: ["Lab"] } });
  const cur = r.get(); r.calls.length = 0;
  const { addFolder } = await lib("lib/sidebarPrefs.js");
  const withFolder = { ...cur, sidebar: { ...cur.sidebar, ...addFolder(cur.sidebar, "Lab") } };
  const r2 = await build(t, withFolder);
  const folder = () => r2.el.querySelector(".srv-folder");
  drag(srv(r2.el, "lab-a"), folder());
  assert.ok((r2.get().sidebar.serverIn || []).includes("lab-a=Lab"), "dropped on the folder's head: into the folder");
  drag(folder(), srv(r2.el, "lab-b"));
  const order = srvOrder(r2.el); assert.ok(order.indexOf("Lab") < order.indexOf("lab-b"), "the folder moved above lab-b: " + order.join(","));
  const n = r2.calls.length; drag(folder(), srv(r2.el, "lab-a")); assert.equal(r2.calls.length, n, "a folder never lands inside itself");
});

test("Machines: Linked Servers (Byx Desktop) are dragged into the person's order, saved as machineOrder, and the server keeps it", async (t) => {
  const m = (id, name) => ({ id, name, status: "connected", baseUrl: "", level: 1, minLevel: 1, version: "1", lastSeen: NOW, sync: { on: false, images: true, waiting: 0, records: 0, lastAt: 0 }, sshHosts: [], chats: [] });
  const r = await build(t, baseState({ mode: "desktop", switching: true, machines: [m("s1", "Studio"), m("s2", "Build box"), m("s3", "Pi lab")] }));
  const linked = () => r.el.querySelectorAll(".srv-mrow");
  const nm = () => linked().map((x) => x.querySelector(".srv-t").textContent);
  assert.deepEqual(nm(), ["Studio", "Build box", "Pi lab"]);
  drag(linked()[2], linked()[0]);
  assert.deepEqual(r.calls.at(-1).machineOrder, ["s3", "s1", "s2"]); assert.deepEqual(nm(), ["Pi lab", "Studio", "Build box"]);
  const { orderMachines } = await lib("ui/sidebarMachines.js");
  assert.deepEqual(orderMachines([{ id: "a" }, { id: "b" }, { id: "c" }], ["c", "gone"]).map((x) => x.id), ["c", "a", "b"]);
  const S = require("../v2/settings");
  assert.equal(S.validate({ sidebar: { machineOrder: ["s3", "s1"] } }).ok, true, "the settings store accepts it, so it is kept per login");
  assert.match(rd("web/src/app.js"), /machineOrder: list\(v\.machineOrder\)/, "and the console reads it back");
});

test("details panel: a tab is dragged onto one of the four places; the zones show only while dragging; redraws wait", async (t) => {
  const restore = dom.install(); const bits = browserBits(); t.after(() => { bits.restore(); restore(); });
  const { createPanel } = await lib("ui/panel.js");
  const { terminalPanelData } = await lib("lib/termPanel.js");
  const T1 = { id: "t1", status: "idle", title: "Tidy", name: "Tidy", cwd: "/home/demo/projects/demo-app", account: "alice", model: "opus", permissionMode: "default", pid: 4242, createdAt: NOW - 3600e3 };
  const st = { v2terms: [T1], projects: [], attach: null, termStats: null, conn: "open", features: [], mode: "server" };
  const p = createPanel({ openAttach() {} }); document.body.append(p.el);
  const td = terminalPanelData(st, "t1"); p.draw(st, td.session, td);
  const tabsIn = (slot) => p.el.querySelectorAll(".pane--" + slot + " .ptab").map((b) => b.textContent);
  const zones = () => p.el.querySelectorAll(".pane-drop");
  assert.ok(zones().every((z) => z.hidden), "no zone before a drag");
  const files = p.el.querySelectorAll(".pane--tl .ptab").find((b) => b.textContent === "Files");
  assert.equal(files.getAttribute("data-dnd").startsWith("ptab-"), true);
  drag(files, zones()[2], { release: false });
  assert.ok(zones().every((z) => !z.hidden), "four zones while dragging");
  assert.ok(zones()[2].classList.contains("on"), "the zone under the pointer lights up");
  p.draw(st, td.session, td); assert.deepEqual(tabsIn("tl"), ["Context", "Files", "Browser", "Terminals", "Process"], "a redraw waits for the drop");
  zones()[2].dispatchEvent(pe("pointerup"));
  assert.deepEqual(tabsIn("tl"), ["Context", "Browser", "Terminals", "Process"]); assert.deepEqual(tabsIn("bl"), ["Files"], "Files now has the bottom left pane");
  assert.ok(zones().every((z) => z.hidden), "the zones go away");
  assert.equal(JSON.parse(bits.store["byx.v2.panelSplit"]).place.files, "bl", "the split is kept in this browser");
});

test("split view and desktop wiring: tabs and windows move by pointer, a sidebar chat row drags into the split, the desktop window leaves drops to the page", () => {
  const mx = rd("web/src/ui/mux.js");
  assert.match(mx, /dragSource\(t, pdrag\(\(\) => \(\{ kind: "tab", id: r\.id \}\)/, "a chat tab is a pointer drag");
  assert.match(mx, /for \(const x of \[w\.gap, w\.ctabs\]\) dragSource\(x, pdrag\(\(\) => \(\{ kind: "win"/, "the empty bar moves the window");
  assert.match(mx, /dropZone\(w\.el, "mux", w\)/, "each window is a zone");
  assert.ok(!/draggable: "true"/.test(mx), "no native drag left in the split view's own tabs");
  assert.match(mx, /w\.el\.addEventListener\("drop"/, "a chat row from the sidebar (the browser's own drag) still lands");
  assert.match(rd("web/src/ui/sidebarRows.js"), /draggable: "true",\s+onDragstart:/, "chat rows still drag into the split");
  assert.match(rd("desktop/src-tauri/src/main.rs"), /\.disable_drag_drop_handler\(\)/, "Byx Desktop's window lets the page handle drag and drop (Windows)");
});
