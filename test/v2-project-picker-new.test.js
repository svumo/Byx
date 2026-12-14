"use strict";
// The Move to project picker's "+ New project" row: name mode, one create per try, the move into the new project, the server's error text, and Esc.
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");

const ROOT = path.join(__dirname, "..");
const imp = (f) => import(pathToFileURL(path.join(ROOT, "web", "src", f)).href);
const src = (f) => fs.readFileSync(path.join(ROOT, "web", "src", f), "utf8");
const flush = () => new Promise((r) => setTimeout(r, 0));
const PROJECTS = [{ name: "demo-app", path: "/home/demo/projects/demo-app" }, { name: "notes", path: "/home/demo/projects/notes" }];

async function open(t, extra = {}) {
  const restore = dom.install();
  const P = Object.getPrototypeOf(document.createElement("div"));
  const hadValue = "value" in P;
  if (!hadValue) P.value = "";      // mini-dom has no value property of its own
  const win = { add: globalThis.addEventListener, remove: globalThis.removeEventListener };      // the box closes on a window resize or blur
  globalThis.addEventListener = () => {}; globalThis.removeEventListener = () => {};
  const { openProjectPicker } = await imp("ui/projectPicker.js");
  const picked = [];
  const close = openProjectPicker({ at: { x: 10, y: 10 }, projects: PROJECTS, current: "notes", title: "Move to project", onPick: (n) => picked.push(n), ...extra });
  await flush();      // its outside-click and key listeners go on in a timeout
  t.after(() => { close(); if (!hadValue) delete P.value; globalThis.addEventListener = win.add; globalThis.removeEventListener = win.remove; restore(); });
  const box = document.body.querySelector(".ppk"), input = box.querySelector("input");
  return {
    box, input, picked, close,
    rows: () => box.querySelectorAll(".ppk-row"),
    on: () => box.querySelector(".ppk-row.on").textContent,
    type: (v) => { input.value = v; input.dispatchEvent(dom.makeEvent("input")); },
    key: (k) => dom.key(input, k),
    hint: () => box.querySelector(".ppk-m")?.textContent,
    alert: () => box.querySelector("[role=alert]")?.textContent,
    open: () => !!document.body.querySelector(".ppk"),
  };
}

/** An onCreate whose replies are given by hand. */
function creator() {
  const calls = [], waiting = [];
  const onCreate = (name) => { calls.push(name); return new Promise((r) => waiting.push(r)); };
  return { calls, onCreate, reply: async (r) => { waiting.shift()(r); await flush(); } };
}

test("+ New project is the top row, also while searching; ArrowUp then Enter opens the name field", async (t) => {
  const p = await open(t, { onCreate: creator().onCreate });
  assert.equal(p.rows()[0].textContent, "New project");
  assert.ok(p.rows()[0].classList.contains("ppk-new"));
  assert.ok(p.rows()[0].querySelector("svg"), "the plus icon");
  assert.equal(p.on(), "notes✓", "the current project is still the one chosen on open");
  p.type("demo");
  assert.deepEqual(p.rows().map((r) => r.textContent), ["New project", "demo-app"]);
  assert.equal(p.on(), "demo-app", "a match is chosen, not the new row");
  p.type("");
  p.key("ArrowUp");
  assert.equal(p.on(), "New project");
  p.key("Enter");
  assert.equal(p.input.getAttribute("placeholder"), "New project name");
  assert.equal(p.input.getAttribute("aria-label"), "New project name");
  assert.equal(p.input.getAttribute("maxlength"), "64");
  assert.equal(p.hint(), "Enter to create, Esc to cancel");
  assert.equal(p.box.querySelector(".ppk-list").hidden, true);
});

test("a click on the row opens the name field", async (t) => {
  const p = await open(t, { onCreate: creator().onCreate });
  p.rows()[0].click();
  assert.equal(p.input.getAttribute("placeholder"), "New project name");
});

test("no match: Enter fills the name field, a second Enter creates once, and the chat moves into the new project", async (t) => {
  const c = creator(), p = await open(t, { onCreate: c.onCreate });
  p.type("fresh");
  assert.ok(p.box.querySelector(".ppk-none"), "No project matches, under the row");
  assert.equal(p.rows()[0].textContent, "New project");
  p.key("Enter");
  assert.equal(p.input.value, "fresh");
  assert.equal(p.input.getAttribute("placeholder"), "New project name");
  assert.deepEqual(c.calls, [], "nothing created yet");
  p.key("Enter");
  p.key("Enter");
  assert.deepEqual(c.calls, ["fresh"]);
  assert.equal(p.hint(), "Creating…");
  await c.reply({ ok: true, project: { name: "fresh" } });
  assert.deepEqual(p.picked, ["fresh"]);
  assert.equal(p.open(), false);
});

test("an empty name does nothing", async (t) => {
  const c = creator(), p = await open(t, { onCreate: c.onCreate });
  p.rows()[0].click();
  p.type("   ");
  p.key("Enter");
  assert.deepEqual(c.calls, []);
});

test("a refused create shows the server's text in the box and stays in name mode", async (t) => {
  const c = creator(), p = await open(t, { onCreate: c.onCreate });
  p.type("x"); p.key("Enter"); p.key("Enter");
  await c.reply({ ok: false, error: "a folder called x already exists" });
  assert.equal(p.alert(), "a folder called x already exists");
  assert.equal(p.open(), true);
  assert.deepEqual(p.picked, []);
  assert.equal(p.input.getAttribute("placeholder"), "New project name");
  assert.equal(p.hint(), "Enter to create, Esc to cancel");
  p.key("Enter");      // another try clears the old line
  assert.equal(p.alert(), undefined);
  await c.reply({ ok: false });
  assert.equal(p.alert(), "could not create the project");
});

test("Esc in name mode goes back to search with the text kept; a second Esc closes", async (t) => {
  const c = creator(), p = await open(t, { onCreate: c.onCreate });
  p.type("x"); p.key("Enter"); p.key("Enter");
  await c.reply({ ok: false, error: "no" });
  p.key("Escape");
  assert.equal(p.open(), true);
  assert.equal(p.input.getAttribute("placeholder"), "Search projects");
  assert.equal(p.input.getAttribute("maxlength"), null);
  assert.equal(p.input.value, "x");
  assert.equal(p.alert(), undefined);
  assert.equal(p.hint(), undefined);
  assert.equal(p.box.querySelector(".ppk-list").hidden, false);
  p.key("Escape");
  assert.equal(p.open(), false);
});

test("Esc away from the field in name mode goes back too, and does not close the box", async (t) => {
  const p = await open(t, { onCreate: creator().onCreate });
  p.rows()[0].click();
  dom.key(document.body, "Escape");
  assert.equal(p.open(), true);
  assert.equal(p.input.getAttribute("placeholder"), "Search projects");
  dom.key(document.body, "Escape");
  assert.equal(p.open(), false);
});

test("closed while creating: the chat still moves when the create works", async (t) => {
  const c = creator(), p = await open(t, { onCreate: c.onCreate });
  p.type("fresh"); p.key("Enter"); p.key("Enter");
  p.close();
  await c.reply({ ok: true, project: { name: "fresh" } });
  assert.deepEqual(p.picked, ["fresh"]);
});

test("another project picked while creating wins", async (t) => {
  const c = creator(), p = await open(t, { onCreate: c.onCreate });
  p.type("fresh"); p.key("Enter"); p.key("Enter");
  p.key("Escape");
  p.type("demo"); p.key("Enter");
  await c.reply({ ok: true, project: { name: "fresh" } });
  assert.deepEqual(p.picked, ["demo-app"]);
});

test("without onCreate there is no + New project row", async (t) => {
  const p = await open(t);
  assert.equal(p.box.querySelector(".ppk-new"), null);
  assert.deepEqual(p.rows().map((r) => r.textContent), ["notes✓", "demo-app"]);
});

test("the sidebar hands the picker its one create path, and the list can be hidden", () => {
  assert.match(src("ui/sidebarRows.js"), /onCreate: sb\.createProject/);
  assert.match(src("ui/sidebar.js"), /const sb = \{[^\n]*\bcreateProject\b/);
  assert.match(src("components.css"), /\.ppk-list\[hidden\] \{ display: none; \}/);
});
