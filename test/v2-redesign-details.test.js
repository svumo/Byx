"use strict";
// The details panel (redesign, DetailsTry mockup): four tabs (Overview, Files, Browser, Chats) as one full-width tab list per pane, the tab list's keyboard,
// the Overview (chips, folder with Copy, context card and its full state with Carry on / Compact now, cost line with Breakdown, Running now, Project,
// Attach chips, Process with a two-press Stop chat), the Chats tab (whole rows open, New chat in this folder), the drawer below 1100 px and the private gate.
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

async function panelOf(t, st = state(), extra = {}) {
  withDom(t);
  const { createPanel } = await imp("ui/panel.js");
  const { terminalPanelData } = await imp("lib/termPanel.js");
  const opened = [], acts = [];
  const actions = { compact: async (id) => { acts.push(["compact", id]); return { ok: true }; }, carryOn: async (s) => { acts.push(["carry", s.id]); return { ok: true }; },
    newChat: async (s) => { acts.push(["new", s.cwd]); return { ok: true }; }, copy: async (x) => { acts.push(["copy", x]); return { ok: true }; } };
  const p = createPanel({ openAttach: (s, type) => opened.push(type), actions, ...extra });
  document.body.append(p.el);
  const td = terminalPanelData(st, "t1");
  p.draw(st, td.session, td);
  const tabs = () => p.el.querySelectorAll('.pane--tl [role="tab"]');
  const body = () => p.el.querySelector(".pane--tl .panel-body");
  const btn = (label) => body().querySelectorAll("button").find((b) => text(b) === label);
  return { p, st, td, tabs, body, opened, acts, btn, redraw: () => p.draw(st, td.session, td) };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test("four tabs in the mockup's order, one full-width tab list, roving tabindex, each tab controls the pane body", async (t) => {
  const { tabs, body, p } = await panelOf(t);
  assert.deepEqual(tabs().map(text), ["Overview", "Files", "Browser", "Chats"]);
  assert.ok(p.el.querySelector('.pane--tl [role="tablist"]').classList.contains("panel-tabs"));
  assert.deepEqual(tabs().map((b) => b.getAttribute("aria-selected")), ["true", "false", "false", "false"]);
  assert.deepEqual(tabs().map((b) => String(b.tabIndex)), ["0", "-1", "-1", "-1"], "only the chosen tab is a Tab stop");
  assert.equal(body().getAttribute("role"), "tabpanel");
  for (const b of tabs()) assert.equal(b.getAttribute("aria-controls"), body().id);
  assert.equal(body().getAttribute("aria-labelledby"), tabs()[0].id);
  assert.match(src("details.css"), /@media \(max-width: 899px\) \{[^}]*\}[^@]*\.pane-h \.pane-mv \{ display: none; \}/, "no overflow button on a phone");
});

test("tab keyboard: arrows step and wrap, Home and End jump, the focus follows, and a redraw keeps the same focused button", async (t) => {
  const { tabs, redraw } = await panelOf(t);
  const sel = () => tabs().findIndex((b) => b.getAttribute("aria-selected") === "true");
  tabs()[0].focus();
  dom.key(tabs()[0], "ArrowRight"); assert.equal(sel(), 1); assert.equal(document.activeElement, tabs()[1]);
  dom.key(tabs()[1], "End"); assert.equal(sel(), 3); assert.equal(document.activeElement, tabs()[3]);
  dom.key(tabs()[3], "ArrowRight"); assert.equal(sel(), 0, "wraps to the first");
  dom.key(tabs()[0], "ArrowLeft"); assert.equal(sel(), 3, "wraps to the last");
  dom.key(tabs()[3], "Home"); assert.equal(sel(), 0);
  const focused = document.activeElement; redraw(); redraw();
  assert.equal(document.activeElement, focused, "the store redraws every second: the focused tab is the same element");
});

test("Overview: chips, folder with Copy and uptime, context card, cost line, Running now, Project, Attach chips and Process; no limit tiles (no polled usage)", async (t) => {
  const { body, opened, acts, btn } = await panelOf(t);
  const s = text(body());
  for (const k of ["Idle", "Claude Code · Opus", "alice", "Asks first", "/home/demo/projects/demo-app", "up 3h 0m", "Context", "82k of 200k", "Plenty of room.", "~$1.20", "Running now", "Main turn", "Project", "Not a saved project", "Attach to this chat", "Process", "PID", "4242", "Sign-in", "Signed in"]) assert.ok(s.includes(k), "has " + k);
  assert.ok(body().querySelector(".pill"), "the status is a pill");
  assert.match(s, /Sub-agents\s*None/, "the server always tracks background work: an idle chat says None");
  assert.doesNotMatch(s, /5 ?h|7 ?d|limit/i, "no account limit tiles (spec 4)");
  body().querySelector(".ov-copy").click(); await tick(); assert.deepEqual(acts[0], ["copy", "/home/demo/projects/demo-app"]);
  btn("+ Skill").click(); btn("+ Memory").click(); assert.deepEqual(opened, ["skill", "memory"]);
  assert.doesNotMatch(s, /workflow/i);
});

test("Overview: the cost line folds open into the token breakdown with a fixed-width label, and stays open across the redraw", async (t) => {
  const { body, redraw } = await panelOf(t);
  const cost = () => body().querySelector("button.ov-cost");
  assert.equal(text(cost().querySelector(".ov-cost-x")), "Breakdown"); assert.equal(cost().getAttribute("aria-expanded"), "false");
  assert.match(src("details.css"), /\.ov-cost-x \{[^}]*width: 96px/, "the label has a fixed width, so the line does not re-wrap");
  cost().click(); redraw();
  assert.equal(text(cost().querySelector(".ov-cost-x")), "Hide"); assert.equal(cost().getAttribute("aria-expanded"), "true");
  for (const k of ["Input", "Output", "Cache written", "Cache read", "Replies"]) assert.ok(text(body()).includes(k), "breakdown has " + k);
});

test("Overview: a full context is the red card; Carry on in a new chat and Compact now call the panel's actions", async (t) => {
  const st = state({ termStats: { id: "t1", stats: { pct: 94, tokens: 188000, window: 200000 } } });
  const { body, acts, btn } = await panelOf(t, st);
  assert.ok(body().querySelector(".ov-card--full")); assert.match(text(body()), /Context is full/); assert.match(text(body()), /188k of 200k/);
  btn("Carry on in a new chat").click(); await tick(); await tick();
  btn("Compact now").click(); await tick(); await tick();
  assert.deepEqual(acts, [["carry", "t1"], ["compact", "t1"]]);
});

test("Overview: Compact now and Carry on wait per chat: a chat whose answer is still coming does not hold up another chat in the same panel", async (t) => {
  const st = state({ termStats: { id: "t1", stats: { pct: 94, tokens: 188000, window: 200000 } } });
  let release; const acts = [];
  const actions = { compact: (id) => { acts.push(id); return new Promise((r) => { release = () => r({ ok: true }); }); }, carryOn: async () => ({ ok: true }), newChat: async () => ({ ok: true }), copy: async () => ({ ok: true }) };
  const { p, body, btn } = await panelOf(t, st, { actions });
  const { terminalPanelData } = await imp("lib/termPanel.js");
  btn("Compact now").click(); await tick();
  assert.equal(btn("Sending…").disabled, true, "t1 waits");
  const st2 = { ...st, termStats: { id: "t2", stats: { pct: 94, tokens: 188000, window: 200000 } } }, td2 = terminalPanelData(st2, "t2");
  p.draw(st2, td2.session, td2);
  assert.equal(btn("Compact now").disabled, false, "t2's button is free"); btn("Compact now").click(); await tick();
  assert.deepEqual(acts, ["t1", "t2"]); release(); await tick();
});

test("Overview: Running now fills sub-agents, background jobs and monitors when the summary carries them; the status chip counts sub-agents", async (t) => {
  const st = state(); st.v2terms[0] = { ...T1, status: "running", activity: { subagents: 2, background: 0, monitors: 1 } };
  const { body } = await panelOf(t, st);
  const s = text(body());
  for (const k of ["Running · 2 sub-agents", "Working", "Sub-agents", "2 running", "Background jobs", "None", "Monitors", "1 watching"]) assert.ok(s.includes(k), "has " + k);
});

test("Overview: what is attached to this chat is a filled chip with remove; what comes from further up says where from", async (t) => {
  const st = state({ attach: { "chat:t1": [{ type: "skill", id: "tdd", mode: "on" }], everywhere: [{ type: "skill", id: "grilling", mode: "on" }] } });
  const { body } = await panelOf(t, st);
  const on = body().querySelectorAll(".ov-att.on");
  assert.deepEqual(on.map((c) => text(c.querySelector(".ov-att-t"))), ["grilling", "tdd"]);
  assert.ok(on[1].querySelector(".ov-att-x"), "this chat's own one can be removed"); assert.equal(on[1].querySelector(".ov-att-x").getAttribute("aria-label"), "Remove tdd");
  assert.ok(!on[0].querySelector(".ov-att-x") && text(on[0]).includes("everywhere"), "an inherited one says where it comes from");
});

test("private gate: the panel shows no Workflows, Tasks, Move or usage meter without the capability; an added attachment kind shows only with its own", async (t) => {
  (await imp("lib/ticks.js")).addKind({ type: "widget", gate: "workflows", label: "Widgets", one: "widget" });      // a stand-in for a kind a build adds
  for (const [name, ctx] of Object.entries(gate.CTX)) {
    const { body, tabs } = await panelOf(t, state(ctx));
    const all = [];
    for (let i = 0; i < 4; i++) { tabs()[i].click(); all.push(text(body())); }
    const s = all.join(" ");
    for (const re of [/\bTasks\b/, /Move (this chat )?to another account/i, /(5 ?h|7 ?d) (usage|limit)/i]) assert.doesNotMatch(s, re, name);
    const wf = (await imp("lib/features.js")).featureOn("workflows", { ...ctx, switchOn: false });
    assert.equal(/\+ Widget/.test(all[0]), wf, name + ": the added kind's Attach chip only with the capability");
    assert.doesNotMatch(s, /Workflows/, name);
  }
});

test("Process at the end of the Overview: Stop chat takes two presses (the first only arms it)", async (t) => {
  const { body, btn, redraw } = await panelOf(t);
  assert.match(text(body()), /Ends this chat's Claude Code process\. The chat stays in the list and can be resumed\./);
  btn("Stop chat").click(); redraw();
  assert.ok(btn("Yes, stop it"), "armed"); assert.match(text(body()), /Sure\? Everything it is running stops too\./);
  assert.ok(btn("Yes, stop it").classList.contains("btn--armed"));
});

test("Chats: the other chats in this folder as whole-row links with a status line; New chat in this folder starts one there", async (t) => {
  const st = state(); st.v2terms.push({ ...T1, id: "t4", title: "Broke", status: "failed", createdAt: NOW - 30e3 }, { ...T1, id: "t5", title: "Asking", status: "needs_you", account: "bob", createdAt: NOW - 20e3 });
  const { tabs, body, btn, acts } = await panelOf(t, st);
  tabs()[3].click();
  assert.ok(text(body()).includes("Other chats in this folder"));
  const rows = body().querySelectorAll("a.chrow");
  assert.deepEqual(rows.map((r) => text(r.querySelector("b"))), ["Asking", "Broke", "Other work", "Closed one"]);
  assert.deepEqual(rows.map((r) => text(r.querySelector(".chrow-s"))), ["Needs you · bob", "Failed · alice", "Idle · alice", "Stopped · alice"]);
  assert.equal(rows[2].getAttribute("href"), "#/sessions/t2");
  assert.doesNotMatch(text(body()), /Tidy the header/, "this chat is not listed");
  btn("New chat in this folder").click(); await tick();
  assert.deepEqual(acts, [["new", "/home/demo/projects/demo-app"]]);
});

test("Chats: one press on a stopped chat's row starts it again, then opens it; a refusal says why and stays", async (t) => {
  const posted = []; let answer = { ok: true };
  const net = { remote: true, postJson: async (p, b) => { posted.push([p, b.id]); return answer; }, getJson: async () => null, request: async () => ({ status: 404, json: async () => ({}) }), mediaSrc() {} };
  const { tabs, body } = await panelOf(t, state(), { net });
  const hadLoc = Object.getOwnPropertyDescriptor(globalThis, "location"); globalThis.location = { hash: "" };
  t.after(() => { if (hadLoc) Object.defineProperty(globalThis, "location", hadLoc); else delete globalThis.location; });
  tabs()[3].click();
  const row = (name) => body().querySelectorAll("a.chrow").find((r) => text(r.querySelector("b")) === name);
  location.hash = "";
  row("Other work").click(); await tick();
  assert.deepEqual(posted, [], "a running or idle chat only opens"); assert.equal(location.hash, "#/sessions/t2");
  location.hash = ""; answer = { ok: false, error: "That folder is gone." };
  row("Closed one").click(); await tick(); await tick();
  assert.deepEqual(posted, [["/api/terminals/resume", "t3"]]); assert.equal(location.hash, "", "not opened"); assert.match(text(body()), /That folder is gone\./);
  answer = { ok: true }; row("Closed one").click(); await tick(); await tick();
  assert.equal(posted.length, 2); assert.equal(location.hash, "#/sessions/t3", "started again, then opened");
});

test("Context: a start before today is written as a date, month first or day first, whatever the time of day the test runs", async () => {
  const { startedText } = await imp("lib/termPanel.js");
  const s = startedText(new Date(2026, 11, 4, 9, 5).getTime(), new Date(2026, 11, 6, 12, 0).getTime());
  assert.match(s, new RegExp("^" + DAY_THEN + TIME + " · up 2d 2h$"));
  for (const x of ["Today 09:05", "Dec 4 09:05 AM", "4 Dec 09:05", "4 Sept 9:05\u202fPM"]) assert.match(x + " · up 3h 0m", STARTED, x);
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
  assert.match(app, /onTogglePanel = \(\) => \{ if \(narrowPanel\.matches\) setSheet\(!sheet\); else if \(inSplit\(\)\) toggleSplitPanel\(\); else togglePanel\(\); \}/, "the header's Details button opens and closes it (the split view's own button: its own remembered switch)");
  assert.match(app, /e\.key === "Escape" && sheet && !e\.defaultPrevented\) \{ setSheet\(false\)/, "Esc closes it unless a menu or sheet on top took the key");
  assert.match(app, /if \(v\) \{ if \(!shownPanel\.focusTabs\(\)\)/, "opening moves the focus to the chosen tab (the panel on screen: this computer's chat, or a Linked Server's)");
  assert.match(app, /const back = sheetFrom && sheetFrom\.isConnected[^;]*: detailsButton\(\)/, "closing gives the focus back to the Details button");
  assert.match(app, /trapTab\(e, shownPanel\.el\)/);
  assert.match(app, /class: "pn-scrim", onClick: \(\) => setSheet\(false\)/); assert.match(app, /panel\.head\.append\(sheetClose\)/);
  assert.match(css, /@media \(max-width: 1099px\) \{[^@]*\.app--sheet \.panel-dh \{ display: flex/, "the drawer's header row shows only as a drawer");
  assert.match(css, /\.panel-x, \.pn-scrim, \.panel-dh \{ display: none; \}/);
});

test("a redraw keeps the focused control inside the tab (keyboard users are not thrown out by the once-a-second redraw)", async (t) => {
  const { body, redraw } = await panelOf(t);
  const attach = () => body().querySelectorAll("button").find((b) => text(b) === "+ Skill");
  attach().focus(); const before = attach(); redraw();
  assert.notEqual(attach(), before, "the content is rebuilt");
  assert.equal(document.activeElement, attach(), "the focus is on the new + Skill chip");
});

test("the drawer's header: the title, the chat's name under it, and focusTabs: the chosen tab of the first pane", async (t) => {
  const { p, tabs } = await panelOf(t);
  assert.equal(text(p.head), "Details Tidy the header");
  tabs()[2].click();
  assert.equal(p.focusTabs(), true); assert.equal(document.activeElement, tabs()[2]);
});
