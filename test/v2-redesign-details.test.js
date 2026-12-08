"use strict";
// R10 (spec 6.3, component 13): the details panel. Five tabs as one full-width tab list per pane (Context, Files, Browser, Terminals, Process), the tab list's
// keyboard (arrows, Home, End, roving tabindex, the focus kept across the once-a-second redraw), the Context tab's Session / Usage and cost / Attached sections
// (no account limit meter in public), the Process tab with its two-step Terminate, the Terminals tab (Open / Resume), the default width 320, and the drawer
// below 1100 px (Details opens it, Esc / the scrim / its X close it, the focus goes in and comes back). The private gate cases (spec 4) are here too.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const gate = require("./helpers/private-gate.js");

const ROOT = path.join(__dirname, "..");
const imp = (f) => import(pathToFileURL(path.join(ROOT, "web", "src", f)).href);
const src = (f) => fs.readFileSync(path.join(ROOT, "web", "src", f), "utf8");
const text = (el) => gate.visibleText(el);
// The panel's start time is written in the machine's own locale (lib/termPanel.js startedText): "Today", "Dec 4" or "4 Dec" (also "Sept"), then the time, 24 h or with AM/PM
// (newer ICU puts a narrow no-break space before it, which \s covers).
const DAY_THEN = "([A-Z][a-z]{2,3} \\d\\d?|\\d\\d? [A-Z][a-z]{2,3})", TIME = " \\d\\d?:\\d\\d(\\s?[AP]M)?";
const STARTED = new RegExp("(Today|" + DAY_THEN.slice(1) + TIME + " · up 3h 0m");

function withDom(t) {
  const restore = dom.install(), had = Object.getOwnPropertyDescriptor(globalThis, "addEventListener");
  if (!had) globalThis.addEventListener = () => {};          // panel.js listens for dragend on the window
  t.after(() => { if (!had) delete globalThis.addEventListener; restore(); });
}
const NOW = Date.now();
const T1 = { id: "t1", status: "idle", title: "Tidy the header", name: "Tidy the header", cwd: "/home/demo/projects/demo-app", account: "alice", model: "opus", permissionMode: "default", pid: 4242, createdAt: NOW - 3 * 3600e3 };
const state = (o = {}) => ({ v2terms: [T1, { ...T1, id: "t2", title: "Other work", pid: 5151, createdAt: NOW - 60e3 }, { ...T1, id: "t3", title: "Closed one", status: "stopped", pid: null, createdAt: NOW - 120e3 }, { ...T1, id: "t9", cwd: "/elsewhere" }],
  projects: [], attach: null, termStats: { id: "t1", stats: { pct: 41, tokens: 82000, window: 200000, spend: { messages: 3, usd: 1.2, tokens: { total: 90000, input: 10, output: 20, cacheWrite: 30, cacheRead: 40 }, models: [] } } }, conn: "open", features: [], mode: "server", ...o });

async function panelOf(t, st = state()) {
  withDom(t);
  const { createPanel } = await imp("ui/panel.js");
  const { terminalPanelData } = await imp("lib/termPanel.js");
  const opened = [];
  const p = createPanel({ openAttach: (s, type) => opened.push(type) });
  document.body.append(p.el);
  const td = terminalPanelData(st, "t1");
  p.draw(st, td.session, td);
  const tabs = () => p.el.querySelectorAll('.pane--tl [role="tab"]');
  const body = () => p.el.querySelector(".pane--tl .panel-body");
  return { p, st, td, tabs, body, opened, redraw: () => p.draw(st, td.session, td) };
}

test("five tabs in the spec's order, one full-width tab list, roving tabindex, each tab controls the pane body", async (t) => {
  const { tabs, body, p } = await panelOf(t);
  assert.deepEqual(tabs().map(text), ["Context", "Files", "Browser", "Terminals", "Process"]);
  const list = p.el.querySelector('.pane--tl [role="tablist"]');
  assert.ok(list.classList.contains("seg") && list.classList.contains("seg--full"), "the segmented tab list, full width");
  assert.deepEqual(tabs().map((b) => b.getAttribute("aria-selected")), ["true", "false", "false", "false", "false"]);
  assert.deepEqual(tabs().map((b) => String(b.tabIndex)), ["0", "-1", "-1", "-1", "-1"], "only the chosen tab is a Tab stop");
  assert.equal(body().getAttribute("role"), "tabpanel");
  for (const b of tabs()) assert.equal(b.getAttribute("aria-controls"), body().id);
  assert.equal(body().getAttribute("aria-labelledby"), tabs()[0].id);
});

test("tab keyboard: arrows step and wrap, Home and End jump, the focus follows, and a redraw keeps the same focused button", async (t) => {
  const { tabs, redraw } = await panelOf(t);
  const sel = () => tabs().findIndex((b) => b.getAttribute("aria-selected") === "true");
  tabs()[0].focus();
  dom.key(tabs()[0], "ArrowRight"); assert.equal(sel(), 1); assert.equal(document.activeElement, tabs()[1]);
  dom.key(tabs()[1], "End"); assert.equal(sel(), 4); assert.equal(document.activeElement, tabs()[4]);
  dom.key(tabs()[4], "ArrowRight"); assert.equal(sel(), 0, "wraps to the first"); assert.equal(document.activeElement, tabs()[0]);
  dom.key(tabs()[0], "ArrowLeft"); assert.equal(sel(), 4, "wraps to the last");
  dom.key(tabs()[4], "Home"); assert.equal(sel(), 0);
  const focused = document.activeElement; redraw(); redraw();
  assert.equal(document.activeElement, focused, "the store redraws every second: the focused tab is the same element");
  assert.equal(tabs()[0], focused);
  dom.key(tabs()[0], "ArrowRight", { ctrlKey: true }); assert.equal(sel(), 0, "a key with Ctrl is left alone");
});

test("Context: Session (status, kind, account, model, mode, folder, started), Usage and cost with the context meter, Attached with Attach…; no limit meter in public", async (t) => {
  const { body, opened } = await panelOf(t);
  const s = text(body());
  for (const k of ["Session", "Status", "Kind", "Account", "Model", "Mode", "Folder", "Started", "Usage and cost", "Context", "Tokens used", "Cost", "Attached", "Skills", "Memory", "Project"]) assert.ok(s.includes(k), "has " + k);
  assert.ok(body().querySelector(".pill"), "the status is a pill");
  assert.ok(body().querySelector(".meterrow .meter"), "the context meter row");
  assert.match(s, STARTED, "Today, or the date when 3 hours ago was yesterday (a run just after midnight)");
  assert.doesNotMatch(s, /5 ?h|7 ?d|limit/i, "no account limit meter (spec 4)");
  const attach = body().querySelectorAll("button").find((b) => text(b) === "Attach…"); assert.ok(attach); attach.click(); assert.deepEqual(opened, ["skill"]);
  assert.doesNotMatch(s, /workflow/i);
});

test("Context: a start before today is written as a date, month first or day first, whatever the time of day the test runs", async () => {
  const { startedText } = await imp("lib/termPanel.js");
  const s = startedText(new Date(2026, 11, 4, 9, 5).getTime(), new Date(2026, 11, 6, 12, 0).getTime());
  assert.match(s, new RegExp("^" + DAY_THEN + TIME + " · up 2d 2h$"));
  for (const x of ["Today 09:05", "Dec 4 09:05 AM", "4 Dec 09:05", "4 Sept 9:05\u202fPM"]) assert.match(x + " · up 3h 0m", STARTED, x);
});

test("private gate: the panel shows no Workflows, Tasks, Move or usage meter without the capability; an added attachment kind shows only with its own", async (t) => {
  (await imp("lib/ticks.js")).addKind({ type: "widget", gate: "workflows", label: "Widgets" });      // a stand-in for a kind a build adds
  for (const [name, ctx] of Object.entries(gate.CTX)) {
    const { body, tabs } = await panelOf(t, state(ctx));
    const all = [];
    for (let i = 0; i < 5; i++) { tabs()[i].click(); all.push(text(body())); }
    const s = all.join(" ");
    for (const re of [/\bTasks\b/, /Move (this chat )?to another account/i, /(5 ?h|7 ?d) (usage|limit)/i]) assert.doesNotMatch(s, re, name);
    // the panel builds its ctx like the Attach picker and the @ menu do (the Settings › Servers switch is read there as off until that ticket wires it)
    const wf = (await imp("lib/features.js")).featureOn("workflows", { ...ctx, switchOn: false });
    assert.equal(/Widgets/.test(all[0]), wf, name + ": the added kind's Attached row only with the capability");
    assert.doesNotMatch(s, /Workflows/, name);
  }
});

test("Process: PID, Up for, Status, Browser, Sign-in, and Terminate session takes two presses", async (t) => {
  const { tabs, body } = await panelOf(t);
  tabs()[4].click();
  const s = text(body());
  for (const k of ["Process", "PID", "4242", "Up for", "Status", "Browser", "Not open", "Sign-in", "Signed in"]) assert.ok(s.includes(k), "has " + k);
  const kill = body().querySelectorAll("button").find((b) => text(b) === "Terminate session"); assert.ok(kill);
  kill.click(); assert.equal(text(kill), "Click again to terminate", "the first press only arms it");
  assert.match(s, /Press twice to confirm/);
});

test("Terminals: the other terminals in this folder, running first with Open, stopped with Resume; not this chat, not another folder", async (t) => {
  const { tabs, body } = await panelOf(t);
  tabs()[3].click();
  const s = text(body());
  assert.ok(s.includes("Other terminals in this folder"));
  const rows = body().querySelectorAll(".li");
  assert.deepEqual(rows.map((r) => text(r.querySelector("b"))), ["Other work", "Closed one"]);
  assert.equal(text(rows[0].querySelector("a.btn")), "Open"); assert.equal(rows[0].querySelector("a.btn").getAttribute("href"), "#/sessions/t2");
  assert.ok(rows[1].querySelectorAll("button").some((b) => text(b) === "Resume"));
  assert.doesNotMatch(s, /Tidy the header/, "this chat is not listed");
});

test("termPanel helpers: folderTerminals order and cap, loginText, startedText and upFor", async () => {
  const M = await imp("lib/termPanel.js"), { termAsSession } = await imp("lib/termData.js");
  const terms = state().v2terms, me = termAsSession(T1);
  assert.deepEqual(M.folderTerminals(terms, me).map((x) => [x.id, x.status]), [["t2", "idle"], ["t3", "stopped"]]);
  assert.equal(M.folderTerminals(terms, me, 1).length, 1); assert.deepEqual(M.folderTerminals(terms, null), []);
  assert.equal(M.loginText({ ...T1, needsLogin: true }), "Not signed in (open the Terminal tab)"); assert.equal(M.loginText(T1), "Signed in"); assert.equal(M.loginText({ ...T1, status: "stopped" }), "");
  assert.deepEqual([45e3, 7 * 60e3, (7 * 60 + 12) * 60e3, (51 * 60) * 60e3].map(M.upFor), ["45s", "7m", "7h 12m", "2d 3h"]);
  assert.equal(M.startedText(0), ""); assert.match(M.startedText(NOW - 60e3, NOW), /^Today \d\d?:\d\d( [AP]M)? · up 1m$/); assert.doesNotMatch(M.startedText(NOW - 60e3, 0), /up/);
});

test("default width 320 (spec 6.3); the server still accepts any saved width in range", async () => {
  const L = await imp("lib/layout.js");
  assert.equal(L.LIMITS.panel.def, 320); assert.equal(L.readLayout({}).panelWidth, 320);
  assert.match(src("details.css"), /\.app--sheet \.panel \{[^}]*width: min\(var\(--panel-w, 320px\), 86vw\)/, "the drawer is the panel's width, at most 86% of the window");
});

test("the drawer below 1100 px: Details opens it, Esc (not one a menu took), the scrim and its X close it; the focus goes in and back; Tab stays inside", () => {
  const app = src("app.js"), css = src("details.css");
  assert.match(app, /const narrowPanel = matchMedia\("\(max-width: 1099px\)"\)/);
  assert.match(app, /onTogglePanel = \(\) => \{ if \(narrowPanel\.matches\) setSheet\(!sheet\); else togglePanel\(\); \}/, "the header's Details button opens and closes it");
  assert.match(app, /e\.key === "Escape" && sheet && !e\.defaultPrevented\) \{ setSheet\(false\)/, "Esc closes it unless a menu or sheet on top took the key");
  assert.match(app, /if \(v\) \{ if \(!shownPanel\.focusTabs\(\)\)/, "opening moves the focus to the chosen tab (the panel on screen: this computer's chat, or a Linked Server's)");
  assert.match(app, /const back = sheetFrom && sheetFrom\.isConnected[^;]*: detailsButton\(\)/, "closing gives the focus back to the Details button");
  assert.match(app, /trapTab\(e, shownPanel\.el\)/);
  assert.match(app, /class: "pn-scrim", onClick: \(\) => setSheet\(false\)/); assert.match(app, /panel\.head\.append\(sheetClose\)/);
  assert.match(css, /@media \(max-width: 1099px\) \{[^@]*\.app--sheet \.panel-dh \{ display: flex/, "the drawer's header row shows only as a drawer");
  assert.match(css, /\.panel-x, \.pn-scrim, \.panel-dh \{ display: none; \}/);
});

test("the drawer's header and focusTabs: the title and the chosen tab of the first pane", async (t) => {
  const { p, tabs } = await panelOf(t);
  assert.equal(text(p.head), "Details");
  tabs()[2].click();
  assert.equal(p.focusTabs(), true); assert.equal(document.activeElement, tabs()[2]);
});

test("a redraw keeps the focused control inside the tab (keyboard users are not thrown out by the once-a-second redraw) and the Token breakdown fold", async (t) => {
  const { body, redraw } = await panelOf(t);
  const attach = () => body().querySelectorAll("button").find((b) => text(b) === "Attach…");
  attach().focus(); const before = attach(); redraw();
  assert.notEqual(attach(), before, "the content is rebuilt");
  assert.equal(document.activeElement, attach(), "the focus is on the new Attach… button");
  const fold = body().querySelector("details.use-more"); assert.ok(fold, "the per-kind counts are folded under Token breakdown");
  fold.open = true; fold.dispatchEvent(dom.makeEvent("toggle")); redraw();
  assert.equal(body().querySelector("details.use-more").open, true, "the fold stays open across a redraw");
});
