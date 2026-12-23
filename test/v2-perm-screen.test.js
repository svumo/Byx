
// A permission prompt stays in the chat for as long as the terminal shows it, with the terminal's own answers. Screens captured from Claude Code 2.1.356, paths invented.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const DIALOG = require("../v2/dialog"), { aboutRequest } = require("../v2/about-request");
const { createScreenNeeds } = require("../v2/screen-needs");
const PERM = require("../server/terminal-perm");

const screen = (name) => fs.readFileSync(path.join(__dirname, "fixtures", "v2-term", "screens", name + ".txt"), "utf8").split(/\r?\n/);
const FOUR = screen("permission-bash-four"), NARROW = screen("permission-bash-four-narrow"), RUNNING = screen("running-after-answer"), IDLE = screen("idle-after-esc");
const BLANK = [""], HALF = FOUR.slice(0, FOUR.findIndex((l) => /2\. Yes/.test(l)));      // mid-redraw after a resize
const FIVE = ["─".repeat(60), " Bash command", "   make deploy", "", " Do you want to proceed?", " ❯ 1. Yes", "   2. Yes, for the next hour", "   3. Yes, and remember in this folder", "   4. Show me a dry run first", "   5. No", "", " Esc to cancel"];
const LABELS = ["Yes", "Yes, and always allow access to /home/you/app from this project", "Yes, and switch to auto mode · auto mode handles these prompts for you", "No"];

async function statusOn(t) {
  const { createStatus } = await import("../src/terminals/status.ts");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "perm-screen-"));      // left in the temp folder: removing a folder the OS still watches keeps the process alive on Windows
  const perm = PERM.createPermBroker({ dir, alive: () => true }); perm.prepare();
  let rows = BLANK, clock = Date.now(); const real = Date.now; Date.now = () => clock; t.after(() => { Date.now = real; });
  const term = { id: "t1", perm, needsInput: null, permReq: null, screen: { lines: () => rows } };
  const st = createStatus({ get: () => term, notify() {}, info: () => ({}), persist() {}, log() {}, agentOf: () => ({}) });
  const ask = (rid, command, more = {}) => fs.writeFileSync(path.join(dir, rid + ".req.json"), JSON.stringify({ rid, pid: 1, at: Date.now(), tool: "Bash", label: command, input: { command }, preview: "", ...more }));
  const show = (next, polls = 10) => { rows = next; for (let i = 0; i < polls; i++) { clock += 400; st.permPoll(term); } };
  return { term, ask, show, deferred: (rid) => fs.existsSync(path.join(dir, rid + ".res.json")) };
}

test("a missed read is not an answer: tab switches, resizes and half-drawn screens keep the card", async (t) => {
  const s = await statusOn(t); s.ask("aaaaaa", "touch probe-file.txt"); s.show(FOUR);
  for (let i = 0; i < 3; i++) for (const rows of [BLANK, HALF, NARROW, BLANK, FOUR]) { s.show(rows); assert.ok(s.term.permReq && s.term.needsInput); }
  assert.equal(s.deferred("aaaaaa"), false);
});
test("answered in the terminal: the running or idle screen ends the card", async (t) => {
  for (const after of [RUNNING, IDLE]) {
    const s = await statusOn(t); s.ask("aaaaaa", "touch probe-file.txt"); s.show(FOUR); s.show(after);
    assert.equal(s.term.permReq, null); assert.equal(s.term.needsInput, null); assert.equal(s.deferred("aaaaaa"), true);
  }
});
test("only the dialog says whose it is: the same words in the chat above it do not count", async (t) => {
  const next = ["❯ 1) touch probe-file.txt 2) make deploy", "", ...FIVE];
  assert.equal(aboutRequest(REQ, next), false);
  assert.equal(aboutRequest({ tool: "Edit", input: { file_path: "/home/you/app/a.js", new_string: "const two = 2;" } }, ["─".repeat(30), " Edit file a.js", " 1 + const one = 1;", " Do you want to make this edit to a.js?", " ❯ 1. Yes", "   2. No"]), false);
  const s = await statusOn(t); s.ask("aaaaaa", "touch probe-file.txt"); s.show(FOUR); s.show(next);
  assert.equal(s.term.permReq, null, "another prompt's dialog ends the first one's hold");
});
test("an edit answered in the terminal hands its hook back, also when only the file could be recognised", async (t) => {
  const far = screen("permission-edit-far-120"), cut = far.filter((l) => !/^\s+9 [+-]/.test(l)), nine = ["fjord market", "garnet bicycle", "hazel compass"];
  for (const rows of [far, cut]) {
    const s = await statusOn(t); s.ask("aaaaaa", "", { tool: "Edit", input: { file_path: "/home/you/app/far.txt", old_string: [...nine, "indigo teapot"].join("\n"), new_string: [...nine, "indigo kettle"].join("\n") } });
    s.show(rows); assert.ok(s.term.permReq); assert.equal(s.deferred("aaaaaa"), false); s.show(RUNNING); assert.equal(s.term.permReq, null); assert.equal(s.deferred("aaaaaa"), true);
  }
});
test("two prompts in a row: the second is a new prompt with its own time", async (t) => {
  const s = await statusOn(t); s.ask("aaaaaa", "touch probe-file.txt"); s.show(FOUR); const first = s.term.needsInput.at;
  s.ask("bbbbbb", "make deploy"); s.show(FIVE);
  assert.equal(s.term.permReq.rid, "bbbbbb"); assert.notEqual(s.term.needsInput.at, first);
});

function bridge({ rows, held = null, type = "permission_prompt", cli }) {
  const state = { rows, held, keys: [] };
  const term = { id: "t1", p: { pid: 1 }, needsInput: type ? { type, message: "Claude needs your permission", at: 5 } : null };
  const terms = { screenLines: () => state.rows, permRequest: () => state.held, flagNeeds: (id, f) => { if (term.needsInput) return false; term.needsInput = f; return true; }, clearNeeds: (id, o) => { if (!term.needsInput || (o && o.screenOnly && !/^screen_/.test(term.needsInput.type))) return false; term.needsInput = null; return true; }, write: (id, k) => { state.keys.push(k); if (k === "\r") state.rows = RUNNING; return true; } };
  let clock = 1000; const sn = createScreenNeeds({ terms, now: () => (clock += 10), formHoldMs: 0, sleep: async () => {} });
  const w = { id: "t1", cli, scr: sn.newState(), norm: null };
  const read = (next) => { if (next) state.rows = next; sn.scan(w, term); sn.scan(w, term); return sn.needsOf(w, term); };
  return { term, sn, w, state, read };
}
const REQ = { rid: "aaaaaa", at: 5, tool: "Bash", input: { command: "touch probe-file.txt" }, label: "touch probe-file.txt", preview: "", canAlways: true };

test("rows that change above a prompt with no rule over it are not part of the prompt", () => {
  const codex = fs.readFileSync(path.join(__dirname, "fixtures", "codex-term", "approval-exec.txt"), "utf8").split(/\r?\n/), tick = (n) => ["• Working (" + n + "s • esc to interrupt)", "", ...codex];
  const sig = (rows, cli) => bridge({ rows, cli, type: null }).read().sig;
  assert.ok(sig(tick(2), "codex")); assert.equal(sig(tick(2), "codex"), sig(tick(3), "codex"));
  assert.notEqual(sig(tick(2), "codex"), sig(tick(2).map((l) => l.replace("left-pad", "right-pad")), "codex"), "the command is part of it");
  const boxed = (n, cmd) => ["Thinking " + n + "s", "╭" + "─".repeat(40) + "╮", "│ " + cmd, "│ Do you want to run this command?", "│ ❯ 1. Yes", "│   2. No", "│ Esc to cancel", "╰" + "─".repeat(40) + "╯"];
  assert.equal(DIALOG.promptText(boxed(2, "ls")), DIALOG.promptText(boxed(3, "ls"))); assert.notEqual(DIALOG.promptText(boxed(2, "ls")), DIALOG.promptText(boxed(2, "rm x")));
  const cut = ["  make deploy", " Do you want to proceed?", " ❯ 1. Yes", "   2. No", " Esc to cancel"]; assert.match(DIALOG.promptText(cut), /makedeploy/, "Claude Code's question comes under the command: what is above it stays");
});
test("a menu that is not a permission raises no card; the prompts that are one still do", () => {
  const menu = (title, q, yes = "Yes", no = "No") => ["─".repeat(60), " " + title, "", " " + q, " ❯ 1. " + yes, "   2. " + no, "", " Enter to confirm · Esc to cancel"];
  const none = [menu("Switch model?", "This conversation is cached for the current model.", "Yes, switch to Sonnet 5.5", "No, go back"), menu("Switch model?", "The full history gets re-read. Continue?"), menu("Clear history", "Are you sure?"), menu("Settings", "Turn on notifications?")];
  for (const rows of none) { const b = bridge({ rows, type: null }); assert.equal(b.read(), null, rows[1] + rows[3]); assert.equal(b.term.needsInput, null); }
  for (const rows of [FOUR, NARROW, FIVE, screen("permission-webfetch-nofooter"), screen("permission-skill-120"), screen("permission-edit-far-45")]) assert.equal(bridge({ rows, type: null }).read().kind, "permission");
  const wrapped = screen("permission-edit-far-45").flatMap((l) => (/^ Do you want/.test(l) ? [" Do you want to make this edit to", " a-much-longer-name-than-that.txt?"] : [l])); assert.equal(bridge({ rows: wrapped, type: null }).read().kind, "permission", "a wrapped question");
  const b = bridge({ rows: FOUR, type: null }); assert.equal(b.read().kind, "permission"); b.read(none[0]); assert.equal(b.read(none[0]), null, "nor does it take over a card the screen raised");
});
test("answers mixed with other screen text are not offered: a held request keeps the hook's own, and the next clean read brings the terminal's", () => {
  const swap = (re, f) => FOUR.flatMap((l) => (re.test(l) ? f(l) : [l])), dots = "╌".repeat(80);
  const bad = { rule: swap(/2\. Yes/, (l) => [l + "   " + dots]), between: swap(/3\. Yes/, (l) => [dots, l]), twoOnARow: swap(/2\. Yes/, (l) => [l + "   3. Yes, and more"]), again: swap(/3\. Yes/, (l) => ["   2. Yes, and older text", l]) };
  for (const [name, rows] of Object.entries(bad)) {
    const b = bridge({ rows, held: REQ }), n = b.read();
    assert.deepEqual(n.options.map((o) => o.label), ["Yes", "No", "Answer in the terminal instead"], name); assert.equal(n.screen, undefined, name);
    assert.equal(b.read(FOUR).options.length, 4, name + ": read again");
    const open = bridge({ rows }).read(); assert.deepEqual([open.options, open.terminalOnly], [[], true], name + ": with nothing held there is only the terminal");
  }
});
test("a held request carries the dialog's own answers, at any width, and keeps the tool's input", () => {
  for (const rows of [FOUR, NARROW]) {
    const n = bridge({ rows, held: REQ }).read();
    assert.deepEqual(n.options.map((o) => [o.n, o.label.replace(/\s/g, "")]), LABELS.map((l, i) => [i + 1, l.replace(/\s/g, "")]));
    assert.equal(n.screen, true); assert.ok(n.sig); assert.deepEqual(n.input, REQ.input);
  }
});
// At 46 columns, with the wraps of a real prompt: Claude Code fills a row to one column short of the edge and cuts a word that is longer than a row; other words move down whole.
const CUT = ["─".repeat(46), " Bash command", "   node -e", "", " Do you want to proceed?", " ❯ 1. Yes",
  "   2. Yes, and don't ask again for \"node -e", "      \\\"require('fs').writeFileSync('L1.txt',", "      'x')\\\"\" and \"node -e \\\"require('fs').wr", "      iteFileSync('L2.txt','x')\\\"\" commands",
  "      in /tmp/work-1000/s/046683119074/scra", "      tchpad/permreal/home", "   3. No", "", " Esc to cancel"];
test("a word the terminal cut at its edge comes back whole; rows that broke between words keep their space", async () => {
  assert.equal(CUT[8].length, 45); CUT[10] = CUT[10].replace("work-1000", "claude-1000".padEnd(9 + 45 - CUT[10].length, "0")); assert.equal(CUT[10].length, 45);
  const label = DIALOG.parseScreen(CUT).options[1].label;
  assert.match(label, /require\('fs'\)\.writeFileSync\('L2\.txt'/); assert.match(label, /scratchpad\/permreal\/home$/); assert.match(label, /'L1\.txt','x'\)/); assert.match(label, /commands in \/tmp/);
  const two = (a, b) => DIALOG.parseScreen([...CUT.slice(0, 6), "   2. " + a, "      " + b, "   3. No", "", " Esc to cancel"]).options[1].label;
  assert.equal(two("x".repeat(20) + " and " + "y".repeat(14), "short words"), "x".repeat(20) + " and " + "y".repeat(14) + " short words", "a full row that ends with a whole word");
  assert.equal(two("/a/long/path/" + "y".repeat(20), "z".repeat(30)), "/a/long/path/" + "y".repeat(20) + " " + "z".repeat(30), "not a full row");
  const noRule = DIALOG.parseScreen(CUT.slice(1)).options[1].label; assert.match(noRule, /wr iteFileSync/, "the width is not known: left as it is");
  for (const f of ["permission-bash-four-narrow", "permission-edit-far-45", "claude-websearch-46", "permission-plan-write-wrapped"]) for (const o of DIALOG.parseScreen(screen(f)).options) assert.doesNotMatch(o.label, /tohome|modehandles|editsand|toolin|editscommon/, f);
});
test("an answer whose label was joined is accepted, also from a page that still shows it with the space", async () => {
  const { createOps } = await import("../src/terminals/bridge/ops.ts");
  for (const spaced of [false, true]) {
    const b = bridge({ rows: CUT }), n = b.read(), o = n.options[2], long = n.options[1]; assert.match(long.label, /writeFileSync\('L2/);
    const ops = createOps({ terms: { permRequest: () => null, screenLines: () => b.state.rows, clearNeeds() {} }, sn: b.sn, restarts: { busy: () => false }, need: () => ({ t: b.term, w: b.w }), update() {}, bad: (m, code) => Object.assign(new Error(m), { code }), now: Date.now, sleep: async () => {} });
    let at = 1; const cur = () => CUT.map((l) => l.replace("❯", " ")).map((l) => (l.startsWith("   " + at + ". ") ? " ❯ " + l.slice(3) : l));
    b.state.rows = cur(); const push = b.state.keys.push.bind(b.state.keys); b.state.keys.push = (k) => { if (k === "\x1b[B") { at++; b.state.rows = cur(); } return push(k); };
    const r = await ops.opAnswer({ id: "t1", choice: "option", n: 2, label: spaced ? long.label.replace("writeFileSync('L2", "wr iteFileSync('L2") : long.label, sig: n.sig }); assert.equal(r.n, 2); assert.equal(at, 2); assert.ok(o);
  }
});
test("until the dialog is read, or when it is another request's, the safe answers show", () => {
  for (const [rows, held] of [[BLANK, REQ], [FIVE, REQ]]) {
    const n = bridge({ rows, held }).read();
    assert.equal(n.screen, undefined); assert.deepEqual(n.options.map((o) => o.choice), ["allow_once", "deny", null]);
  }
});
test("no hook and no flag (handed back, restart): the card comes back from the screen", () => {
  const b = bridge({ rows: FOUR, type: null }); const n = b.read();
  assert.equal(b.term.needsInput.type, "screen_permission"); assert.equal(n.kind, "permission"); assert.equal(n.options.length, 4); assert.ok(n.sig);
  const five = b.read(FIVE); assert.equal(five.options.length, 5); assert.notEqual(five.sig, n.sig); assert.notEqual(five.at, n.at, "a new prompt");
});
test("a numbered list in Claude's own text never becomes a permission card", () => {
  const input = ["─".repeat(40), "❯ ", "─".repeat(40), "  ? for shortcuts"];
  for (const text of [FIVE, ["Shall I go on?", "❯ 1. Yes", "  2. No"], ["Do you want to proceed?", "  1. Yes", "  2. No", "Esc to cancel"]]) {
    const b = bridge({ rows: [...text, "", ...input], type: null }); b.read(); assert.equal(b.term.needsInput, null, text.join(" / "));
  }
});
test("menus that cannot be drawn safely offer no buttons", () => {
  const many = ["─".repeat(40), " Do you want to proceed?", " ❯ 1. Yes", ...Array.from({ length: 9 }, (_, i) => "   " + (i + 2) + ". No, option " + i).slice(0, 8), "   10. No", " Esc to cancel"];
  const boxes = ["─".repeat(40), " Do you want to allow these?", " ❯ 1. [ ] Yes", "   2. [x] No", " Esc to cancel"];
  for (const rows of [many, boxes]) {
    assert.equal(DIALOG.parseScreen(rows).unsafe, true);
    const n = bridge({ rows }).read(); assert.deepEqual(n.options, []); assert.equal(n.terminalOnly, true);
  }
});

async function ops(b) {
  const { createOps } = await import("../src/terminals/bridge/ops.ts");
  const keys = b.state.keys, answered = [];
  const terms = { clearNeeds() {}, write: (id, k) => keys.push(k), permRequest: () => b.state.held, answerPermission: (id, a) => { answered.push(a); b.state.held = null; return true; } };
  const o = createOps({ terms, sn: b.sn, restarts: { busy: () => false }, bad: (m, code) => Object.assign(new Error(m), { code }), need: () => ({ t: b.term, w: b.w }), update() {}, images: {}, files: {} });
  return { keys, answered, press: (m) => o.opAnswer({ id: "t1", choice: "option", ...m }) };
}
test("a press is checked against the screen first: same prompt and same words, or nothing is sent", async () => {
  const b = bridge({ rows: FOUR, held: REQ }), n = b.read(), o = await ops(b);
  await assert.rejects(o.press({ n: 2, label: "Yes, something else", sig: n.sig }), /changed/);
  await assert.rejects(o.press({ n: 2, label: n.options[1].label, sig: "old" }), /changed/);
  b.state.rows = FIVE; await assert.rejects(o.press({ n: 1, label: "Yes", sig: n.sig }), /changed/);
  await assert.rejects(o.press({ n: 3 }), /changed/, "an older page, without the words: refused, the screen has another list than the one it shows (what it may press: v2-perm-press.test.js)");
  assert.deepEqual(o.keys, []); assert.deepEqual(o.answered, []);
  b.state.rows = NARROW; await o.press({ n: 1, label: "Yes", sig: n.sig });
  assert.deepEqual(o.keys, ["\r"], "the highlight is on it already: Enter, never a digit"); assert.deepEqual(o.answered, [{ via: "defer" }], "the hook is released");
});
test("the safe answers still go through the hook before the dialog is read", async () => {
  const s = bridge({ rows: BLANK, held: REQ }); const { sig } = s.read(), p = await ops(s);
  await p.press({ n: 1, label: "Yes", sig }); assert.deepEqual(p.answered, [{ via: "allow" }]); assert.deepEqual(p.keys, []);
});
