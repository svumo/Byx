// The chat's permission / question card for every real screen captured from Claude Code (test/fixtures/v2-term/screens): screen -> bridge needs -> the page's needsView.
// The reported failure was the card saying "The options could not be read from the screen. Answer it in the Terminal tab." (onScreen false) for a prompt that was readable.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const { createScreenNeeds } = require("../v2/screen-needs");

const DIR = path.join(__dirname, "fixtures", "v2-term", "screens");
const rows = (name) => fs.readFileSync(path.join(DIR, name), "utf8").split(/\r?\n/);
let view; test.before(async () => { view = (await import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "termData.js")).href)).needsView; });

// What the bridge does for one terminal showing `screen`: scan twice (a dialog needs two reads in a row), then ask for its needs.
function needsFor(screen, hook) {
  const t = { id: "t1", p: { pid: 1 }, needsInput: hook ? { type: "permission_prompt", message: "Claude needs your permission", at: 5 } : null };
  const terms = { screenLines: () => screen, flagNeeds: (id, f) => { if (t.needsInput || !f) return false; t.needsInput = f; return true; }, clearNeeds: () => false, write: () => true };
  const sn = createScreenNeeds({ terms, now: () => 1000, formHoldMs: 0, sleep: async () => {} });
  const w = { id: "t1", scr: sn.newState(), norm: null };
  sn.scan(w, t); sn.scan(w, t);
  return sn.needsOf(w, t);
}

const PERMISSION = ["permission-bash-footer.txt", "permission-plan-write-wrapped.txt", "permission-read-accept-edits.txt", "permission-webfetch-nofooter.txt", "permission-write-new.txt"];

for (const f of PERMISSION) {
  test("permission prompt " + f + ": the card has buttons for the real options, never the 'could not be read' fallback", () => {
    const n = needsFor(rows(f), true), v = view(n);
    assert.ok(n, "the bridge reports a need"); assert.equal(v.kind, "permission"); assert.equal(v.onScreen, true, "options were read: " + JSON.stringify(n.options));
    assert.ok(v.buttons.length >= 2); assert.ok(v.buttons.some((b) => b.choice === "allow_once"), "a Yes button"); assert.ok(v.buttons.some((b) => b.choice === "deny"), "a No button");
    assert.ok(v.denyN, "Deny with a note is possible"); assert.ok(v.buttons.filter((b) => b.primary).length === 1, "one primary action");
  });
}

for (const [f, kind] of [["question-single-cursor2.txt", "question"], ["question-single-fullscreen.txt", "question"], ["plan-exit-dialog.txt", "plan"], ["review-answers.txt", "review"]]) {
  test("Claude's own " + kind + " " + f + ": the card is the question / plan / review, readable on the screen", () => {
    const n = needsFor(rows(f), true), v = view(n);
    assert.ok(n, "the bridge reports a need"); assert.equal(v.kind, kind); assert.equal(v.onScreen, true, JSON.stringify({ kind: n.kind, options: n.options }));
    if (kind === "question") { assert.ok(v.form && v.form.questions.length >= 1, "a form with the question"); assert.ok(v.form.questions[0].options.length >= 2, "its options"); assert.ok(v.form.canOther, "the free-text row is offered"); }
    if (kind === "plan") assert.ok(v.buttons.length >= 2);
  });
}

test("a screen with no dialog on it is the only case that falls back to 'answer it in the Terminal tab'", () => {
  const n = needsFor(rows("idle-after-answer.txt"), true), v = view(n);
  assert.equal(v.kind, "permission"); assert.equal(v.onScreen, false, "the hook said it needs you but nothing readable is on the screen");
});
