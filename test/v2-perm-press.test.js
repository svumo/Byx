// A press in the chat must answer wherever the terminal's highlight is, and never type into a text field. Screens captured from Claude Code 2.1.356 with the
// highlight on each of the four answers (answer 2 is a field the person can edit while it is highlighted: a digit sent then is typed into the rule).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const DIALOG = require("../v2/dialog");
const { createScreenNeeds } = require("../v2/screen-needs");

const screen = (name) => fs.readFileSync(path.join(__dirname, "fixtures", "v2-term", "screens", name + ".txt"), "utf8").split(/\r?\n/);
const HL = [1, 2, 3, 4].map((n) => screen("permission-bash-highlight-" + n));
const IDLE = screen("idle-after-esc"), RUNNING = screen("running-after-answer");
const COMMAND = 'node -e "console.log(50+1)"';
const REQ = { rid: "aaaaaa", at: 5, tool: "Bash", input: { command: COMMAND }, label: COMMAND, preview: "", canAlways: true };
const UP = "\x1b[A", DOWN = "\x1b[B";

/** A terminal that draws the captured screens: arrows move the highlight (it stops at the ends), a digit on the field types into it, Enter answers. */
function fakeClaude({ at = 1, held = null, stuck = false, deaf = false, type = "permission_prompt" } = {}) {
  const s = { hl: at, typed: "", answered: 0, keys: [], submitted: [], hook: [], held, rule: "node *", after: null };
  const rows = () => (s.after ? s.after : HL[s.hl - 1].map((l) => l.replace("node *", s.rule + s.typed)));
  const term = { id: "t1", p: { pid: 1 }, status: "busy", needsInput: { type, message: "Claude needs your permission", at: 5 } };
  const terms = {
    screenLines: rows, permRequest: () => s.held,
    flagNeeds: (id, f) => { if (term.needsInput) return false; term.needsInput = f; return true; },
    clearNeeds: (id, o) => { if (!term.needsInput || (o && o.screenOnly && !/^screen_/.test(term.needsInput.type))) return false; term.needsInput = null; return true; },
    write: (id, k) => {
      s.keys.push(k);
      if (s.after || stuck) return true;
      if (k === DOWN) s.hl = Math.min(4, s.hl + 1); else if (k === UP) s.hl = Math.max(1, s.hl - 1);
      else if (k === "\r") { if (!deaf) { s.answered = s.hl; s.after = s.hl === 4 ? IDLE : RUNNING; } }
      else if (k === "\x1b") { s.answered = -1; s.after = IDLE; }
      else if (s.hl === 2) s.typed += k;
      else { s.answered = Number(k); s.after = RUNNING; }
      return true;
    },
    answerPermission: (id, a) => { s.hook.push(a); s.held = null; if (a.via === "deny") s.after = IDLE; return true; },
    submit: async (id, text) => { s.submitted.push(text); }, takeInterrupted: () => false,
  };
  let clock = 1000;
  const sn = createScreenNeeds({ terms, now: () => (clock += 10), formHoldMs: 0, sleep: async () => {} });
  const w = { id: "t1", scr: sn.newState(), norm: null }, wait = (ms) => { clock += ms; };
  const needs = () => { sn.scan(w, term); sn.scan(w, term); return sn.needsOf(w, term); };
  return { s, term, terms, sn, w, needs, wait };
}
async function ops(b) {
  const { createOps } = await import("../src/terminals/bridge/ops.ts");
  const o = createOps({ terms: b.terms, sn: b.sn, restarts: { busy: () => false }, serial: (id, fn) => fn(), sleep: async () => {}, now: (() => { let c = 0; return () => (c += 10); })(),
    bad: (m, code) => Object.assign(new Error(m), { code }), need: () => ({ t: b.term, w: b.w }), update() {},
    notes: { forSend: (t, text, body) => ({ full: body, sent() {}, failed() {} }) }, images: { saveImages: () => [], withImages: (f, body) => body }, files: { resolve: () => [], withFiles: (f, body) => body } });
  return (m) => o.opAnswer({ id: "t1", choice: "option", ...m });
}
const press = (n, needs, extra) => ({ n, label: needs.options[n - 1].label, sig: needs.sig, ...extra });

for (const from of [1, 2, 3, 4]) for (const n of [1, 2, 3, 4]) for (const held of [REQ, null]) {
  test("highlight on " + from + ", press " + n + (held ? " (held request)" : " (screen only)") + ": that answer, nothing typed", async () => {
    const b = fakeClaude({ at: from, held }), needs = b.needs();
    assert.equal(needs.options.length, 4);
    await (await ops(b))(press(n, needs));
    assert.equal(b.s.answered, n);
    assert.equal(b.s.typed, "");
    assert.ok(b.s.keys.every((k) => k === UP || k === DOWN || k === "\r"), JSON.stringify(b.s.keys));
    assert.deepEqual(b.s.hook, held ? [{ via: "defer" }] : []);
  });
}

// A page from before protocol level 12 sends the number alone. It means the list that page was last sent, and only once that list has been up for a while.
const SETTLED = 3000;
for (const n of [1, 2, 3, 4]) for (const held of [REQ, null]) {
  test("an older page's bare number " + n + (held ? " (held request)" : " (screen only)") + ": that answer of the dialog it shows", async () => {
    const b = fakeClaude({ at: 2, held }), send = await ops(b);
    b.needs(); b.wait(SETTLED); b.needs();
    await send({ n });
    assert.equal(b.s.answered, n); assert.equal(b.s.typed, "");
    assert.deepEqual(b.s.hook, held ? [{ via: "defer" }] : []);
  });
}
test("an older page's bare number is refused while the list has only just changed, and when the screen has another list than the page", async () => {
  const b = fakeClaude({ held: REQ }), send = await ops(b), dialog = b.s.after;
  b.s.after = [""]; assert.equal(b.needs().options[1].label, "No"); b.wait(SETTLED);      // the hook's own list: 2 is No
  b.s.after = dialog;                                                                        // the dialog is up, the page has not been told
  for (const n of [1, 2, 3, 4]) await assert.rejects(send({ n }), /changed/);
  b.needs();                                                                                 // told just now: the press may still be for the old list
  for (const n of [1, 2, 3, 4]) await assert.rejects(send({ n }), /changed/);
  assert.deepEqual(b.s.keys, []); assert.deepEqual(b.s.hook, []);
  b.wait(SETTLED); await send({ n: 4 }); assert.equal(b.s.answered, 4);
});
test("an older page's bare number is refused when another request took the place of the one it shows", async () => {
  const b = fakeClaude({ held: REQ }), send = await ops(b);
  b.needs(); b.wait(SETTLED); b.s.held = { ...REQ, rid: "bbbbbb" };
  await assert.rejects(send({ n: 1 }), /changed/);
  b.needs(); await assert.rejects(send({ n: 1 }), /changed/);
  assert.deepEqual(b.s.keys, []); assert.deepEqual(b.s.hook, []);
});
test("an older page's bare number for the hook's own list goes through the hook", async () => {
  const b = fakeClaude({ held: REQ }), send = await ops(b);
  b.s.after = [""]; b.needs(); b.wait(SETTLED); await send({ n: 2 });
  assert.deepEqual(b.s.hook, [{ via: "deny" }]); assert.deepEqual(b.s.keys, []);
});
test("an older page's bare number for the first list of a prompt needs no wait: there was no other list it could mean", async () => {
  const b = fakeClaude({ held: REQ }), send = await ops(b);
  b.needs(); await send({ n: 4 }); assert.equal(b.s.answered, 4);
});
test("an older page's number that is not in its list is refused", async () => {
  const b = fakeClaude({ held: REQ }), send = await ops(b);
  b.needs(); b.wait(SETTLED); await assert.rejects(send({ n: 9 }), /not offered/); assert.deepEqual(b.s.keys, []);
});
// The hook's own list has an identity too: request A on the page, B held by the time the press arrives.
const pick = (needs, label, extra) => { const o = needs.options.find((x) => x.label === label); return { n: o.n, label: o.label, sig: needs.sig, ...extra }; };
for (const [name, screenOf] of [["its dialog not read yet", () => [""]], ["a dialog that is only maybe its own", () => HL[0].map((l) => l.replace("console.log(50+1)", "console.log(50+1)' && ls"))], ["no emulator", () => null]]) {
  test("the simple answers with " + name + ": an answer to A is refused once B is held, and goes through for the request it was for", async () => {
    const start = async () => { const b = fakeClaude({ held: REQ }); b.terms.screenLines = screenOf; return { b, needs: b.needs(), send: await ops(b) }; };
    const { needs } = await start(), labels = needs.options.map((o) => o.label); assert.ok(needs.sig); assert.equal(needs.screen, undefined);
    assert.equal(labels.some((l) => /this session/.test(l)), name === "no emulator", "for the whole session only where no dialog can be read at all");
    for (const next of [{ ...REQ, rid: "bbbbbb" }, { ...REQ, rid: "bbbbbb", canAlways: false }]) for (const label of labels) for (const extra of [{}, { note: "use pnpm" }]) {
      const { b, needs: a, send } = await start(); b.s.held = next;
      await assert.rejects(send(pick(a, label, extra)), /changed/, label); b.needs(); await assert.rejects(send(pick(a, label, extra)), /changed/, label);
      assert.deepEqual([b.s.hook, b.s.keys, b.s.submitted], [[], [], []]);
    }
    for (const label of labels) { const { b, needs: a, send } = await start(); await send(pick(a, label)); assert.deepEqual(b.s.hook, [{ via: label === "Yes" ? "allow" : label === "No" ? "deny" : /this session/.test(label) ? "always" : "defer" }]); }
  });
}
test("an answer with words but no signature, or with other words than the answer it names, is refused; so is a choice with an old signature", async () => {
  for (const dialog of [true, false]) {
    const b = fakeClaude({ held: REQ }), send = await ops(b); if (!dialog) b.s.after = [""]; const needs = b.needs(), sig = needs.sig;
    for (const m of [{ n: 1, label: "Yes" }, { n: 1, label: "No", sig }, { n: 1, sig }, { n: 2, label: "Yes", sig }, { choice: "allow_once", sig: "0123456789abcdef" }]) await assert.rejects(send(m), /changed/, JSON.stringify(m));
    assert.deepEqual([b.s.hook, b.s.keys], [[], []]);
  }
});
test("the simple answers still on the page when the dialog is read: the same request, so they still count", async () => {
  const b = fakeClaude({ held: REQ }), send = await ops(b), dialog = b.s.after; b.s.after = [""]; const needs = b.needs();
  b.s.after = dialog; await send(pick(needs, "No")); assert.deepEqual(b.s.hook, [{ via: "deny" }]); assert.deepEqual(b.s.keys, []);
});
test("Deny with a note and no emulator: the note goes with the hook's denial, as there is no screen to say when it can be typed", async () => {
  const b = fakeClaude({ held: REQ }); b.terms.screenLines = () => null; const needs = b.needs();
  const r = await (await ops(b))(pick(needs, "No", { note: " use pnpm " })); assert.deepEqual(b.s.hook, [{ via: "deny", message: "use pnpm" }]); assert.equal(r.undelivered, undefined); assert.deepEqual(b.s.submitted, []);
});
test("while one answer is being pressed, another is refused, also one that would go through the hook", async () => {
  const b = fakeClaude({ held: REQ }), needs = b.needs(), send = await ops(b); let second;
  const write = b.terms.write; b.terms.write = (id, k) => { if (!second) { second = send({ choice: "allow_once" }).then(() => "sent", (e) => e.code); } return write(id, k); };
  await send(press(3, needs)); assert.equal(await second, "busy"); assert.equal(b.s.answered, 3); assert.deepEqual(b.s.hook, [{ via: "defer" }]);
});
test("two requests in a row: answering the first releases neither the second's hook nor its flag", async () => {
  const b = fakeClaude({ held: REQ }), needs = b.needs(), send = await ops(b), write = b.terms.write, next = { ...REQ, rid: "bbbbbb", at: 9 };
  b.terms.write = (id, k) => { const r = write(id, k); if (k === "\r") { b.s.held = next; b.term.needsInput = { type: "permission_hook", hook: true, message: "Allow Bash?", at: 9 }; } return r; };
  await send(press(1, needs));
  assert.equal(b.s.answered, 1); assert.deepEqual(b.s.hook, [], "the second request is still held");
  assert.equal(b.s.held, next); assert.equal(b.term.needsInput && b.term.needsInput.at, 9, "and still asks");
});

test("a highlight that does not move: nothing more is sent, the card says so and stays unanswered", async () => {
  const b = fakeClaude({ at: 2, held: REQ, stuck: true }), needs = b.needs(), send = await ops(b);
  await assert.rejects(send(press(4, needs)), /terminal/i);
  assert.deepEqual(b.s.keys, [DOWN]);
  assert.deepEqual(b.s.hook, []);
  assert.match(b.sn.needsOf(b.w, b.term).stalled, /terminal/i);
});
test("Enter that does not end the prompt is reported, not shown as answered", async () => {
  const b = fakeClaude({ held: REQ, deaf: true }), needs = b.needs(), send = await ops(b);
  await assert.rejects(send(press(1, needs)), /did not go through/);
  assert.deepEqual(b.s.hook, []);
  assert.ok(b.term.needsInput);
});
for (const held of [REQ, null]) test("an answer that did not go through is said on its own prompt, not on the one that takes its place" + (held ? " (held request)" : ""), async () => {
  const b = fakeClaude({ at: 2, held, stuck: true }), needs = b.needs(), send = await ops(b);
  await assert.rejects(send(press(4, needs)), /terminal/i);
  assert.match(b.needs().stalled, /terminal/i, "said while its prompt is up");
  b.s.after = ["─".repeat(60), " Bash command", "   make deploy", "", " Do you want to proceed?", " ❯ 1. Yes", "   2. No", "", " Esc to cancel"];      // B replaces A with no gap
  if (held) b.s.held = { ...REQ, rid: "bbbbbb", input: { command: "make deploy" } };
  b.sn.scan(b.w, b.term); assert.equal(b.sn.needsOf(b.w, b.term).stalled, undefined, "also on the first read");
  const n = b.needs(); assert.equal(n.kind, "permission"); assert.equal(n.stalled, undefined); assert.doesNotMatch(n.message, /highlight/);
  b.s.after = null; if (held) b.s.held = REQ; assert.equal(b.needs().stalled, undefined, "and it does not come back");
});
test("text the person typed into the rule in the terminal is what the button says, and an old press is refused", async () => {
  const b = fakeClaude({ at: 2, held: REQ }), old = b.needs(), send = await ops(b);
  b.s.rule = "node -e *";
  await assert.rejects(send(press(2, old)), /changed/);
  assert.deepEqual(b.s.keys, []);
  const now = b.needs();
  assert.match(now.options[1].label, /node -e \*$/);
  await send(press(2, now));
  assert.equal(b.s.answered, 2);
});
test("a released request still on the screen keeps describing its command", () => {
  const b = fakeClaude({ at: 2, held: REQ });
  assert.deepEqual(b.needs().input, REQ.input);
  b.s.held = null;
  const n = b.needs();
  assert.deepEqual(n.input, REQ.input);
  assert.equal(n.tool, "Bash");
  assert.ok(n.dialog.includes(COMMAND));
});
test("after a restart (nothing held before) the card carries the dialog's own words", () => {
  const n = fakeClaude().needs();
  assert.ok(n.dialog.includes(COMMAND));
  assert.equal(n.input, undefined);
});
for (const held of [REQ, null]) {
  test("Deny with a note" + (held ? " (held request)" : "") + ": denied first, then the note is sent once as the person's message", async () => {
    const b = fakeClaude({ at: 2, held }), needs = b.needs();
    const r = await (await ops(b))(press(4, needs, { note: "use pnpm instead" }));
    assert.equal(b.s.answered, 4);
    assert.deepEqual(b.s.submitted, ["use pnpm instead"]);
    assert.equal(r.undelivered, undefined);
    assert.ok(b.s.hook.every((a) => !a.message), "the note does not travel through the hook: Claude does not take it for the person's words");
  });
}
test("a note that cannot be typed is handed back, not lost", async () => {
  const b = fakeClaude({ held: REQ }), needs = b.needs();
  b.terms.submit = async () => { throw new Error("gone"); };
  const r = await (await ops(b))(press(4, needs, { note: "use pnpm instead" }));
  assert.ok(r.undelivered);
});

test("a question form whose highlight is on the text box: the highlight leaves it before any digit", async () => {
  const { answerForm } = require("../v2/form-answer");
  let cursor = 3, typed = "", picked = 0;
  const row = (n, label) => (cursor === n ? "❯ " : "  ") + n + ". " + label;
  const rows = () => (picked ? IDLE : [" ☐ Colour", "", "Which colour?", "", row(1, "Red"), row(2, "Blue"), row(3, "Type something." + typed), "─".repeat(40), row(4, "Chat about this"), "", "Enter to select · ↑/↓ to navigate · Esc to cancel"]);
  const keys = [];
  const write = (k) => { keys.push(k); if (k === UP) cursor--; else if (k === DOWN) cursor++; else if (cursor === 3) typed += k; else picked = Number(k); };
  await answerForm({ rows, write, sleep: async () => {} }, { questions: [{ question: "Which colour?", multiSelect: false, options: [{ label: "Red" }, { label: "Blue" }] }], answers: [{ picks: [1] }] }, { pollMs: 1, timeoutMs: 50 });
  assert.deepEqual([keys, picked, typed], [[UP, "2"], 2, ""]);
});
