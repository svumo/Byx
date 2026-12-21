"use strict";
// R21 (spec 6.16, concept #states "Empty and error"): every empty and error state in today's words, drawn in its place. The pure helpers
// (lib/earlierChats.js sidebarEmptyNote, lib/mentionData.js EMPTY_TEXT, lib/libraryView.js EMPTY, lib/connState.js, lib/linkedServers.js linkText) and the
// places themselves in the mini DOM (test/helpers/mini-dom.js): the sidebar's Chats note, the empty Fleet, the socket-lost banner over every screen.
// No private trace in any of them (spec 4). Neutral fixture data only.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const gate = require("./helpers/private-gate.js");

const ROOT = path.join(__dirname, "..");
const lib = (f) => import(pathToFileURL(path.join(ROOT, "web", "src", f)).href);
const src = (f) => fs.readFileSync(path.join(ROOT, "web", "src", f), "utf8");
const click = (n) => n.dispatchEvent(dom.makeEvent("click"));

// What the sidebar and Fleet need beyond the mini DOM: storage, window listeners, computed style, animation frames, fetch and location.
function browserBits() {
  const store = {};
  const prev = { localStorage: globalThis.localStorage, addEventListener: globalThis.addEventListener, getComputedStyle: globalThis.getComputedStyle, requestAnimationFrame: globalThis.requestAnimationFrame, fetch: globalThis.fetch, location: globalThis.location };
  globalThis.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
  globalThis.addEventListener = () => {};
  globalThis.getComputedStyle = () => ({ paddingTop: "0" });
  globalThis.requestAnimationFrame = () => 0;
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true }), headers: { get: () => "" } });
  globalThis.location = { hash: "#/fleet", href: "http://localhost/v2/#/fleet", origin: "http://localhost", pathname: "/v2/" };
  const doc = globalThis.document;
  if (doc && !doc.__r21) {
    doc.__r21 = true;
    const ce = doc.createElement.bind(doc);
    doc.createElement = (t) => { const e = ce(t); if (!e.style.setProperty) e.style.setProperty = (k, v) => { e.style[k] = v; }; if (!e.select) e.select = () => {}; if (!e.blur) e.blur = () => {}; return e; };
    const proto = Object.getPrototypeOf(ce("div"));
    if (proto && !proto.replaceChildren) proto.replaceChildren = function (...kids) { while (this.childNodes.length) this.childNodes[0].remove(); this.append(...kids); };
  }
  return { store, restore() { for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; } } };
}

const sidebarState = (ctx, o = {}) => ({ route: { dest: "sessions", id: "" }, sessions: [], projects: [], servers: [], earlierChats: [], sidebar: { collapsed: [], order: [] }, account: "alice",
  mode: ctx.mode, linked: ctx.linked, gate: ctx, mux: null, termMax: 0, conn: "open", ...o });
async function sidebarOf(ctx, o) {
  const bits = browserBits();
  try {
    const { createSidebar } = await lib("ui/sidebar.js");
    const st = sidebarState(ctx, o);
    const sb = createSidebar({ store: { get: () => st }, nav() {}, newChat() {}, refreshLists() {}, setLayout() {}, createProject() {}, extraNav: [] });
    sb.draw(st); return sb.el;
  } finally { bits.restore(); }
}
const fleetState = (ctx) => ({ route: { dest: "fleet" }, conn: "open", mode: ctx.mode, linked: ctx.linked, features: ctx.features, gate: ctx, projects: [], servers: [], switching: false, machines: [],
  terms: { available: true, terminals: [], outside: [], capacity: { running: 0, max: 8 } }, synced: { devices: [], records: [] } });
async function fleetOf(ctx) {
  const bits = browserBits();
  try {
    const { createFleet } = await lib("ui/fleet.js");
    const st = fleetState(ctx);
    const f = createFleet({ ws: null, getState: () => st, nav() {}, refreshTerms: async () => true, refreshLists() {}, refreshSynced() {} });
    f.update(st);
    const tab = f.el.querySelectorAll(".fl-tabs [role=tab]").find((b) => b.firstChild && b.firstChild.textContent === "Agents");      // the empty state is the Agents tab's (Machines always has this machine)
    tab.dispatchEvent(dom.makeEvent("click")); return f.el;
  } finally { bits.restore(); }
}

test("sidebar: no chats says No chats yet. Start one with New chat. in the Chats section; a search with no result says Nothing matches <query>", async () => {
  const { sidebarEmptyNote } = await lib("lib/earlierChats.js");
  assert.equal(sidebarEmptyNote({}), "No chats yet. Start one with New chat.", "New chat replaces New session everywhere (spec 6.1, 6.16)");
  assert.equal(sidebarEmptyNote({ q: "barbers invoice" }), "Nothing matches barbers invoice");
  assert.equal(sidebarEmptyNote({ heads: 1 }), "", "a chat: no note");
  assert.equal(sidebarEmptyNote({ earlier: 2 }), "", "an earlier chat: no note");
  for (const r of await gate.matrix((ctx) => sidebarOf(ctx))) {
    const note = r.el.querySelector(".sbe");
    assert.ok(note, r.name + ": the note is drawn"); assert.equal(note.textContent, "No chats yet. Start one with New chat.");
    await gate.assertNoTrace(r, "empty sidebar (" + r.name + ")", r.ctx);
  }
});

test("@ menu and Attach › Projects: No projects found", async () => {
  const { EMPTY_TEXT } = await lib("lib/mentionData.js");
  assert.equal(EMPTY_TEXT.project, "No projects found");
  assert.ok(src("ui/attachPicker.js").includes('project: "No projects found"'), "the Attach sheet's Projects tab uses the same words");
  assert.ok(src("ui/attachPicker.js").includes('"Nothing matches " + q'), "a search in the Attach sheet with no result");
});

test("Fleet with nothing running: No agents yet, the one sentence, and New chat (a fresh draft); no private trace in any gate case", async () => {
  dom.install();
  for (const r of await gate.matrix((ctx) => fleetOf(ctx))) {
    const e = r.el.querySelector(".empt");
    assert.ok(e, r.name + ": the empty state");
    assert.equal(e.querySelector("b").textContent, "No agents yet");
    assert.equal(e.querySelector("p").textContent, "Start a chat or a terminal and it shows up here.");
    const a = e.querySelector("a.btn.pri");
    assert.equal(a.textContent, "New chat"); assert.equal(a.getAttribute("href"), "#/new");
    await gate.assertNoTrace(r, "empty Fleet (" + r.name + ")", r.ctx);
  }
});

test("Library empty: No skills found on this machine. and The prompt library is empty or not installed.; a search says Nothing matches <query>", async () => {
  const { EMPTY } = await lib("lib/libraryView.js");
  assert.equal(EMPTY.skills, "No skills found on this machine.");
  assert.equal(EMPTY.prompts, "The prompt library is empty or not installed.");
  assert.ok(src("ui/library.js").includes('byxText("Nothing matches " + q.trim())'));
});

test("socket lost: lost from the first close until the socket opens again; the first connecting is not lost and a retry does not blink", async () => {
  const { nextConnLost, connBannerText, CONN_LOST } = await lib("lib/connState.js");
  assert.equal(CONN_LOST, "Not connected to the server. Try again in a moment.");
  let lost = false; const seen = [];
  for (const s of ["connecting", "open", "closed", "connecting", "closed", "connecting", "open"]) { lost = nextConnLost(lost, s); seen.push(lost); }
  assert.deepEqual(seen, [false, false, true, true, true, true, false]);
  assert.equal(nextConnLost(undefined, "connecting"), false, "start-up");
  assert.equal(nextConnLost(false, "closed"), true, "the engine was down when the page opened");
  assert.equal(connBannerText(true), CONN_LOST); assert.equal(connBannerText(false), "");
});

test("socket lost: the error banner over every screen, an alert drawn once; it goes when the socket is back", async (t) => {
  const restore = dom.install(); t.after(restore);
  const { createConnBar } = await lib("ui/connBar.js");
  const bar = createConnBar();
  bar.update({ connLost: false });
  assert.equal(bar.el.hidden, true); assert.equal(bar.el.querySelector(".banner"), null);
  bar.update({ connLost: true });
  const b = bar.el.querySelector(".banner");
  assert.equal(bar.el.hidden, false); assert.ok(b); assert.equal(b.dataset.kind, "e"); assert.equal(b.getAttribute("role"), "alert");
  assert.equal(gate.visibleText(b), "Not connected to the server. Try again in a moment.");
  bar.update({ connLost: true });
  assert.equal(bar.el.querySelector(".banner"), b, "a store update that changed nothing keeps the same alert (read out once)");
  bar.update({ connLost: false });
  assert.equal(bar.el.hidden, true); assert.equal(bar.el.querySelector(".banner"), null);
  for (const r of await gate.matrix(() => { const x = createConnBar(); x.update({ connLost: true }); return x.el; })) await gate.assertNoTrace(r, "socket-lost banner (" + r.name + ")", r.ctx);
  const app = src("app.js");
  assert.match(app, /connLost: nextConnLost\(store\.get\(\)\.connLost, conn\)/, "app.js sets the flag from the socket state");
  assert.ok(app.includes("main.replaceChildren(connBar.el, linkBar.el, phoneTabs.el, views[key].el)"), "the bar stays above whichever screen is shown (with the link-request banner under it, ui/linkBar.js)");
  assert.match(app, /function render\(st\) \{\s*connBar\.update\(st\);/, "every render updates it");
  assert.match(src("shell.css"), /\.conn-bar \{ flex: none; \}/, "it takes its own height; the screen keeps the rest of the column");
});

test("a Linked Server it cannot reach: Linked · can't reach it now", async () => {
  const { linkText } = await lib("lib/linkedServers.js");
  assert.equal(linkText({ state: "linked", status: "offline", name: "Your Server" }), "Linked · can't reach it now");
  assert.equal(linkText({ state: "linked", status: "connected", name: "Your Server" }), "Linked · connected");
});

test("no em dashes and no New session left in the empty and error words", () => {
  for (const f of ["lib/earlierChats.js", "lib/connState.js", "ui/connBar.js", "ui/fleet.js", "lib/libraryView.js", "lib/mentionData.js"]) {
    const s = src(f).split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*\*)/.test(l)).join("\n");
    assert.ok(!s.includes("\u2014"), f + ": no em dash");
  }
  assert.ok(!/"New session"/.test(src("ui/fleet.js")), "Fleet's empty state says New chat");
  assert.ok(!/New session\./.test(src("lib/earlierChats.js").replace(/\/\/.*$/gm, "")), "the sidebar note says New chat");
});
