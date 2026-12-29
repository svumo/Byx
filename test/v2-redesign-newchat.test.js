"use strict";
// R11 (spec 6.2, concept #new / #firstrun / ov=folder / #states Pickers): New chat's pick-up list (filter and cap), the chip row per mode, Desktop's
// "Pick a folder" rule, the CLI list after the first run, the folder sheet (projects only in New chat, keyboard: arrows move, Enter picks, Esc closes),
// the project picker's keyboard, and the private gate on the New chat screen in both modes.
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
const flush = () => new Promise((r) => setTimeout(r, 0));

const PROJECTS = [{ name: "demo-app", path: "/home/demo/projects/demo-app", branch: "main" }, { name: "notes", path: "/home/demo/projects/notes", branch: "dev" }];
const NOW = 1795600000000;
const row = (id, cstatus, ago, extra = {}) => ({ id, name: "Chat " + id, cwd: "/home/demo/projects/demo-app", cstatus, lastAt: NOW - ago * 60000, started: NOW - 3600000, acc: "work", project: "demo-app", alive: cstatus !== "stopped", running: cstatus === "running", ...extra });
const CLIS_SOME = { ok: true, clis: [{ kind: "claude", found: true, version: "2.4.1" }, { kind: "codex", found: false }, { kind: "copilot", found: false }] };
const CLIS_NONE = { ok: true, clis: [{ kind: "claude", found: false }, { kind: "codex", found: false }, { kind: "copilot", found: false }] };

function withDom(t, { clis = CLIS_SOME, accounts = () => undefined } = {}) {
  const restore = dom.install();
  const P = Object.getPrototypeOf(document.createElement("div")), added = [];
  const def = (k, v) => { if (!(k in P)) { P[k] = v; added.push(k); } };
  def("closest", function (sel) { for (let n = this; n && n.nodeType === 1; n = n.parentNode) if (n.matches(sel)) return n; return null; });
  def("replaceChildren", function (...k) { this.textContent = ""; this.append(...k); });
  def("setSelectionRange", function (a, b) { this.selectionStart = a; this.selectionEnd = b; });
  def("value", "");      // mini-dom has no value property of its own: a field starts empty
  const prev = { Event: globalThis.Event, fetch: globalThis.fetch }, asked = [];
  globalThis.Event = class { constructor(type, o = {}) { Object.assign(this, dom.makeEvent(type, o)); } };
  globalThis.fetch = async (url) => { asked.push(String(url)); const body = /\/api\/v2\/clis/.test(String(url)) ? clis : { ok: true, skills: [], prompts: [], hubs: [], data: {}, accounts: accounts() }; return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => body, text: async () => JSON.stringify(body) }; };
  t.after(() => { for (const k of added) delete P[k]; globalThis.Event = prev.Event; globalThis.fetch = prev.fetch; restore(); });
  return asked;
}

async function renderNewChat(t, { desktop = false, sessions = [], clis = CLIS_SOME, route = {} } = {}) {
  const asked = withDom(t, { clis });
  const T = await imp("lib/transport.js");
  if (desktop) { T.configure({ baseUrl: "http://127.0.0.1:4321", headers: { "X-Byx-Launch": "k".repeat(40) } }); t.after(() => T.configure(null)); }
  const F = await imp("lib/firstRun.js"); F.forgetFolderPickedHere(); t.after(() => F.forgetFolderPickedHere());
  const state = { route: { dest: "sessions", id: null, draft: true, project: "", ...route }, projects: PROJECTS, sessions, conn: "open", switching: false, machines: [], v2terms: [] };
  const { setMentionSource } = await imp("ui/mention.js");
  setMentionSource({ ws: null, getState: () => state });
  const { createNewChat } = await imp("ui/newChat.js");
  const nc = createNewChat({ ws: { send: () => true }, bus: { on: () => () => {} }, getState: () => state, nav: () => {} });
  document.body.append(nc.el); nc.update(state); await flush(); await flush(); nc.update(state);
  return { nc, state, asked, el: nc.el };
}

test("pickUpChats: only running, needs you and ready chats; needs you first, then working, then ready, newest first in each; at most 5", async () => {
  const { pickUpChats, PICKUP_MAX } = await imp("lib/newChatModels.js");
  const { seen } = await imp("lib/seen.js");
  seen.observe([{ id: "r1", status: "running" }], [], true); seen.observe([{ id: "r1", status: "idle", lastActiveAt: NOW }], [], true);      // r1 finished off screen: ready
  const list = [row("i1", "idle", 1), row("s1", "stopped", 2), row("r1", "idle", 3), row("w1", "running", 9), row("w2", "running", 4), row("n1", "needs_you", 30), row("f1", "failed", 0)];
  const out = pickUpChats(list, { projects: PROJECTS, now: NOW });
  assert.deepEqual(out.map((r) => [r.id, r.status, r.pill, r.word]), [["n1", "needs", "need", "Needs you"], ["w2", "running", "run", "Working"], ["w1", "running", "run", "Working"], ["r1", "ready", "info", "Ready"]]);
  assert.equal(out[1].sub, "demo-app · work · 4m", "project, account, how long ago");
  assert.equal(out[0].title, "Chat n1");
  assert.equal(PICKUP_MAX, 5);
  const many = Array.from({ length: 9 }, (_, i) => row("m" + i, "running", i));
  assert.deepEqual(pickUpChats(many, { now: NOW }).map((r) => r.id), ["m0", "m1", "m2", "m3", "m4"], "capped at 5, newest first");
  assert.equal(pickUpChats(many, { now: NOW, max: 2 }).length, 2);
  assert.deepEqual(pickUpChats(null), []); assert.deepEqual(pickUpChats([null, row("x", "idle", 1)]), []);
  assert.equal(pickUpChats([row("o", "running", 1, { project: null, cwd: "/tmp/scratch" })], { now: NOW })[0].sub.split(" · ")[0], "scratch", "a folder that is not a project shows its name");
});

test("contextChips: the machine, folder, worktree and permission chips per mode; Pick a folder only on Desktop", async () => {
  const { contextChips } = await imp("lib/newChatModels.js");
  const srv = contextChips({ mode: "browser", folder: "demo-app" });
  assert.deepEqual(srv.map((c) => c.label), ["On the Server", "Folder: demo-app", "Worktree off", "Permissions: Asks first"]);
  assert.equal(srv[0].menu, false, "a Server's console has nowhere else to run");
  assert.deepEqual(contextChips({ mode: "browser", folderNeeded: true }).map((c) => [c.label, c.warn]).slice(1, 2), [["Folder: Default folder", false]], "a Server never asks for a folder first");
  const desk = contextChips({ mode: "desktop", folderNeeded: true });
  assert.deepEqual(desk.map((c) => c.label), ["This computer", "Pick a folder", "Worktree off", "Permissions: Asks first"]);
  assert.equal(desk[1].warn, true); assert.equal(desk[1].menu, true);
  assert.equal(contextChips({ mode: "desktop", switching: true })[0].menu, true, "with Server switching the machine chip is a menu");
  assert.equal(contextChips({ mode: "desktop" })[1].label, "Folder: Default folder");
});

test("isFirstRun and cliLine: the cards only on Desktop with no chats; the short list says version and accounts, or not found", async () => {
  const F = await imp("lib/firstRun.js");
  assert.equal(F.isFirstRun("desktop", []), true); assert.equal(F.isFirstRun("desktop", null), true);
  assert.equal(F.isFirstRun("desktop", [row("a", "idle", 1)]), false);
  assert.equal(F.isFirstRun("browser", []), false, "never on a Server's console");
  const cards = F.cliCards(CLIS_SOME, "unix");
  const accts = [{ kind: "claude" }, { kind: "claude" }, { kind: "api" }, { kind: "codex" }];
  assert.deepEqual(F.cliLine(cards[0], accts), { title: "Claude Code", sub: "claude · 2.4.1 · 3 accounts", found: true, state: "ready" });      // the api account
  assert.deepEqual(F.cliLine(cards[1], accts), { title: "OpenAI Codex CLI", sub: "codex · not found", found: false, state: "missing" });
  assert.equal(F.cliLine(F.cliCards({ ok: true, clis: [{ kind: "copilot", found: true }] })[0], []).sub, "copilot · version not known");
  assert.equal(F.cliLine(null), null);
});

test("cliLine state: Ready only when an account of that CLI is signed in (has who, or the engine's yes), or for claude a provider; else Sign in", async () => {
  const F = await imp("lib/firstRun.js");
  for (const kind of ["claude", "codex", "copilot"]) {
    const card = F.cliCards({ ok: true, clis: [{ kind, found: true }] })[0], other = kind === "claude" ? "codex" : "claude";
    assert.equal(F.cliLine(card, []).state, "signin", kind + ": no account");
    assert.equal(F.cliLine(card, [{ kind }, { kind, who: "" }]).state, "signin", kind + ": an account that is not signed in");
    assert.equal(F.cliLine(card, [{ kind: other, who: "you@example.com" }]).state, "signin", kind + ": another CLI's sign-in does not count");
    assert.equal(F.cliLine(card, [{ kind }, { kind, who: "you@example.com" }]).state, "ready", kind);
    assert.equal(F.cliLine(card, [{ kind }, { kind, signedIn: true }]).state, "ready", kind + ": signed in with no email to show (Codex, a routed Claude folder)");
    assert.equal(F.cliLine(card, [{ kind, signedIn: false }]).state, "signin", kind);
    assert.equal(F.cliLine(card, [{ kind: other, signedIn: true }]).state, "signin", kind + ": another CLI's yes does not count");
    assert.equal(F.cliLine(card, [{ kind: "api" }]).state, kind === "claude" ? "ready" : "signin", kind + ": a provider runs in Claude Code only");
    assert.equal(F.cliLine(F.cliCards({ ok: true, clis: [{ kind, found: false }] })[0], [{ kind, who: "you@example.com" }]).state, "missing", kind);
  }
});

test("setupDone and cliSummary: set up once a CLI is signed in and a chat exists; the one line names the ready CLIs and counts the rest", async () => {
  const F = await imp("lib/firstRun.js");
  const all = F.cliCards({ ok: true, clis: [{ kind: "claude", found: true, version: "2.4.1" }, { kind: "codex", found: true }, { kind: "copilot", found: false }] });
  const signed = [{ kind: "claude", who: "you@example.com" }];
  assert.equal(F.setupDone({ cards: all, accounts: signed, sessions: [row("a", "idle", 1)] }), true);
  assert.equal(F.setupDone({ cards: all, accounts: signed, sessions: [] }), false, "no chat yet");
  assert.equal(F.setupDone({ cards: all, accounts: [], sessions: [row("a", "idle", 1)] }), false, "found but not signed in");
  assert.equal(F.setupDone({ cards: F.cliCards(CLIS_NONE), accounts: signed, sessions: [row("a", "idle", 1)] }), false, "nothing installed");
  assert.equal(F.setupDone({}), false);
  assert.equal(F.cliSummary(all, signed), "Claude Code ready, 1 needs sign-in, 1 not installed");
  assert.equal(F.cliSummary(all, [...signed, { kind: "codex", signedIn: true }]), "Claude Code and Codex ready, 1 not installed");
  const three = F.cliCards({ ok: true, clis: [{ kind: "claude", found: true }, { kind: "codex", found: true }, { kind: "copilot", found: true }] });
  assert.equal(F.cliSummary(three, signed), "Claude Code ready, 2 need sign-in");
  assert.equal(F.cliSummary(three, [...signed, { kind: "codex", who: "x" }, { kind: "copilot", who: "y" }]), "Claude Code, Codex and Copilot ready");
  assert.equal(F.cliSummary(F.cliCards(CLIS_NONE), []), "3 not installed");
  assert.equal(F.cliSummary([], []), "");
  assert.doesNotMatch(F.cliSummary(all, signed), /\u2014/, "no em dash");
});

test("New chat once set up: the CLI list is one line with a Settings link to Settings › Accounts", async (t) => {
  withDom(t, { accounts: () => [{ id: "work", kind: "claude", who: "you@example.com" }] });
  const A = await imp("lib/accounts.js");
  A.setAccounts([{ id: "work", kind: "claude", who: "you@example.com" }]); t.after(() => A.setAccounts([]));
  const state = { route: { dest: "sessions", id: null, draft: true, project: "" }, projects: PROJECTS, sessions: [row("a", "idle", 1)], conn: "open", switching: false, machines: [], termsLoaded: true, v2terms: [] };
  const { setMentionSource } = await imp("ui/mention.js"); setMentionSource({ ws: null, getState: () => state });
  const { createNewChat } = await imp("ui/newChat.js");
  const went = [];
  const nc = createNewChat({ ws: { send: () => true }, bus: { on: () => () => {} }, getState: () => state, nav: (h) => went.push(h) });
  document.body.append(nc.el); nc.update(state); await flush(); await flush();
  const fr = nc.el.querySelector(".fr-short.fr-done");
  assert.ok(fr, "the one-line form");
  assert.equal(fr.querySelectorAll(".li").length, 0, "no list rows");
  assert.equal(fr.querySelector(".sec"), null, "no heading");
  assert.equal(text(fr.querySelector(".fr-sum")).replace(/\s+/g, " ").trim(), "CLIs: Claude Code ready, 2 not installed. Settings");
  const a = fr.querySelector("a.fr-sum-a");
  assert.equal(a.getAttribute("href"), "#/settings/accounts");
  a.dispatchEvent(new Event("click", { cancelable: true }));
  assert.deepEqual(went, ["#/settings/accounts"]);
  assert.equal(nc.el.querySelector(".nc-open-row").hidden, true, "an idle chat and nothing open: no Open chats button");
  const css = src("newchat.css");
  assert.match(css, /\.fr-sum-a \{[^}]*min-height: 44px/); assert.match(css, /\.nc-open \{[^}]*min-height: 44px/);
});

test("New chat's CLI list: Ready only for a signed-in CLI, else Sign in that opens Settings › Accounts; opening New chat again asks again", async (t) => {
  let served = [{ id: "work", kind: "claude", who: "you@example.com" }, { id: "copilot", kind: "copilot" }, { id: "codex", kind: "codex", signedIn: true }];
  const asked = withDom(t, { accounts: () => served, clis: { ok: true, clis: [{ kind: "claude", found: true, version: "2.4.1" }, { kind: "codex", found: true, version: "0.9.0" }, { kind: "copilot", found: true, version: "1.0.0" }] } });
  const A = await imp("lib/accounts.js");
  A.setAccounts(served); t.after(() => A.setAccounts([]));
  const state = { route: { dest: "sessions", id: null, draft: true, project: "" }, projects: PROJECTS, conn: "open", switching: false, machines: [], termsLoaded: true, v2terms: [] };
  const { setMentionSource } = await imp("ui/mention.js"); setMentionSource({ ws: null, getState: () => state });
  const { createNewChat } = await imp("ui/newChat.js");
  const went = [];
  const nc = createNewChat({ ws: { send: () => true }, bus: { on: () => () => {} }, getState: () => state, nav: (h) => went.push(h) });
  document.body.append(nc.el); nc.update(state); await flush(); await flush();
  const rowOf = (name) => nc.el.querySelectorAll(".fr-short .li").find((r) => text(r).includes(name));
  assert.match(text(rowOf("Claude Code")), /Ready/);
  assert.match(text(rowOf("OpenAI Codex CLI")), /Ready/, "a signed-in Codex, which has no email to show");
  assert.doesNotMatch(text(rowOf("GitHub Copilot CLI")), /Ready/);
  rowOf("GitHub Copilot CLI").querySelectorAll("button").find((b) => text(b) === "Sign in").click();
  assert.deepEqual(went, ["#/settings/accounts"]);
  const before = asked.filter((u) => /\/api\/v2\/clis/.test(u)).length;
  nc.update(state); await flush();
  assert.equal(asked.filter((u) => /\/api\/v2\/clis/.test(u)).length, before, "an update of the open screen does not ask again");
  served = [served[0], { id: "copilot", kind: "copilot", who: "device-a-user" }, served[2]];      // signed in while away
  nc.hide(); nc.update(state); await flush(); await flush(); await flush();
  assert.match(text(rowOf("GitHub Copilot CLI")), /Ready/, "the new sign-in shows on the way back");
  const after = asked.filter((u) => /\/api\/v2\/clis/.test(u));
  assert.equal(after.length, before + 1);
  assert.doesNotMatch(after.at(-1), /fresh/);
});

test("New chat on a Server's console: header, hero, On the Server, folder chip, Open chats, pick-up list capped at 3 beside it, no first run", async (t) => {
  const sessions = [row("a", "running", 1), row("b", "needs_you", 2), row("c", "idle", 3), ...Array.from({ length: 6 }, (_, i) => row("w" + i, "running", 10 + i))];
  const { el, asked } = await renderNewChat(t, { sessions });
  assert.equal(el.querySelector(".hd h2").textContent, "New chat", "the page header");
  assert.ok(el.querySelector(".hero .brand-lockup"), "the lockup in the hero");
  assert.match(text(el.querySelector(".hero-title")), /What should Byx work on\?/);
  const chips = el.querySelectorAll(".hero-ctx .tag").map((c) => text(c).replace(/\s*▾$/, ""));
  assert.deepEqual(chips, ["On the Server", "Folder: Default folder", "Worktree off", "Permissions: Asks first"]);
  assert.ok(!el.querySelector(".tag.pick"), "a Server keeps its default folder");
  assert.equal(el.querySelector(".nc-pick").hidden, true);
  const open = el.querySelector(".nc-open-row a.btn.nc-open");
  assert.ok(open && !el.querySelector(".nc-open-row").hidden, "the Open chats button");
  assert.equal(text(open), "Open chats (7 running)", "nothing open: the newest chat running or needing you; more than one running, so Open chats");
  assert.equal(open.getAttribute("href"), "#/sessions/a");
  const pu = el.querySelector(".nc-pickup");
  assert.equal(pu.hidden, false);
  assert.match(text(pu.querySelector(".sec")), /Pick up where you left off/);
  const rows = pu.querySelectorAll("a.li");
  assert.equal(rows.length, 3, "at most 3 beside the Open chats button");
  assert.ok(!rows.some((r) => r.getAttribute("href") === "#/sessions/a"), "not the chat the button opens");
  assert.equal(rows[0].getAttribute("href"), "#/sessions/b", "needs you first");
  assert.ok(rows.every((r) => r.querySelector(".pill")), "each with its pill");
  assert.ok(!rows.some((r) => r.getAttribute("href") === "#/sessions/c"), "an idle chat is not offered");
  const fr = el.querySelector(".fr-short");
  assert.ok(fr && !el.querySelector(".frcards"), "a Server shows only the short CLI list, never the first-run cards");
  assert.equal(fr.getAttribute("aria-label"), "CLIs on this Server");
  assert.match(text(fr.querySelector(".sec")), /CLIs on this Server/);
  assert.ok(asked.some((u) => /\/api\/v2\/clis/.test(u)), "the Server's own CLIs are asked for");
  gate.assertNoTrace({ el, text: text(el), labels: [], nav: [], traces: [] }, "New chat, public Server");
  assert.doesNotMatch(text(el), /Workflow|Tasks|usage/i);
});

test("New chat reads the app's own state (the terminals, before any rows exist) and has the @ button the concept draws", async (t) => {
  const asked = withDom(t); void asked;
  const state = { route: { dest: "sessions", id: null, draft: true, project: "" }, projects: PROJECTS, conn: "open", switching: false, machines: [], termsLoaded: true,
    v2terms: [{ id: "t1", title: "Fix the header", status: "needs_you", cwd: PROJECTS[0].path, project: "demo-app", account: "work", lastActiveAt: NOW, createdAt: NOW - 1000 }, { id: "t2", title: "Idle one", status: "idle", cwd: PROJECTS[0].path, lastActiveAt: NOW, createdAt: NOW }] };
  const { setMentionSource } = await imp("ui/mention.js"); setMentionSource({ ws: null, getState: () => state });
  const { createNewChat } = await imp("ui/newChat.js");
  const nc = createNewChat({ ws: { send: () => true }, bus: { on: () => () => {} }, getState: () => state, nav: () => {} });
  document.body.append(nc.el); nc.update(state);
  const open = nc.el.querySelector(".nc-open-row a.nc-open");
  assert.equal(open.getAttribute("href"), "#/sessions/t1", "the chat that needs you, from the terminals");
  assert.equal(nc.el.querySelector(".nc-pickup").hidden, true, "its one pick-up row would only repeat the button");
  assert.equal(nc.el.querySelectorAll(".nc-pickup a.li").length, 0);
  assert.ok(nc.el.querySelector(".composer .c-at"), "the @ button");
  const sl = nc.el.querySelector(".composer .c-sl");
  assert.ok(sl, "the / button, next to @, as in a chat");
  const bar = [...sl.parentNode.childNodes]; assert.equal(bar.indexOf(sl), bar.indexOf(nc.el.querySelector(".composer .c-at")) + 1, "right after @");
});

test("New chat: / opens the commands and skills menu (button or typed), the pick goes at the start of the first message, and a /command it cannot run is refused", async (t) => {
  withDom(t);
  const state = { route: { dest: "sessions", id: null, draft: true, project: "" }, projects: PROJECTS, conn: "open", switching: false, machines: [], termsLoaded: true, v2terms: [] };
  const { setMentionSource } = await imp("ui/mention.js"); setMentionSource({ ws: null, getState: () => state });
  const { createNewChat } = await imp("ui/newChat.js");
  const sent = [];
  const nc = createNewChat({ ws: { send: (m) => { if (m.type !== "v2_models") sent.push(m); return true; } }, bus: { on: () => () => {} }, getState: () => state, nav: () => {} });
  document.body.append(nc.el); nc.update(state);
  const ta = nc.el.querySelector(".composer textarea");
  nc.el.querySelector(".composer .c-sl").dispatchEvent(new Event("click"));
  assert.equal(ta.value, "/", "the / button puts / at the start");
  const menuEl = () => nc.el.querySelector(".composer .cmenu, .composer [role=listbox]");
  assert.ok(menuEl(), "and opens the menu");
  const first = menuEl().querySelector("[role=option]");
  assert.ok(first, "with commands in it");
  first.dispatchEvent(new Event("click"));
  assert.match(ta.value, /^\/\S+ $/, "the picked command is in the box, ready for the rest of the message");
  ta.value = "/config";
  const before = sent.length;
  nc.el.querySelector(".composer .send").dispatchEvent(new Event("click"));
  assert.equal(sent.length, before, "a command that needs an argument (or opens a full-screen menu) is not sent as a first message");
  assert.match(nc.el.querySelector(".hero-msg").textContent, /\/config needs an argument/);
});

test("New chat: the account menu says who an account is signed in as, or Not signed in; a model list that arrives is drawn at once", async (t) => {
  const A = await imp("lib/accounts.js"), L = await imp("lib/modelList.js"); L.forgetLists(); t.after(() => { A.setAccounts([]); L.forgetLists(); });
  A.setAccounts([{ id: "work", kind: "claude", default: true, who: "a@example.com" }, { id: "alt", kind: "claude", signedIn: false }]);
  const s = await spaceScreen(t, { store: { "byx.v2.model.account.work": "claude-opus-5-5" } }), chip = (re) => s.nc.el.querySelectorAll(".composer .chip").find((c) => re.test(text(c)));
  assert.ok(chip(/claude-opus-5-5/)); L.putList("", { type: "v2_models", account: "work", source: "tool", fetchedAt: 1, defaults: [{ id: "sonnet", label: "Sonnet 5.5" }], models: [{ id: "claude-opus-5-5", label: "Opus 5.5" }] });
  assert.ok(chip(/Opus 5\.5/), "with no update of the page"); assert.ok(!chip(/claude-opus-5-5/));
  chip(/work/).click(); assert.deepEqual(document.body.querySelector(".menu").querySelectorAll("button").map((b) => b.querySelector("small").textContent), ["a@example.com", "Not signed in"]);
});

test("New chat: a lost socket or a refusal gives the Send button back with the text and the files still there; Start sends the files, and ?tab=term opens the chat on its Terminal tab", async (t) => {
  const s = await spaceScreen(t, { route: { tab: "term" } }), prev = globalThis.XMLHttpRequest, id = "new/1700000000000-a1b2c3-brief.md"; t.after(() => { globalThis.XMLHttpRequest = prev; });
  globalThis.XMLHttpRequest = class { open() {} setRequestHeader() {} abort() {} send() { this.status = 200; this.responseText = JSON.stringify({ ok: true, file: { id, name: "brief.md", size: 3 } }); this.onload(); } };
  await s.nc.composer.addFiles([{ name: "brief.md", size: 3, type: "text/markdown" }]); await flush();
  const send = s.nc.el.querySelector(".composer .send"), ta = s.nc.el.querySelector(".composer textarea"), last = () => s.sent[s.sent.length - 1];
  const kept = (n, words) => { assert.equal(send.disabled, false); assert.equal(ta.value, "read it"); assert.equal(s.nc.el.querySelectorAll(".composer .fchip").length, 1); assert.match(s.nc.el.querySelector(".hero-msg").textContent, words); assert.equal(s.sent.length, n); assert.deepEqual(last().files, [id]); };
  s.send("read it"); assert.equal(send.disabled, true); s.handlers.v2_term_error({ type: "v2_term_error", rid: last().rid, error: "No room" }); kept(1, /No room/);
  s.send("read it"); assert.equal(send.disabled, true); s.state.conn = "closed"; s.nc.update(s.state); kept(2, /Lost the connection/); s.state.conn = "open"; s.nc.update(s.state);
  s.send("read it"); s.handlers.v2_term_created({ type: "v2_term_created", rid: last().rid, terminal: { id: "t9" } });
  assert.equal(globalThis.location.hash, "#/sessions/t9?tab=term"); assert.equal(ta.value, ""); assert.equal(send.disabled, false);
});

test("New chat: the account chip follows the account table without anything else being redrawn, and Start uses the account it shows; a saved Claude model goes out before the model list has come", async (t) => {
  withDom(t); const prevLs = globalThis.localStorage, mem = { "byx.v2.accountPref": "home", "byx.v2.model.account.home": "claude-opus-5-5", "byx.v2.model.account.new": "claude-opus-5-4" };
  globalThis.localStorage = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } };
  t.after(() => { if (prevLs) globalThis.localStorage = prevLs; else delete globalThis.localStorage; });
  const A = await imp("lib/accounts.js"), L = await imp("lib/modelList.js"); L.forgetLists(); t.after(() => { A.setAccounts([]); L.forgetLists(); });
  A.setAccounts([{ id: "work", kind: "claude", default: true }, { id: "home", kind: "claude" }]);
  const sent = [], state = { route: { dest: "sessions", id: null, draft: true, project: "" }, projects: PROJECTS, sessions: [], conn: "open", switching: false, machines: [], v2terms: [] };
  const { setMentionSource } = await imp("ui/mention.js"); setMentionSource({ ws: null, getState: () => state });
  const { createNewChat } = await imp("ui/newChat.js");
  const nc = createNewChat({ ws: { send: (m) => { if (m.type !== "v2_models") sent.push(m); return true; } }, bus: { on: () => () => {} }, getState: () => state, nav: () => {} });
  document.body.append(nc.el); nc.update(state); await flush();
  const chips = () => nc.el.querySelectorAll(".composer .chip").map((c) => text(c).trim()).join("|");
  assert.match(chips(), /home/); assert.match(chips(), /claude-opus-5-5/);
  A.setAccounts([{ id: "new", kind: "claude", default: true }, { id: "work", kind: "claude" }]); nc.update(state);      // as many accounts as before: 'home' is gone
  assert.match(chips(), /new/); assert.doesNotMatch(chips(), /home/);
  nc.el.querySelector(".composer textarea").value = "hello"; nc.el.querySelector(".composer .send").click(); await flush();
  assert.deepEqual([sent[0].account, sent[0].model], ["new", "claude-opus-5-4"]);
});

test("New chat with nothing to pick up hides the section", async (t) => {
  const { el } = await renderNewChat(t, { sessions: [row("c", "idle", 3), row("s", "stopped", 9)] });
  assert.equal(el.querySelector(".nc-pickup").hidden, true);
});

test("Desktop first run: Pick a folder (warning tag) and its line until a folder is picked; the three CLI cards; then the short list once there are chats", async (t) => {
  const { el, nc, state } = await renderNewChat(t, { desktop: true, sessions: [] });
  const chips = el.querySelectorAll(".hero-ctx .tag");
  assert.equal(text(chips[0]).trim(), "This computer");
  assert.ok(chips[1].classList.contains("pick"), "the folder chip is the amber Pick a folder tag");
  assert.match(text(chips[1]), /^Pick a folder/);
  assert.equal(el.querySelector(".nc-pick").hidden, false);
  assert.equal(el.querySelector(".nc-pick").textContent, "Pick the folder this chat works in first.");
  const fr = el.querySelector(".frw");
  assert.ok(fr, "the first-run block");
  assert.equal(fr.querySelectorAll(".frc").length, 3, "three cards");
  assert.equal(fr.querySelectorAll(".frc.miss").length, 2, "two not found");
  assert.match(text(fr), /That sign-in belongs to the CLI/);
  assert.ok(fr.querySelectorAll("button").some((b) => text(b) === "Check again"));
  assert.ok(fr.querySelectorAll("code.frcmd").length === 2, "the install command on each missing card");
  // the folder sheet from the chip: projects only (no typed path), Enter picks, and the rule is satisfied
  chips[1].click();
  const sheet = document.body.querySelector(".fp-sheet");
  assert.ok(sheet, "Choose where to work opens");
  assert.match(text(sheet), /New chat offers your home folder and the projects/);
  assert.equal(sheet.querySelector("input").getAttribute("placeholder"), "Search projects, or type a folder's path to add it");
  dom.key(sheet.querySelector("input"), "ArrowDown");      // from Default folder to the first project
  dom.key(sheet.querySelector("input"), "Enter");
  assert.equal(document.body.querySelector(".fp-sheet"), null, "Enter used it and closed the sheet");
  nc.update(state);
  assert.equal(el.querySelector(".nc-pick").hidden, true, "the line goes once a folder is picked");
  assert.match(text(el.querySelectorAll(".hero-ctx .tag")[1]), /^Folder: demo-app/);
  assert.ok(!el.querySelector(".hero-ctx .tag.pick"));
  // a chat now exists: the short list replaces the cards
  state.sessions = [row("a", "running", 1)]; nc.update(state);
  assert.ok(!el.querySelector(".frc"), "no cards after the first run");
  const short = el.querySelector(".fr-short");
  assert.ok(short, "CLIs on this computer, short list");
  assert.match(text(short), /claude · 2\.4\.1/); assert.match(text(short), /codex · not found/);
  const how = short.querySelectorAll("button").find((b) => text(b) === "How to install");
  assert.equal(how.getAttribute("aria-expanded"), "false");
  how.click();
  assert.ok(el.querySelector(".fr-hows code.frcmd"), "How to install opens the command in place");
  assert.equal(el.querySelector('[data-cli="codex"]').getAttribute("aria-expanded"), "true");
});

test("Desktop first run with no CLI found says so and keeps Check again", async (t) => {
  const { el } = await renderNewChat(t, { desktop: true, clis: CLIS_NONE });
  assert.match(text(el.querySelector(".frw")), /None of the three CLIs is installed yet/);
  assert.equal(el.querySelectorAll(".frc.miss").length, 3);
});

test("folder sheet: projects only in New chat, a typed path elsewhere; arrows move, Home/End jump, Enter picks, Esc closes", async (t) => {
  withDom(t);
  const { openFolderPicker, folderRows, moveChoice } = await imp("ui/folderPicker.js");
  assert.deepEqual(folderRows({ projects: PROJECTS, recent: ["/tmp/x", PROJECTS[0].path], projectsOnly: true }).map((r) => r.name), ["Default folder", "demo-app", "notes"], "New chat: home and projects only");
  const all = folderRows({ projects: PROJECTS, recent: ["/tmp/x", PROJECTS[0].path], q: "" });
  assert.deepEqual(all.map((r) => [r.section, r.name]), [["", "Default folder"], ["Projects", "demo-app"], ["", "notes"], ["Recent folders", "x"]], "a recent folder that is a project is listed once");
  assert.deepEqual(folderRows({ projects: PROJECTS, q: "~/work/old" }).map((r) => r.section), ["Other"], "a typed path is offered when it is not New chat");
  assert.deepEqual(folderRows({ projects: PROJECTS, q: "~/work/old", projectsOnly: true }), [], "never in New chat");
  assert.equal(moveChoice(-1, 3, "ArrowDown"), 0); assert.equal(moveChoice(2, 3, "ArrowDown"), 2); assert.equal(moveChoice(0, 3, "ArrowUp"), 0);
  assert.equal(moveChoice(1, 3, "End"), 2); assert.equal(moveChoice(2, 3, "Home"), 0); assert.equal(moveChoice(0, 0, "ArrowDown"), -1);

  let got = null;
  openFolderPicker({ projects: PROJECTS, projectsOnly: true, current: "", onPick: (p) => { got = p; } });
  let s = document.body.querySelector(".fp-sheet");
  assert.equal(document.activeElement, s.querySelector("input"), "focus starts in the search box");
  assert.equal(s.querySelector(".fpl").getAttribute("role"), "listbox");
  const on = () => text(s.querySelector(".fpr.on .fpm b"));
  assert.equal(on(), "Default folder");
  dom.key(s.querySelector("input"), "ArrowDown"); assert.equal(on(), "demo-app");
  dom.key(s.querySelector("input"), "ArrowDown"); assert.equal(on(), "notes");
  dom.key(s.querySelector("input"), "ArrowDown"); assert.equal(on(), "notes", "stops at the end");
  dom.key(s.querySelector(".fpr.on"), "Home"); assert.equal(on(), "Default folder");
  assert.equal(document.activeElement, s.querySelector(".fpr.on"), "arrows on a row move focus with the choice");
  assert.equal(s.querySelector(".fpr.on").getAttribute("aria-selected"), "true");
  dom.key(s.querySelector(".fpr.on"), "ArrowDown");
  assert.match(text(s.querySelector(".sheet-foot")), /Use demo-app/);
  dom.key(s.querySelector(".fpr.on"), "Enter");
  assert.equal(got, PROJECTS[0].path, "Enter picks the chosen row");
  assert.equal(document.body.querySelector(".fp-sheet"), null);

  got = "untouched";
  openFolderPicker({ projects: PROJECTS, projectsOnly: true, current: PROJECTS[1].path, onPick: (p) => { got = p; } });
  s = document.body.querySelector(".fp-sheet");
  assert.equal(on(), "notes", "the current folder starts chosen");
  dom.key(s.querySelector("input"), "Escape");
  assert.equal(document.body.querySelector(".fp-sheet"), null, "Esc closes");
  assert.equal(got, "untouched", "and picks nothing");

  openFolderPicker({ projects: PROJECTS, recent: [], current: "", onPick: (p) => { got = p; } });
  s = document.body.querySelector(".fp-sheet"); const q = s.querySelector("input");
  q.value = "/srv/data"; q.dispatchEvent(new Event("input"));
  assert.ok(s.querySelectorAll(".fph").some((x) => text(x) === "Other"));
  dom.key(q, "Enter");
  assert.equal(got, "/srv/data", "outside New chat Enter takes a typed path");
});

test("folder sheet in New chat with onAdd: a typed repo path is offered as Add as a project; picked only once the server took it, a refusal keeps the sheet open", async (t) => {
  withDom(t);
  const { openFolderPicker, folderRows } = await imp("ui/folderPicker.js");
  const rows = folderRows({ projects: PROJECTS, q: "~/elsewhere/tool", projectsOnly: true, addable: true });
  assert.deepEqual(rows.map((r) => [r.section, r.kind, r.name]), [["Other", "add", "Add tool as a project"]]);
  assert.deepEqual(folderRows({ projects: PROJECTS, q: PROJECTS[0].path, projectsOnly: true, addable: true }).map((r) => r.kind), ["project"], "a listed project is not offered again");
  let got = null; const asked = [];
  let answer = { ok: false, error: "/srv/plain is not a git repo (it has no .git): only a repo can be a project" };
  openFolderPicker({ projects: PROJECTS, projectsOnly: true, current: "", onPick: (p) => { got = p; }, onAdd: async (p) => { asked.push(p); return answer; } });
  const s = document.body.querySelector(".fp-sheet"), q = s.querySelector("input");
  q.value = "/srv/plain"; q.dispatchEvent(new Event("input"));
  assert.match(text(s.querySelector(".sheet-foot")), /Add and use/);
  dom.key(q, "Enter"); await flush();
  assert.deepEqual(asked, ["/srv/plain"]); assert.equal(got, null);
  assert.ok(document.body.querySelector(".fp-sheet"), "a refusal keeps the sheet open");
  assert.match(text(s.querySelector(".fp-err")), /not a git repo/);
  answer = { ok: true, path: "/srv/repo" };
  q.value = "/srv/repo"; q.dispatchEvent(new Event("input")); dom.key(q, "Enter"); await flush();
  assert.equal(got, "/srv/repo", "the server's path is picked"); assert.equal(document.body.querySelector(".fp-sheet"), null);
});

test("project picker (#states Pickers): arrows move, Enter picks, Esc closes; the concept's surface and heading", async (t) => {
  withDom(t);
  const win = { add: globalThis.addEventListener, remove: globalThis.removeEventListener };      // the box closes on a window resize or blur
  globalThis.addEventListener = () => {}; globalThis.removeEventListener = () => {};
  t.after(() => { globalThis.addEventListener = win.add; globalThis.removeEventListener = win.remove; });
  const { openProjectPicker } = await imp("ui/projectPicker.js");
  let got = null;
  openProjectPicker({ at: { x: 10, y: 10 }, projects: PROJECTS.concat([{ name: "docs-site", path: "/home/demo/projects/docs-site" }]), current: "notes", title: "Move to project", onPick: (n) => { got = n; } });
  await flush();      // its outside-click and key listeners go on in a timeout
  const box = document.body.querySelector(".ppk"), input = box.querySelector("input");
  const on = () => text(box.querySelector(".ppk-row.on .ppk-n"));
  assert.equal(on(), "notes", "the current project first");
  dom.key(input, "ArrowDown"); assert.equal(on(), "demo-app");
  dom.key(input, "ArrowUp"); dom.key(input, "ArrowUp"); assert.equal(on(), "notes");
  dom.key(input, "ArrowDown"); dom.key(input, "Enter");
  assert.equal(got, "demo-app");
  assert.equal(document.body.querySelector(".ppk"), null);
  openProjectPicker({ at: { x: 10, y: 10 }, projects: PROJECTS, current: "notes", onPick: (n) => { got = n; } });
  await flush();
  dom.key(document.body.querySelector(".ppk input"), "Escape");
  assert.equal(document.body.querySelector(".ppk"), null, "Esc closes");
  const css = src("components.css");      // R22 moved the picker surface into components.css
  assert.match(css, /\.ppk \{ background: var\(--bg1\); width: 236px;/);
  assert.match(css, /\.ppk-h \{[^}]*text-transform: uppercase/);
});

test("the New chat sources: lockup 46, the hero type token, no colour outside tokens.css, the chips through components.tag", () => {
  const nc = src("ui/newChat.js"), css = src("newchat.css");
  assert.match(nc, /class: "hero" \}, lockup\(46\)/);
  assert.match(css, /\.hero-title \{[^}]*font: var\(--t-hero\)/);
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(|hsl\(/i, "colours only from tokens");
  assert.match(nc, /tag\(fc\.label, \{ warn: fc\.warn/);
  assert.match(src("ui/folderPicker.js"), /projectsOnly \? h\("p", \{ class: "fp-note" \}/);
});

// A New chat whose Where is a connected Linked Server, with a session stub for that Server (lib/linkedServers.js session(id): listed(), accounts(), modes(), name)
// The picks of a Server are kept under its address (its origin), never its machine id: ids are given by the order the Servers are read in, again at each start.
const ORIGIN = "https://studio.example.ts.net", KEY = "byx.v2.newChatRemote." + ORIGIN, KEY_LAPTOP = "byx.v2.newChatRemote.https://laptop.example.ts.net";
// sessionless: no session for it (the dev flag's made-up Servers); status: the machine's status; localAccounts: this computer's own account table; baseUrl: the Server's address
async function renderRemote(t, { listed = true, dropped = false, name = "Studio", accounts = [{ name: "work" }, { name: "home" }], modes = ["default", "acceptEdits", "plan"], store = {}, sessionless = false, status = "connected", localAccounts = null, baseUrl = ORIGIN } = {}) {
  withDom(t);
  const prevLoc = globalThis.location, prevLs = globalThis.localStorage, mem = { ...store };
  globalThis.location = { hash: "#/new" };
  globalThis.localStorage = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } };
  t.after(() => { globalThis.location = prevLoc; if (prevLs) globalThis.localStorage = prevLs; else delete globalThis.localStorage; });
  const T = await imp("lib/transport.js");
  T.configure({ baseUrl: "http://127.0.0.1:4321", headers: { "X-Byx-Launch": "k".repeat(40) } }); t.after(() => T.configure(null));
  const F = await imp("lib/firstRun.js"); F.forgetFolderPickedHere(); t.after(() => F.forgetFolderPickedHere());
  if (localAccounts) { const A = await imp("lib/accounts.js"); A.setAccounts(localAccounts); t.after(() => A.setAccounts([])); }
  const sess = { name, state: { listed, dropped, accounts, modes }, listed: () => sess.state.listed, dropped: () => sess.state.dropped, accounts: () => sess.state.accounts, modes: () => sess.state.modes };
  const machine = { id: "studio", name, baseUrl, status, level: 6, minLevel: 1, version: "1", features: [], problem: "", note: "", lastSeen: 1, sync: { mark: "off" }, sshHosts: [], projects: ["app"], colors: {}, chats: [], archived: [] };
  const state = { route: { dest: "sessions", id: null, draft: true, project: "", on: "studio" }, projects: PROJECTS, sessions: [], conn: "open", switching: true, machines: [machine], termsLoaded: true, v2terms: [] };
  const { setMentionSource } = await imp("ui/mention.js"); setMentionSource({ ws: null, getState: () => state });
  const { createNewChat } = await imp("ui/newChat.js");
  const asks = [];
  const nc = createNewChat({ ws: { send: () => true }, bus: { on: () => () => {} }, getState: () => state, nav: () => {}, sessionOf: (id) => (id === "studio" && !sessionless ? sess : null), remoteStart: async (id, ask) => { asks.push([id, ask]); return { ok: true, id: "studio~t1" }; } });
  document.body.append(nc.el); nc.update(state); await flush();
  const chips = () => nc.el.querySelectorAll(".composer .chip").map((c) => text(c).trim());
  const ctx = () => nc.el.querySelectorAll(".hero-ctx .tag").map((c) => text(c).trim());
  const chipOf = (re) => nc.el.querySelectorAll(".composer .chip").find((c) => re.test(text(c)));
  const tagOf = (re) => nc.el.querySelectorAll(".hero-ctx .tag").find((c) => re.test(text(c)));
  const items = () => { const m = document.body.querySelector(".menu"); return m ? m.querySelectorAll("button").map((b) => text(b).replace(/\s+/g, " ").trim()) : null; };
  const pickItem = (label) => { document.body.querySelector(".menu").querySelectorAll("button").find((b) => text(b).trim().startsWith(label)).click(); };
  const start = async (msg = "hello") => { nc.el.querySelector(".composer textarea").value = msg; nc.el.querySelector(".composer .send").click(); await flush(); await flush(); };
  return { nc, state, sess, mem, asks, chips, ctx, chipOf, tagOf, items, pickItem, start };
}

test("New chat on a Linked Server: its own accounts (first one by default), the models for that account, only its modes without plan; Start sends the picks and they are remembered per Server", async (t) => {
  const r = await renderRemote(t);
  assert.match(r.chips().join("|"), /work/, "the first account in the Server's list is the default");
  assert.ok(!r.chips().some((c) => /Server's default/.test(c)), "no greyed-out default chip any more");
  const model = r.chipOf(/Model|Default|Opus|Sonnet|Haiku/i);
  assert.ok(model && model.tagName === "BUTTON", "the model chip is enabled");
  r.chipOf(/work/).click();
  assert.deepEqual(r.items(), ["work", "home"], "exactly the Server's two accounts");
  r.pickItem("home"); r.nc.update(r.state);
  r.tagOf(/^Permissions/).click();
  assert.deepEqual(r.items().map((s) => s.replace(/ .*/, "")).filter((s) => s !== "Start"), ["Asks", "Edits"], "Plan only is not listed, and only the Server's modes are");
  assert.ok(!r.items().some((s) => /Bypass/.test(s)), "a mode the Server does not offer is not listed");
  r.pickItem("Edits"); r.nc.update(r.state);
  assert.match(r.ctx().join("|"), /Permissions: Edits allowed/);
  r.chipOf(/Opus|Sonnet|Haiku|Default/i).click();
  const first = r.items().find((s) => !/^(default)/i.test(s)); r.pickItem(first); r.nc.update(r.state);
  await r.start();
  assert.equal(r.asks.length, 1); assert.equal(r.asks[0][0], "studio");
  const ask = r.asks[0][1];
  assert.deepEqual([ask.account, ask.permission, ask.plan], ["home", "acceptEdits", false]);
  assert.equal(typeof ask.model, "string"); assert.ok(ask.model, "a model is passed");
  assert.deepEqual(JSON.parse(r.mem[KEY]), { account: "home", permission: "acceptEdits", models: { home: ask.model } }, "remembered per Server on this device");
  // coming back: the same picks
  const again = await renderRemote(t, { store: { [KEY]: r.mem[KEY] } });
  assert.ok(again.chips().some((c) => /home/.test(c)), again.chips().join("|"));
  assert.match(again.ctx().join("|"), /Permissions: Edits allowed/);
  // a remembered account the Server no longer lists falls back to the first; a mode it no longer offers to Asks first
  const stale = await renderRemote(t, { accounts: [{ name: "other" }, { name: "work" }], modes: ["default"], store: { [KEY]: JSON.stringify({ account: "home", permission: "acceptEdits" }) } });
  assert.ok(stale.chips().some((c) => /other/.test(c)) && !stale.chips().some((c) => /home/.test(c)));
  assert.match(stale.ctx().join("|"), /Permissions: Asks first/);
  await stale.start(); assert.deepEqual([stale.asks[0][1].account, stale.asks[0][1].permission], ["other", "default"]);
});

test("New chat on a Linked Server: the model menu is exactly the list for that account's tool; another Server's remembered picks, this computer's own and unreadable ones are not used", async (t) => {
  const { modelsFor } = await imp("lib/newChatModels.js");
  const other = JSON.stringify({ account: "home", model: "opus", permission: "acceptEdits" });
  const r = await renderRemote(t, { store: { [KEY_LAPTOP]: other, [KEY]: "{not json", "byx.v2.accountPref": "home", "byx.v2.newChatPerm": "acceptEdits" } });
  assert.ok(r.chipOf(/work/) && !r.chipOf(/home/), "the first account, not a pick made for another Server or for This computer: " + r.chips().join("|"));
  assert.match(r.ctx().join("|"), /Permissions: Asks first/);
  const labels = modelsFor("claude").map((m) => m[1]);
  r.chipOf(new RegExp("^" + labels[0])).click();
  assert.deepEqual(r.items(), labels, "the models for that account's tool, no more and no less");
  r.pickItem(labels[2]); r.nc.update(r.state);
  await r.start();
  assert.deepEqual([r.asks[0][1].account, r.asks[0][1].model, r.asks[0][1].permission], ["work", modelsFor("claude")[2][0], "default"]);
  assert.equal(r.mem[KEY_LAPTOP], other, "picking here leaves the other Server's picks alone");
});

test("New chat on a Linked Server: Plan still sends the picks; one account is a plain chip", async (t) => {
  const r = await renderRemote(t, { accounts: [{ name: "solo" }] });
  const acct = r.chipOf(/solo/); assert.ok(acct && acct.tagName !== "BUTTON", "one account: a plain chip, no menu");
  r.nc.el.querySelectorAll("[role=radio], .seg button").find((b) => /Plan/.test(text(b))).click();
  await r.start();
  assert.deepEqual([r.asks[0][1].account, r.asks[0][1].plan], ["solo", true]);
  assert.ok(r.asks[0][1].model, "nothing was picked, and the model the chip shows is still sent: what is on screen is what starts");
});

test("New chat on a Linked Server: 'Waiting for <name>…' until its list arrives, then the real chips without leaving the page; an older Server that lists no accounts says so", async (t) => {
  const r = await renderRemote(t, { listed: false, accounts: [] });
  const wait = r.chipOf(/Waiting for Studio…/); assert.ok(wait, r.chips().join("|")); assert.equal(wait.tagName, "SPAN", "disabled");
  assert.ok(!r.tagOf(/^Permissions/), "no Permissions chip before the list");
  r.sess.state.listed = true; r.sess.state.accounts = [{ name: "work" }, { name: "home" }]; r.sess.state.modes = ["default"];
  r.nc.update(r.state);
  assert.ok(!r.chipOf(/Waiting for/), "replaced"); assert.ok(r.chipOf(/work/)); assert.ok(r.tagOf(/^Permissions/));
  const old = await renderRemote(t, { listed: true, accounts: [], modes: [] });
  const why = old.chipOf(/default login and model/); assert.ok(why, old.chips().join("|"));
  assert.equal(text(why).trim(), "Studio: default login and model", "a short label"); assert.equal(why.tagName, "SPAN");
  assert.equal(why.getAttribute("title"), "Studio did not list its accounts: the chat uses its default login and model. An older Server does not say which accounts it has.", "the long sentence is the title");
  assert.ok(!old.tagOf(/^Permissions/));
});

test("New chat on a Linked Server: a dropped socket says '<name> is not connected' (Waiting is only for a Server still connecting), and the real chips come back with its list", async (t) => {
  const r = await renderRemote(t, { listed: false, dropped: true, accounts: [] });
  const gone = r.chipOf(/Studio is not connected/); assert.ok(gone, r.chips().join("|")); assert.equal(gone.tagName, "SPAN", "disabled");
  assert.ok(!r.chipOf(/Waiting for/)); assert.ok(!r.tagOf(/^Permissions/));
  r.sess.state.dropped = false; r.nc.update(r.state);
  assert.ok(r.chipOf(/Waiting for Studio…/) && !r.chipOf(/is not connected/), "connecting again, no list yet: Waiting");
  r.sess.state.listed = true; r.sess.state.accounts = [{ name: "work" }]; r.nc.update(r.state);
  assert.ok(r.chipOf(/work/) && !r.chipOf(/Waiting for|is not connected/));
});

test("New chat on a Linked Server: its accounts get a neutral dot, not this computer's colour for a same-named account; a long Server name is cut inside its chip", async (t) => {
  const { accountColor } = await imp("lib/group.js");
  const r = await renderRemote(t, { name: "A-very-long-server-name-that-goes-on-and-on-and-on" });
  const dotOf = (el) => el.querySelectorAll(".dot").map((d) => d.style.background);
  const acct = r.chipOf(/work/); const d = dotOf(acct); assert.equal(d.length, 1); assert.ok(d[0] && d[0] !== accountColor("work"), "neutral: " + d);
  acct.click(); const menuDots = document.body.querySelector(".menu").querySelectorAll(".dot").map((x) => x.style.background);
  assert.equal(menuDots.length, 2); assert.ok(menuDots.every((c) => c === d[0]), "one neutral dot for every account in the menu: " + menuDots);
  const wait = await renderRemote(t, { listed: false, accounts: [], name: "A-very-long-server-name-that-goes-on-and-on-and-on" });
  const note = wait.chipOf(/Waiting for/); assert.ok(note.querySelector(".chip-t"), "the text sits in the cut-off span, so the row cannot grow wider than the screen");
});

test("New chat on This computer is unchanged when a Linked Server exists (its chips are not the Server's)", async (t) => {
  const r = await renderRemote(t);
  r.nc.update({ ...r.state, route: { ...r.state.route, on: "", fresh: "x" } });
  assert.ok(!r.chips().some((c) => /Waiting for|did not list/.test(c)));
  assert.match(r.ctx().join("|"), /This computer/);
});

test("New chat on a Linked Server: every account it lists is a Claude login, even when this computer has a Copilot login or a provider with the same name", async (t) => {
  const { modelsFor } = await imp("lib/newChatModels.js");
  const claude = modelsFor("claude"), labels = claude.map((m) => m[1]);
  const r = await renderRemote(t, { localAccounts: [{ id: "alice", kind: "claude", default: true }, { id: "work", kind: "copilot" }, { id: "home", kind: "api", models: {}, modelList: ["vendor/glm-x"] }] });
  assert.notDeepEqual(modelsFor("copilot").map((m) => m[1]), labels, "the Copilot list is not the Claude list: the test means something");
  r.chipOf(new RegExp("^" + labels[0])).click();
  assert.deepEqual(r.items(), labels, "the Claude models for 'work', although this computer's 'work' is a Copilot login");
  r.pickItem(labels[1]); r.nc.update(r.state);
  r.tagOf(/^Permissions/).click();
  assert.ok(r.items().some((s) => /^Edits/.test(s)), "Edits allowed is offered (this computer's Copilot has no such mode, the Server's Claude does): " + r.items());
  r.pickItem("Edits"); r.nc.update(r.state);
  r.chipOf(/work/).click(); r.pickItem("home"); r.nc.update(r.state);      // and 'home', which is a provider here
  r.chipOf(new RegExp("^" + labels[0])).click();      // a model pick is kept per account: 'home' has none yet
  assert.deepEqual(r.items(), labels, "still the Claude models for 'home', not the provider's list");
  document.body.querySelector(".menu").querySelectorAll("button")[0].click();
  await r.start();
  const ask = r.asks[0][1];
  assert.ok(claude.some((m) => m[0] === ask.model), "a model the Server's Claude can run, not one of this computer's Copilot or provider names: " + ask.model);
  assert.deepEqual([ask.account, ask.permission], ["home", "acceptEdits"]);
  assert.match(r.ctx().join("|"), /Permissions: Edits allowed/);
});

test("New chat on a Linked Server: picks are kept by the Server's address, so another Server with the same name or machine id does not inherit them, and the old keys by machine id are not read", async (t) => {
  const a = await renderRemote(t);
  a.chipOf(/work/).click(); a.pickItem("home"); a.nc.update(a.state);
  assert.deepEqual(JSON.parse(a.mem[KEY]), { account: "home" }, "saved under the address");
  assert.ok(!Object.keys(a.mem).some((k) => k === "byx.v2.newChatRemote.studio"), "not under the machine id");
  const other = await renderRemote(t, { baseUrl: "https://studio.other.example.ts.net", store: { [KEY]: a.mem[KEY] } });      // a second Server also read as 'studio' by this run
  assert.ok(other.chipOf(/work/) && !other.chipOf(/home/), "its own first account, not the other Server's pick: " + other.chips().join("|"));
  const old = await renderRemote(t, { store: { "byx.v2.newChatRemote.studio": JSON.stringify({ account: "home" }) } });
  assert.ok(old.chipOf(/work/) && !old.chipOf(/home/), "a key made by machine id is not used");
  const same = await renderRemote(t, { store: { [KEY]: a.mem[KEY] } });
  assert.ok(same.chipOf(/home/), "the same address finds its picks");
});

test("New chat on a Linked Server: Auto only for an account that Server says can have it; a remembered Auto is not carried to its other accounts, and an older Server offers none", async (t) => {
  const all = ["plan", "acceptEdits", "auto", "default"], plain = ["plan", "acceptEdits", "default"];
  const modesOf = (r) => { r.tagOf(/^Permissions/).click(); const m = r.items().map((s) => s.replace(/ .*/, "")).filter((s) => s !== "Start"); r.tagOf(/^Permissions/).click(); return m; };
  const r = await renderRemote(t, { accounts: [{ name: "work", modes: all }, { name: "home", modes: plain }], modes: all });      // 'home' is routed to a provider on that Server: no Auto there
  assert.deepEqual(modesOf(r), ["Asks", "Edits", "Auto"], "the Server lists Auto for 'work'");
  r.tagOf(/^Permissions/).click(); r.pickItem("Auto"); r.nc.update(r.state);
  assert.match(r.ctx().join("|"), /Permissions: Auto/);
  r.chipOf(/work/).click(); r.pickItem("home"); r.nc.update(r.state);
  assert.match(r.ctx().join("|"), /Permissions: Asks first/, "the chip says what the chat will start in");
  assert.deepEqual(modesOf(r), ["Asks", "Edits"], "no Auto for 'home', although the Server has it for another account");
  await r.start(); assert.deepEqual([r.asks[0][1].account, r.asks[0][1].permission], ["home", "default"]);
  const back = await renderRemote(t, { accounts: [{ name: "work", modes: all }], modes: all, store: { [KEY]: JSON.stringify({ permission: "auto" }) } });
  await back.start(); assert.deepEqual([back.asks[0][1].account, back.asks[0][1].permission], ["work", "auto"], "the remembered Auto where the account has it");
  const old = await renderRemote(t, { modes: plain, store: { [KEY]: JSON.stringify({ permission: "auto" }) } });      // a Server from before Auto: no list per account, and none with Auto
  assert.deepEqual(modesOf(old), ["Asks", "Edits"]); await old.start(); assert.equal(old.asks[0][1].permission, "default");
});

test("New chat on a Linked Server: a made-up Server (no session) that shows as connected does not say 'not connected'; one that is not connected does", async (t) => {
  const up = await renderRemote(t, { sessionless: true });
  assert.ok(up.chipOf(/Studio: default login and model/), up.chips().join("|")); assert.ok(!up.chipOf(/not connected/));
  const down = await renderRemote(t, { sessionless: true, status: "offline" });
  assert.ok(down.chipOf(/Studio is not connected/), down.chips().join("|"));
});

test("remoteChoices: a Server's accounts are Claude logins; sweepRemotePicks keeps the picks of linked Servers only", async () => {
  const C = await imp("lib/remoteChoices.js");
  const mem = { [C.remoteKey("https://a.example.ts.net")]: "{}", [C.remoteKey("https://b.example.ts.net")]: "{}", "byx.v2.newChatRemote.studio": "{}", "byx.v2.other": "x" };
  const storage = { get length() { return Object.keys(mem).length; }, key: (i) => Object.keys(mem)[i] ?? null, getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } };
  C.sweepRemotePicks(["https://a.example.ts.net"], storage);
  assert.deepEqual(Object.keys(mem).sort(), [C.remoteKey("https://a.example.ts.net"), "byx.v2.other"].sort(), "the unlinked Server's picks, and an old key by machine id, are gone; nothing else is touched");
  C.forgetRemotePicks("https://a.example.ts.net", storage); assert.deepEqual(Object.keys(mem), ["byx.v2.other"]);
  const sess = { listed: () => true, dropped: () => false, accounts: () => [{ name: "x" }], modes: () => ["default"] };
  const c = C.remoteChoices({ machine: { name: "S", baseUrl: "", status: "connected" }, sess, storage });
  assert.equal(c.kind, "claude"); C.remoteSave("", { account: "x" }, storage); assert.deepEqual(Object.keys(mem), ["byx.v2.other"], "a Server with no address remembers nothing");
});

// ---- New chat into a Space ----
async function spaceScreen(t, { route = {}, spaces = ["s\ta\tWork", "s\tb\tHome"], remote = false, machines = null, machinesLoaded, store = null, desktop = false } = {}) {
  withDom(t);
  if (desktop) { const T = await imp("lib/transport.js"); T.configure({ baseUrl: "http://127.0.0.1:4321", headers: { "X-Byx-Launch": "k".repeat(40) } }); t.after(() => T.configure(null)); }
  if (store) { const prev = globalThis.localStorage, mem = { ...store }; globalThis.localStorage = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } }; globalThis.__mem = mem; t.after(() => { if (prev) globalThis.localStorage = prev; else delete globalThis.localStorage; delete globalThis.__mem; }); }
  const savedLoc = globalThis.location; globalThis.location = { hash: "#/new" }; t.after(() => { if (savedLoc === undefined) delete globalThis.location; else globalThis.location = savedLoc; });
  const F = await imp("lib/firstRun.js"); F.forgetFolderPickedHere(); t.after(() => F.forgetFolderPickedHere());
  if (desktop && store) F.noteFolderPicked(globalThis.localStorage);      // Desktop's first chat asks for a folder on purpose: this one has had it
  const list = machines || [{ id: "studio", name: "Studio", status: "connected", sshHosts: [], projects: [], chats: [] }];
  const state = { route: { dest: "sessions", id: null, draft: true, project: PROJECTS[0].path, ...route }, projects: PROJECTS, sessions: [], conn: "open", switching: remote, machines: list, v2terms: [], sidebar: { spaces } };
  if (machinesLoaded !== undefined) state.machinesLoaded = machinesLoaded;
  const { setMentionSource } = await imp("ui/mention.js"); setMentionSource({ ws: null, getState: () => state });
  const { createNewChat } = await imp("ui/newChat.js");
  const sent = [], handlers = {}, layout = [], started = [], notes = [];
  const nc = createNewChat({ ws: { send: (m) => { if (m.type !== "v2_models") sent.push(m); return true; } }, bus: { on: (type, f) => { handlers[type] = f; return () => {}; } }, getState: () => state, nav: () => {},
    notice: (x) => notes.push(x),
    setLayout: (p) => { layout.push(p); state.sidebar = { ...state.sidebar, ...p }; },
    remoteStart: async (id, ask) => { started.push([id, ask]); return state.remoteAnswer || { ok: true, id: "studio~t5" }; } });
  document.body.append(nc.el); nc.update(state); await flush(); nc.update(state);
  const send = (text) => { nc.el.querySelector(".composer textarea").value = text; nc.el.querySelector(".composer .send").dispatchEvent(new Event("click")); };
  return { nc, state, sent, handlers, layout, started, notes, send, chip: () => nc.el.querySelectorAll(".hero-ctx .tag, .hero-ctx button").find((c) => /^Space: /.test(c.textContent)) };
}

test("New chat: the Space chip shows only with a Space, route.space picks it, an unknown id and a plain fresh chat read none", async (t) => {
  const none = await spaceScreen(t, { spaces: [] });
  assert.equal(none.chip(), undefined, "no Spaces, no chip");
  const s = await spaceScreen(t, { route: { space: "a" } });
  assert.match(s.chip().textContent, /^Space: Work/);
  s.state.route = { ...s.state.route, space: "gone", fresh: "k2" }; s.nc.update(s.state);
  assert.match(s.chip().textContent, /^Space: none/, "a Space that is not there is ignored");
  s.state.route = { ...s.state.route, space: "b", fresh: "k3" }; s.nc.update(s.state);
  assert.match(s.chip().textContent, /^Space: Home/);
  s.state.route = { ...s.state.route, space: undefined, fresh: "k4" }; s.nc.update(s.state);
  assert.match(s.chip().textContent, /^Space: none/, "a plain fresh New chat resets it");
});

test("New chat: the Space chip opens a menu of No space and each Space", async (t) => {
  const s = await spaceScreen(t, { route: { space: "a" } });
  s.chip().dispatchEvent(new Event("click"));
  const items = document.body.querySelectorAll(".menu button");
  assert.deepEqual(items.map((b) => b.querySelector(".menu-l").textContent), ["No space", "Work", "Home"]);
  items[2].dispatchEvent(new Event("click"));
  assert.match(s.chip().textContent, /^Space: Home/);
});

test("New chat from a Space with no folder opens the folder list at once; with a folder it does not", async (t) => {
  const s = await spaceScreen(t, { route: { space: "a", project: "", fresh: "k" } });
  assert.ok(document.body.querySelector(".fpl"), "the usual folder sheet");
  document.body.querySelectorAll(".fpl").forEach((n) => n.remove());
  const w = await spaceScreen(t, { route: { space: "a" } });
  assert.equal(document.body.querySelector(".fpl"), null, "a folder came with the link");
  assert.ok(w && s);
});

test("New chat: a chat started with a Space lands in it (this computer by its id, a Linked Server's by Server/id); a failed start saves nothing", async (t) => {
  const s = await spaceScreen(t, { route: { space: "a" } });
  s.send("hello");
  assert.equal(s.sent.length, 1);
  s.handlers.v2_term_created({ type: "v2_term_created", rid: s.sent[0].rid, terminal: { id: "t9" } });
  assert.deepEqual(s.layout, [{ spaces: ["s\ta\tWork", "s\tb\tHome", "c\tt9\ta"] }]);

  const f = await spaceScreen(t, { route: { space: "a" } });
  f.send("hello");
  f.handlers.v2_term_error({ type: "v2_term_error", rid: f.sent[0].rid, error: "no" });
  assert.deepEqual(f.layout, [], "a failed start leaves the Spaces as they were");

  const none = await spaceScreen(t, {});
  none.send("hello"); none.handlers.v2_term_created({ type: "v2_term_created", rid: none.sent[0].rid, terminal: { id: "t3" } });
  assert.deepEqual(none.layout, [], "no Space chosen, nothing saved");

  const r = await spaceScreen(t, { route: { space: "a", on: "studio" }, remote: true });
  r.send("far away"); await flush(); await flush();
  assert.equal(r.started.length, 1, "started on the Server");
  assert.deepEqual(r.layout, [{ spaces: ["s\ta\tWork", "s\tb\tHome", "c\tstudio/t5\ta"] }]);

  const bad = await spaceScreen(t, { route: { space: "a", on: "studio" }, remote: true });
  bad.state.remoteAnswer = { ok: false, error: "nope" };
  bad.send("far away"); await flush(); await flush();
  assert.deepEqual(bad.layout, [], "a Server start that failed saves nothing");
});

test("New chat: shown again by the same link, the screen reads the link's Space again, and a started chat does not leave its Space behind", async (t) => {
  // the project link of a project head carries no fresh part, so its route key repeats
  const a = await spaceScreen(t, { route: { space: "a" } });
  assert.match(a.chip().textContent, /^Space: Work/);
  a.chip().dispatchEvent(new Event("click")); document.body.querySelectorAll(".menu button")[2].dispatchEvent(new Event("click"));
  assert.match(a.chip().textContent, /^Space: Home/, "the chip was changed on this visit");
  a.nc.hide(); a.nc.update(a.state);
  assert.match(a.chip().textContent, /^Space: Work/, "the second visit by the same link reads the link's Space");

  const b = await spaceScreen(t, { route: {} });      // a project link with no Space: a Space picked on the chip last time is not kept
  assert.match(b.chip().textContent, /^Space: none/);
  b.chip().dispatchEvent(new Event("click")); document.body.querySelectorAll(".menu button")[1].dispatchEvent(new Event("click"));
  assert.match(b.chip().textContent, /^Space: Work/);
  b.nc.hide(); b.nc.update(b.state);
  assert.match(b.chip().textContent, /^Space: none/, "the link has no Space");

  const c = await spaceScreen(t, { route: {} });      // started with a Space chosen, and still on this screen: the next chat is not saved into it too
  c.chip().dispatchEvent(new Event("click")); document.body.querySelectorAll(".menu button")[1].dispatchEvent(new Event("click"));
  c.send("one"); c.handlers.v2_term_created({ type: "v2_term_created", rid: c.sent[0].rid, terminal: { id: "t9" } });
  assert.deepEqual(c.layout, [{ spaces: ["s\ta\tWork", "s\tb\tHome", "c\tt9\ta"] }]);
  c.nc.update(c.state);
  assert.match(c.chip().textContent, /^Space: none/, "a successful start clears the chip");
  c.send("two"); c.handlers.v2_term_created({ type: "v2_term_created", rid: c.sent[1].rid, terminal: { id: "t10" } });
  assert.equal(c.layout.length, 1, "the second chat is in no Space");
});

test("New chat: a link with on= starts on that Linked Server, in its project of that name, and saves the chat in the Space as Server/id", async (t) => {
  const s = await spaceScreen(t, { route: { on: "studio", project: "api", space: "a" }, remote: true });
  s.state.machines[0].projects = ["api", "web"];
  s.state.route = { ...s.state.route, fresh: "k" }; s.nc.update(s.state);      // the Server's project list had not arrived at the first draw
  assert.match(s.nc.el.textContent, /Folder: api/, "the Server's own project, not a folder on this computer");
  assert.match(s.chip().textContent, /^Space: Work/);
  assert.equal(document.body.querySelector(".fpl"), null, "no folder sheet of this computer");
  s.send("far away"); await flush(); await flush();
  assert.equal(s.started.length, 1);
  assert.equal(s.started[0][0], "studio"); assert.equal(s.started[0][1].project, "api");
  assert.equal(s.sent.length, 0, "nothing was sent to this computer");
  assert.deepEqual(s.layout, [{ spaces: ["s\ta\tWork", "s\tb\tHome", "c\tstudio/t5\ta"] }]);
  s.nc.update(s.state);
  assert.match(s.chip().textContent, /^Space: none/, "cleared after the start");

  const g = await spaceScreen(t, { route: { on: "studio", space: "a", project: "" }, remote: true });
  assert.equal(document.body.querySelector(".fpl"), null, "a Space with no folder opens the folder list only on this computer");
  assert.ok(g);
});

// ---- A link to a Linked Server that is off, offline or no longer linked ----
const heroMsg = (s) => s.nc.el.querySelector(".hero-msg").textContent;
const whereText = (s) => s.nc.el.querySelectorAll(".hero-ctx .tag, .hero-ctx button").map((c) => text(c).trim());
const noteText = (s) => s.nc.el.querySelectorAll(".nc-pick").filter((n) => !n.hidden && /linked/.test(n.textContent)).map((n) => n.textContent).join("");

test("New chat: a link to an offline Linked Server keeps Where on it, says it is not connected and Start refuses; it starts there once the Server is back", async (t) => {
  const offline = [{ id: "studio", name: "Studio", status: "reconnecting", sshHosts: [], projects: ["api"], chats: [] }];
  const s = await spaceScreen(t, { route: { on: "studio", project: "api", space: "a" }, remote: true, desktop: true, machines: offline, machinesLoaded: true, store: { "byx.v2.project": PROJECTS[1].path } });
  const ctx = whereText(s).join("|");
  assert.match(ctx, /Studio/, "Where stays on that Server");
  assert.doesNotMatch(ctx, /This computer/, "not moved to This computer");
  assert.match(ctx, /Space: Work/, "the Space is kept");
  assert.match(s.nc.el.textContent, /Studio is not connected/, "the plain not connected state");
  assert.equal(noteText(s), "", "a Server that is only offline is not 'no longer linked'");
  s.send("hello"); await flush();
  assert.match(heroMsg(s), /Studio is not connected, so a chat can't start there\./);
  assert.equal(s.started.length, 0); assert.equal(s.sent.length, 0, "nothing starts on this computer");
  assert.deepEqual(s.layout, [], "no Space is saved");
  assert.equal(globalThis.__mem["byx.v2.project"], PROJECTS[1].path, "the folder used last on this computer is left alone");
  offline[0].status = "connected"; s.nc.update(s.state);
  s.send("hello again"); await flush(); await flush();
  assert.equal(s.started.length, 1); assert.equal(s.started[0][0], "studio");
  assert.equal(s.sent.length, 0);
});

test("New chat: a link to a Linked Server while Server switching is off keeps Where on it (no Server name to show) and Start refuses", async (t) => {
  const s = await spaceScreen(t, { route: { on: "studio", project: "api", space: "a" }, remote: false, desktop: true, machines: [], machinesLoaded: false, store: { "byx.v2.project": PROJECTS[1].path } });
  const ctx = whereText(s).join("|");
  assert.match(ctx, /That Server/); assert.doesNotMatch(ctx, /This computer/);
  assert.match(ctx, /Space: Work/);
  assert.doesNotMatch(ctx, /Folder:/, "no folder of this computer is shown for it");
  assert.match(s.nc.el.textContent, /Server switching is off/, "says why: the setting is off");
  assert.doesNotMatch(s.nc.el.textContent, /not connected/);
  assert.equal(noteText(s), "");
  s.send("hello"); await flush();
  assert.equal(heroMsg(s), "Server switching is off, so a chat can't start there.");
  assert.equal(s.started.length, 0); assert.equal(s.sent.length, 0);
  assert.equal(globalThis.__mem["byx.v2.project"], PROJECTS[1].path);
});

const NOT_LINKED = "That Server is no longer linked. Pick where the chat runs.";
/** Press the Where chip and take the row that starts with label. */
const pickWhere = (s, label) => { s.nc.el.querySelectorAll(".hero-ctx .tag, .hero-ctx button")[0].click(); document.body.querySelector(".menu").querySelectorAll("button").find((b) => text(b).trim().startsWith(label)).click(); };

test("New chat: a link to a Linked Server whose list has not arrived yet waits on it; once the list is here without it, Start is refused until a place is picked", async (t) => {
  const s = await spaceScreen(t, { route: { on: "studio", project: "api", space: "a" }, remote: true, desktop: true, machines: [], machinesLoaded: false, store: { "byx.v2.project": PROJECTS[1].path } });
  assert.match(whereText(s).join("|"), /That Server/, "the Servers are still loading: not 'no longer linked' yet");
  assert.match(s.nc.el.textContent, /That Server is not connected/, "switching is on: the plain not connected state, not the switching note");
  assert.doesNotMatch(s.nc.el.textContent, /switching is off/);
  assert.equal(noteText(s), "");
  s.state.machinesLoaded = true; s.nc.update(s.state);
  const ctx = whereText(s).join("|");
  assert.match(ctx, /That Server/); assert.doesNotMatch(ctx, /This computer|Folder:/, "not moved to This computer");
  assert.match(ctx, /Space: Work/, "the Space is kept"); assert.equal(noteText(s), NOT_LINKED);
  assert.doesNotMatch(s.nc.el.querySelector(".composer").textContent, /not connected/, "one reason, not two");
  s.send("hello"); await flush();
  assert.equal(noteText(s), "", "said once, on the line Start uses"); assert.equal(heroMsg(s), NOT_LINKED); assert.deepEqual([s.started, s.sent, s.layout], [[], [], []], "nothing starts, here or there");
  assert.equal(globalThis.__mem["byx.v2.project"], PROJECTS[1].path, "the folder used last on this computer is left alone");
  pickWhere(s, "This computer"); assert.equal(noteText(s), ""); assert.equal(heroMsg(s), ""); assert.match(whereText(s).join("|"), /This computer/);
  s.send("hello"); await flush(); assert.equal(s.sent.length, 1, "picked on purpose: it starts here"); assert.equal(s.started.length, 0);
});

test("New chat: a link to a Linked Server that is not in the list (switching on, list loaded) says so at once; a later visit by another link does not", async (t) => {
  const s = await spaceScreen(t, { route: { on: "gone", space: "b", fresh: "k" }, remote: true, desktop: true, machines: [], machinesLoaded: true, store: { "byx.v2.project": PROJECTS[0].path } });
  assert.equal(noteText(s), NOT_LINKED); s.send("hello"); await flush(); assert.equal(s.sent.length, 0);
  assert.equal(globalThis.__mem["byx.v2.project"], PROJECTS[0].path, "the saved folder is left alone here too");
  s.nc.composer.clear(); s.state.route = { ...s.state.route, on: undefined, project: "", space: "", fresh: "n2" }; s.nc.update(s.state);
  assert.equal(noteText(s), ""); assert.match(whereText(s).join("|"), /This computer/); s.send("hello"); await flush(); assert.equal(s.sent.length, 1);
});

test("New chat: the Server picked on the Where chip is unlinked, or Server switching goes off: Where stays on it and Start is refused until a place is picked", async (t) => {
  for (const [gone, words, note] of [[{ machines: [] }, NOT_LINKED, NOT_LINKED], [{ machines: [], switching: false, machinesLoaded: false }, "Server switching is off, so a chat can't start there.", ""]]) {
    const s = await spaceScreen(t, { remote: true, desktop: true, machinesLoaded: true, store: {} }), linked = s.state.machines;
    pickWhere(s, "Studio"); assert.match(whereText(s)[0], /Studio/);
    Object.assign(s.state, gone); s.nc.update(s.state);
    assert.match(whereText(s)[0], /Studio/, "Where keeps what was picked"); assert.doesNotMatch(whereText(s).join("|"), /This computer|Folder:/); assert.equal(noteText(s), note);
    s.send("hello"); await flush(); assert.equal(heroMsg(s), words); assert.deepEqual([s.started, s.sent], [[], []]);
    assert.equal(s.nc.el.querySelector(".composer textarea").value, "hello", "what was typed stays");
    pickWhere(s, "This computer"); s.send("hello"); await flush(); assert.equal(s.sent.length, 1);
    if (!note) continue;
    // linked again: the pick stands
    const r = await spaceScreen(t, { remote: true, desktop: true, machinesLoaded: true, store: {}, machines: linked }); pickWhere(r, "Studio"); r.state.machines = []; r.nc.update(r.state); r.send("hello"); assert.equal(heroMsg(r), NOT_LINKED); r.state.machines = linked; r.nc.update(r.state);
    assert.deepEqual([noteText(r), heroMsg(r)], ["", ""]); r.send("hello"); await flush(); assert.deepEqual([r.started.length, r.sent.length], [1, 0]);
  }
  // Start pressed before the page has drawn the change
  const q = await spaceScreen(t, { remote: true, desktop: true, machinesLoaded: true, store: {} }); pickWhere(q, "Studio"); q.state.machines = []; q.send("hello"); await flush(); assert.equal(heroMsg(q), NOT_LINKED); assert.equal(q.sent.length, 0);
});

test("New chat: left with a message typed (Settings, Fleet) and shown again, Where stays on the picked Server and Start goes there; with nothing typed it reads the link again", async (t) => {
  const two = [{ id: "studio", name: "Studio", status: "connected", sshHosts: [], projects: ["api"], chats: [] }, { id: "laptop", name: "Laptop", status: "connected", sshHosts: [], projects: [], chats: [] }];
  const page = (route = {}) => spaceScreen(t, { route, remote: true, desktop: true, machinesLoaded: true, store: {}, machines: two }), away = (s, route = {}) => { s.nc.hide(); s.state.route = { ...s.state.route, ...route }; s.nc.update(s.state); };
  const type = (s, x) => { s.nc.el.querySelector(".composer textarea").value = x; };
  // back by the same link (here one with a folder of this computer), and by a new plain New chat
  for (const back of [{}, { project: "", fresh: "k9" }, { project: "", fresh: "k9", space: "a" }]) {
    const s = await page(); pickWhere(s, "Studio"); s.nc.el.querySelectorAll(".hero-ctx .tag, .hero-ctx button")[1].click(); document.body.querySelector(".menu").querySelectorAll("button").find((b) => /api/.test(text(b))).click(); type(s, "hello"); away(s, back);
    assert.match(whereText(s).join("|"), /Studio.*Folder: api/, JSON.stringify(back)); s.send("hello"); await flush(); assert.deepEqual([s.sent.length, s.started.length, s.started[0][0], s.started[0][1].project], [0, 1, "studio", "api"]);
    away(s, {}); assert.match(whereText(s)[0], /This computer/, "it started: the next one is read from the link");
  }
  // unlinked meanwhile: still there, and refused
  const u = await page(); pickWhere(u, "Studio"); type(u, "hello"); u.nc.hide(); u.state.machines = [two[1]]; u.nc.update(u.state); assert.match(whereText(u)[0], /Studio/); assert.equal(noteText(u), NOT_LINKED); u.send("hello"); await flush(); assert.deepEqual([u.sent, u.started], [[], []]);
  // the other way round: This computer picked on a page a Server's link opened
  const b = await page({ on: "studio", project: "api" }); assert.match(whereText(b)[0], /Studio/); pickWhere(b, "This computer"); type(b, "hello"); away(b); assert.match(whereText(b)[0], /This computer/);
  // nothing typed: the link is read again
  const e = await page(); pickWhere(e, "Studio"); away(e); assert.match(whereText(e)[0], /This computer/);
  // a link that names a place is a pick of its own
  const l = await page(); pickWhere(l, "Studio"); type(l, "hello"); away(l, { on: "laptop", project: "" }); assert.match(whereText(l)[0], /Laptop/); away(l, { on: undefined, project: PROJECTS[1].path }); assert.match(whereText(l).join("|"), /This computer.*Folder: notes/);
});

test("New chat: a start that fails after the page was left is told in a notice, here and on a Linked Server; the message is still there, and no notice while the page is shown", async (t) => {
  const s = await spaceScreen(t, { remote: true, desktop: true, machinesLoaded: true, store: {} }), kept = " Your message is still in New chat.", fail = (error) => s.handlers.v2_term_error({ type: "v2_term_error", rid: s.sent[s.sent.length - 1].rid, error });
  s.send("hello"); fail("No room"); assert.deepEqual(s.notes, []);
  s.send("hello"); s.nc.hide(); fail("No room"); assert.deepEqual(s.notes.map((x) => [x.from, x.title, x.text]), [["New chat", "A chat did not start", "No room." + kept]]);
  s.nc.update(s.state); assert.equal(heroMsg(s), "No room"); assert.equal(s.nc.el.querySelector(".composer textarea").value, "hello"); assert.equal(s.nc.el.querySelector(".composer .send").disabled, false);
  for (const [answer, words] of [[{ ok: false, error: "Studio is full" }, "Studio is full."], [{ ok: false }, "Could not start the chat."]]) {
    s.notes.length = 0; pickWhere(s, "Studio"); s.state.remoteAnswer = answer; s.send("hello"); s.nc.hide(); await flush(); assert.deepEqual(s.notes.map((x) => x.text), [words + kept]); s.nc.update(s.state); assert.equal(heroMsg(s), words.replace(/full\.$/, "full")); assert.match(whereText(s)[0], /Studio/); pickWhere(s, "This computer");
  }
});

test("New chat: a link to a Linked Server opened on the plain web console starts on that console's own server", async (t) => {
  const s = await spaceScreen(t, { route: { on: "studio", project: "api" }, machines: [], store: {} }); assert.match(whereText(s)[0], /On the Server/); assert.equal(noteText(s), ""); s.send("hello"); await flush(); assert.deepEqual([s.sent.length, s.started.length], [1, 0]);
});

test("New chat: the Where chip never keeps the name of the Server picked before", async (t) => {
  const two = ["Studio", "Laptop"].map((name) => ({ id: name.toLowerCase(), name, status: "connected", sshHosts: [], projects: [], chats: [] })), page = () => spaceScreen(t, { remote: true, desktop: true, machinesLoaded: true, store: {}, machines: two });
  const l = await page(); pickWhere(l, "Studio"); l.state.route = { ...l.state.route, on: "gone", project: "" }; l.nc.update(l.state); assert.match(whereText(l)[0], /That Server/); assert.doesNotMatch(whereText(l)[0], /Studio/);
  const p = await page(); pickWhere(p, "Studio"); p.nc.el.querySelectorAll(".hero-ctx .tag, .hero-ctx button")[0].click(); const row = document.body.querySelector(".menu").querySelectorAll("button").find((b) => text(b).trim().startsWith("Laptop"));
  p.state.machines = [two[0]]; row.click(); assert.match(whereText(p)[0], /That Server/); assert.doesNotMatch(whereText(p)[0], /Studio/);
});

test("New chat: a remembered Edits allowed shows as Asks first for a Copilot login; the chip follows the modes when they arrive", async (t) => {
  const A = await imp("lib/accounts.js"); t.after(() => A.setAccounts([])); const store = { "byx.v2.newChatPerm": "acceptEdits" };
  // the account table is set with the page there, with nothing awaited after it: a list an earlier page still loads cannot replace it
  const s = await spaceScreen(t, { store }); A.setAccounts([{ id: "pilot", kind: "copilot", default: true }]); s.nc.update(s.state); assert.match(whereText(s).join("|"), /Permissions: Asks first/); s.send("hello"); assert.equal(s.sent[0].permissionMode, "default");
  const c = await spaceScreen(t, { store }); A.setAccounts([{ id: "work", kind: "claude", default: true }]); c.nc.update(c.state); assert.match(whereText(c).join("|"), /Permissions: Edits allowed/); c.state.termModes = ["plan", "default"]; c.nc.update(c.state); assert.match(whereText(c).join("|"), /Permissions: Asks first/);
});

const pickTag = (s, re, row) => { s.nc.el.querySelectorAll(".hero-ctx .tag, .hero-ctx button").find((c) => re.test(text(c).trim())).click(); document.body.querySelector(".menu").querySelectorAll("button").find((b) => text(b).trim().startsWith(row)).click(); };
const pickFolderRow = async (s, name) => { s.nc.el.querySelectorAll(".hero-ctx .tag, .hero-ctx button").find((c) => /^Folder/.test(text(c).trim())).click(); await flush(); document.body.querySelectorAll(".fpr").find((b) => text(b).trim().startsWith(name)).click(); document.body.querySelectorAll("button").find((b) => /^Use /.test(b.textContent)).click(); };
const typeIn = (s, x) => { s.nc.el.querySelector(".composer textarea").value = x; };

test("New chat: a folder and a Space picked by hand stay while a message waits, back by the same link or a plain New chat; a link that names a place moves them; with nothing typed the link is read", async (t) => {
  const page = async () => { const s = await spaceScreen(t, { route: { fresh: "k1" }, store: {} }); await pickFolderRow(s, "notes"); pickTag(s, /^Space/, "Work"); assert.match(whereText(s).join("|"), /Folder: notes.*Space: Work/); return s; };
  const away = (s, route = {}) => { s.nc.hide(); s.state.route = { ...s.state.route, ...route }; s.nc.update(s.state); };
  for (const back of [{}, { project: "", fresh: "k9" }]) {
    const s = await page(); typeIn(s, "hello"); away(s, back); assert.match(whereText(s).join("|"), /Folder: notes.*Space: Work/, JSON.stringify(back)); assert.equal(globalThis.__mem["byx.v2.project"], PROJECTS[1].path);
    s.send("hello"); assert.equal(s.sent[0].project || s.sent[0].cwd, PROJECTS[1].path); s.handlers.v2_term_created({ type: "v2_term_created", rid: s.sent[0].rid, terminal: { id: "t9" } }); assert.deepEqual(s.layout, [{ spaces: ["s\ta\tWork", "s\tb\tHome", "c\tt9\ta"] }]);
  }
  const n = await page(); away(n, { project: "", fresh: "k9" }); assert.match(whereText(n).join("|"), /Folder: Default folder.*Space: none/, "nothing typed");
  const p = await page(); typeIn(p, "hello"); away(p, { project: PROJECTS[0].path, fresh: "k9" }); assert.match(whereText(p).join("|"), /Folder: demo-app.*Space: none/, "a link with a folder");
  const sp = await page(); typeIn(sp, "hello"); away(sp, { project: "", space: "b", fresh: "k9" }); assert.match(whereText(sp).join("|"), /Folder: notes.*Space: Home/, "a link with a Space only"); assert.ok(!document.body.querySelector(".fpl"), "the folder is picked already");
});

test("New chat: the kept folder or Space is gone when you come back: the page says so and Start is refused until another is picked", async (t) => {
  const GONE = "That Space is gone. Pick another, or No space.", note = (s) => s.nc.el.querySelectorAll(".nc-pick").filter((x) => !x.hidden).map((x) => x.textContent).join("");
  for (const left of [["s\tb\tHome"], []]) {
    const s = await spaceScreen(t, { route: { fresh: "k1" }, store: {} }); pickTag(s, /^Space/, "Work"); typeIn(s, "hello"); s.nc.hide(); s.state.sidebar = { spaces: left }; s.state.route = { ...s.state.route, fresh: "k9", project: "" }; s.nc.update(s.state);
    assert.match(whereText(s).join("|"), /Space: Work/); assert.equal(note(s), GONE); s.send("hello"); assert.equal(s.sent.length, 0); assert.equal(heroMsg(s), GONE); assert.equal(note(s), "", "said once");
    pickTag(s, /^Space/, "No space"); assert.equal(heroMsg(s) + note(s), ""); s.send("hello"); assert.equal(s.sent.length, 1);
  }
  // deleted while the menu was open, then picked
  const m = await spaceScreen(t, { route: { fresh: "k1" }, store: {} }); m.chip().click(); const row = document.body.querySelector(".menu").querySelectorAll("button").find((b) => text(b).trim().startsWith("Home")); m.state.sidebar = { spaces: ["s\ta\tWork"] }; row.click();
  assert.match(whereText(m).join("|"), /Space: Home/); assert.equal(note(m), GONE); m.send("hello"); assert.equal(m.sent.length, 0);
  const r = await spaceScreen(t, { remote: true, desktop: true, machinesLoaded: true, store: {} }); pickWhere(r, "Studio"); pickTag(r, /^Space/, "Work"); typeIn(r, "hello"); r.state.sidebar = { spaces: [] }; r.nc.update(r.state); r.send("hello"); await flush(); assert.deepEqual([r.started, heroMsg(r)], [[], GONE], "also for a start on a Linked Server");
  r.state.sidebar = { spaces: ["s\ta\tWork"] }; r.nc.update(r.state); assert.equal(heroMsg(r) + note(r), "", "it is back"); r.send("hello"); await flush(); assert.equal(r.started.length, 1);
  const f = await spaceScreen(t, { route: { fresh: "k1" }, store: {} }); await pickFolderRow(f, "notes"); typeIn(f, "hello"); f.nc.hide(); f.state.projects = [PROJECTS[0]]; f.nc.update(f.state);
  assert.match(whereText(f).join("|"), /Folder: notes/); assert.match(f.nc.el.querySelector(".hero-ctx").textContent, /is not one of this server's projects/); f.send("hello"); assert.equal(f.sent.length, 0); assert.match(heroMsg(f), /is not one of this server's projects/);
});

test("New chat: a Linked Server's folder that is no longer in its list stays on the chip and is what is asked for, so that Server's refusal is shown; never its home folder instead", async (t) => {
  const s = await spaceScreen(t, { remote: true, desktop: true, machinesLoaded: true, store: {}, machines: [{ id: "studio", name: "Studio", status: "connected", sshHosts: [], projects: ["api"], chats: [] }] }); pickWhere(s, "Studio"); pickTag(s, /^Folder/, "api"); typeIn(s, "hello");
  s.nc.hide(); s.state.machines = [{ ...s.state.machines[0], projects: ["web"] }]; s.nc.update(s.state); assert.match(whereText(s).join("|"), /Folder: api/); s.state.remoteAnswer = { ok: false, error: "api is not a project on Studio (any more). Pick another folder." };
  s.send("hello"); await flush(); assert.equal(s.started[0][1].project, "api"); assert.match(heroMsg(s), /not a project on Studio/);
});

test("New chat: nobody who never picked a Server is held up when one is unlinked", async (t) => {
  const s = await spaceScreen(t, { remote: true, desktop: true, machinesLoaded: true, store: {} }); s.state.machines = []; s.nc.update(s.state);
  assert.equal(noteText(s), ""); assert.match(whereText(s)[0], /This computer/); s.send("hello"); await flush(); assert.equal(s.sent.length, 1);
});

test("setupDone and cliSummary: set up once a CLI is signed in and a chat exists; the one line names the ready CLIs and counts the rest", async () => {
  const F = await imp("lib/firstRun.js");
  const all = F.cliCards({ ok: true, clis: [{ kind: "claude", found: true, version: "2.4.1" }, { kind: "codex", found: true }, { kind: "copilot", found: false }] });
  const signed = [{ kind: "claude", who: "you@example.com" }];
  assert.equal(F.setupDone({ cards: all, accounts: signed, sessions: [row("a", "idle", 1)] }), true);
  assert.equal(F.setupDone({ cards: all, accounts: signed, sessions: [] }), false, "no chat yet");
  assert.equal(F.setupDone({ cards: all, accounts: [], sessions: [row("a", "idle", 1)] }), false, "found but not signed in");
  assert.equal(F.setupDone({ cards: F.cliCards(CLIS_NONE), accounts: signed, sessions: [row("a", "idle", 1)] }), false, "nothing installed");
  assert.equal(F.setupDone({}), false);
  assert.equal(F.cliSummary(all, signed), "Claude Code ready, 1 needs sign-in, 1 not installed");
  assert.equal(F.cliSummary(all, [...signed, { kind: "codex", signedIn: true }]), "Claude Code and Codex ready, 1 not installed");
  const three = F.cliCards({ ok: true, clis: [{ kind: "claude", found: true }, { kind: "codex", found: true }, { kind: "copilot", found: true }] });
  assert.equal(F.cliSummary(three, signed), "Claude Code ready, 2 need sign-in");
  assert.equal(F.cliSummary(three, [...signed, { kind: "codex", who: "x" }, { kind: "copilot", who: "y" }]), "Claude Code, Codex and Copilot ready");
  assert.equal(F.cliSummary(F.cliCards(CLIS_NONE), []), "3 not installed");
  assert.equal(F.cliSummary([], []), "");
});

test("New chat once set up: the CLI list is one line with a Settings link to Settings › Accounts", async (t) => {
  withDom(t, { accounts: () => [{ id: "work", kind: "claude", who: "you@example.com" }] });
  const A = await imp("lib/accounts.js");
  A.setAccounts([{ id: "work", kind: "claude", who: "you@example.com" }]); t.after(() => A.setAccounts([]));
  const F = await imp("lib/firstRun.js");
  const mem = new Map(), had = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) } });
  t.after(() => { if (had) Object.defineProperty(globalThis, "localStorage", had); else delete globalThis.localStorage; });
  const state = { route: { dest: "sessions", id: null, draft: true, project: "" }, projects: PROJECTS, sessions: [row("a", "idle", 1)], conn: "open", switching: false, machines: [], termsLoaded: true, v2terms: [] };
  const { setMentionSource } = await imp("ui/mention.js"); setMentionSource({ ws: null, getState: () => state });
  const { createNewChat } = await imp("ui/newChat.js");
  const went = [];
  const nc = createNewChat({ ws: { send: () => true }, bus: { on: () => () => {} }, getState: () => state, nav: (h) => went.push(h) });
  document.body.append(nc.el); nc.update(state); await flush(); await flush();
  const fr = nc.el.querySelector(".fr-short.fr-done");
  assert.ok(fr, "the one-line form");
  assert.equal(fr.querySelectorAll(".li").length, 0, "no list rows");
  assert.equal(fr.querySelector(".sec"), null, "no heading");
  assert.equal(text(fr.querySelector(".fr-sum")).replace(/\s+/g, " ").trim(), "CLIs: Claude Code ready, 2 not installed. Settings");
  assert.equal(F.setupLine(), "Claude Code ready, 2 not installed", "the line is kept in this browser");
  assert.equal(mem.get("byx.v2.setupLine"), "Claude Code ready, 2 not installed");
  const a = fr.querySelector("a.fr-sum-a");
  assert.equal(a.getAttribute("href"), "#/settings/accounts");
  a.dispatchEvent(new Event("click", { cancelable: true }));
  assert.deepEqual(went, ["#/settings/accounts"]);
  assert.equal(nc.el.querySelector(".nc-open-row").hidden, true, "an idle chat and nothing open: no Open chats button");
  const css = src("newchat.css");
  assert.match(css, /\.fr-sum-a \{[^}]*min-height: 44px/); assert.match(css, /\.nc-open \{[^}]*min-height: 44px/);
});

test("New chat on a reload: the remembered set-up line and Open chats button show at once while the CLIs and the chat list load, not 'Looking for…'; a gone chat goes once the list is in", async (t) => {
  withDom(t, { accounts: () => [{ id: "work", kind: "claude", who: "you@example.com" }] });
  const A = await imp("lib/accounts.js");
  A.setAccounts([{ id: "work", kind: "claude", who: "you@example.com" }]); t.after(() => A.setAccounts([]));
  const F = await imp("lib/firstRun.js");
  const had = Object.getOwnPropertyDescriptor(globalThis, "localStorage"), mem = new Map();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) } });
  t.after(() => { if (had) Object.defineProperty(globalThis, "localStorage", had); else delete globalThis.localStorage; });
  localStorage.setItem("byx.v2.last", "t5");   F.rememberSetup("Claude Code ready");
  const state = { route: { dest: "sessions", id: null, draft: true, project: "" }, projects: PROJECTS, conn: "open", switching: false, machines: [], termsLoaded: false, v2terms: [] };
  const { setMentionSource } = await imp("ui/mention.js"); setMentionSource({ ws: null, getState: () => state });
  const { createNewChat } = await imp("ui/newChat.js");
  const nc = createNewChat({ ws: { send: () => true }, bus: { on: () => () => {} }, getState: () => state, nav: () => {} });
  document.body.append(nc.el); nc.update(state);
  assert.doesNotMatch(text(nc.el), /Looking for/, "no CLI list flash");
  assert.equal(text(nc.el.querySelector(".fr-sum")).replace(/\s+/g, " ").trim(), "CLIs: Claude Code ready. Settings");
  const open = nc.el.querySelector(".nc-open-row");
  assert.equal(open.hidden, false, "Open chat shows from the saved last chat before the list arrives");
  assert.equal(open.querySelector("a").getAttribute("href"), "#/sessions/t5");
  assert.equal(text(open.querySelector("a")), "Open chat", "no running count yet");
  await flush(); await flush();
  assert.match(text(nc.el.querySelector(".fr-sum")), /Claude Code ready/, "still one line once the CLIs answered and the chat list is still loading");
  state.termsLoaded = true; state.v2terms = [{ id: "t1", title: "Other", status: "idle", cwd: PROJECTS[0].path, lastActiveAt: NOW, createdAt: NOW }];
  nc.update(state);
  assert.equal(nc.el.querySelector(".nc-open-row").hidden, true, "the saved chat is not in the list: the button goes");
  assert.equal(text(nc.el.querySelector(".fr-sum")).replace(/\s+/g, " ").trim(), "CLIs: Claude Code ready, 2 not installed. Settings", "now from the real answers");
  assert.equal(F.setupLine(), "Claude Code ready, 2 not installed");
});

test("The remembered set-up line: kept and read per browser, forgotten with an empty line, and cleared once no CLI is ready", async (t) => {
  const F = await imp("lib/firstRun.js");
  const mem = new Map(), store = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  assert.equal(F.setupLine(store), "");
  F.rememberSetup("Claude Code ready", store);
  assert.equal(mem.get("byx.v2.setupLine"), "Claude Code ready"); assert.equal(F.setupLine(store), "Claude Code ready");
  F.rememberSetup("", store); assert.equal(mem.has("byx.v2.setupLine"), false); assert.equal(F.setupLine(store), "");
  assert.doesNotThrow(() => { F.rememberSetup("x", null); F.rememberSetup("x", { setItem() { throw new Error("full"); } }); }, "no storage: nothing to keep");
  assert.equal(F.setupLine({ getItem() { throw new Error("denied"); } }), "");

  // no CLI ready (the engine answered, nothing found): the saved line goes and the list shows
  withDom(t, { clis: CLIS_NONE });
  const had = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: store });
  t.after(() => { if (had) Object.defineProperty(globalThis, "localStorage", had); else delete globalThis.localStorage; });
  F.rememberSetup("Claude Code ready", store);
  const state = { route: { dest: "sessions", id: null, draft: true, project: "" }, projects: PROJECTS, conn: "open", switching: false, machines: [], termsLoaded: false, v2terms: [] };
  const { setMentionSource } = await imp("ui/mention.js"); setMentionSource({ ws: null, getState: () => state });
  const { createNewChat } = await imp("ui/newChat.js");
  const nc = createNewChat({ ws: { send: () => true }, bus: { on: () => () => {} }, getState: () => state, nav: () => {} });
  document.body.append(nc.el); nc.update(state);
  assert.match(text(nc.el.querySelector(".fr-sum")), /Claude Code ready/, "remembered while the engine has not answered");
  await flush(); await flush(); nc.update(state);
  assert.equal(F.setupLine(), "", "no CLI ready: forgotten");
  assert.equal(nc.el.querySelector(".fr-sum"), null, "the list shows instead of the old line");
});
