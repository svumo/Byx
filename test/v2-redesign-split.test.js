"use strict";
// R12 (spec 6.4, concept #split): the split view and the tab "+" popover. Pure rules in web/src/lib/mux.js (Recent list, Open in this window, window meta,
// each window keeping its own panel tab), the popover in ui/quickNew.js (list, keyboard, focus return, the quick start form and what Start sends), the
// window chrome in ui/mux.js and split.css (header, focus border, panel tab keyboard, windows stacked below 1100 px), and the private gate on the popover.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const gate = require("./helpers/private-gate.js");
const { fakeSession } = require("./helpers/fake-session");

const ROOT = path.join(__dirname, "..");
const imp = (f) => import(pathToFileURL(path.join(ROOT, "web", "src", f)).href);
const src = (f) => fs.readFileSync(path.join(ROOT, "web", "src", f), "utf8").replace(/\r\n/g, "\n");   // a Windows checkout has CRLF; the regexes below match LF
const NOW = 1795600000000;
const row = (id, cstatus, ago, extra = {}) => ({ id, name: "Chat " + id, cwd: "/home/demo/projects/demo-app", cstatus, lastAt: NOW - ago * 60000, started: NOW - 3600000, acc: "work", project: "demo-app", alive: cstatus !== "stopped", running: cstatus === "running", ...extra });
const PROJECTS = [{ name: "demo-app", path: "/home/demo/projects/demo-app" }, { name: "notes", path: "/home/demo/projects/notes" }];

function withDom(t) {
  const restore = dom.install();
  const P = Object.getPrototypeOf(document.createElement("div")), added = [];
  const def = (k, v) => { if (!(k in P)) { P[k] = v; added.push(k); } };
  def("closest", function (sel) { for (let n = this; n && n.nodeType === 1; n = n.parentNode) if (n.matches(sel)) return n; return null; });
  def("contains", function (x) { for (let n = x; n; n = n.parentNode) if (n === this) return true; return false; });
  def("replaceChildren", function (...k) { this.textContent = ""; this.append(...k); });
  def("value", "");
  const ce = document.createElement;
  document.createElement = (tag) => { const e = ce(tag); e.style.setProperty = function (k, v) { this[k] = v; }; return e; };      // custom properties (a dot's --pc)
  const prev = globalThis.localStorage, store = {};
  globalThis.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
  t.after(() => { for (const k of added) delete P[k]; globalThis.localStorage = prev; restore(); });
}
const press = (k, init) => dom.key(document.activeElement, k, init);
function fakeBus() { const ls = {}; return { on: (type, f) => { (ls[type] = ls[type] || []).push(f); return () => { ls[type] = ls[type].filter((x) => x !== f); }; }, emit: (type, m) => (ls[type] || []).slice().forEach((f) => f(m)) }; }

test("popRecent: chats not open in a window, needs-you first, then working, then the rest newest first; at most 6, with the word or time", async () => {
  const M = await imp("lib/mux.js");
  const list = [row("t1", "idle", 1), row("t2", "running", 9), row("t3", "needs_you", 30), row("t4", "idle", 5), row("t5", "stopped", 2), row("t6", "running", 3)];
  const out = M.popRecent(list, ["t1"], { now: NOW });
  assert.deepEqual(out.map((r) => r.id), ["t3", "t6", "t2", "t5", "t4"], "t1 is open already; needs you, then working (newest first), then the rest by time");
  assert.deepEqual(out.slice(0, 2).map((r) => r.when), ["needs you", "working"]);
  assert.equal(out[0].title, "Chat t3"); assert.equal(out[0].s.id, "t3");
  assert.equal(M.POP_RECENT, 6);
  const many = Array.from({ length: 11 }, (_, i) => row("t" + (20 + i), "idle", i));
  assert.equal(M.popRecent(many, [], { now: NOW }).length, 6, "the concept's six");
  assert.deepEqual(M.popRecent(null), []); assert.deepEqual(M.popRecent([null, { name: "no id" }]), []);
});

test("openTab: Open puts the chat in this window as a tab; from one chat on screen it makes one window holding both", async () => {
  const M = await imp("lib/mux.js");
  const one = M.openTab(M.emptyMux(), "t2", "t1");
  assert.deepEqual(M.groupsOf(one).map((g) => [g.chats, g.active]), [[["t1", "t2"], "t2"]]); assert.equal(one.focus, "t2"); assert.equal(M.isMulti(one), true);
  let m = M.open(M.emptyMux(), "t4", "t1");
  m = M.openTab(m, "t7", "t4", "t1");
  assert.deepEqual(M.groupsOf(m).map((g) => g.chats), [["t1", "t7"], ["t4"]], "into the window holding t1, not the focused one");
  assert.deepEqual(M.groupsOf(M.openTab(m, "t8", "t1")).map((g) => g.chats), [["t1", "t7", "t8"], ["t4"]], "no window named: the focused one (t7's)");
  assert.equal(M.openTab(M.emptyMux(), "t1", "t1").ids.length, 0, "the chat on screen itself: nothing to do");
  assert.equal(M.openTab(M.emptyMux(), "nope", "t1").ids.length, 0);
});

test("each window keeps its own panel tab: a tab chosen in one window leaves the others alone, survives a tab switch, a close elsewhere and a reload", async () => {
  const M = await imp("lib/mux.js");
  let m = M.open(M.emptyMux(), "t2", "t1"); m = M.addTab(m, "t3", "t1");      // windows: [t1, t3 (showing)] and [t2]
  m = M.setTab(m, "t3", "files"); m = M.setTab(m, "t2", "web");
  assert.equal(M.tabOf(m, "t3"), "files"); assert.equal(M.tabOf(m, "t2"), "web"); assert.equal(M.tabOf(m, "t1"), "chat");
  m = M.activate(m, "t1"); assert.equal(M.tabOf(m, "t1"), "chat", "the other chat of that window has its own tab");
  m = M.activate(m, "t3"); assert.equal(M.tabOf(m, "t3"), "files", "and t3's comes back with it");
  assert.equal(M.tabOf(m, "t2"), "web", "the other window was not touched");
  const back = M.readMux(M.saveMux(m)); assert.deepEqual(back.tabs, { t3: "files", t2: "web" }, "saved per browser");
  const r = M.closeTab(m, "t1").mux; assert.equal(M.tabOf(r, "t2"), "web"); assert.equal(M.tabOf(r, "t3"), "files");
  assert.equal(M.setTab(m, "t2", "nonsense"), m, "only the six tabs");
  assert.deepEqual(M.WIN_TABS.map((t) => t[1]), ["Chat", "Overview", "Browser", "Chats", "Files"]);
});

test("winMeta: the window's project tag and account chip (a chat outside every project shows its folder)", async () => {
  const M = await imp("lib/mux.js"), A = await imp("lib/accounts.js"), P = await imp("lib/projColor.js");
  A.setAccounts([{ id: "work", kind: "claude", color: "#5db8ff" }, { id: "alice", kind: "claude", color: "#ff8fb1", default: true }]);
  P.setProjectColors({}, PROJECTS);
  const m = M.winMeta({ id: "t1", cwd: "/home/demo/projects/demo-app", project: "demo-app", account: "work" });
  assert.equal(m.project.name, "demo-app"); assert.ok(m.project.color); assert.deepEqual(m.account, { id: "work", color: "#5db8ff" });
  assert.equal(M.winMeta({ id: "t2", cwd: "/tmp/scratch", acc: "alice" }).project.name, "scratch");
  assert.equal(M.winMeta({ id: "t3", cwd: "/x", account: "alice" }).account.id, "alice");
  assert.deepEqual(M.winMeta(null), { project: null, account: null });
  assert.equal(M.winMeta({ id: "t4", cwd: "" }).account, null);
});

test("newChatMessage: the quick start form's permission mode (plan wins; default when none)", async () => {
  const N = await imp("lib/newChatModels.js");
  assert.equal(N.newChatMessage({ account: "work", kind: "claude", model: "opus", permission: "acceptEdits" }).permissionMode, "acceptEdits");
  assert.equal(N.newChatMessage({ account: "work", kind: "claude", model: "opus", permission: "acceptEdits", plan: true }).permissionMode, "plan");
  assert.equal(N.newChatMessage({ account: "work", kind: "claude", model: "opus" }).permissionMode, "default");
  assert.equal(N.newChatMessage({ account: "work", kind: "claude", model: "opus" }).text, undefined, "the first message is optional");
});

async function openPop(t, { rows, sent = [], ok = true, winAccount = "" } = {}) {
  const Q0 = await imp("ui/quickNew.js"); t.after(() => Q0.closeQuickNew());      // before the DOM goes (hooks run in order)
  withDom(t);
  const A = await imp("lib/accounts.js"); A.setAccounts([{ id: "work", kind: "claude", color: "#5db8ff", default: true }, { id: "alice", kind: "claude", color: "#ff8fb1" }]);
  const M = await imp("lib/mux.js"), Q = await imp("ui/quickNew.js");
  const anchor = document.createElement("button"); anchor.textContent = "+"; document.body.append(anchor); anchor.focus();
  const calls = [], bus = fakeBus();
  const state = { projects: PROJECTS, termModes: ["plan", "acceptEdits", "default"] };
  const list = rows || M.popRecent([row("t2", "needs_you", 3), row("t3", "running", 1), row("t4", "idle", 9)], ["t1"], { now: NOW });
  const opts = { ws: { send: (m) => { if (m.type !== "v2_models") sent.push(m); return ok; } }, bus,      // the form also asks for the account's model list
    getState: () => state, rows: list, project: "/home/demo/projects/demo-app", account: winAccount,
    onOpen: (id) => calls.push(["open", id]), onBeside: (id) => calls.push(["beside", id]), onStarted: (id, b) => calls.push(["started", id, b]) };
  const pop = Q.openAttachPopover(anchor, opts);
  return { pop, anchor, calls, bus, sent, Q, opts };
}

test("popover list: Create new chat first, Recent rows with Open and Beside; arrows move, Enter opens here, Esc closes and focus goes back to +", async (t) => {
  const { pop, anchor, calls, Q, opts } = await openPop(t);
  const el = pop.el;
  assert.ok(el.classList.contains("pop") && el.classList.contains("tpop")); assert.equal(el.getAttribute("role"), "dialog");
  const txt = gate.visibleText(el);
  assert.ok(txt.includes("Create new chat") && txt.includes("Opens in this window") && txt.includes("Recent"), txt);
  const rowsEl = el.querySelectorAll(".tp-row");
  assert.deepEqual(rowsEl.map((r) => r.dataset.row), ["t2", "t3", "t4"]);
  assert.ok(gate.visibleText(rowsEl[0]).includes("demo-app") && gate.visibleText(rowsEl[0]).includes("needs you"), "project tag and the word");
  assert.equal(document.activeElement, el.querySelector(".tp-new"), "focus starts on Create new chat");
  press("ArrowDown"); assert.equal(document.activeElement, rowsEl[0]);
  press("ArrowDown"); assert.equal(document.activeElement, rowsEl[1]);
  press("ArrowUp"); press("ArrowUp"); assert.equal(document.activeElement, el.querySelector(".tp-new"));
  press("ArrowUp"); assert.equal(document.activeElement, rowsEl[2], "wraps to the last row");
  press("Home"); assert.equal(document.activeElement, el.querySelector(".tp-new")); press("End"); assert.equal(document.activeElement, rowsEl[2]);
  press("Enter"); assert.deepEqual(calls, [["open", "t4"]], "Enter on a row opens it in this window"); assert.equal(Q.quickNewOpen(), null, "and closes the popover");
  // Beside, then Escape and the focus return
  const p2 = Q.openAttachPopover(anchor, opts);
  p2.el.querySelectorAll(".tp-row")[1].querySelectorAll("button")[1].click();
  assert.deepEqual(calls[1], ["beside", "t3"]);
  const p3 = Q.openAttachPopover(anchor, opts); assert.ok(p3);
  press("Escape"); assert.equal(Q.quickNewOpen(), null); assert.equal(document.activeElement, anchor, "Escape gives focus back to the +");
  assert.equal(document.body.querySelectorAll(".tpop").length, 0);
  Q.openAttachPopover(anchor, opts); assert.equal(Q.openAttachPopover(anchor, opts), null, "a second press on the same + closes it"); assert.equal(Q.quickNewOpen(), null);
});

test("popover with nothing to open says so; the popover carries no private trace (spec 4)", async (t) => {
  const { pop } = await openPop(t, { rows: [] });
  assert.ok(gate.visibleText(pop.el).includes("No other chats to open"));
  for (const w of ["Workflow", "Tasks", "Move to another account", "/btw", "5h", "usage"]) assert.ok(!gate.visibleText(pop.el).includes(w), "no " + w);
  pop.el.querySelector(".tp-new").click();
  const txt = gate.visibleText(pop.el);
  for (const w of ["Workflow", "Tasks", "Move to another account", "/btw", "5h", "usage"]) assert.ok(!txt.includes(w), "form: no " + w);
});

test("quick start form: Agent | Plan, Model, Permissions, Project and Account pickers, an optional first message; Start opens here, Start beside in a window of its own", async (t) => {
  const sent = [];
  const { pop, calls, bus, Q } = await openPop(t, { sent });
  pop.el.querySelector(".tp-new").click();
  const el = pop.el, txt = gate.visibleText(el);
  for (const w of ["New chat", "Agent", "Plan", "Model", "Permissions", "Project", "Account", "Start beside", "Start"]) assert.ok(txt.includes(w), w + " in " + txt);
  assert.equal(document.activeElement, el.querySelector(".tp-ta"), "focus goes to the first message");
  assert.equal(el.querySelector(".tp-ta").getAttribute("placeholder"), "First message (optional)");
  const pk = el.querySelectorAll(".pkb");
  assert.deepEqual(pk.map((b) => b.getAttribute("aria-label").split(":")[0]), ["Model", "Permissions", "Project", "Account"]);
  assert.ok(pk[2].getAttribute("aria-label").includes("demo-app"), "the window's project is the default");
  assert.ok(!gate.visibleText(el).includes("Bypass"), "bypass only when the server offers it");
  // Start (no first message): the same v2_term_create as New chat, in this window
  const go = el.querySelectorAll(".tp-acts button");
  assert.deepEqual(go.map((b) => b.textContent), ["Start beside", "Start"]);
  go[1].click();
  assert.equal(sent.length, 1); assert.equal(sent[0].type, "v2_term_create"); assert.equal(sent[0].cwd, "/home/demo/projects/demo-app"); assert.equal(sent[0].account, "work");
  assert.equal(sent[0].permissionMode, "default"); assert.equal(sent[0].name, "New chat"); assert.equal(sent[0].text, undefined);
  bus.emit("v2_term_created", { type: "v2_term_created", rid: sent[0].rid, terminal: { id: "t9" } });
  assert.deepEqual(calls, [["started", "t9", false]]); assert.equal(Q.quickNewOpen(), null);
});

test("quick start form: Start beside, Plan, Back to the list, and a failure said in the box", async (t) => {
  const sent = [];
  const { pop, calls, bus, anchor, Q, opts } = await openPop(t, { sent, winAccount: "alice" });
  pop.el.querySelector(".tp-new").click();
  pop.el.querySelector(".tp-back").click();
  assert.ok(pop.el.querySelector(".tp-new"), "Back shows the list again"); assert.equal(document.activeElement, pop.el.querySelector(".tp-new"));
  pop.el.querySelector(".tp-new").click();
  const seg = pop.el.querySelectorAll(".seg button"); seg[1].click();      // Plan
  const ta = pop.el.querySelector(".tp-ta"); ta.value = "Check the layout at 1280";
  pop.el.querySelectorAll(".tp-acts button")[0].click();
  assert.equal(sent[0].permissionMode, "plan"); assert.equal(sent[0].text, "Check the layout at 1280"); assert.equal(sent[0].account, "alice", "the window's account is the first choice");
  bus.emit("v2_term_error", { type: "v2_term_error", rid: sent[0].rid, error: "No room for another terminal" });
  assert.ok(gate.visibleText(pop.el).includes("No room for another terminal")); assert.equal(Q.quickNewOpen() !== null, true, "the box stays to try again");
  pop.el.querySelectorAll(".tp-acts button")[0].click();
  bus.emit("v2_term_created", { type: "v2_term_created", rid: sent[1].rid, terminal: { id: "t8" } });
  assert.deepEqual(calls, [["started", "t8", true]]);
  // not connected
  const p2 = Q.openAttachPopover(anchor, { ...opts, ws: { send: () => false } }); p2.el.querySelector(".tp-new").click();
  p2.el.querySelectorAll(".tp-acts button")[1].click();
  assert.ok(gate.visibleText(p2.el).includes("Not connected"));
});

test("window chrome: header with the hint, Attach a chat and Exit split; panel tabs with arrow keys and the project tag and account chip; focus border; stacked below 1100 px", async () => {
  const mx = src("ui/mux.js"), css = src("split.css"), app = src("app.js");
  assert.ok(mx.includes('"Split view"') && mx.includes("drag a tab or a window onto any side of another to rearrange") && mx.includes('"Attach a chat"') && mx.includes('"Exit split"'));
  assert.ok(mx.includes("cb.onTabAdd(e.currentTarget, mux.focus)"), "+ Attach a chat opens the popover for the focused window");
  assert.ok(mx.includes('role: "tablist", "aria-label": "What this window shows"') && mx.includes("ArrowRight: 1, ArrowLeft: -1, Home:") && mx.includes('tabindex: t === tab ? "0" : "-1"'), "the panel tabs are a tab list with arrow keys");
  assert.ok(mx.includes("winMeta(") && mx.includes("ptag(m.project.name") && mx.includes("acct(m.account.id"), "the project tag and account chip");
  assert.match(css, /^\.mwin--focus \{ border-color: color-mix\(in srgb, var\(--acc\) 35%, var\(--line2\)\); \}/m, "the focused window: a faint accent tint, not the full accent");
  assert.match(css, /^\.mux-grid \{[^\n]*padding: 6px; background: var\(--bg2\)/m);
  assert.match(css, /^\.mwin \{[^\n]*border: 1px solid var\(--line\); border-radius: 10px/m);
  assert.match(css, /@media \(max-width: 1099px\) \{\n  \.mux-grid \{ display: block;/);
  assert.match(css, /@media \(max-width: 599px\) \{ \.mux \{ display: none; \} \}/);
  assert.ok(app.includes('matchMedia("(max-width: 599px)")') && app.includes("phone: muxOff.matches,"), "the split shows from 600 px up");
  const S = await imp("lib/showing.js"), X = await imp("lib/mux.js"), st = { route: { dest: "sessions", id: "t2" }, mux: X.open(X.emptyMux(), "t2", "t1"), v2terms: [{ id: "t1" }, { id: "t2" }], termsLoaded: true, panelTabs: { def: [], chats: {} } };
  assert.equal(S.whatShows(st, { prevRouteId: "t2", phone: false }).key, "mux"); assert.equal(S.whatShows(st, { prevRouteId: "t2", phone: true }).key, "term", "under 600 px: the one chat the route names");
  assert.ok(app.includes("openAttachPopover(anchor,") && app.includes("popRecent(chatRows(st), taken)") && app.includes("onOpen: (id) => openHere(id, into)") && app.includes("onState: (fn) => store.subscribe(fn)"), "the + is the new popover, and its form hears when a Server drops");
  for (const sel of [".tp-new", ".tp-row", ".tp-pkg", ".tp-pk", ".tp-ta", ".tp-acts", ".mmeta", ".mwin-tl", ".mux-acts"]) assert.ok(css.includes(sel + " {"), "rule for " + sel);
  assert.match(css, /@media \(max-width: 899px\) \{\n  \.ctab \{ height: 44px; \}\n  \.mwin-tabs \.mtab \{ min-height: 44px; min-width: 44px; \}/, "44 px tabs on touch widths");
  assert.ok(!/#[0-9a-f]{3,8}\b/i.test(css), "no colour outside tokens.css");
});

test("quick start form on a Linked Server: the Server's own account, model and permission pickers (off until its list arrives, the same Claude-only rules and per-Server picks as New chat), and Start sends them", async (t) => {
  const { pop, anchor, Q, opts } = await openPop(t);
  Q.closeQuickNew();
  const A = await imp("lib/accounts.js"), N = await imp("lib/newChatModels.js");
  A.setAccounts([{ id: "alice", kind: "claude", default: true }, { id: "work", kind: "copilot" }, { id: "home", kind: "api", models: {}, modelList: ["vendor/glm-x"] }]);      // this computer's own logins named like the Server's
  t.after(() => A.setAccounts([]));
  const claude = N.modelsFor("claude");
  const origin = "https://studio.example.ts.net", mem = {}, prevLs = globalThis.localStorage;
  globalThis.localStorage = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } };
  t.after(() => { if (prevLs) globalThis.localStorage = prevLs; else delete globalThis.localStorage; });
  const machine = { id: "studio", name: "Studio", baseUrl: origin, status: "connected", level: 6, minLevel: 1, version: "1", features: [], problem: "", note: "", lastSeen: 1, sync: { mark: "off" }, sshHosts: [], projects: ["app"], colors: {}, chats: [], archived: [] };
  const state = { projects: PROJECTS, termModes: ["plan", "acceptEdits", "default"], switching: true, machines: [machine] };
  const listeners = [], s = { listed: false, accounts: [], modes: [] };
  const sess = { name: "Studio", listed: () => s.listed, dropped: () => false, accounts: () => s.accounts, modes: () => s.modes, on: (fn) => { listeners.push(fn); return () => { listeners.splice(listeners.indexOf(fn), 1); }; } };
  const asks = [], remoteStart = async (id, ask) => { asks.push([id, ask]); return { ok: true, id: "studio~t1" }; };
  const p = Q.openAttachPopover(anchor, { ...opts, getState: () => state, remoteStart, sessionOf: (id) => (id === "studio" ? sess : null) });
  p.el.querySelector(".tp-new").click();
  const pk = (label) => p.el.querySelectorAll(".pkb").find((b) => b.getAttribute("aria-label").startsWith(label + ":"));
  const choose = (label, value) => { pk(label).click(); document.body.querySelector(".menu").querySelector('[data-value="' + value + '"]').click(); };
  const optionsOf = (label) => { pk(label).click(); const o = document.body.querySelector(".menu").querySelectorAll("[role=option]").map((b) => b.getAttribute("data-value")); pk(label).click(); return o; };
  // This computer first: its own pickers
  assert.ok(!pk("Model").disabled && !pk("Permissions").disabled);
  choose("Where", "studio");
  for (const l of ["Model", "Permissions", "Account"]) assert.ok(pk(l).disabled, l + " is off until the Server's list has arrived");
  assert.match(gate.visibleText(p.el), /Waiting for Studio…/, "and the box says why");
  s.listed = true; s.accounts = [{ name: "work" }, { name: "home" }]; s.modes = ["default", "acceptEdits", "plan"]; for (const f of [...listeners]) f({ type: "v2_term_list" });
  for (const l of ["Model", "Permissions", "Account"]) assert.ok(!pk(l).disabled, l + " is on once the list has come, without closing the form");
  assert.ok(!/Waiting for/.test(gate.visibleText(p.el)));
  assert.deepEqual(optionsOf("Account"), ["work", "home"], "exactly the Server's accounts, the first one by default: " + pk("Account").getAttribute("aria-label"));
  assert.ok(pk("Account").getAttribute("aria-label").includes("work"));
  assert.deepEqual(optionsOf("Model"), claude.map((m) => m[0]), "the Claude models, although this computer's 'work' is a Copilot login");
  assert.deepEqual(optionsOf("Permissions"), ["default", "acceptEdits"], "only the Server's modes, never plan");
  // Auto follows the account: the Server lists the modes of each one, and the Permissions picker changes with the Account picker
  s.modes = ["plan", "acceptEdits", "auto", "default"]; s.accounts = [{ name: "work", modes: s.modes }, { name: "home", modes: ["plan", "acceptEdits", "default"] }]; for (const f of [...listeners]) f({ type: "v2_term_list" });
  assert.deepEqual(optionsOf("Permissions"), ["default", "acceptEdits", "auto"], "Auto for 'work'");
  choose("Permissions", "auto"); choose("Account", "home");
  assert.deepEqual(optionsOf("Permissions"), ["default", "acceptEdits"], "no Auto for 'home'"); assert.match(pk("Permissions").getAttribute("aria-label"), /Asks first/, "and the picker shows the mode the chat will start in");
  choose("Account", "work"); assert.match(pk("Permissions").getAttribute("aria-label"), /Auto/, "back on 'work': the remembered Auto");
  choose("Account", "home"); choose("Permissions", "acceptEdits"); choose("Model", claude[1][0]);
  assert.deepEqual(optionsOf("Model"), claude.map((m) => m[0]), "still the Claude models for 'home', which is a provider here");
  p.el.querySelectorAll(".tp-acts button")[1].click(); await new Promise((r) => setTimeout(r, 0));
  assert.equal(asks.length, 1); assert.equal(asks[0][0], "studio");
  assert.deepEqual([asks[0][1].account, asks[0][1].model, asks[0][1].permission, asks[0][1].plan], ["home", claude[1][0], "acceptEdits", false], "the picks shown are the picks sent");
  assert.deepEqual(JSON.parse(mem["byx.v2.newChatRemote." + origin]), { account: "home", permission: "acceptEdits", models: { home: claude[1][0] } }, "kept per Server, by its address, the same as New chat");
  // Back to This computer: its own lists again, nothing sent from the Server's picks
  Q.closeQuickNew();
  const p2 = Q.openAttachPopover(anchor, { ...opts, getState: () => state, remoteStart, sessionOf: (id) => (id === "studio" ? sess : null) });
  p2.el.querySelector(".tp-new").click();
  assert.ok(p2.el.querySelectorAll(".pkb").every((b) => !b.disabled), "a new form starts on This computer with all its pickers on");
  const pk2 = (label) => p2.el.querySelectorAll(".pkb").find((b) => b.getAttribute("aria-label").startsWith(label + ":"));
  pk2("Where").click(); document.body.querySelector(".menu").querySelector('[data-value="studio"]').click(); pk2("Where").click(); document.body.querySelector(".menu").querySelector('[data-value="local"]').click();
  assert.ok(p2.el.querySelectorAll(".pkb").every((b) => !b.disabled), "and going Server then This computer turns them back on");
  assert.ok(!/Waiting for|did not list/.test(gate.visibleText(p2.el)));
});

// The quick start form with a Linked Server, "Studio", that can drop, come back and be unlinked while the form is open. tell(): the page's state changed (app.js: the store's subscribe).
async function onStudio(t, { answer = async () => ({ ok: true, id: "studio~t1" }), sidebar = {} } = {}) {
  const sent = [], notes = [], layout = [], { Q, anchor, opts, calls, bus } = await openPop(t, { sent }); Q.closeQuickNew();
  const origin = "https://studio.example.ts.net", machine = { id: "studio", name: "Studio", baseUrl: origin, status: "connected", problem: "", sshHosts: [], projects: ["app"], chats: [] }, subs = new Set(), asks = [];
  const box = { state: { projects: PROJECTS, termModes: ["plan", "acceptEdits", "default"], switching: true, machines: [machine], sidebar }, dropped: false };
  const sess = fakeSession({ accounts: [{ name: "far" }, { name: "away" }], modes: ["plan", "default", "acceptEdits"], extra: { origin, level: () => 12, access: () => "full", dropped: () => box.dropped } });
  const openForm = () => { const pop = Q.openAttachPopover(anchor, { ...opts, notice: (n) => notes.push(n), setLayout: (x) => { layout.push(x); }, getState: () => box.state, onState: (fn) => { subs.add(fn); return () => subs.delete(fn); }, sessionOf: (id) => (id === "studio" && box.state.machines.length ? sess.session : null),
    remoteStart: (id, ask) => { asks.push([id, ask]); return answer(); } }); pop.el.querySelector(".tp-new").click(); return pop; };
  let p = openForm();
  const pk = (label) => p.el.querySelectorAll(".pkb").find((b) => (b.getAttribute("aria-label") || "").startsWith(label + ":"));
  const choose = (label, value) => { pk(label).click(); document.body.querySelector(".menu").querySelector('[data-value="' + value + '"]').click(); };
  const tell = (patch) => { box.state = { ...box.state, ...patch }; for (const f of [...subs]) f(box.state); };
  const model = p.el.querySelectorAll(".pkb").find((b) => (b.getAttribute("aria-label") || "").startsWith("Model:")), three = () => [model, pk("Permissions"), pk("Account")];
  return { get p() { return p; }, reopen() { p = openForm(); }, close: () => p.el.querySelector(".tp-x").click(), ta: () => p.el.querySelector(".tp-ta"), label: (l) => pk(l).getAttribute("aria-label").replace(l + ": ", ""), notes, layout, bus, sess, Q, pk, choose, model, three, sent, asks, calls, subs, machine, msg: () => p.el.querySelector(".tp-msg").textContent, go: () => p.el.querySelectorAll(".tp-acts button")[1].click(), tell,
    drop() { box.dropped = true; sess.set({ listed: false }); tell({ machines: [{ ...machine, status: "reconnecting" }] }); }, back() { box.dropped = false; sess.set({ listed: true }); tell({ machines: [machine] }); } };
}
const NOT_LINKED = "That Server is no longer linked. Pick where the chat runs.";

test("quick start form: the picked Linked Server is unlinked while the form is open: Start is refused and starts nothing here; picking This computer starts there", async (t) => {
  for (const [what, gone] of [["unlinked", { machines: [] }], ["Server switching went off", { switching: false, machines: [] }]]) {
    const r = await onStudio(t); r.choose("Where", "studio"); r.tell(gone);
    assert.equal(r.msg(), NOT_LINKED, what + ": said before Start is pressed"); assert.ok(r.three().every((b) => b.disabled), "its pickers are off");
    assert.match(r.pk("Where").getAttribute("aria-label"), /Studio/, "Where stays on what was picked");
    r.go(); assert.deepEqual([r.sent, r.asks, r.calls], [[], [], []], what); assert.equal(r.msg(), NOT_LINKED); assert.ok(r.p.el.querySelector(".tp-msg").classList.contains("err"));
    r.choose("Where", "local"); assert.equal(r.msg(), "", "the refusal goes with the pick"); assert.ok(r.three().every((b) => !b.disabled));
    r.go(); assert.equal(r.sent.length, 1); assert.equal(r.sent[0].account, "work"); r.Q.closeQuickNew();
  }
  // nothing told the form (the state changed as Start was pressed): refused all the same
  const r = await onStudio(t); r.choose("Where", "studio"); r.subs.clear(); r.tell({ machines: [] }); r.go(); assert.deepEqual([r.sent, r.asks], [[], []]); assert.equal(r.msg(), NOT_LINKED);
});

test("quick start form: the picked Linked Server drops: its pickers go off and say so, never this computer's model, and come back with it", async (t) => {
  const r = await onStudio(t); localStorage.setItem("byx.v2.model.account.work", "haiku"); r.choose("Where", "studio"); assert.match(r.model.textContent, /Sonnet/);
  r.drop(); assert.ok(r.three().every((b) => b.disabled)); assert.match(r.model.textContent, /Not connected/); assert.equal(r.msg(), "Studio is not connected");
  const L = await imp("lib/modelList.js"); L.putList("", { type: "v2_models", account: "work", source: "tool", fetchedAt: 1, ...LISTS.claude }); t.after(() => L.forgetLists());
  assert.match(r.model.textContent, /Not connected/, "nor when a list of this computer's arrives");
  r.back(); assert.ok(r.three().every((b) => !b.disabled)); assert.match(r.model.textContent, /Sonnet/); assert.equal(r.msg(), "");
  r.Q.closeQuickNew(); assert.equal(r.subs.size, 0, "a closed form follows nothing");
});

test("quick start form: the Server drops while a start waits: the box keeps saying how the start goes, then how it ended", async (t) => {
  let done; const r = await onStudio(t, { answer: () => new Promise((res) => { done = res; }) }); r.choose("Where", "studio"); r.go(); assert.equal(r.msg(), "Starting on Studio…");
  r.drop(); assert.equal(r.msg(), "Starting on Studio…"); assert.ok(r.model.disabled);
  done({ ok: false, error: "Lost the connection" }); await new Promise((res) => setTimeout(res, 0)); assert.equal(r.msg(), "Lost the connection");
  r.back(); assert.equal(r.msg(), "Lost the connection"); assert.ok(!r.model.disabled);
});

test("quick start form: closed while a start on a Linked Server waits: the chat that started is not opened", async (t) => {
  let done; const r = await onStudio(t, { answer: () => new Promise((res) => { done = res; }) }); r.choose("Where", "studio"); r.go(); assert.equal(r.asks.length, 1);
  r.p.el.querySelector(".tp-x").click(); done({ ok: true, id: "studio~t1" }); await new Promise((res) => setTimeout(res, 0)); assert.deepEqual(r.calls, []);
});

const later = () => new Promise((res) => setTimeout(res, 0));
const KEPT = " Your message is kept: press + and Create new chat.";

test("quick start form: closed while a start here waits, and it fails: a notice gives the reason, and the next form has the message and every pick again", async (t) => {
  const r = await onStudio(t, { sidebar: { spaces: ["s\ta\tWork"] } });
  r.ta().value = "fix the login"; r.choose("Account", "alice"); r.choose("Permissions", "acceptEdits"); r.choose("Project", "/home/demo/projects/notes"); r.choose("Space", "a"); r.p.el.querySelector(".tp-form").querySelectorAll("button")[1].click();
  r.go(); r.close(); r.bus.emit("v2_term_error", { type: "v2_term_error", rid: r.sent[0].rid, error: "No room" });
  assert.equal(r.notes.length, 1); assert.deepEqual([r.notes[0].from, r.notes[0].title, r.notes[0].text], ["New chat", "A chat did not start", "No room." + KEPT]);
  r.reopen(); assert.equal(r.ta().value, "fix the login"); assert.deepEqual(["Where", "Account", "Permissions", "Project", "Space"].map(r.label), ["This computer", "alice", "Edits allowed", "notes", "Work"]);
  r.close(); r.reopen(); assert.equal(r.ta().value, "fix the login", "closed again without a start: still kept");
  r.go(); const { rid, ...again } = r.sent[1], { rid: _, ...was } = r.sent[0]; assert.deepEqual(again, was, "Start sends the same chat");
  r.bus.emit("v2_term_created", { type: "v2_term_created", rid, terminal: { id: "t9" } }); assert.deepEqual(r.calls, [["started", "t9", false]]); assert.deepEqual(r.layout, [{ spaces: ["s\ta\tWork", "c\tt9\ta"] }]);
  r.reopen(); assert.equal(r.ta().value, "", "it started: nothing is kept"); assert.equal(r.label("Account"), "work"); assert.equal(r.notes.length, 1);
});

test("quick start form: closed while a start here waits, and it works: no notice, not opened, and the chat goes into the picked Space", async (t) => {
  const r = await onStudio(t, { sidebar: { spaces: ["s\ta\tWork"] } }); r.choose("Space", "a"); r.ta().value = "x"; r.go(); r.close();
  r.bus.emit("v2_term_created", { type: "v2_term_created", rid: r.sent[0].rid, terminal: { id: "t9" } }); assert.deepEqual([r.calls, r.notes, r.layout], [[], [], [{ spaces: ["s\ta\tWork", "c\tt9\ta"] }]]); r.reopen(); assert.equal(r.ta().value, "");
});

test("quick start form: closed while a start on a Linked Server waits, and it fails: the next form is on that Server with the message; unlinked meanwhile, Start is refused", async (t) => {
  for (const [end, words] of [[() => ({ ok: false, error: "Studio is full" }), "Studio is full."], [() => ({ ok: false }), "Could not start the chat on Studio."], [() => Promise.reject(new Error("x")), "Could not start the chat on Studio."]]) {
    let done; const r = await onStudio(t, { answer: () => new Promise((res) => { done = res; }) }); r.choose("Where", "studio"); r.choose("Project", "app"); r.ta().value = "hello there"; r.go(); r.close(); done(end()); await later();
    assert.deepEqual(r.notes.map((n) => n.text), [words + KEPT]);
    r.reopen(); assert.equal(r.ta().value, "hello there"); assert.deepEqual(["Where", "Project", "Account"].map(r.label), ["Studio", "app", "far"]); assert.equal(r.msg(), ""); r.close();
    for (const gone of [{ machines: [] }, { switching: false, machines: [] }]) {
      r.tell(gone); r.reopen(); assert.equal(r.label("Where"), "Studio"); assert.equal(r.msg(), NOT_LINKED); assert.equal(r.ta().value, "hello there");
      r.go(); assert.deepEqual([r.sent, r.asks.length], [[], 1], "nothing starts here instead"); r.close();
    }
    r.reopen(); r.choose("Where", "local"); r.go(); assert.equal(r.sent[0].text, "hello there"); r.bus.emit("v2_term_created", { type: "v2_term_created", rid: r.sent[0].rid, terminal: { id: "t9" } });
  }
});

test("quick start form: the kept folder or Space is gone when the message comes back: the form says so and Start is refused until another is picked; closing it keeps the pick", async (t) => {
  const FOLDER = "That folder is gone. Pick another.", SPACE = "That Space is gone. Pick another, or No space.", bad = (r) => r.bus.emit("v2_term_error", { type: "v2_term_error", rid: r.sent[r.sent.length - 1].rid, error: "No room" });
  const refused = (r, words) => { const n = [r.sent.length, r.asks.length]; assert.equal(r.msg(), words, "said at once"); r.go(); assert.deepEqual([r.sent.length, r.asks.length], n); assert.equal(r.msg(), words); assert.ok(r.p.el.querySelector(".tp-msg").classList.contains("err")); };
  const started = (r) => r.bus.emit("v2_term_created", { type: "v2_term_created", rid: r.sent[r.sent.length - 1].rid, terminal: { id: "t9" } });
  // a folder of this computer, then a Space: the last one there was, and one of two
  let r = await onStudio(t); r.choose("Project", "/home/demo/projects/notes"); r.ta().value = "x"; r.go(); r.close(); bad(r); r.tell({ projects: [PROJECTS[0]] });
  for (let i = 0; i < 2; i++) { r.reopen(); assert.equal(r.label("Project"), "notes"); refused(r, FOLDER); r.close(); }
  r.reopen(); r.choose("Project", ""); assert.equal(r.msg(), ""); r.go(); assert.equal(r.sent.length, 2); started(r);
  for (const left of [[], ["s\tb\tHome"]]) {
    r = await onStudio(t, { sidebar: { spaces: ["s\ta\tWork", ...left] } }); r.choose("Space", "a"); r.ta().value = "x"; r.go(); r.close(); bad(r); r.tell({ sidebar: { spaces: left } });
    for (let i = 0; i < 2; i++) { r.reopen(); assert.equal(r.label("Space"), "Work"); refused(r, SPACE); r.close(); }
    r.reopen(); r.go(); r.tell({ sidebar: { spaces: ["s\ta\tWork"] } }); assert.equal(r.msg(), "", "it is back"); r.tell({ sidebar: { spaces: left } }); assert.equal(r.msg(), SPACE, "deleted while the form is open");
    r.choose("Space", ""); assert.equal(r.msg(), ""); r.go(); assert.equal(r.sent.length, 2); started(r); assert.deepEqual(r.layout, []);
  }
  // a Linked Server's folder: gone there, and still kept while that Server is not linked
  let done; r = await onStudio(t, { answer: () => new Promise((res) => { done = res; }) }); r.choose("Where", "studio"); r.choose("Project", "app"); r.ta().value = "x"; r.go(); r.close(); done({ ok: false, error: "full" }); await later();
  r.tell({ machines: [] }); r.reopen(); assert.equal(r.label("Project"), "app"); refused(r, NOT_LINKED); r.close();
  r.tell({ machines: [{ ...r.machine, projects: ["web"] }] }); r.reopen(); assert.equal(r.label("Project"), "app"); refused(r, FOLDER); r.close();
  r.tell({ machines: [r.machine] }); r.reopen(); assert.equal(r.msg(), ""); assert.equal(r.label("Project"), "app"); r.go(); assert.equal(r.asks[1][1].project, "app"); done({ ok: true, id: "studio~t1" }); await later();
  r.reopen(); assert.equal(r.ta().value, "");
});

test("quick start form: a start with no answer after the form closed gives up with a notice; with no message typed there is nothing to keep", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOW }); const r = await onStudio(t); r.go(); r.close(); t.mock.timers.tick(30000);
  assert.equal(r.notes.length, 1); assert.match(r.notes[0].text, /did not answer/); assert.doesNotMatch(r.notes[0].text, /kept/); r.reopen(); assert.equal(r.ta().value, "");
});

test("quick start form: a form already open takes the message back only when nothing is typed in it; a message cleared by hand is not kept", async (t) => {
  const r = await onStudio(t), fail = () => r.bus.emit("v2_term_error", { type: "v2_term_error", rid: r.sent[r.sent.length - 1].rid, error: "No room" });
  r.ta().value = "first"; r.go(); r.close(); r.reopen(); assert.equal(r.ta().value, ""); fail(); assert.equal(r.ta().value, "first", "the open form was empty"); assert.match(r.notes[0].text, /Your message is back in the form\.$/);
  r.go(); r.close(); r.reopen(); r.ta().value = "second"; fail(); assert.equal(r.ta().value, "second", "what is typed there stays"); r.close();
  r.reopen(); assert.equal(r.ta().value, "first"); r.ta().value = ""; r.close(); r.reopen(); assert.equal(r.ta().value, "");
  assert.equal(r.subs.size, 1, "one form follows the state");
});

test("quick start form: the reason of a failed start stays when the Server drops after it; changing Where while a start waits keeps Starting…", async (t) => {
  let done; const r = await onStudio(t, { answer: () => new Promise((res) => { done = res; }) }); r.choose("Where", "studio"); r.go();
  r.choose("Where", "local"); assert.equal(r.msg(), "Starting on Studio…"); r.choose("Where", "studio"); assert.equal(r.msg(), "Starting on Studio…");
  done({ ok: false, error: "Studio is full" }); await later(); r.drop(); assert.ok(r.model.disabled); assert.equal(r.msg(), "Studio is full"); r.back(); assert.equal(r.msg(), "Studio is full");
});

test("quick start form: an unlinked Server's Project list never shows this computer's folders; a closed form does not listen to the Server any more", async (t) => {
  const r = await onStudio(t), options = () => { r.pk("Project").click(); const o = document.body.querySelector(".menu").querySelectorAll("[role=option]").map((b) => b.getAttribute("data-value")); r.pk("Project").click(); return o; };
  r.choose("Where", "studio"); assert.deepEqual(options(), ["", "app"]); assert.equal(r.sess.listeners(), 1); r.choose("Where", "local"); assert.equal(r.sess.listeners(), 0); r.choose("Where", "studio");
  r.close(); assert.equal(r.sess.listeners(), 0); r.reopen();
  // still listed when the menu opened, unlinked when it was picked
  r.pk("Where").click(); const row = document.body.querySelector(".menu").querySelector('[data-value="studio"]'); r.tell({ machines: [] }); row.click(); assert.deepEqual(options(), [""]); assert.equal(r.msg(), NOT_LINKED);
});

test("the popover stays in view: its + is gone when the window gets narrow, and it follows a resize only while it is open", async (t) => {
  const on = {}, prev = [globalThis.addEventListener, globalThis.removeEventListener]; t.after(() => { [globalThis.addEventListener, globalThis.removeEventListener] = prev; });
  globalThis.addEventListener = (k, f) => { (on[k] = on[k] || new Set()).add(f); }; globalThis.removeEventListener = (k, f) => { on[k].delete(f); };
  const { anchor, Q, opts } = await openPop(t); Q.closeQuickNew(); let rect = { left: 900, right: 930, top: 60, bottom: 90, width: 30, height: 30 }; anchor.getBoundingClientRect = () => rect;
  const p = Q.openAttachPopover(anchor, opts); for (const [k, value] of [["offsetWidth", 340], ["scrollHeight", 500], ["offsetHeight", 500]]) Object.defineProperty(p.el, k, { value }); const resize = () => { for (const f of [...on.resize]) f(); };
  resize(); assert.deepEqual([p.el.style.left, p.el.style.top], ["900px", "96px"]);
  rect = { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 }; globalThis.innerWidth = 390; resize(); assert.deepEqual([p.el.style.left, p.el.style.top], ["42px", "96px"], "moved in from the right, no further");
  globalThis.innerHeight = 540; resize(); assert.deepEqual([p.el.style.top, p.el.style.maxHeight], ["26px", "500px"], "and up, so Start is in view");
  globalThis.innerHeight = 400; resize(); assert.deepEqual([p.el.style.top, p.el.style.maxHeight], ["8px", "378px"]);
  Q.closeQuickNew(); assert.equal(on.resize.size, 0);
});

test("quick start form: the Account list says who an account is signed in as, or Not signed in", async (t) => {
  const { Q, anchor, opts } = await openPop(t); Q.closeQuickNew(); const A = await imp("lib/accounts.js"); t.after(() => A.setAccounts([]));
  A.setAccounts([{ id: "work", kind: "claude", default: true, who: "a@example.com" }, { id: "alt", kind: "claude", signedIn: false }]);
  const p = Q.openAttachPopover(anchor, opts); p.el.querySelector(".tp-new").click(); p.el.querySelectorAll(".pkb").find((b) => b.getAttribute("aria-label").startsWith("Account:")).click();
  assert.deepEqual(document.body.querySelector(".menu").querySelectorAll("[role=option]").map((b) => b.querySelector("small").textContent), ["a@example.com", "Not signed in"]);
});

test("quick start form: closed while a start here waits: its answer opens nothing and nothing listens any more; a press outside does not close it while the start waits", async (t) => {
  const { pop, bus, calls, sent, Q } = await openPop(t, { sent: [] }), subs = { n: 0 }, on = bus.on;
  bus.on = (type, f) => { subs.n++; const off = on(type, f); return () => { subs.n--; off(); }; };
  const outside = () => document.body.dispatchEvent(dom.makeEvent("pointerdown", { target: document.body })), startOf = (p) => { p.el.querySelector(".tp-new").click(); p.el.querySelectorAll(".tp-acts button")[1].click(); return sent[sent.length - 1]; };
  let m = startOf(pop); outside(); assert.equal(Q.quickNewOpen(), pop, "it stays");
  bus.emit("v2_term_error", { type: "v2_term_error", rid: m.rid, error: "no" }); outside(); assert.equal(Q.quickNewOpen(), null, "with nothing waiting it closes"); assert.equal(subs.n, 0);
  const again = await openPop(t, { sent }); m = startOf(again.pop); again.pop.el.querySelector(".tp-x").click();
  again.bus.emit("v2_term_created", { type: "v2_term_created", rid: m.rid, terminal: { id: "t9" } }); assert.deepEqual([calls, again.calls], [[], []]);
});

test("quick start form: Edits allowed is not offered when the server does not list it", async (t) => {
  const { Q, anchor, opts } = await openPop(t); Q.closeQuickNew();
  const p = Q.openAttachPopover(anchor, { ...opts, getState: () => ({ projects: PROJECTS, termModes: ["plan", "default"] }) }); p.el.querySelector(".tp-new").click();
  p.el.querySelectorAll(".pkb").find((b) => b.getAttribute("aria-label").startsWith("Permissions:")).click();
  assert.deepEqual(document.body.querySelector(".menu").querySelectorAll("[role=option]").map((b) => b.getAttribute("data-value")), ["default"]);
});

const LISTS = {
  claude: { defaults: [{ id: "sonnet", label: "Sonnet 5.5", resolves: "claude-sonnet-5-5" }, { id: "opus", label: "Opus 5.6", resolves: "claude-opus-5-6" }], models: [{ id: "claude-opus-5-6", label: "Opus 5.6" }, { id: "claude-opus-5-5", label: "Opus 5.5", section: "older" }, { id: "claude-opus-5-4", label: "Opus 5.4", section: "older" }] },
  codex: { defaults: [{ id: "auto", label: "Auto" }], models: [{ id: "gpt-6.2", label: "GPT-6.2" }, { id: "gpt-6", label: "GPT-6" }] },
  copilot: { defaults: [{ id: "auto", label: "Auto" }], models: [{ id: "gpt-6.2", label: "GPT-6.2", group: "GPT" }, { id: "gpt-6", label: "GPT-6", group: "GPT" }] },
};
for (const [kind, saved, picked, folded] of [["claude", "claude-opus-5-5", "claude-opus-5-4", "Older versions"], ["codex", "gpt-6.2", "gpt-6", ""], ["copilot", "gpt-6.2", "gpt-6", "GPT"]]) {
  test("quick start form, " + kind + ": a model only the account's own list has is what Start sends, the saved one also when the list comes after the form opened", async (t) => {
    const sent = [], { bus, Q, anchor, opts } = await openPop(t, { sent }), A = await imp("lib/accounts.js"), L = await imp("lib/modelList.js");
    A.setAccounts([{ id: "acc", kind, color: "#5db8ff", default: true }]); t.after(() => { A.setAccounts([]); L.forgetLists(); });
    localStorage.setItem(L.choiceKey("acc"), saved);
    const open = () => { Q.closeQuickNew(); const p = Q.openAttachPopover(anchor, opts); p.el.querySelector(".tp-new").click(); return p; }, start = (p) => { p.el.querySelectorAll(".tp-acts button")[1].click(); return sent[sent.length - 1]; };
    const model = (p) => p.el.querySelectorAll(".pkb")[0], list = { type: "v2_models", account: "acc", source: "tool", fetchedAt: 1, ...LISTS[kind] };
    let p = open(); L.putList("", list);
    assert.equal(model(p).value, saved, "the saved choice, once the list is there"); let m = start(p); assert.equal(m.type, "v2_term_create"); assert.equal(m.model, saved);
    bus.emit("v2_term_created", { type: "v2_term_created", rid: m.rid, terminal: { id: "t9" } });
    p = open(); model(p).click();
    if (folded) document.body.querySelectorAll(".mm-group").find((n) => n.dataset.group === folded).click();
    document.body.querySelector('.mm-row[data-id="' + picked + '"]').click();
    L.putList("", { ...list, fetchedAt: 2 });
    assert.equal(model(p).value, picked, "a refresh keeps the pick"); assert.equal(start(p).model, picked);
  });
}

// Start pressed before the account's model list has arrived (the helper: one account, no list, the quick start form on demand)
async function early(t, account = {}) {
  const sent = [], { bus, Q, anchor, opts } = await openPop(t, { sent }), A = await imp("lib/accounts.js"), L = await imp("lib/modelList.js");
  L.forgetLists(); A.setAccounts([{ id: "acc", kind: "claude", color: "#5db8ff", default: true, ...account }]); t.after(() => { A.setAccounts([]); L.forgetLists(); });
  const open = () => { Q.closeQuickNew(); const p = Q.openAttachPopover(anchor, opts); p.el.querySelector(".tp-new").click(); return p; };
  const start = (p) => { p.el.querySelectorAll(".tp-acts button")[1].click(); return sent[sent.length - 1]; };
  const created = (m) => bus.emit("v2_term_created", { type: "v2_term_created", rid: m.rid, terminal: { id: "t9" } });
  // one whole start with `saved` as the account's remembered model: the model that was sent
  const run = (saved) => { localStorage.setItem(L.choiceKey("acc"), saved); const m = start(open()); assert.equal(m.type, "v2_term_create"); created(m); return m.model; };
  return { bus, L, A, open, start, run };
}

test("quick start form: Start before the model list arrives sends the saved Claude model", async (t) => {
  const { run } = await early(t), OPS = require("../v2/term-ops.js");
  const names = ["sonnet", "opus", "haiku", "fable", "opusplan", "default", "claude-opus-5-5"].flatMap((n) => [n, n + "[1m]"]);      // every name form the form passes on
  for (const name of names) {
    assert.equal(run(name), name);
    assert.equal(OPS.checkModel(name).ok, true, "the server takes " + name);
  }
});

test("quick start form: the Model button shows the raw id until the list arrives, then the friendly name, and the choice stays", async (t) => {
  const { L, open, start } = await early(t);
  localStorage.setItem(L.choiceKey("acc"), "claude-opus-5-5");
  const p = open(), model = p.el.querySelectorAll(".pkb")[0];
  assert.match(model.textContent, /claude-opus-5-5/);
  L.putList("", { type: "v2_models", account: "acc", source: "tool", fetchedAt: 1, ...LISTS.claude });
  assert.match(model.textContent, /Opus 5\.5/); assert.doesNotMatch(model.textContent, /claude-opus-5-5/);
  assert.equal(start(p).model, "claude-opus-5-5");
});

test("quick start form: Start before the model list arrives sends the model picked in the form, not the one saved before", async (t) => {
  const { L, open, start } = await early(t);
  localStorage.setItem(L.choiceKey("acc"), "sonnet");
  const p = open(); L.putList("", { type: "v2_models", account: "acc", source: "tool", fetchedAt: 1, ...LISTS.claude });
  p.el.querySelectorAll(".pkb")[0].click();
  document.body.querySelectorAll(".mm-group").find((n) => n.dataset.group === "Older versions").click();
  document.body.querySelector('.mm-row[data-id="claude-opus-5-5"]').click();
  L.forgetLists();
  assert.equal(start(p).model, "claude-opus-5-5");
});

test("quick start form: without a list, nothing saved, a malformed or a foreign name still sends Sonnet", async (t) => {
  const { run } = await early(t);
  for (const name of ["", "glm-5.3", "claude-x; calc", "vendor/claude-x"]) assert.equal(run(name), "sonnet", JSON.stringify(name));
  assert.equal(run("anthropic/opus"), "opus");
});

test("quick start form: with the list there, a saved claude id it lacks falls back to the list's first model, also when the list comes after the form opened", async (t) => {
  const { L, open, start } = await early(t);
  localStorage.setItem(L.choiceKey("acc"), "claude-opus-4-1");
  const p = open(), model = p.el.querySelectorAll(".pkb")[0];
  assert.equal(model.value, "claude-opus-4-1", "the raw id until the list arrives");
  L.putList("", { type: "v2_models", account: "acc", source: "tool", fetchedAt: 1, ...LISTS.claude });
  assert.equal(model.value, "sonnet"); assert.equal(start(p).model, "sonnet");
});

for (const [what, account] of [["Copilot", { kind: "copilot" }], ["Codex", { kind: "codex" }], ["added provider", { kind: "api", modelList: ["vendor/glm-x"] }], ["routed Claude folder", { route: { provider: "Z.ai", models: ["glm-5.3"] } }]]) {
  test("quick start form, " + what + ": without a list a saved Claude name is checked as before", async (t) => {
    const { A, run } = await early(t, account), N = await imp("lib/newChatModels.js");
    assert.equal(run("claude-opus-5-5"), N.termModel(A.modelKind("acc"), "claude-opus-5-5", null));
  });
}

test("quick start form: a refusal after an early Start is said in the form, keeps the message and lets Start be pressed again", async (t) => {
  const { bus, L, open, start } = await early(t);
  localStorage.setItem(L.choiceKey("acc"), "claude-opus-5-5");
  const p = open(), ta = p.el.querySelector(".tp-ta"); ta.value = "Fix the tests";
  const m = start(p), go = p.el.querySelectorAll(".tp-acts button")[1];
  assert.ok(go.disabled);
  bus.emit("v2_term_error", { type: "v2_term_error", rid: m.rid, error: "claude-opus-5-5 is not a model a Claude terminal accepts" });
  assert.match(gate.visibleText(p.el), /is not a model a Claude terminal accepts/);
  assert.equal(ta.value, "Fix the tests"); assert.ok(!go.disabled);
});

test("a chat's model chip: the ticked row of a 1M chat keeps the 1M window; another row is sent as it is", async (t) => {
  withDom(t);
  const { createTermChips } = await imp("ui/termChips.js"), L = await imp("lib/modelList.js"), A = await imp("lib/accounts.js");
  A.setAccounts([{ id: "acc", kind: "claude", default: true }]); L.putList("", { type: "v2_models", account: "acc", source: "tool", fetchedAt: 1, ...LISTS.claude }); t.after(() => { A.setAccounts([]); L.forgetLists(); });
  const chipsEl = document.createElement("div"), sent = []; document.body.append(chipsEl);
  const v = { id: () => "t1", key: () => "t1", narrow: { matches: false }, changed: () => true, flash() {}, who: () => "Claude", carry: { open() {} }, modelLink: () => ({ origin: "", send: () => true }), call: async (m) => { sent.push(m.model); return { op: "model", changed: true }; } };
  const chips = createTermChips(v, { composer: { chipsEl } });
  const press = (model, id) => { chips.draw({ id: "t1", account: "acc", model, status: "idle", permissionMode: "default" }); chipsEl.querySelectorAll("button").find((b) => /model/.test(b.title)).click(); document.body.querySelector('.mm-row[data-id="' + id + '"]').click(); return sent.splice(0); };
  assert.deepEqual(press("claude-opus-5-6[1m]", "opus"), ["opus[1m]"]);
  assert.deepEqual(press("opus[1m]", "opus"), [], "nothing to change"); assert.deepEqual(press("claude-opus-5-5[1m]", "claude-opus-5-5"), []);
  assert.deepEqual(press("claude-opus-5-5[1m]", "opus"), ["opus"], "another version"); assert.deepEqual(press("claude-opus-5-6", "opus"), ["opus"]);
});

// The states of a chat's model chip, the page's half (the server's half: test/v2-chat-model.test.js "states"). picked null: an older server, which sends the running model only.
test("model chip states: chip text, tick, running row, and what pressing the tick and the running row asks for", async (t) => {
  withDom(t);
  const { createTermChips } = await imp("ui/termChips.js"), L = await imp("lib/modelList.js"), A = await imp("lib/accounts.js"), D = await imp("lib/detailsView.js");
  A.setAccounts([{ id: "acc", kind: "claude", default: true }, { id: "cop", kind: "copilot" }, { id: "cdx", kind: "codex" }]); t.after(() => { A.setAccounts([]); L.forgetLists(); });
  const list = (account, defaults, models) => L.putList("", { type: "v2_models", account, source: "tool", fetchedAt: 1, defaults, models });
  list("acc", [{ id: "sonnet", label: "Sonnet 5.5", resolves: "claude-sonnet-5-5" }, { id: "opus", label: "Opus 5.6", resolves: "claude-opus-5-6" }], [{ id: "claude-opus-5-5", label: "Opus 5.5", section: "older" }, { id: "claude-opus-5-1", label: "Opus 5.1", section: "older" }]);
  list("cop", [{ id: "auto", label: "Auto" }], [{ id: "gpt-6.2", label: "GPT-6.2", group: "GPT" }, { id: "claude-opus-5.5", label: "Claude Opus 5.5", group: "Claude" }]);
  list("cdx", [{ id: "auto", label: "Auto" }], [{ id: "gpt-6", label: "GPT-6" }]);
  const chipsEl = document.createElement("div"), sent = []; document.body.append(chipsEl);
  const v = { id: () => "t1", key: () => "t1", narrow: { matches: false }, changed: () => true, flash() {}, who: () => "Claude", carry: { open() {} }, modelLink: () => ({ origin: "", send: () => true }), call: async (m) => { sent.push(m.model); return { op: "model", changed: true }; } };
  const chips = createTermChips(v, { composer: { chipsEl } });
  // Live, stopped and old rows give the page the same two values, so they are not told apart here.
  //  what                          account  picked                   running                  chip                tick               note               press tick   press running
  for (const [say, account, picked, model, chip, tick, note, onTick, onRunning] of [
    ["alias, no answer yet", "acc", "opus", "opus", "Opus 5.6", "opus", null, []],
    ["alias, same", "acc", "claude-opus-5-6", "claude-opus-5-6", "Opus 5.6", "opus", null, ["opus"]],      // the server answers "already on"
    ["alias on an older version", "acc", "claude-opus-5-5", "claude-opus-5-5", "Opus 5.5", "claude-opus-5-5", null, []],
    ["exact id, moved by the tool", "acc", "claude-opus-5-5", "claude-sonnet-5-5", "Sonnet 5.5", "claude-opus-5-5", "sonnet", ["claude-opus-5-5"], ["sonnet"]],
    ["1M, same", "acc", "claude-opus-5-5[1m]", "claude-opus-5-5[1m]", "Opus 5.5 (1M)", "claude-opus-5-5", null, []],
    ["1M, moved by the tool", "acc", "claude-opus-5-5[1m]", "claude-sonnet-5-5", "Sonnet 5.5", "claude-opus-5-5", "sonnet", ["claude-opus-5-5[1m]"], ["sonnet"]],
    ["unmapped name", "acc", "Brandnew 7", "Brandnew 7", "Brandnew 7", null, null],
    ["no pick", "acc", "", "claude-sonnet-5-5", "Sonnet 5.5", "sonnet", null, ["sonnet"]],
    ["Auto, no answer yet", "cop", "auto", "auto", "Auto", "auto", null, []],
    ["Auto, Copilot", "cop", "auto", "gpt-6.2", "Auto · GPT-6.2", "auto", "gpt-6.2", [], ["gpt-6.2"]],
    ["Auto, Codex", "cdx", "auto", "gpt-6", "Auto · GPT-6", "auto", "gpt-6", [], ["gpt-6"]],
    ["no pick is Auto on Codex", "cdx", "", "gpt-6", "Auto · GPT-6", "auto", "gpt-6", [], ["gpt-6"]],
    ["older server", "cop", null, "gpt-6.2", "GPT-6.2", "gpt-6.2", null, []],
  ]) {
    const s = { id: "t1", account, model, status: "idle", permissionMode: "default", ...(picked === null ? {} : { picked }) };
    chips.draw(s); const b = chipsEl.querySelectorAll("button").find((x) => /model/.test(x.title)); assert.equal(b.textContent.trim(), chip, say + ": chip");
    assert.ok(D.overviewChips({ account, model, picked: s.picked, status: "idle", mode: "default" }).find((x) => x.key === "kind").text.endsWith(" · " + chip), say + ": Details says the same");
    const rows = () => document.body.querySelectorAll(".mm-rows .mm-row"), ticked = () => rows().filter((n) => n.getAttribute("aria-selected") === "true"), noted = () => rows().filter((n) => /running now/.test(n.textContent));
    b.click(); assert.deepEqual([ticked().map((n) => n.dataset.id), noted().map((n) => n.dataset.id)], [tick ? [tick] : [], note ? [note] : []], say + ": tick and note, nothing opened");
    if (!tick) { b.click(); continue; }
    ticked()[0].click(); assert.deepEqual(sent.splice(0), onTick, say + ": the ticked row");
    if (note) { b.click(); noted()[0].click(); assert.deepEqual(sent.splice(0), onRunning, say + ": the running row"); }
  }
  // the reason of a failed Refresh
  let why = null, rid = ""; L.refreshList({ origin: "", send: (m) => { rid = m.rid; return true; } }, "cop", (x) => { why = x; });
  L.putList("", { ...L.listFor("", "cop"), failed: true, rid }); assert.equal(why, "Could not read the list"); assert.equal(L.listFor("", "cop").fetchedAt, 1);
});

test("quick start form: a Space picker only when a Space exists; the chat that started goes into it, after the start worked (this computer by its id, a Linked Server by Server/id)", async (t) => {
  const sent = [], { pop, anchor, bus, Q, opts } = await openPop(t, { sent });
  const state = { projects: PROJECTS, termModes: ["plan", "acceptEdits", "default"], switching: false, machines: [], sidebar: {} }, layout = [];
  const setLayout = (p) => { layout.push(p); state.sidebar = { ...state.sidebar, ...p }; };
  const open = (extra = {}) => { Q.closeQuickNew(); const p = Q.openAttachPopover(anchor, { ...opts, getState: () => state, setLayout, ...extra }); p.el.querySelector(".tp-new").click(); return p; };
  const pk = (p, label) => p.el.querySelectorAll(".pkb").find((b) => b.getAttribute("aria-label").startsWith(label + ":"));
  const choose = (p, label, value) => { pk(p, label).click(); document.body.querySelector(".menu").querySelector('[data-value="' + value + '"]').click(); };
  let p = open();
  assert.equal(pk(p, "Space"), undefined, "no Space, no picker");

  state.sidebar = { spaces: ["s\ta\tWork", "s\tb\tHome"] };
  p = open();
  assert.ok(pk(p, "Space").getAttribute("aria-label").includes("No space"), "none by default");
  pk(p, "Space").click();
  assert.deepEqual(document.body.querySelector(".menu").querySelectorAll("[role=option]").map((b) => b.getAttribute("data-value")), ["", "a", "b"]);
  pk(p, "Space").click();
  choose(p, "Space", "a");
  p.el.querySelectorAll(".tp-acts button")[1].click();
  assert.equal(sent.length, 1); assert.deepEqual(layout, [], "nothing is saved before the chat has started");
  bus.emit("v2_term_created", { type: "v2_term_created", rid: sent[0].rid, terminal: { id: "t9" } });
  assert.deepEqual(layout, [{ spaces: ["s\ta\tWork", "s\tb\tHome", "c\tt9\ta"] }]);

  p = open(); choose(p, "Space", "b");
  p.el.querySelectorAll(".tp-acts button")[1].click();
  bus.emit("v2_term_error", { type: "v2_term_error", rid: sent[1].rid, error: "no" });
  assert.equal(layout.length, 1, "a failed start saves nothing");

  p = open();
  p.el.querySelectorAll(".tp-acts button")[1].click();
  bus.emit("v2_term_created", { type: "v2_term_created", rid: sent[2].rid, terminal: { id: "t3" } });
  assert.equal(layout.length, 1, "no Space chosen, nothing saved");

  // on a Linked Server
  const machine = { id: "studio", name: "Studio", baseUrl: "https://studio.example.ts.net", status: "connected", level: 6, minLevel: 1, version: "1", features: [], problem: "", note: "", lastSeen: 1, sync: { mark: "off" }, sshHosts: [], projects: [], colors: {}, chats: [], archived: [] };
  Object.assign(state, { switching: true, machines: [machine] });
  const sess = { name: "Studio", listed: () => true, dropped: () => false, accounts: () => [{ name: "work" }], modes: () => ["default"], on: () => () => {} };
  const answers = [{ ok: true, id: "studio~t1" }, { ok: false, error: "nope" }], asks = [];
  const remoteStart = async (id, ask) => { asks.push(id); return answers.shift(); };
  const far = () => open({ remoteStart, sessionOf: (id) => (id === "studio" ? sess : null) });
  p = far(); choose(p, "Where", "studio"); choose(p, "Space", "a");
  p.el.querySelectorAll(".tp-acts button")[1].click(); await new Promise((r) => setTimeout(r, 0));
  assert.equal(asks.length, 1);
  assert.deepEqual(layout.at(-1), { spaces: ["s\ta\tWork", "s\tb\tHome", "c\tt9\ta", "c\tstudio/t1\ta"] });
  const n = layout.length;
  p = far(); choose(p, "Where", "studio"); choose(p, "Space", "a");
  p.el.querySelectorAll(".tp-acts button")[1].click(); await new Promise((r) => setTimeout(r, 0));
  assert.equal(asks.length, 2); assert.equal(layout.length, n, "a Server start that failed saves nothing");
});
