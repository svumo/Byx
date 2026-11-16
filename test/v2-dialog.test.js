// v2/dialog.js against screens captured from a real Claude Code 2.1.x (test/fixtures/v2-term/screens), and v2/screen.js (the emulator they are read from).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { parseScreen } = require("../v2/dialog.js");
const { createScreen, available } = require("../v2/screen.js");

const rows = (name) => fs.readFileSync(path.join(__dirname, "fixtures", "v2-term", "screens", name), "utf8").split("\n");

test("single-select question (fullscreen renderer): header, question, options with descriptions, the free-text row and the chat row", () => {
  const d = parseScreen(rows("question-single-fullscreen.txt"));
  assert.equal(d.kind, "question"); assert.equal(d.question, "Which colour?"); assert.equal(d.header, "Colour"); assert.equal(d.multi, false);
  assert.deepEqual(d.options.map((o) => [o.n, o.label, o.description]), [[1, "Red", "warm"], [2, "Green", "cool"], [3, "Blue", "calm"], [4, "Type something.", ""], [5, "Chat about this", ""]]);
  assert.deepEqual(d.options.filter((o) => o.other).map((o) => o.n), [4]); assert.deepEqual(d.options.filter((o) => o.chat).map((o) => o.n), [5]);
  assert.equal(d.cursor, 1); assert.equal(d.submitRow, false);
});

test("the cursor row follows the arrows, and typed text shows in the free-text row", () => {
  assert.equal(parseScreen(rows("question-single-cursor2.txt")).cursor, 2);
  const t = parseScreen(rows("question-single-other-typed.txt")); assert.equal(t.cursor, 4); assert.equal(t.options[3].label, "teal"); assert.equal(t.options[3].other, false, "once typed it no longer reads 'Type something'");
});

test("multi-select: boxes, ticked state, the unnumbered Submit row", () => {
  const d = parseScreen(rows("question-multi.txt"));
  assert.equal(d.multi, true); assert.equal(d.question, "Which toppings?"); assert.equal(d.submitRow, true);
  assert.deepEqual(d.options.slice(0, 4).map((o) => [o.label, o.checked]), [["Cheese", false], ["Ham", false], ["Olives", false], ["Type something", false]]);
  assert.deepEqual(parseScreen(rows("question-multi-ticked.txt")).options.slice(0, 3).map((o) => o.checked), [true, true, false]);
  assert.equal(d.options[0].description, "melty");
});

test("multi-question form: tabs, and each page shows its own question", () => {
  const a = parseScreen(rows("question-multiq-first.txt")), b = parseScreen(rows("question-multiq-second.txt"));
  assert.deepEqual(a.tabs, [{ label: "Colour", done: false }, { label: "Size", done: false }]); assert.equal(a.question, "Which colour?");
  assert.deepEqual(b.tabs, [{ label: "Colour", done: true }, { label: "Size", done: false }]); assert.equal(b.question, "Which size?"); assert.equal(b.options[1].label, "Large");
});

test("review page: the answers read back, the submit menu, and the unanswered warning", () => {
  const r = parseScreen(rows("review-answers.txt"));
  assert.equal(r.kind, "review"); assert.deepEqual(r.answers, [{ question: "Which colour?", answer: "Red" }, { question: "Which size?", answer: "Large" }]);
  assert.deepEqual(r.options.map((o) => o.label), ["Submit answers", "Cancel"]); assert.equal(r.warning, "");
  assert.match(parseScreen(rows("review-unanswered.txt")).warning, /not answered all/);
});

test("a permission menu with a wrapped label is one option, and the diff's line numbers are not options", () => {
  const d = parseScreen(rows("permission-plan-write-wrapped.txt"));
  assert.equal(d.kind, "permission"); assert.match(d.question, /^Do you want to create/); assert.equal(d.options.length, 3);
  assert.match(d.options[1].label, /^Yes, and switch to accept edits .*shift\+tab\)$/); assert.equal(d.options[2].label, "No"); assert.equal(d.cursor, 1);
});

test("plan approval ('Exit plan mode?') has no footer: found by its title, with its two options", () => {
  const d = parseScreen(rows("plan-exit-dialog.txt"));
  assert.equal(d.kind, "plan"); assert.equal(d.question, "Claude wants to exit plan mode"); assert.equal(d.cursor, 1);
  assert.deepEqual(d.options.map((o) => [o.n, o.label]), [[1, "Yes, and switch to default (ask each time) for this session"], [2, "No"]]);
  assert.equal(parseScreen(["1. Check the file", "2. Edit it", "Esc to cancel x"].slice(0, 2)), null, "a numbered list with no footer and no title is not a dialog");
});

test("a screen with no dialog (idle, after an answer) gives null", () => {
  assert.equal(parseScreen(rows("idle-after-answer.txt")), null);
  assert.equal(parseScreen([]), null); assert.equal(parseScreen(null), null); assert.equal(parseScreen(["hello", "1. not a menu"]), null);
});

test("screen.js: the emulator rebuilds cursor-painted text, resizes, and survives dispose", { skip: !available() }, async () => {
  const s = createScreen(40, 5);
  s.write("hello\x1b[2;3Hworld\x1b[5;1H\x1b[1mbold\x1b[0m");
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(s.lines(), ["hello", "  world", "", "", "bold"]);
  s.resize(20, 3); assert.equal(s.lines().length, 3);
  s.dispose(); s.write("x"); assert.deepEqual(s.lines(), []);
});
