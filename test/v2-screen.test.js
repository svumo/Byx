"use strict";
// The server's copy of the terminal (v2/screen.js) after a resize: only what the terminal itself shows, never cells left over from the old width.
const test = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const { createScreen, available } = require("../v2/screen");
const DIALOG = require("../v2/dialog"), { matchRequest } = require("../v2/about-request");

// the emulator draws later than the write: wait for the expected rows, at most 5 seconds
async function settled(read, want) {
  for (const end = Date.now() + 5000; Date.now() < end && !isDeepStrictEqual(read(), want);) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(read(), want);
}
const COMMAND = "node -e \"require('fs').writeFileSync('g8.txt','x')\"";
const WIDE = ["─".repeat(137), " Bash command", " Write a file", "╌".repeat(137), " " + COMMAND, "╌".repeat(137), " Do you want to proceed?", " ❯ 1. Yes", "   2. Yes, and don’t ask again for: node *", "   3. Yes, and switch to auto mode · auto mode handles these prompts for you", "   4. No", "", " Esc to cancel"];
const NARROW = ["─".repeat(46), " Bash command", " Write a file", "╌".repeat(46), " node -e", " \"require('fs').writeFileSync('g8.txt','x')\"", "╌".repeat(46), " Do you want to proceed?", " ❯ 1. Yes", "   2. Yes, and don’t ask again for: node *", "   3. Yes, and switch to auto mode · auto", "      mode handles these prompts for you", "   4. No", "", " Esc to cancel"];
// a full redraw as tmux and Claude Code send it: each row in its place, then "erase to the end of the line"
const draw = (rows) => "\x1b[H" + Array.from({ length: 20 }, (_, i) => "\x1b[" + (i + 1) + ";1H" + (rows[i] || "") + "\x1b[K").join("");
const shown = (s) => s.lines().slice(0, 15).map((l) => l.trimEnd());
const padded = (rows) => [...rows, "", "", ""].slice(0, 15);

test("wide, then 46 columns, then wide again: each redraw reads exactly as it was drawn", { skip: !available() }, async () => {
  const s = createScreen(137, 20);
  s.write("\x1b[?1049h" + draw(WIDE)); await settled(() => shown(s), padded(WIDE));
  s.resize(46, 20); assert.ok(s.lines().every((l) => l.length <= 46), "no cell beyond the last column, also before the redraw");
  s.write(draw(NARROW)); await settled(() => shown(s), padded(NARROW));
  assert.deepEqual(DIALOG.parseScreen(s.lines()).options.map((o) => o.label), ["Yes", "Yes, and don’t ask again for: node *", "Yes, and switch to auto mode · auto mode handles these prompts for you", "No"]);
  assert.equal(matchRequest({ tool: "Bash", input: { command: COMMAND } }, s.lines()), "yes", "so the card offers the terminal's own answers");
  s.resize(137, 20); s.write(draw(WIDE)); await settled(() => shown(s), padded(WIDE));
  s.dispose();
});
test("output that came before a resize is drawn at the old width", { skip: !available() }, async () => {
  const s = createScreen(40, 5);
  s.write("\x1b[?1049h" + "a".repeat(40) + "\r\nsecond"); s.resize(20, 5); s.write("\x1b[3;1Hthird"); 
  await settled(() => s.lines().slice(0, 3), ["a".repeat(20), "second", "third"]);
  s.dispose();
});
