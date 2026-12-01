"use strict";
// Who Claude Code's input line talks to (main or a background agent), read off the screen (v2/screen-target.js), and inputBox() not taking the placeholder for typed text.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { targetOfRows } = require("../v2/screen-target.js");
const dir = path.join(__dirname, "fixtures", "v2-term", "screens");
const rowsOf = (f) => fs.readFileSync(path.join(dir, f), "utf8").split(/\r?\n/);
const rule = "─".repeat(100);

test("targetOfRows: the agent-focus screen is the agent, the main-focus screen is main", () => {
  assert.equal(targetOfRows(rowsOf("agent-focus-explore.txt")), "Explore");
  assert.equal(targetOfRows(rowsOf("agent-focus-main.txt")), "main");
});
test("targetOfRows: typed text never reads as a target", () => {
  assert.equal(targetOfRows([rule, "❯ ", rule]), "main");
  assert.equal(targetOfRows([rule, "❯ Message @Explore please", rule]), "main");
  assert.equal(targetOfRows([rule, "❯ Message @Explore…", "  and more typed", rule]), "main");
});
test("targetOfRows: Claude's own text and agent-list rows outside the box are not a target", () => {
  assert.equal(targetOfRows(["Message @Explore… is what it shows", "○ main", "● Explore", rule, "❯ ", rule]), "main");
});
test("targetOfRows: a dialog, no box, nothing: null", () => {
  assert.equal(targetOfRows(rowsOf("plan-exit-dialog.txt")), null);
  assert.equal(targetOfRows(null), null);
  assert.equal(targetOfRows([]), null);
});

test("inputBox reads the agent placeholder as an empty box, not as typed text", async () => {
  const { inputBox } = await import("../src/terminals/input.ts");
  assert.equal(inputBox(rowsOf("agent-focus-explore.txt")), "");
  assert.equal(inputBox(rowsOf("agent-focus-main.txt")), "");
  assert.equal(inputBox([rule, "❯ Message @Explore please", rule]), "Message@Exploreplease");
});
