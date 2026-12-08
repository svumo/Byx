// v2/form-answer.js driving a simulated Claude Code question form (test/helpers/formsim.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { answerForm, FormError } = require("../v2/form-answer.js");
const { parseScreen } = require("../v2/dialog.js");

const screens = (name) => fs.readFileSync(path.join(__dirname, "fixtures", "v2-term", "screens", name), "utf8").split("\n");
const { sim, Q, RIGHT, DOWN } = require("./helpers/formsim.js");
const mk = (s) => ({ rows: s.rows, write: (k) => s.key(k), sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 3))) });
const fast = { pollMs: 2, timeoutMs: 150, typeMs: 1 };
test("the simulator draws screens the parser reads (so the tests below mean something)", () => {
  const s = sim([Q.top]); const d = parseScreen(s.rows());
  assert.equal(d.kind, "question"); assert.equal(d.multi, true); assert.equal(d.options.length, 5); assert.equal(d.submitRow, true);
});

test("one single-choice question: its digit sends it", async () => {
  const s = sim([Q.colour]); const r = await answerForm(mk(s), { questions: [Q.colour], answers: [{ picks: [1] }] }, fast);
  assert.deepEqual(s.S.log, ["2"]); assert.equal(r.submitted, true); assert.equal(s.S.done, true);
});

test("one single-choice question answered in the person's own words: the free-text digit, the text, Enter", async () => {
  const s = sim([Q.colour]); await answerForm(mk(s), { questions: [Q.colour], answers: [{ picks: [], other: "teal\n\x1b[A" }] }, fast);
  assert.deepEqual(s.S.log, ["4", "teal [A", "\r"]); assert.equal(s.S.answers[0].text, "teal [A", "control characters (newline, Esc) are replaced by spaces, never typed");
});

test("multi-select: ticks the wanted rows, Right to the review page, the review is checked, then 1", async () => {
  const s = sim([Q.top]); await answerForm(mk(s), { questions: [Q.top], answers: [{ picks: [0, 2] }] }, fast);
  assert.deepEqual(s.S.log, ["1", "3", RIGHT, "1"]); assert.equal(s.S.done, true);
});

test("multi-select with text: Down to the free-text row, type, Down out of the box, Enter on Submit, then 1", async () => {
  const s = sim([Q.top]); await answerForm(mk(s), { questions: [Q.top], answers: [{ picks: [1], other: "Pineapple" }] }, fast);
  assert.deepEqual(s.S.log, ["2", DOWN, DOWN, DOWN, "Pineapple", DOWN, "\r", "1"]); assert.equal(s.S.done, true);
});

test("two questions: each digit goes on, the review page lists both, 1 submits", async () => {
  const s = sim([Q.colour, Q.size]); const r = await answerForm(mk(s), { questions: [Q.colour, Q.size], answers: [{ picks: [0] }, { picks: [1] }] }, fast);
  assert.deepEqual(s.S.log, ["1", "2", "1"]); assert.equal(r.submitted, true);
});

test("a page of a longer form (submit:false) stops after its own answer", async () => {
  const s = sim([Q.colour, Q.size]); const r = await answerForm(mk(s), { questions: [Q.colour], answers: [{ picks: [0] }], submit: false }, fast);
  assert.deepEqual(s.S.log, ["1"]); assert.equal(r.submitted, false); assert.equal(s.S.page, 1);
});

test("the review page must show what was chosen: if not, 1 is never sent", async () => {
  const s = sim([Q.colour, Q.size], { lie: true });
  await assert.rejects(answerForm(mk(s), { questions: [Q.colour, Q.size], answers: [{ picks: [0] }, { picks: [1] }] }, fast), (e) => e instanceof FormError && e.code === "screen_changed" && /review page shows/.test(e.message));
  assert.deepEqual(s.S.log, ["1", "2"], "no submit key"); assert.equal(s.S.done, false);
});

test("a TUI that does not react stops the form with screen_changed after the first key", async () => {
  const s = sim([Q.colour, Q.size], { deaf: true });
  await assert.rejects(answerForm(mk(s), { questions: [Q.colour, Q.size], answers: [{ picks: [0] }, { picks: [1] }] }, fast), (e) => e.code === "screen_changed");
  assert.deepEqual(s.S.log, ["1"], "it did not carry on typing into a screen it cannot see");
});

test("answers that do not fit the questions are refused before any key is sent", async () => {
  const s = sim([Q.colour]); const run = (answers, questions = [Q.colour]) => answerForm(mk(s), { questions, answers }, fast);
  for (const bad of [[], [{ picks: [] }], [{ picks: [0, 1] }], [{ picks: [9] }], [{ picks: [-1] }], [{ picks: [0.5] }], [{ picks: [0], other: "x" }]]) await assert.rejects(run(bad), (e) => e.code === "bad_answer", JSON.stringify(bad));
  await assert.rejects(run([{ picks: [] }], [Q.top]), (e) => e.code === "bad_answer", "multi-select needs at least one");
  assert.deepEqual(s.S.log, []);
});

test("a screen that is on another question (the person moved it in the Terminal tab) is not typed into", async () => {
  const s = sim([Q.colour, Q.size]); s.S.page = 1;
  await assert.rejects(answerForm(mk(s), { questions: [Q.colour, Q.size], answers: [{ picks: [0] }, { picks: [0] }] }, fast), (e) => e.code === "screen_changed");
  assert.deepEqual(s.S.log, []);
});

test("real captured screens: the multi-select free-text states parse (cursor on the text row, then on the Submit row)", () => {
  const t = parseScreen(screens("question-multi-text.txt")); assert.equal(t.cursor, 4); assert.equal(t.options[3].checked, true); assert.equal(t.options[3].label, "Pineapple");
  assert.equal(parseScreen(screens("question-multi-submitrow.txt")).cursor, "submit");
});

// ---- plan mode (Claude Code 2.1.330): the form that hung on "Submit answers"
// The review page of a chat in plan mode has no "Ready to submit your answers?" line, so it was not recognised as a review page: answerForm waited for it, gave up, and
// left the form open on "1. Submit answers" with nothing on the chat able to press it.
test("real captured plan-mode screens parse: the form with its 'Planning: <file>' lines, the multi-select page, and the review page that has no 'Ready to submit' line", () => {
  const q = parseScreen(screens("question-plan-multiq-first.txt")); assert.equal(q.kind, "question"); assert.equal(q.question, "Which colour?"); assert.deepEqual(q.tabs.map((t) => t.label), ["Colour", "Size"]);
  const m = parseScreen(screens("question-plan-multi-ticked.txt")); assert.equal(m.kind, "question"); assert.equal(m.multi, true); assert.deepEqual(m.options.slice(0, 3).map((o) => o.checked), [true, true, false]);
  const r = parseScreen(screens("review-answers-no-ready.txt")); assert.ok(r, "the review page is recognised"); assert.equal(r.kind, "review");
  assert.deepEqual(r.answers, [{ question: "Which colour?", answer: "Red" }, { question: "Which size?", answer: "Large" }]); assert.deepEqual(r.options.map((o) => o.label), ["Submit answers", "Cancel"]); assert.equal(r.cursor, 1);
  assert.equal(parseScreen(screens("plan-exit-after-answers.txt")).kind, "plan", "after Submit Claude presents its plan: a plan menu, not a review page");
});

test("plan mode, two questions: the last answer submits the form by itself (digit, digit, Submit once), and Claude's plan menu after it is not mistaken for the review page", async () => {
  const s = sim([Q.colour, Q.size], { plan: true, afterPlan: true }); assert.equal(parseScreen(s.rows()).kind, "question");
  const r = await answerForm(mk(s), { questions: [Q.colour, Q.size], answers: [{ picks: [0] }, { picks: [1] }] }, fast);
  assert.deepEqual(s.S.log, ["1", "2", "1"]); assert.equal(r.submitted, true); assert.equal(s.S.done, true);
});

test("plan mode, a multi-select question last: ticks, Right, the review page, Submit once", async () => {
  const s = sim([Q.colour, Q.top], { plan: true }); await answerForm(mk(s), { questions: [Q.colour, Q.top], answers: [{ picks: [1] }, { picks: [0, 1] }] }, fast);
  assert.deepEqual(s.S.log, ["2", "1", "2", RIGHT, "1"]); assert.equal(s.S.done, true);
});

test("a review page that does not take Submit stops with screen_changed (nothing spins, Submit is pressed once)", async () => {
  const s = sim([Q.colour, Q.size], { plan: true, stuckReview: true });
  await assert.rejects(answerForm(mk(s), { questions: [Q.colour, Q.size], answers: [{ picks: [0] }, { picks: [1] }] }, fast), (e) => e instanceof FormError && e.code === "screen_changed" && /not accepted/.test(e.message));
  assert.deepEqual(s.S.log, ["1", "2", "1"], "Submit once, not repeated");
});
