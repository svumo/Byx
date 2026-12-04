"use strict";
// A chat stuck at "starting" because Claude Code asks something first (trust this folder, the fullscreen display offer ...) says so in the chat.
const test = require("node:test");
const assert = require("node:assert/strict");
const { startupPrompt } = require("../v2/startup-prompt");
const { createScreenNeeds } = require("../v2/screen-needs");

const TRUST = [
  " Accessing workspace:", "", " C:\\work\\demo", "",
  " Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team).", "",
  " \u276f 1. Yes, I trust this folder", "   2. No, exit", "", " Enter to confirm \u00b7 Esc to cancel",
];
const RENDERER = [
  " Try the new fullscreen display?", "", " Claude Code has a new fullscreen renderer with smoother scrolling.", "",
  " \u276f 1. Yes, try it", "   2. Not now", "", " Enter to confirm \u00b7 Esc to cancel",
];
const BANNER = ["", " \u2733 Welcome to Claude Code", "", "   /help for help, /status for your current setup", "", "   cwd: C:\\work\\demo", ""];
const MENU = [" Choose a theme", "", " \u276f 1. Dark", "   2. Light", "", " Enter to select \u00b7 Esc to cancel"];
const PRESS_ENTER = ["", " Something changed in this version.", "", " Press Enter to continue"];

test("the folder-trust dialog is recognised, in words for the person, with the screen excerpt", () => {
  const r = startupPrompt(TRUST);
  assert.equal(r.id, "trust");
  assert.match(r.title, /trust this folder/i);
  assert.match(r.message, /Terminal tab/);
  assert.ok(r.screen.some((l) => /Yes, I trust this folder/.test(l)));
});

test("the fullscreen display offer is recognised", () => {
  const r = startupPrompt(RENDERER);
  assert.equal(r.id, "renderer");
  assert.match(r.title, /fullscreen/i);
});

test("any other numbered menu with a cursor is a startup question", () => {
  assert.equal(startupPrompt(MENU).id, "menu");
});

test("an ordinary start (banner, spinner, empty screen) is never taken for a prompt", () => {
  assert.equal(startupPrompt(BANNER), null);
  assert.equal(startupPrompt(BANNER, { quietMs: 60000 }), null, "quiet alone is not enough");
  assert.equal(startupPrompt([]), null);
  assert.equal(startupPrompt(null), null);
  assert.equal(startupPrompt(["", "   ", ""]), null);
});

test("an interactive line on a screen that has stopped moving is reported, but not while it is still drawing", () => {
  assert.equal(startupPrompt(PRESS_ENTER, { quietMs: 500 }), null);
  assert.equal(startupPrompt(PRESS_ENTER, { quietMs: 5000 }).id, "waiting");
});

// ---- the card names the CLI that is running
const CODEX_MENU = [" Sign in to Codex", "", " \u276f 1. Sign in with ChatGPT", "   2. Provide your own API key", "", " Enter to select \u00b7 Esc to cancel"];

test("the card names the CLI that is running; with none given (or null, a Claude chat's watcher) it is Claude Code", () => {
  assert.equal(startupPrompt(TRUST, { cli: "copilot" }).title, "Copilot is asking whether you trust this folder");
  assert.match(startupPrompt(TRUST, { cli: "copilot" }).message, /lets Copilot read and run things/);
  assert.match(startupPrompt(TRUST, { cli: "codex" }).title, /^Codex /);
  for (const o of [undefined, {}, { cli: null }, { cli: "claude" }]) assert.equal(startupPrompt(TRUST, o).title, "Claude Code is asking whether you trust this folder");
});

test("a Codex sign-in or API-key menu, the renderer and the waiting card name Codex, never Claude", () => {
  for (const [rows, id, o] of [[CODEX_MENU, "menu", {}], [RENDERER, "renderer", {}], [PRESS_ENTER, "waiting", { quietMs: 5000 }]]) {
    const r = startupPrompt(rows, { ...o, cli: "codex" });
    assert.equal(r.id, id);
    assert.match(r.title, /^Codex /);
    assert.doesNotMatch(r.title + " " + r.message, /Claude/);
  }
});

test("codex-cli's own first-run sign-in screen (captured, no footer) is the waiting card once it is quiet, in Codex's name", () => {
  const rows = require("node:fs").readFileSync(require("node:path").join(__dirname, "fixtures", "codex-term", "signin.txt"), "utf8").split("\n");
  const r = startupPrompt(rows, { quietMs: 5000, cli: "codex" });
  assert.equal(r.id, "waiting");
  assert.equal(r.title, "Codex is waiting for you in the terminal");
});

test("the screen reader passes the watcher's CLI to the card", () => {
  const r = rig(MENU); r.w.cli = "copilot";
  r.tick(); r.tick();
  assert.match(r.sn.needsOf(r.w, r.t).question, /^Copilot /);
});

// ---- through the screen reader, as the terminal bridge drives it
function rig(rows, over = {}) {
  const t = { id: "t1", p: {}, status: "starting", sessionStarted: false, lastOutAt: 0, needsInput: null, ...over };
  let screen = rows;
  const terms = {
    screenLines: () => screen,
    flagNeeds: (id, f) => { if (t.needsInput) return false; t.needsInput = f; return true; },
    clearNeeds: (id, { screenOnly = false } = {}) => { if (!t.needsInput || (screenOnly && !/^screen_/.test(String(t.needsInput.type)))) return false; t.needsInput = null; return true; },
    write: () => true,
  };
  let clock = 1000; const now = () => clock;
  const sn = createScreenNeeds({ terms, now });
  const w = { scr: sn.newState(), norm: null };
  return { t, w, sn, set: (r) => { screen = r; }, tick: (ms = 600) => { clock += ms; t.lastOutAt = over.lastOutAt != null ? over.lastOutAt : clock; sn.scan(w, t); } };
}

test("a chat stuck on the trust dialog gets a card after two reads, and loses it once answered", () => {
  const r = rig(TRUST);
  r.tick(); assert.equal(r.t.needsInput, null, "one read is not enough: a half-drawn frame must not flash a card");
  r.tick(); assert.equal(r.t.needsInput.type, "screen_startup");
  const n = r.sn.needsOf(r.w, r.t);
  assert.equal(n.kind, "startup"); assert.equal(n.prompt, "trust"); assert.deepEqual(n.options, []);
  assert.match(n.question, /trust this folder/i); assert.match(n.message, /Terminal tab/);
  r.set(BANNER); r.tick(); assert.ok(r.t.needsInput, "one miss does not end it");
  r.tick(); assert.equal(r.t.needsInput, null, "two misses do");
});

test("once the session has started, the same screen text is not a startup prompt", () => {
  const r = rig(TRUST, { sessionStarted: true, status: "idle" });
  r.tick(); r.tick(); r.tick();
  assert.equal(r.t.needsInput, null);
});

test("a question after the session started, while a first message waits to be typed (Code Mode on a fresh config), gets the startup card", () => {
  const CODE_MODE = [" Try Code Mode?", "", " \u276f 1. Yes, turn it on", "   2. Not now", "", " Enter to confirm \u00b7 Esc to cancel"];
  const r = rig(CODE_MODE, { sessionStarted: true, status: "idle", waitingReady: 1 });
  r.tick(); r.tick(); assert.equal(r.t.needsInput.type, "screen_startup");
  assert.equal(r.sn.needsOf(r.w, r.t).kind, "startup");
  r.set(BANNER); r.tick(); r.tick(); assert.equal(r.t.needsInput, null, "gone once answered");
  const q = rig(TRUST, { sessionStarted: true, status: "idle", waitingReady: 1 });
  q.tick(); q.tick(); q.tick(); assert.equal(q.t.needsInput, null, "the trust dialog's words left on the screen after the start are not a question");
  const idle = rig(CODE_MODE, { sessionStarted: true, status: "idle" });
  idle.tick(); idle.tick(); assert.equal(idle.t.needsInput, null, "nothing waits to be typed: not a startup card (the other screen readers own a started chat)");
});

test("a hook's own flag is left alone", () => {
  const r = rig(TRUST); r.t.needsInput = { type: "permission_prompt", message: "x", at: 1 };
  r.tick(); r.tick(); assert.equal(r.t.needsInput.type, "permission_prompt");
});

// ---- Claude Code's first-run setup on a config folder never used before: the text-style picker, then the sign-in screen (captured from 2.1.332 on macOS)
const fs = require("node:fs");
const path = require("node:path");
const { isLoginScreen } = require("../v2/startup-prompt");
const screen = (name) => fs.readFileSync(path.join(__dirname, "fixtures", "v2-term", "screens", name), "utf8").split("\n");
const THEME = screen("firstrun-theme.txt"), LOGIN = screen("firstrun-login.txt");
const PASTE = ["", " Browser didn't open? Use the url below to sign in (c to copy)", "", " https://claude.ai/oauth/authorize?code=true", "", " Paste code here if prompted >"];

test("the first-run text-style picker (no numbers, no footer) is the setup card", () => {
  const r = startupPrompt(THEME);
  assert.equal(r.id, "setup");
  assert.match(r.title, /first-time setup/i);
  assert.match(r.message, /Terminal tab/); assert.match(r.message, /sign in/);
  assert.equal(isLoginScreen(THEME), false, "picking a text style is not the sign-in yet");
});

test("the first-run sign-in screens are the login card, and count as signed out", () => {
  for (const rows of [LOGIN, PASTE]) {
    const r = startupPrompt(rows);
    assert.equal(r.id, "login");
    assert.match(r.title, /sign in/i);
    assert.equal(isLoginScreen(rows), true);
  }
  assert.ok(startupPrompt(LOGIN).screen.some((l) => /Select login method/.test(l)), "the card shows what is asked");
  assert.equal(isLoginScreen(LOGIN.join("\n")), true, "screen text works as well as rows");
  assert.equal(isLoginScreen(BANNER), false);
  assert.equal(isLoginScreen(TRUST), false);
  assert.equal(isLoginScreen(null), false);
});

test("the setup and sign-in cards are Claude Code's own screens and keep its wording whatever cli is passed", () => {
  for (const cli of ["copilot", "codex"]) {
    for (const rows of [THEME, LOGIN, PASTE]) {
      const mine = startupPrompt(rows, { cli }), claude = startupPrompt(rows);
      assert.equal(mine.id, claude.id);
      assert.equal(mine.title, claude.title, cli);
      assert.equal(mine.message, claude.message, cli);
    }
  }
});

test("a chat stuck on first-run setup gets the setup card, then the login card once a text style is picked", () => {
  const r = rig(THEME);
  r.tick(); r.tick();
  assert.equal(r.t.needsInput.type, "screen_startup");
  assert.equal(r.sn.needsOf(r.w, r.t).prompt, "setup");
  r.set(LOGIN); r.tick(); r.tick();
  assert.equal(r.sn.needsOf(r.w, r.t).prompt, "login");
  assert.match(r.sn.needsOf(r.w, r.t).question, /sign in/i, "the card says what is asked now");
});

test("ordinary Claude output that names the setup or sign-in screens is not taken for them", () => {
  // a reply or a diff that talks about the screens, in words: no heading followed by its numbered option
  const REPLY = ["● The first-run screen says Select login method, then lists the Claude account with subscription and the Anthropic Console account.",
    "  Before that it asks you to choose the text style; let's get started on the /theme fix.", "", "> "];
  assert.equal(isLoginScreen(REPLY), false);
  assert.equal(startupPrompt(REPLY), null);
  // v2/startup-prompt.js itself on the screen (a chat reading or reviewing it): its own LOGIN_SCREEN line does not match itself
  const SRC = fs.readFileSync(path.join(__dirname, "..", "v2", "startup-prompt.js"), "utf8").split("\n").filter((l) => /LOGIN_SCREEN = /.test(l));
  assert.equal(SRC.length, 1); assert.equal(isLoginScreen(SRC), false);
  const SRC2 = fs.readFileSync(path.join(__dirname, "..", "v2", "startup-prompt.js"), "utf8").split("\n").filter((l) => /SETUP_SCREEN = /.test(l));
  assert.equal(SRC2.length, 1); assert.equal(startupPrompt(SRC2), null);
});

test("once the session has started, the setup and sign-in screens are not looked for (a live menu under such words still is)", () => {
  assert.equal(startupPrompt(THEME, { started: true }), null);
  assert.notEqual((startupPrompt(LOGIN, { started: true }) || {}).id, "login");
  assert.equal(startupPrompt(PASTE, { started: true }), null);
  for (const rows of [THEME, LOGIN]) {
    const r = rig(rows, { sessionStarted: true, status: "idle" });
    r.tick(); r.tick(); r.tick();
    assert.equal(r.t.needsInput, null, "a started chat gets no setup or login card");
  }
});

test("a normal start is unaffected: the banner, then the prompt, is never the setup or login card", () => {
  const PROMPT = [...BANNER, "\u2500".repeat(40), "> ", "\u2500".repeat(40), "  ? for shortcuts"];
  for (const rows of [BANNER, PROMPT]) {
    assert.equal(startupPrompt(rows), null); assert.equal(startupPrompt(rows, { quietMs: 60000 }), null);
    assert.equal(isLoginScreen(rows), false);
    const r = rig(rows); r.tick(); r.tick(); r.tick();
    assert.equal(r.t.needsInput, null);
  }
});
