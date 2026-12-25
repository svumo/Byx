"use strict";
// Who Claude Code's input line talks to (main or a background agent) and where its keyboard is, read off the screen (v2/screen-target.js), and inputBox() not taking
// the placeholder for typed text. The agent-focus-*.txt screens were captured from a real Claude Code 2.1.333 with a background Explore agent.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { readScreen, targetOfRows } = require("../v2/screen-target.js");
const dir = path.join(__dirname, "fixtures", "v2-term", "screens");
const rowsOf = (f) => fs.readFileSync(path.join(dir, f), "utf8").split(/\r?\n/);
const rule = "─".repeat(100);
const state = (rows) => { const s = readScreen(rows); return s && { target: s.target, cursor: s.cursor, tasks: s.tasks }; };

test("readScreen: every captured screen gives who the line talks to and where the keyboard is", () => {
  const want = {
    "agent-focus-main.txt": ["main", null, false],
    "agent-focus-main-cursor-main.txt": ["main", "main", false],
    "agent-focus-explore.txt": ["Explore", null, false],
    "agent-focus-explore-tasks.txt": ["Explore", null, true],
    "agent-focus-explore-cursor-main.txt": ["Explore", "main", false],
    "agent-focus-explore-cursor-agent.txt": ["Explore", "Explore", false],
    "agent-focus-history.txt": ["Explore", null, false],      // the history is open on the agent's line: no placeholder, only the agent list says who it is
  };
  for (const [f, [target, cursor, tasks]] of Object.entries(want)) assert.deepEqual(state(rowsOf(f)), { target, cursor, tasks }, f);
});
test("targetOfRows: typed text never reads as a target", () => {
  assert.equal(targetOfRows([rule, "❯ ", rule]), "main");
  assert.equal(targetOfRows([rule, "❯ Message @Explore please", rule]), "main");
  assert.equal(targetOfRows([rule, "❯ Message @Explore…", "  and more typed", rule]), "main");
  assert.equal(targetOfRows([rule, "❯ Message @Explore…", rule]), "Explore", "the placeholder alone is enough, with no agent list on the screen");
});
test("targetOfRows: typed text on an agent's line is still the agent (the list's ● row says so)", () => {
  assert.equal(targetOfRows([rule, "❯ half a sentence", rule, "  ⏵⏵ auto mode on", "", "  ◯ main", "  ● Explore  Look around   12s"]), "Explore");
  assert.equal(targetOfRows([rule, "❯ half a sentence", rule, "  ⏵⏵ auto mode on", "", "  ○ main", "  ● Explore"]), "Explore");
});
test("targetOfRows: Claude's own text, and footer rows that are not the agent list, are not a target", () => {
  assert.equal(targetOfRows(["Message @Explore… is what it shows", "  ◯ main", "  ● Explore", rule, "❯ ", rule]), "main");
  assert.equal(targetOfRows([rule, "❯ ", rule, "  ⏵⏵ auto mode on · ↓ to manage", "                    ● high · /effort", "", "  ● main", "  ◯ Explore"]), "main");
  assert.equal(targetOfRows([rule, "❯ ", rule, "                    ● high · /effort"]), "main");
});
test("targetOfRows: a dialog, no box, nothing: null", () => {
  assert.equal(targetOfRows(rowsOf("plan-exit-dialog.txt")), null);
  assert.equal(targetOfRows(null), null);
  assert.equal(targetOfRows([]), null);
  assert.equal(targetOfRows(["  GitHub Copilot", "", "> Ask anything", "  ctrl+c to exit"]), null, "a screen of another CLI");
  assert.equal(targetOfRows([rule, "  Do you want to proceed?", "  ❯ 1. Yes", rule]), null, "a box that does not start with ❯ is not the input line");
});

test("a scrolled input box: the upper rule says how many rows are above, the ❯ row is one of them, and the box is still main's", () => {
  const rows = rowsOf("input-box-scrolled-47.txt"), s = readScreen(rows);
  assert.deepEqual(state(rows), { target: "main", cursor: null, tasks: false });
  assert.match(s.box, /^ {2}the old pages[\s\S]*sound right to you$/); assert.equal(s.scrolled, true); assert.equal(readScreen(rowsOf("agent-focus-main.txt")).scrolled, false);
  assert.equal(readScreen(["─── ↑ 8 more " + "─".repeat(34), "  the end of a long text", "─".repeat(47)]).target, "main");
  assert.equal(readScreen(["  ─── ↑ 8 more " + "─".repeat(34), "  typed words that look like the rule", "─".repeat(47)]), null, "an indented row is typed text, not the rule");
  assert.equal(readScreen(["─── a label " + "─".repeat(34), "  no marker under a plain label", "─".repeat(47)]), null);
});
test("inputBox reads the agent placeholder as an empty box, and the box under a labelled rule", async () => {
  const { inputBox } = await import("../src/terminals/input.ts");
  assert.equal(inputBox(rowsOf("agent-focus-explore.txt")), "");
  assert.equal(inputBox(rowsOf("agent-focus-main.txt")), "");
  assert.match(inputBox(rowsOf("agent-focus-history.txt")), /^Firstruntheshellcommand/);
  assert.equal(inputBox([rule, "❯ Message @Explore please", rule]), "Message@Exploreplease");
});
