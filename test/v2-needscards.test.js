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

// ---- the plan behind a plan approval: a pending ExitPlanMode call, a literal in a running REPL call, or the plan file Claude wrote under <config>/plans
const os = require("os");
const { planIO, openingOfCode, openingOf, sameOpening } = require("../v2/screen-needs");
const tu = (name, input, status = "running") => ({ type: "tool_use", id: "k" + Math.random(), name, input, status });
const norm = (...blocks) => ({ items: () => [{ type: "message", role: "assistant", id: "a1", blocks }] });
function planNeeds(blocks, configDir, nowMs = 1000, screen = "plan-ready-to-code.txt") {
  const t = { id: "t1", p: { pid: 1 }, needsInput: { type: "permission_prompt", message: "m", at: 5 } };
  const terms = { screenLines: () => rows(screen), flagNeeds: () => false, clearNeeds: () => false, write: () => true };
  const sn = createScreenNeeds({ terms, now: () => nowMs, formHoldMs: 0, sleep: async () => {}, configDirOf: () => configDir });
  const w = { id: "t1", scr: sn.newState(), norm: norm(...blocks) };
  sn.scan(w, t); sn.scan(w, t);
  return sn.needsOf(w, t);
}
test("a plan approval takes its plan from the pending ExitPlanMode call, then from a literal in a running REPL call, with its first heading as planTitle", () => {
  const direct = planNeeds([tu("ExitPlanMode", { plan: "# Direct\nbody" })]);
  assert.equal(direct.kind, "plan"); assert.equal(direct.plan, "# Direct\nbody"); assert.equal(direct.planTitle, "Direct");
  const repl = planNeeds([tu("REPL", { code: "await tools.ExitPlanMode({plan: '# Title\\nbody'})" })]);
  assert.equal(repl.plan, "# Title\nbody"); assert.equal(repl.planTitle, "Title");
  assert.equal(planNeeds([tu("REPL", { code: 'ExitPlanMode({ "plan": "## It\\u0027s \\"x\\"\\nmore" })' })]).plan, '## It\'s "x"\nmore');
  assert.equal(planNeeds([tu("REPL", { code: "ExitPlanMode({plan: someVariable})" })]).plan, undefined, "only a literal string is taken");
  assert.equal(planNeeds([tu("REPL", { code: "ExitPlanMode({plan: '# Old'})" }, "done")]).plan, undefined, "a call that is over is not the pending one");
});
test("Code Mode: the plan is a variable in the REPL call (const plan = `...`; write(file, plan); ExitPlanMode({plan})), and its file is written by write() inside that call", () => {
  const BT = "`", code = ["const plan = " + BT + "# Plan: create hello.txt", "", "## Context", "Tiny \\" + BT + "hello.txt\\" + BT + " change.", BT + ";", "await write('/x/plans/p.md', plan);", "await tools.ExitPlanMode({plan})"].join("\n");
  const n = planNeeds([tu("REPL", { code })]);
  assert.equal(n.plan, "# Plan: create hello.txt\n\n## Context\nTiny `hello.txt` change.\n"); assert.equal(n.planTitle, "Plan: create hello.txt");
  assert.equal(planNeeds([tu("REPL", { code: "let body = 'a';\nconst p = '# B\\nx';\nExitPlanMode({plan: p})" })]).plan, "# B\nx", "plan: variable");
  assert.equal(planNeeds([tu("REPL", { code: "const plan = `# T ${x}`; ExitPlanMode({plan})" })]).plan, undefined, "a template with ${} is not a plain literal");
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), "byx-plan-"));
  fs.mkdirSync(path.join(cfg, "plans"));
  const file = path.join(cfg, "plans", "c.md"); fs.writeFileSync(file, "# From REPL write\nbody");
  try {
    const empty = "await write(" + JSON.stringify(file) + ", plan); await tools.ExitPlanMode({plan: build()})";
    assert.equal(planNeeds([tu("REPL", { code: empty })], cfg).plan, "# From REPL write\nbody", "the file a running REPL call writes with write()");
    const viaVar = "const f = '" + file.replace(/\\/g, "\\\\") + "'; await tools.Write({file_path: f, content: plan}); await tools.ExitPlanMode({plan: build()})";
    assert.equal(planNeeds([tu("REPL", { code: viaVar })], cfg).plan, "# From REPL write\nbody", "tools.Write with the path in a variable");
    fs.unlinkSync(file);      // the plans folder is empty again: the newest-file fallback finds nothing
    assert.equal(planNeeds([tu("REPL", { code: "await write('/etc/passwd.md', plan); await tools.ExitPlanMode({plan: build()})" })], cfg).plan, undefined, "a path outside the plans folder");
  } finally { fs.rmSync(cfg, { recursive: true, force: true }); }
});
test("with ExitPlanMode({}) the plan is the newest .md Write/Edit inside <config>/plans, read-only and capped; nothing outside that folder is ever read", () => {
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), "byx-plan-")), out = fs.mkdtempSync(path.join(os.tmpdir(), "byx-out-"));
  fs.mkdirSync(path.join(cfg, "plans"));
  const plan = path.join(cfg, "plans", "x.md"), elsewhere = path.join(out, "secret.md"), notMd = path.join(cfg, "plans", "x.json"), link = path.join(cfg, "plans", "link.md");
  fs.writeFileSync(plan, "# From file\n" + "z".repeat(30000)); fs.writeFileSync(elsewhere, "# Not a plan"); fs.writeFileSync(notMd, "{}");
  let linked = true; try { fs.symlinkSync(elsewhere, link); } catch { linked = false; }
  const read = planIO.read, reads = []; planIO.read = (p) => { reads.push(p); return read(p); };
  try {
    const repl = tu("REPL", { code: "await tools.ExitPlanMode({})" });
    const n = planNeeds([tu("Write", { file_path: plan }, "done"), repl], cfg);
    assert.equal(n.plan.length, 20000); assert.ok(n.plan.startsWith("# From file\n")); assert.equal(n.planTitle, "From file");
    fs.unlinkSync(plan);      // nothing readable is left in the plans folder, so the newest-file fallback finds nothing either
    reads.length = 0;
    assert.equal(planNeeds([tu("Write", { file_path: elsewhere }, "done"), repl], cfg).plan, undefined, "a path outside the plans folder");
    assert.equal(planNeeds([tu("Write", { file_path: notMd }, "done"), repl], cfg).plan, undefined, "not a .md file");
    assert.equal(planNeeds([tu("Write", { file_path: path.join(cfg, "plans", "..", "..", path.basename(out), "secret.md") }, "done"), repl], cfg).plan, undefined, "a path that climbs out");
    if (linked) assert.equal(planNeeds([tu("Write", { file_path: link }, "done"), repl], cfg).plan, undefined, "a symlink that leads outside the folder");
    assert.deepEqual(reads, [], "none of those paths was read");
    fs.writeFileSync(plan, "# Back\nagain");
    assert.equal(planNeeds([tu("Write", { file_path: plan }, "done"), repl], null).plan, undefined, "no config folder (Copilot, Codex): no plan file");
  } finally { planIO.read = read; fs.rmSync(cfg, { recursive: true, force: true }); fs.rmSync(out, { recursive: true, force: true }); }
});
// A long REPL call is cut in the transcript (write() and ExitPlanMode lost). The plans folder is shared by every chat of the account, so the newest fresh file is not proof it is this chat's:
// a file is the plan only when the dialog footer names it, or its opening matches the cut REPL call or the plan on screen.
function plansDir(files) {      // files: [name, text, secondsAgo]; returns { cfg, plans, done }
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), "byx-plan-")), plans = path.join(cfg, "plans"); fs.mkdirSync(plans);
  const t0 = Date.now() / 1000;
  for (const [name, text, ago] of files) { const p = path.join(plans, name); fs.writeFileSync(p, text); fs.utimesSync(p, t0 - ago, t0 - ago); }
  return { cfg, plans, done: () => fs.rmSync(cfg, { recursive: true, force: true }) };
}
const BT = "`";
const cutPlan = (head) => tu("REPL", { code: "const plan = " + BT + head + "\n" + "step\n".repeat(900) });      // cut off in the middle of the template: no write(), no ExitPlanMode
test("a long REPL call is cut in the transcript: the fresh .md whose opening matches the cut call is the plan, not the newest file (another chat's); stale files, links out and other files are not", () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "byx-out-"));
  const d = plansDir([["older.md", "# A very long plan\n" + "step\n".repeat(900), 100], ["newer.md", "# Other chat\n" + "z".repeat(30000), 50], ["zzz.txt", "no", 0]]);
  const { plans } = d, older = path.join(plans, "older.md"), secret = path.join(out, "secret.md"), link = path.join(plans, "zlink.md");
  fs.writeFileSync(secret, "# Secret");
  let linked = true; try { fs.symlinkSync(secret, link); const t0 = Date.now() / 1000; fs.lutimesSync && fs.lutimesSync(link, t0, t0); } catch { linked = false; }
  const read = planIO.read, reads = []; planIO.read = (p) => { reads.push(p); return read(p); };
  const cut = cutPlan("# A very long plan");
  try {
    const n = planNeeds([cut], d.cfg, Date.now());
    assert.equal(n.planTitle, "A very long plan", "the older file that matches, not the newest one"); assert.ok(n.plan.startsWith("# A very long plan\nstep")); assert.equal(n.kind, "plan");
    assert.ok(reads.every((p) => !p.includes("secret") && !p.endsWith(".txt")), "no link target and no other file was read: " + reads);
    assert.equal(planNeeds([cut], d.cfg, Date.now() + 7 * 3600 * 1000).plan, undefined, "files older than six hours are not taken for this plan");
    assert.equal(planNeeds([cut], null, Date.now()).plan, undefined, "no config folder: nothing to read");
    assert.equal(planNeeds([tu("Write", { file_path: path.join(plans, "newer.md") }, "done"), cut], d.cfg, Date.now()).planTitle, "Other chat", "a path the transcript did name still comes first");
    assert.equal(planNeeds([tu("ExitPlanMode", { plan: "# Direct" })], d.cfg, Date.now()).plan, "# Direct", "a direct call still comes first");
    assert.equal(planNeeds([cut], d.cfg, Date.now()).planTitle, "A very long plan"); assert.ok(older);
  } finally { planIO.read = read; d.done(); fs.rmSync(out, { recursive: true, force: true }); }
});
test("cut REPL call with no plan opening: the plan on screen (planHead) picks the older file that matches; the footer name alone picks its file", () => {
  const shown = "# Add a hello line to x.txt\n\n1. Open x.txt in the project folder\n2. Add the line \"hello\" at the end\n3. Save the file\n";
  const a = plansDir([["mine.md", shown, 100], ["other.md", "# Other chat\nsomething else\n", 50]]);
  try {
    const n = planNeeds([tu("REPL", { code: "await doSomething(" })], a.cfg, Date.now());      // the screen's plan has no '#'; the file does
    assert.equal(n.planTitle, "Add a hello line to x.txt", "screen text matches the older file"); assert.equal(n.options.length, 3);
  } finally { a.done(); }
  const b = plansDir([["add-a-hello-line.md", "# Something else entirely\nabout nothing on screen\n", 100], ["other.md", "# Other chat\nx\n", 50]]);
  try {
    assert.equal(planNeeds([tu("REPL", { code: "await doSomething(" })], b.cfg, Date.now()).planTitle, "Something else entirely", "the footer names the older file; neither code nor screen give an opening");
  } finally { b.done(); }
  const c = plansDir([["plan-a-12-step-refactor.md", "# The refactor\nstep one\n", 100], ["other.md", "# Other chat\nx\n", 50]]);
  try {
    assert.equal(planNeeds([tu("REPL", { code: "await doSomething(" })], c.cfg, Date.now(), "plan-ready-truncated.txt").planTitle, "The refactor", "a cut dialog: no planHead, the footer still names the file");
    assert.equal(planNeeds([tu("REPL", { code: "await doSomething(" })], c.cfg, Date.now() + 7 * 3600 * 1000, "plan-ready-truncated.txt").plan, undefined, "the named file must still be fresh");
  } finally { c.done(); }
});
test("nothing proves a file: the card has no plan text but keeps its question, the 3 options and the working choices", () => {
  const d = plansDir([["a.md", "# Other chat\nx\n", 100], ["b.md", "# Another one\ny\n", 50]]);
  try {
    const n = planNeeds([cutPlan("# Mine, cut")], d.cfg, Date.now());
    assert.equal(n.plan, undefined); assert.equal(n.planTitle, undefined);
    assert.equal(n.kind, "plan"); assert.equal(n.question, "Would you like to proceed?"); assert.equal(n.options.length, 3);
    assert.deepEqual(n.choices, planNeeds([tu("ExitPlanMode", { plan: "# Direct" })], null).choices, "the same choices as with a plan");
    const v = view(n); assert.equal(v.kind, "plan"); assert.equal(v.onScreen, true); assert.ok(v.buttons.length >= 2);
  } finally { d.done(); }
});
test("a file that starts '# Plan' is not another chat's plan just because the evidence starts '# Plan' too", () => {
  const body = "# Plan\nRename the settings module and update every import of it across the repository, then run the tests.\n";
  const d = plansDir([["p.md", body, 100]]);
  try {
    const same = planNeeds([tu("REPL", { code: "const plan = " + BT + "# Plan\nRename the settings module and update every import of it across the repository, then run the tests.\n" + "more\n".repeat(300) })], d.cfg, Date.now());
    assert.equal(same.planTitle, "Plan", "the same opening is the same plan");
    assert.equal(planNeeds([tu("REPL", { code: "const plan = " + BT + "# Plan\nAdd a CSV export to the reports page, with a download button and a test for the column order.\n" + "more\n".repeat(300) })], d.cfg, Date.now()).plan, undefined, "same heading, different text");
    assert.equal(planNeeds([tu("REPL", { code: "const plan = " + BT + "# Plan" })], d.cfg, Date.now()).plan, undefined, "a lone heading proves nothing");
  } finally { d.done(); }
});
test("openingOfCode: the text of a cut plain literal assigned to plan or given to write()/tools.Write; reading stops at ${", () => {
  assert.equal(openingOfCode("const plan = " + BT + "# T\\nstep…"), "# T\nstep…");
  assert.equal(openingOfCode("await write('x.md', " + BT + "# T…"), "# T…");
  assert.equal(openingOfCode("await write(file, 'abc"), "abc");
  assert.equal(openingOfCode("await tools.Write({file_path: '/x.md', content: \"# W…"), "# W…");
  assert.equal(openingOfCode("let plan = '# L\\nm"), "# L\nm");
  assert.equal(openingOfCode("var plan=" + BT + "a ${b} c"), "a ", "stops at the first ${");
  assert.equal(openingOfCode("const plan = " + BT + "# Done" + BT + ";\nawait write('x.md', " + BT + "# Second…"), "# Second…", "the newest one");
  assert.equal(openingOfCode("await doSomething(x, " + BT + "text"), null, "not a plan literal");
  assert.equal(openingOfCode("const other = " + BT + "text"), null); assert.equal(openingOfCode(""), null); assert.equal(openingOfCode(undefined), null);
  assert.equal(openingOfCode("const plan = build()"), null);
});
test("openingOf / sameOpening: heading without '#', list and box marks dropped, lower-cased; the shorter must be a prefix and at least 40 characters (or the same)", () => {
  assert.equal(openingOf("# Add A Hello\n\n1. Open **x.txt**\n- Save"), "add a hello open x.txt save");
  assert.equal(openingOf("   Add A Hello\n   │ 1. Open x.txt"), "add a hello open x.txt");
  assert.equal(openingOf("# T\nstep…"), "t step", "a cut mark at the end is not text");
  const capped = openingOf("# H\n" + "word ".repeat(100)).length; assert.ok(capped >= 195 && capped <= 205, "heading plus about 200 characters: " + capped);
  const long = openingOf("# Rename the settings module\nand update every import of it across the repository");
  assert.ok(sameOpening(long, long.slice(0, 45))); assert.ok(sameOpening(long.slice(0, 45), long));
  assert.ok(!sameOpening(long, long.slice(0, 20)), "too short to prove anything"); assert.ok(!sameOpening(long, "rename the settings modulX and update every import of it"));
  assert.ok(!sameOpening("", long)); assert.ok(!sameOpening("plan", "plan\nsomething"));
});

const PERMISSION = ["permission-bash-footer.txt", "permission-plan-write-wrapped.txt", "permission-read-accept-edits.txt", "permission-webfetch-nofooter.txt", "permission-write-new.txt"];

for (const f of PERMISSION) {
  test("permission prompt " + f + ": the card has buttons for the real options, never the 'could not be read' fallback", () => {
    const n = needsFor(rows(f), true), v = view(n);
    assert.ok(n, "the bridge reports a need"); assert.equal(v.kind, "permission"); assert.equal(v.onScreen, true, "options were read: " + JSON.stringify(n.options));
    assert.ok(v.buttons.length >= 2); assert.ok(v.buttons.some((b) => b.choice === "allow_once"), "a Yes button"); assert.ok(v.buttons.some((b) => b.choice === "deny"), "a No button");
    assert.ok(v.denyN, "Deny with a note is possible"); assert.ok(v.buttons.filter((b) => b.primary).length === 1, "one primary action");
  });
}

for (const [f, kind] of [["question-single-cursor2.txt", "question"], ["question-single-fullscreen.txt", "question"], ["plan-exit-dialog.txt", "plan"], ["plan-ready-to-code.txt", "plan"], ["review-answers.txt", "review"]]) {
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
  let needs; const v = { id: () => "t1", key: () => "t1", who: () => "Claude", summary: () => s, doc: () => ({ items: [] }), setTab() {}, flash() {}, lastErr: () => "no_prompt", queue: {}, drawQueue() {},
    call: async (m) => { sent.push(m); return call ? call() : { type: "v2_term_ack" }; }, redraw: () => needs.draw(s) };
  needs = mod.createTermNeeds(v, { needsHost: host, composer: { setReply() {} } }); needs.draw(s);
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
