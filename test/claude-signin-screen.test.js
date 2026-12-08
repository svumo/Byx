"use strict";
// src/terminals/agents/claude.ts claudeNeedsSignIn: what marks a Claude Code chat as signed out (needsLogin: the "not signed in" card and the Log in button).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { claudeNeedsSignIn } = require("../src/terminals/agents/claude.ts");
const screen = (name) => fs.readFileSync(path.join(__dirname, "fixtures", "v2-term", "screens", name), "utf8").split("\n");

test("the \"Not logged in · Run /login\" line at the prompt is signed out", () => {
  assert.equal(claudeNeedsSignIn("> \n  Not logged in · Run /login\n"), true);
  assert.equal(claudeNeedsSignIn("> \n  ? for shortcuts\n"), false);
});

test("the first-run sign-in screen is signed out, read from the screen as drawn now", () => {
  const login = screen("firstrun-login.txt");
  assert.equal(claudeNeedsSignIn("", login), true);
  assert.equal(claudeNeedsSignIn(login.join("\n")), true, "no rendered screen: the output tail is read");
  assert.equal(claudeNeedsSignIn("", screen("firstrun-theme.txt")), false, "the text-style picker comes before the sign-in");
});

test("after the session has started, the sign-in screen's words on the screen are Claude's output, not a sign-in", () => {
  const login = screen("firstrun-login.txt");
  assert.equal(claudeNeedsSignIn("", login, true), false, "rows");
  assert.equal(claudeNeedsSignIn(login.join("\n"), null, true), false, "output tail");
  assert.equal(claudeNeedsSignIn("> \n  Not logged in · Run /login\n", login, true), true, "the \"Not logged in\" line still counts");
});

test("a normal start is not signed out", () => {
  const banner = ["", " \u2733 Welcome to Claude Code", "", "   /help for help, /status for your current setup", "", "   cwd: /work/demo", "", "> ", "  ? for shortcuts"];
  assert.equal(claudeNeedsSignIn(banner.join("\n"), banner), false);
  assert.equal(claudeNeedsSignIn("", screen("firstrun-theme.txt")), false);
});

test("once the sign-in screen is gone from the screen, old output that still names it does not keep the chat signed out", () => {
  const oldTail = screen("firstrun-login.txt").join("\n");
  assert.equal(claudeNeedsSignIn(oldTail, [" Login successful. Press Enter to continue", ""]), false);
});
