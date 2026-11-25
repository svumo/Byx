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
