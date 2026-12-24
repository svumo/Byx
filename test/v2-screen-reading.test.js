"use strict";
// One reading of a terminal screen (v2/screen-reading.js): every answer the callers ask for, from captured screens, worked out once per screen.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { readingOf, createTwice } = require("../v2/screen-reading");
const DIALOG = require("../v2/dialog"), TARGET = require("../v2/screen-target"), { modeOfRows } = require("../v2/screen-mode"), { startupPrompt } = require("../v2/startup-prompt"), { matchRequest } = require("../v2/about-request");
const { createScreen, available } = require("../v2/screen");
const { createScreenNeeds } = require("../v2/screen-needs");
const { inputBox } = require("../src/terminals/input.ts");

const SCREENS = path.join(__dirname, "fixtures", "v2-term", "screens");
const rows = (name) => fs.readFileSync(path.join(SCREENS, name + ".txt"), "utf8").split(/\r?\n/);
const frozen = (name) => Object.freeze(rows(name));
const ALL = fs.readdirSync(SCREENS).filter((f) => f.endsWith(".txt")).map((f) => f.slice(0, -4));
const REQ = { rid: "aaaaaa", at: 5, tool: "Bash", input: { command: "touch probe-file.txt" }, label: "touch probe-file.txt" };

test("every captured screen: a reading gives what each reader gives for the same rows", () => {
  assert.ok(ALL.length > 40, "the captures are there");
  for (const name of ALL) {
    const L = rows(name), r = readingOf(L);
    assert.equal(r.rows, L);
    assert.deepEqual(r.dialog, DIALOG.parseScreen(L), name + ": dialog");
    assert.deepEqual(r.live, DIALOG.livePermission(L), name + ": live");
    assert.equal(r.movedOn, DIALOG.movedOn(L), name + ": movedOn");
    assert.equal(r.inputEmpty, DIALOG.inputEmpty(L), name + ": inputEmpty");
    assert.deepEqual(r.promptRows, DIALOG.promptRows(L), name + ": promptRows");
    assert.equal(r.promptText, DIALOG.promptText(L), name + ": promptText");
    assert.equal(r.promptLines, DIALOG.promptLines(L), name + ": promptLines");
    assert.equal(r.mode, modeOfRows(L), name + ": mode");
    assert.deepEqual(r.input, TARGET.readScreen(L), name + ": input");
    assert.equal(r.target, TARGET.targetOfRows(L), name + ": target");
    assert.deepEqual(r.boxRows(), TARGET.boxRows(L), name + ": boxRows");
    assert.deepEqual(r.startup(), startupPrompt(L), name + ": startup");
    assert.deepEqual(r.startup({ started: true, quietMs: 60000, cli: "codex" }), startupPrompt(L, { started: true, quietMs: 60000, cli: "codex" }), name + ": startup after the session started");
    assert.equal(r.matchRequest(REQ), matchRequest(REQ, L), name + ": matchRequest");
  }
});

test("an idle screen: no dialog, the footer's mode, an empty input box that talks to main", () => {
  const r = readingOf(rows("idle-after-answer"));
  assert.equal(r.dialog, null); assert.equal(r.live, null); assert.equal(r.mode, "default"); assert.equal(r.target, "main"); assert.equal(r.placeholder, null);
  assert.equal(r.movedOn, true); assert.equal(r.inputEmpty, true); assert.equal(inputBox(r.rows), "");
});
test("text typed in the input box, or a turn at work: the dialog is over, but the box is not empty", () => {
  const typed = rows("idle-after-answer").map((l) => (/^❯\s*$/.test(l) ? "❯ half a sentence" : l)), r = readingOf(typed);
  assert.notDeepEqual(typed, rows("idle-after-answer"), "the capture has an empty input line to type on");
  assert.equal(r.movedOn, true); assert.equal(r.inputEmpty, false); assert.equal(inputBox(typed), "halfasentence");
  const working = readingOf(["● Reading the files", "", "✻ Working… (12s · esc to interrupt)"]); assert.equal(working.movedOn, true); assert.equal(working.inputEmpty, false);
  const blank = readingOf(["", ""]); assert.equal(blank.movedOn, false, "nothing readable proves nothing"); assert.equal(blank.inputEmpty, false);
});
test("a permission prompt: a live dialog with its words, no input box, no footer", () => {
  const r = readingOf(rows("permission-bash-footer"));
  assert.equal(r.dialog.kind, "permission"); assert.equal(r.dialog.options.length, 4); assert.equal(r.live, r.dialog);
  assert.equal(r.input, null); assert.equal(r.target, null); assert.equal(r.mode, null); assert.equal(r.movedOn, false); assert.equal(r.inputEmpty, false);
  assert.ok(r.promptText.length > 10); assert.equal(r.promptText, DIALOG.squash(r.promptRows.join("\n")));
});
test("a plan, a form and its review page are dialogs but not live permissions", () => {
  for (const [name, kind] of [["plan-exit-dialog", "plan"], ["plan-ready-to-code", "plan"], ["question-multi", "question"], ["question-single-fullscreen", "question"], ["review-answers", "review"]]) {
    const r = readingOf(rows(name)); assert.equal(r.dialog.kind, kind, name); assert.equal(r.live, null, name); assert.equal(r.movedOn, false, name);
  }
});
test("the Input target: an agent's placeholder, the agent list, main", () => {
  const e = readingOf(rows("agent-focus-explore"));
  assert.equal(e.target, "Explore"); assert.equal(e.placeholder, "Explore"); assert.equal(e.mode, "auto"); assert.equal(e.dialog, null); assert.equal(inputBox(e.rows), "", "a placeholder is not typed text");
  const m = readingOf(rows("agent-focus-main")); assert.equal(m.target, "main"); assert.equal(m.placeholder, null);
  assert.equal(readingOf(rows("agent-focus-explore-tasks")).input.tasks, true);
});
test("the first-run screens are startup questions, and only before the session has started", () => {
  assert.equal(readingOf(rows("firstrun-login")).startup().id, "login"); assert.equal(readingOf(rows("firstrun-theme")).startup().id, "setup");
  assert.notEqual((readingOf(rows("firstrun-login")).startup({ started: true }) || {}).id, "login"); assert.equal(readingOf(rows("firstrun-theme")).startup({ started: true }), null);
});
test("no rows is no reading; empty rows read as nothing", () => {
  assert.equal(readingOf(null), null); assert.equal(readingOf(undefined), null); assert.equal(readingOf("rows"), null);
  const r = readingOf([]); assert.equal(r.dialog, null); assert.equal(r.mode, null); assert.equal(r.input, null); assert.equal(r.startup(), null); assert.equal(r.movedOn, false);
});

// how often the rows are parsed for a dialog while fn runs
function parses(t, fn) {
  const real = DIALOG.parseScreen; let n = 0; DIALOG.parseScreen = (...a) => { n++; return real(...a); }; t.after(() => { DIALOG.parseScreen = real; });
  const out = fn(); DIALOG.parseScreen = real; return { n, out };
}
test("frozen rows (an unchanged screen) keep one reading, and each answer is worked out once", (t) => {
  const L = frozen("permission-bash-footer");
  const { n } = parses(t, () => { const r = readingOf(L); assert.equal(readingOf(L), r); assert.equal(r.dialog, r.dialog); void r.live; void r.movedOn; void r.inputEmpty; void r.startup(); void readingOf(L).dialog; });
  assert.equal(n, 1);
  assert.notEqual(readingOf(Object.freeze([...L])), readingOf(L), "other rows, another reading");
});
test("rows that can still change are read again each time", () => {
  const L = rows("permission-bash-footer"), first = readingOf(L); assert.equal(first.dialog.kind, "permission");
  L.splice(0, L.length, ...rows("idle-after-answer"));
  assert.notEqual(readingOf(L), first); assert.equal(readingOf(L).dialog, null);
});
test("a held request is matched once per request on one reading", () => {
  const r = readingOf(frozen("permission-bash-four")), a = r.matchRequest(REQ);
  assert.equal(a, "yes", "the screen shows this request's command"); assert.equal(a, matchRequest(REQ, r.rows)); assert.equal(r.matchRequest({ ...REQ }), "yes");
  assert.equal(r.matchRequest({ rid: "bbbbbb", tool: "Write", input: { file_path: "/tmp/never-on-this-screen.txt", content: "x" } }), "no", "another request is asked again");
  assert.equal(r.matchRequest(REQ), "yes", "and the first one's answer is still its own");
});
test("the emulator's rows: the same reading until the screen changes, then a new one", { skip: !available() }, async () => {
  const s = createScreen(140, 60), draw = (name) => "\x1b[2J\x1b[H" + rows(name).join("\r\n"), wait = async (ok) => { for (const end = Date.now() + 5000; Date.now() < end && !ok();) await new Promise((r) => setTimeout(r, 10)); assert.ok(ok()); };
  s.write(draw("permission-bash-footer"));
  await wait(() => !!readingOf(s.lines()).dialog);
  const r = readingOf(s.lines()); assert.equal(r.dialog.kind, "permission"); assert.equal(readingOf(s.lines()), r, "an unchanged screen is not read again");
  assert.ok(Object.isFrozen(s.lines()), "the emulator hands out frozen rows");
  s.write(draw("idle-after-answer"));
  await wait(() => readingOf(s.lines()) !== r && readingOf(s.lines()).mode === "default");
  const next = readingOf(s.lines()); assert.equal(next.dialog, null); assert.equal(next.target, "main"); assert.equal(r.dialog.kind, "permission", "the old reading still says what its screen showed");
  s.dispose();
});

test("two reads in a row confirm, two misses in a row end, and a change starts again", () => {
  const tw = createTwice();
  assert.equal(tw.see("a"), false); assert.equal(tw.see("a"), true); assert.equal(tw.see("a"), true);
  assert.equal(tw.see("b"), false, "another one starts from one"); assert.equal(tw.see("a"), false); assert.equal(tw.see("a"), true);
  assert.equal(tw.miss(true), false, "one miss ends nothing"); assert.equal(tw.see("a"), false, "but the next read starts again"); assert.equal(tw.see("a"), true);
  assert.equal(tw.miss(true), false); assert.equal(tw.miss(true), true, "the second miss in a row ends it");
  assert.equal(tw.miss(false), false); assert.equal(tw.miss(false), false); assert.equal(tw.miss(false), false, "with nothing held, a miss ends nothing");
  assert.equal(tw.miss(true), false); assert.equal(tw.see("a"), false); assert.equal(tw.miss(true), false, "a read between two misses: they are not in a row"); assert.equal(tw.miss(true), true);
  assert.equal(tw.see("a"), false); tw.forget(); assert.equal(tw.see("a"), false, "forgotten: the same one is read from one again"); assert.equal(tw.see("a"), true);
});

// the needs logic over a fake terminal that shows a captured screen
function needs(first, over = {}, onKey = () => {}) {
  const state = { rows: first }, term = { id: "t1", p: { pid: 1 }, needsInput: null, ...over };
  const terms = { screenLines: () => state.rows, permRequest: () => null, write: (id, k) => { onKey(k, state); return true; },
    flagNeeds: (id, f) => { if (term.needsInput) return false; term.needsInput = f; return true; },
    clearNeeds: (id, o) => { if (!term.needsInput || (o && o.screenOnly && !/^screen_/.test(term.needsInput.type))) return false; term.needsInput = null; return true; } };
  const sn = createScreenNeeds({ terms, now: () => 1000, formHoldMs: 0, sleep: async () => {}, formOpts: { timeoutMs: 0, pollMs: 0 } });
  const b = { sn, term, state, w: { id: "t1", scr: sn.newState(), norm: null } };
  b.scan = (next) => { if (next) state.rows = next; sn.scan(b.w, term); return term.needsInput ? term.needsInput.type : null; };
  b.settled = async () => { for (const end = Date.now() + 5000; b.w.scr.busy && Date.now() < end;) await new Promise((r) => setImmediate(r)); assert.equal(b.w.scr.busy, false, "the keys are done"); };
  return b;
}
test("the needs logic reads an unchanged screen once, however often it looks", (t) => {
  const b = needs(frozen("permission-bash-footer"));
  const { n, out } = parses(t, () => { for (let i = 0; i < 5; i++) b.sn.scan(b.w, b.term); b.sn.dialogOf(b.w, b.term); b.sn.page(b.term); b.sn.sigOfScreen(b.term); b.sn.prompt(b.w, b.term); return b.sn.needsOf(b.w, b.term); });
  assert.equal(out.kind, "permission"); assert.equal(out.options.length, 4); assert.ok(out.sig); assert.equal(out.sig, b.sn.sigOfScreen(b.term));
  assert.equal(n, 1, "one parse for five scans and every question asked of the screen");
});
test("a dialog shows after two reads and goes after two misses; one odd frame changes nothing", () => {
  const b = needs(frozen("plan-exit-dialog")), idle = frozen("idle-after-answer"), kind = () => (b.term.needsInput ? b.term.needsInput.type : null);
  b.sn.scan(b.w, b.term); assert.equal(kind(), null, "one read is not enough");
  b.sn.scan(b.w, b.term); assert.equal(kind(), "screen_plan");
  const plan = b.state.rows; b.state.rows = idle; b.sn.scan(b.w, b.term); assert.equal(kind(), "screen_plan", "one miss does not end it");
  b.state.rows = plan; b.sn.scan(b.w, b.term); b.state.rows = idle; b.sn.scan(b.w, b.term); assert.equal(kind(), "screen_plan", "the misses were not in a row");
  b.sn.scan(b.w, b.term); assert.equal(kind(), null, "two misses in a row end it");
  b.state.rows = plan; b.sn.scan(b.w, b.term); assert.equal(kind(), null); b.sn.scan(b.w, b.term); assert.equal(kind(), "screen_plan", "and it needs two reads again");
});
test("a startup question shows after two reads and goes after two misses in a row", () => {
  const theme = frozen("firstrun-theme"), banner = Object.freeze(["  Welcome back", ""]), b = needs(theme, { status: "starting", sessionStarted: false, lastOutAt: 1000 });
  assert.equal(b.scan(), null, "one read is not enough"); assert.equal(b.scan(), "screen_startup");
  assert.equal(b.scan(banner), "screen_startup", "one miss does not end it"); assert.equal(b.scan(theme), "screen_startup");
  assert.equal(b.scan(banner), "screen_startup", "the misses were not in a row"); assert.equal(b.scan(), null, "two misses in a row end it");
  assert.equal(b.scan(theme), null, "and it needs two reads again"); assert.equal(b.scan(), "screen_startup");
  assert.equal(b.sn.needsOf(b.w, b.term).prompt, "setup");
});
test("a startup question ends on the first read once the chat is no longer starting", () => {
  const b = needs(frozen("firstrun-theme"), { status: "starting", sessionStarted: false, lastOutAt: 1000 });
  b.scan(); assert.equal(b.scan(), "screen_startup");
  b.term.status = "idle"; b.term.sessionStarted = true;
  assert.equal(b.scan(), null, "the session started: the words left on the screen are no question, and no second read is waited for");
});
test("after the pages of a form were read, its card needs two reads again", async () => {
  const keys = [], b = needs(frozen("question-multiq-first"), {}, (k) => keys.push(k));
  assert.equal(b.scan(), null); assert.equal(b.scan(), null, "confirmed, but the form's other pages are read first"); assert.equal(b.w.scr.busy, true);
  assert.equal(b.scan(), null, "nothing is scanned while the pages are read");
  await b.settled(); assert.ok(keys.length >= 1, "the pages were asked for");
  assert.equal(b.scan(), null, "the first read after it is one read"); assert.equal(b.scan(), "screen_question");
});
test("after the review page was submitted by itself, the next form needs two reads again", async () => {
  const next = frozen("question-single-fullscreen"), keys = [], b = needs(frozen("review-answers"), {}, (k, state) => { keys.push(k); if (k === "1") state.rows = next; });
  b.sn.arm(b.w);
  assert.equal(b.scan(), null); assert.equal(b.scan(), null, "confirmed: Submit is pressed, no card"); assert.equal(b.w.scr.busy, true);
  await b.settled(); assert.deepEqual(keys, ["1"], "Submit pressed once");
  assert.equal(b.scan(), null, "the question that follows is read once: not a card yet"); assert.equal(b.scan(), "screen_question");
});
