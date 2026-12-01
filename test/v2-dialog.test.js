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

test("a question that wraps onto more lines is read whole, without the quote bar down its left", () => {
  const d = parseScreen(rows("question-wrapped-quoted.txt"));
  assert.equal(d.kind, "question"); assert.equal(d.header, "Colour");
  assert.equal(d.question, "Which colour should the chart use for the second series, given the theme is dark and the first series is already teal?");
  assert.deepEqual(d.options.map((o) => o.label), ["teal", "orange", "Type something.", "Chat about this"]);
  assert.equal(d.options[0].description, "Matches the first series.");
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

test("plan approval 'Ready to code?': the plan body above the menu, three clean options; the hint, the footer and the status line under the menu are not part of it", () => {
  const d = parseScreen(rows("plan-ready-to-code.txt"));
  assert.equal(d.kind, "plan"); assert.equal(d.question, "Would you like to proceed?"); assert.equal(d.cursor, 1);
  assert.deepEqual(d.options.map((o) => [o.n, o.label]), [[1, "Yes, and bypass permissions"], [2, "Yes, manually approve edits"], [3, "Tell Claude what to change"]]);
  assert.ok(d.options.every((o) => !/shift\+tab|ctrl\+g/i.test(o.label)), "no hint or footer text in a label");
});

test("plan approval is found by its labels too, and by its title with a footer or a status line under the menu", () => {
  const menu = (title, labels, below) => ["", " " + title, "", " Would you like to proceed?", "", ...labels.map((l, i) => (i ? "   " : " ❯ ") + (i + 1) + ". " + l), ...below];
  assert.equal(parseScreen(menu("Some title", ["Yes, and bypass permissions", "Yes, manually approve edits", "Tell Claude what to change"], ["", "  ctrl+g to edit in Vim · ~/.claude/plans/x.md", "  status line"])).kind, "plan");
  const d = parseScreen(menu("Ready to code?", ["Yes", "No"], ["        shift+tab to approve with this feedback", "  ctrl+g to edit in Vim", "  status line"]));
  assert.equal(d.kind, "plan"); assert.deepEqual(d.options.map((o) => o.label), ["Yes", "No"]);
});

test("a plan dialog cut by Claude Code ('↑ N more lines', title on the question line) is still a plan with its three options", () => {
  const d = parseScreen(rows("plan-ready-truncated.txt"));
  assert.equal(d.kind, "plan"); assert.equal(d.question, "Claude has written up a plan and is ready to execute. Would you like to proceed?"); assert.equal(d.cursor, 1);
  assert.deepEqual(d.options.map((o) => [o.n, o.label]), [[1, "Yes, and use auto mode"], [2, "Yes, manually approve edits"], [3, "Tell Claude what to change"]]);
  // the same menu with its question scrolled out, and a cut line directly under option 3
  const noTitle = ["↑ 12 more lines", "  1. a step of the plan", "  ──────────────", " ❯ 1. Yes, and use auto mode", "   2. Yes, manually approve edits", "   3. Tell Claude what to change", " ↓ 2 more lines", " ctrl+g to edit in Vim"];
  const e = parseScreen(noTitle);
  assert.equal(e.kind, "plan"); assert.deepEqual(e.options.map((o) => o.label), ["Yes, and use auto mode", "Yes, manually approve edits", "Tell Claude what to change"]);
  assert.equal(parseScreen(["Would you like to proceed?", "1. Check", "2. Edit"]).kind, "plan", "a title below its own line still works");
  assert.equal(parseScreen(["Do you want to proceed with this?", "1. Check", "2. Edit"]), null);
});

test("a screen with no dialog (idle, after an answer) gives null", () => {
  assert.equal(parseScreen(rows("idle-after-answer.txt")), null);
  assert.equal(parseScreen([]), null); assert.equal(parseScreen(null), null); assert.equal(parseScreen(["hello", "1. not a menu"]), null);
});

// ---- permission prompts captured from a real Claude Code 2.1.329 (haiku, default mode, project settings only)
test("real Bash prompt (footer 'Esc to cancel · Tab to amend', four options, a curly apostrophe)", () => {
  const d = parseScreen(rows("permission-bash-footer.txt"));
  assert.equal(d.kind, "permission"); assert.equal(d.question, "Do you want to proceed?"); assert.equal(d.cursor, 1);
  assert.deepEqual(d.options.map((o) => o.n), [1, 2, 3, 4]); assert.equal(d.options[3].label, "No");
  assert.match(d.options[1].label, /^Yes, and don.t ask again for: node \*$/);
});

test("real Write prompt: two options, the file's own line number is not an option", () => {
  const d = parseScreen(rows("permission-write-new.txt"));
  assert.equal(d.kind, "permission"); assert.equal(d.question, "Do you want to create brand-new.txt?");
  assert.deepEqual(d.options.map((o) => o.label), ["Yes", "No"]);
});

test("real Read prompt: 'Yes, and switch to accept edits ... for this session' is the second option, No the third", () => {
  const d = parseScreen(rows("permission-read-accept-edits.txt"));
  assert.equal(d.kind, "permission"); assert.equal(d.question, "Do you want to proceed?"); assert.equal(d.options.length, 3);
  assert.match(d.options[1].label, /^Yes, and switch to accept edits .* for this session$/); assert.equal(d.options[2].label, "No");
});

test("real WebFetch prompt has NO footer line: still read, with its three options (this was 'The options could not be read from the screen')", () => {
  const d = parseScreen(rows("permission-webfetch-nofooter.txt"));
  assert.ok(d, "a footerless permission menu is a dialog");
  assert.equal(d.kind, "permission"); assert.equal(d.question, "Do you want to allow Claude to fetch this content?"); assert.equal(d.cursor, 1);
  assert.deepEqual(d.options.map((o) => o.n), [1, 2, 3]);
  assert.equal(d.options[0].label, "Yes"); assert.match(d.options[1].label, /^Yes, and don.t ask again for example\.com$/); assert.match(d.options[2].label, /^No, and tell Claude what to do differently \(esc\)$/);
});

test("a footerless menu is only a permission when it is clearly one: question line, a Yes and a No option, and the selection cursor", () => {
  const menu = (q, a, b, cursor = "❯ ") => [" ", " Some tool", q, ` ${cursor}1. ${a}`, `   2. ${b}`, "", "  status line below the menu"];
  assert.equal(parseScreen(menu("Do you want to allow this?", "Yes", "No")).kind, "permission");
  assert.equal(parseScreen(menu("Do you want to allow this?", "Yes", "No", "  ")), null, "no selection cursor: Claude's own numbered text");
  assert.equal(parseScreen(menu("Here is what I found", "Yes", "No")), null, "no question line");
  assert.equal(parseScreen(menu("Do you want to allow this?", "Postgres", "SQLite")), null, "no Yes/No pair");
  const d = parseScreen(menu("Allow Claude to fetch this?", "Yes", "No, and tell Claude what to do differently (esc)"));
  assert.equal(d.options[1].label, "No, and tell Claude what to do differently (esc)", "the status line under the menu is not glued onto the last label");
});

test("screen.js: the emulator rebuilds cursor-painted text, resizes, and survives dispose", { skip: !available() }, async () => {
  const s = createScreen(40, 5);
  s.write("hello\x1b[2;3Hworld\x1b[5;1H\x1b[1mbold\x1b[0m");
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(s.lines(), ["hello", "  world", "", "", "bold"]);
  s.resize(20, 3); assert.equal(s.lines().length, 3);
  s.dispose(); s.write("x"); assert.deepEqual(s.lines(), []);
});

test("plan approval: planHead is the plan text on screen (no '#'), planFile the file named in the footer; the menu parse itself is unchanged", () => {
  const d = parseScreen(rows("plan-ready-to-code.txt"));
  assert.ok(d.planHead.startsWith("Add a hello line to x.txt"), d.planHead); assert.ok(!d.planHead.includes("#")); assert.ok(d.planHead.includes("Save the file"));
  assert.ok(!/would you like|ready to code|╌/i.test(d.planHead), "only the plan between the two rules"); assert.ok(d.planHead.length <= 400);
  assert.equal(d.planFile, "add-a-hello-line.md");
  assert.equal(d.kind, "plan"); assert.equal(d.question, "Would you like to proceed?"); assert.equal(d.cursor, 1); assert.equal(d.options.length, 3);
  const t = parseScreen(rows("plan-ready-truncated.txt"));
  assert.equal(t.planHead, undefined, "the plan's top has scrolled out"); assert.equal(t.planFile, "plan-a-12-step-refactor.md");
  assert.equal(t.kind, "plan"); assert.equal(t.cursor, 1); assert.equal(t.options.length, 3);
  assert.equal(parseScreen(rows("plan-exit-dialog.txt")).planHead, undefined); assert.equal(parseScreen(rows("plan-exit-dialog.txt")).planFile, undefined);
  assert.equal(parseScreen(rows("permission-bash-footer.txt")).planHead, undefined, "only a plan carries them");
});

test("plan approval: no planHead behind a '↑ N more lines' marker or without the \"Here is Claude's plan:\" line; a footer name that is cut or not .md gives no planFile; a long plan is capped", () => {
  const base = rows("plan-ready-to-code.txt");
  const rule = base.findIndex((l) => /^\s*╌{3,}/.test(l));
  const marked = [...base.slice(0, rule + 1), " ↑ 3 more lines", ...base.slice(rule + 1)];
  assert.equal(parseScreen(marked).planHead, undefined);
  assert.equal(parseScreen(marked).kind, "plan");
  assert.equal(parseScreen(base.map((l) => l.replace("Here is Claude's plan:", "Something else:"))).planHead, undefined);
  const foot = (name) => base.map((l) => (/ctrl\+g to edit/.test(l) ? "   ctrl+g to edit in Vim · " + name : l));
  assert.equal(parseScreen(foot("~/.claude/plans/a-b.md")).planFile, "a-b.md");
  assert.equal(parseScreen(foot("C:\\Users\\you\\.claude\\plans\\a-b.md")).planFile, "a-b.md");
  assert.equal(parseScreen(foot("~/.claude/plans/a-…")).planFile, undefined);
  assert.equal(parseScreen(foot("~/.claude/plans/a-b.txt")).planFile, undefined);
  assert.equal(parseScreen(foot("~/.claude/plans/…b.md")).planFile, undefined);
  const long = [...base.slice(0, rule + 1), ...Array.from({ length: 30 }, (_, i) => "   Step number " + i + " of a very long plan"), ...base.slice(rule + 1)];
  const ph = parseScreen(long).planHead; assert.ok(ph && ph.length > 300 && ph.length <= 400, String(ph && ph.length));
});
