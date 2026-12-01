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

// ---- the review page submits itself, but only for a form that was being answered from the chat (sn.arm), and never over a warning or an empty answer
function reviewRun(screen, { armed }) {
  const t = { id: "t1", p: { pid: 1 }, needsInput: null }, writes = [];
  const terms = { screenLines: () => screen, flagNeeds: (id, f) => { if (t.needsInput || !f) return false; t.needsInput = f; return true; }, clearNeeds: () => { t.needsInput = null; return true; }, write: (id, k) => { writes.push(k); return true; } };
  const sn = createScreenNeeds({ terms, now: () => 1000, formHoldMs: 0, sleep: async () => {}, formOpts: { pollMs: 1, timeoutMs: 15 } });
  const w = { id: "t1", scr: sn.newState(), norm: null }; if (armed) sn.arm(w);
  sn.scan(w, t); sn.scan(w, t);
  return { writes, sn, w, t, done: new Promise((ok) => setTimeout(ok, 60)) };
}
test("an armed review page with every answer is submitted once; the screen not following ends as a stall with a reason, not a spin", async () => {
  const r = reviewRun(rows("review-answers-no-ready.txt"), { armed: true }); await r.done;
  assert.deepEqual(r.writes, ["1"], "Submit pressed once"); assert.equal(r.w.scr.busy, false, "busy is cleared");
  assert.match(r.sn.needsOf(r.w, r.t).stalled, /not accepted/); assert.ok(r.t.needsInput, "the need stays so the card can show the error");
});
test("an unarmed review page (the person got there in the Terminal tab) and an armed one with a warning are left to the person", async () => {
  const a = reviewRun(rows("review-answers-no-ready.txt"), { armed: false }); await a.done; assert.deepEqual(a.writes, []);
  const b = reviewRun(rows("review-unanswered.txt"), { armed: true }); await b.done; assert.deepEqual(b.writes, [], "a warning is never submitted over");
  assert.equal(view(b.sn.needsOf(b.w, b.t)).kind, "review", "its card (with the Submit button) is shown instead");
});

// ---- the folder-trust card: two buttons that answer it on a click, the folder, a warning for the home folder; every other startup question stays "Open Terminal" only
const mini = require("./helpers/mini-dom.js"), gate = require("./helpers/private-gate.js");
const HOME_WARNING = "This is your home folder, so Claude can reach all your files.";
async function startupCard(t, need, o = {}) {
  const restore = mini.install(); t.after(restore);
  const form = await import(pathToFileURL(path.join(__dirname, "..", "web", "src", "ui", "termForm.js")).href);
  const calls = { trust: [], term: 0 }, nv = view({ kind: "startup", message: "m", question: "q", screen: ["a"], options: [], choices: [], ...need });
  const el = form.startupBlock(nv, { onTerminal: () => { calls.term++; }, ...(o.noTrust ? {} : { onTrust: (a) => calls.trust.push(a) }), sent: o.sent });
  return { el, calls, text: gate.visibleText(el), buttons: el.querySelectorAll("button") };
}
test("the trust card: Trust (primary), No, exit, a quiet Open Terminal link on the right, all in one row; no warning for an ordinary folder", async (t) => {
  const c = await startupCard(t, { prompt: "trust", cwd: "/home/you/app", home: false });
  assert.deepEqual(c.buttons.map((b) => gate.visibleText(b)), ["Trust", "No, exit", "Open Terminal"]);
  assert.equal(c.buttons[0].getAttribute("aria-label"), "Trust this folder", "the short label keeps its full name for a screen reader");
  assert.ok(c.buttons[0].classList.contains("btn--primary")); assert.ok(!c.buttons[1].classList.contains("btn--primary")); assert.ok(c.buttons[2].classList.contains("btn--ghost"), "the Terminal tab is the quiet link");
  assert.equal(c.el.querySelectorAll(".tneeds-b").length, 1, "one row of buttons"); assert.ok(c.el.querySelector(".tneeds-b").querySelectorAll("button").length === 3);
  assert.ok(!c.text.includes(HOME_WARNING), "no warning"); assert.ok(!c.el.querySelector(".qf-trust-home"));
});
test("the trust card warns, in one short line with a warning icon, only when the folder is the home folder", async (t) => {
  const h = await startupCard(t, { prompt: "trust", cwd: "/home/you", home: true });
  assert.ok(h.text.includes(HOME_WARNING), h.text); assert.equal(h.el.querySelectorAll(".qf-trust-home").length, 1);
  assert.ok(h.el.querySelector(".qf-trust-home svg, .qf-trust-ic"), "a small warning icon"); assert.ok(HOME_WARNING.length < 70, "one short line");
});
test("a click shows at once: the clicked button reads Trusting… (or Exiting…), both lock, one answer is sent", async (t) => {
  const a = await startupCard(t, { prompt: "trust", cwd: "/x", home: false });
  a.buttons[0].click(); a.buttons[0].click(); a.buttons[1].click();
  assert.deepEqual(a.calls.trust, ["yes"], "one answer"); assert.ok(a.buttons[0].disabled && a.buttons[1].disabled);
  assert.equal(gate.visibleText(a.buttons[0]), "Trusting…", "pressed, before the server has answered"); assert.equal(gate.visibleText(a.buttons[1]), "No, exit");
  const b = await startupCard(t, { prompt: "trust", cwd: "/x", home: false }); b.buttons[1].click(); assert.deepEqual(b.calls.trust, ["no"]); assert.equal(gate.visibleText(b.buttons[1]), "Exiting…");
  const c = await startupCard(t, { prompt: "trust", cwd: "/x", home: false }, { sent: "yes" }); assert.ok(c.buttons[0].disabled && c.buttons[1].disabled, "an answer already on its way: locked");
  assert.equal(gate.visibleText(c.buttons[0]), "Trusting…", "a redraw keeps the pressed look");
  const e = await startupCard(t, { prompt: "trust", cwd: "/x", home: false }, { sent: "no" }); assert.equal(gate.visibleText(e.buttons[1]), "Exiting…"); assert.equal(gate.visibleText(e.buttons[0]), "Trust");
  const d = await startupCard(t, { prompt: "trust", cwd: "/x", home: false }); d.buttons[2].click(); assert.equal(d.calls.term, 1); assert.deepEqual(d.calls.trust, []);
});
test("once the answer is taken the card folds into one line: Folder trusted (with the folder), or Not trusted", async (t) => {
  const restore = mini.install(); t.after(restore);
  const form = await import(pathToFileURL(path.join(__dirname, "..", "web", "src", "ui", "termForm.js")).href);
  const y = form.trustDoneLine("yes", "/home/you/app"), n = form.trustDoneLine("no", "/home/you/app");
  assert.ok(gate.visibleText(y).startsWith("Folder trusted")); assert.ok(gate.visibleText(y).includes("/home/you/app")); assert.equal(y.querySelectorAll("button").length, 0, "no buttons left");
  assert.ok(gate.visibleText(n).startsWith("Not trusted")); assert.ok(!gate.visibleText(n).includes("Folder trusted"));
});
test("every other startup question (menu, setup, login, renderer, waiting, add-directory) shows only Open Terminal; so does a trust card with no answer handler", async (t) => {
  for (const prompt of ["menu", "setup", "login", "renderer", "waiting"]) {
    const c = await startupCard(t, { prompt, cwd: "/home/you", home: true });
    assert.deepEqual(c.buttons.map((b) => gate.visibleText(b)), ["Open Terminal"], prompt); assert.ok(!c.text.includes("home folder"), prompt);
  }
  const n = await startupCard(t, { prompt: "trust", cwd: "/x", home: false }, { noTrust: true }); assert.deepEqual(n.buttons.map((b) => gate.visibleText(b)), ["Open Terminal"]);
});

// The whole card for the folder-trust question (ui/termNeeds.js), with a fake chat view: the folder on the title line, the click shows at once, then the card folds into one line.
async function trustCard(t, { call, home = true } = {}) {
  const restore = mini.install(); t.after(restore);
  const realSet = globalThis.setTimeout; globalThis.setTimeout = () => 0; t.after(() => { globalThis.setTimeout = realSet; });      // the 20 s "no reaction" timer is not under test
  const mod = await import(pathToFileURL(path.join(__dirname, "..", "web", "src", "ui", "termNeeds.js")).href);
  const host = document.createElement("div"), sent = [];
  const s = { id: "t1", status: "needs_you", account: "work", needs: { at: 5, kind: "startup", prompt: "trust", question: "q", message: "Pick an answer below", screen: ["x"], options: [], cwd: "/home/you", home } };
  let needs; const v = { id: () => "t1", who: () => "Claude", summary: () => s, doc: () => ({ items: [] }), setTab() {}, flash() {}, lastErr: () => "no_prompt", queue: {}, drawQueue() {},
    call: async (m) => { sent.push(m); return call ? call() : { type: "v2_term_ack" }; }, redraw: () => needs.draw(s) };
  needs = mod.createTermNeeds(v, { needsHost: host }); needs.draw(s);
  return { host, needs, s, sent, buttons: () => host.querySelectorAll("button"), text: () => gate.visibleText(host) };
}
test("the trust card on the page: folder on the title line, one amber line, one button row; a click reads Trusting… at once and the card then folds into Folder trusted", async (t) => {
  let release; const wait = new Promise((r) => { release = r; });
  const c = await trustCard(t, { call: async () => { await wait; return { type: "v2_term_ack" }; } });
  assert.ok(gate.visibleText(c.host.querySelector(".tneeds-h")).includes("Trust this folder?")); assert.ok(gate.visibleText(c.host.querySelector(".tneeds-h")).includes("/home/you"), "the folder is on the title line");
  assert.ok(c.text().includes(HOME_WARNING)); assert.ok(!c.text().includes("Pick an answer below"), "no long message on this card"); assert.equal(c.needs.answered(c.s), false);
  assert.deepEqual(c.buttons().map((b) => gate.visibleText(b)), ["Trust", "No, exit", "Open Terminal"]);
  c.buttons()[0].click();
  assert.deepEqual(c.buttons().map((b) => gate.visibleText(b)).slice(0, 2), ["Trusting…", "No, exit"], "pressed at once, before the server answered"); assert.ok(c.buttons()[0].disabled && c.buttons()[1].disabled);
  assert.equal(c.needs.answered(c.s), true, "the chat shows the first message as sending…"); assert.deepEqual(c.sent, [{ type: "v2_term_answer", id: "t1", choice: "trust", answer: "yes" }]);
  assert.ok(!c.text().includes("Sent "), "no extra Sent line");
  release(); await new Promise((r) => setImmediate(r));
  assert.ok(c.text().startsWith("Folder trusted"), c.text()); assert.equal(c.buttons().length, 0, "one line, no buttons");
});
test("the trust card on the page: a refused answer shows the reason and the buttons are back to Open Terminal", async (t) => {
  const c = await trustCard(t, { call: async () => null });
  c.buttons()[0].click(); await new Promise((r) => setImmediate(r));
  assert.ok(c.text().includes("The answer did not go through: no_prompt"), c.text()); assert.ok(!c.text().includes("Folder trusted")); assert.equal(c.needs.answered(c.s), false);
});
