// The chat card answers Claude Code's folder-trust dialog: v2_term_answer { choice: "trust", answer: "yes" | "no" } (src/terminals/bridge/ops.ts, src/terminals/trust-keys.ts).
// A fake terminal whose buffer holds a recorded dialog, and a fake write that appends what the TUI would draw next. Enter is only ever pressed on the row that was asked for.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createOps } = require("../src/terminals/bridge/ops.ts");

// Newer Claude Code: "No, exit" is highlighted first. Spaces come as cursor moves in the real TUI, so a few rows are drawn that way.
const NO_FIRST = "\x1b[2J Quick safety check: Is\x1b[1Cthis\x1b[1Ca\x1b[1Cproject\x1b[1Cyou\x1b[1Ccreated\x1b[1Cor\x1b[1Cone\x1b[1Cyou\x1b[1Ctrust?\r\n   1. Yes, I trust this folder\r\n \x1b[32m❯\x1b[0m 2. No, exit\r\n Enter to confirm · Esc to cancel\r\n";
const YES_LIT = "\x1b[2A   \x1b[32m❯\x1b[0m 1. Yes, I trust this folder\r\n   2. No, exit\r\n";       // the redraw after Down
const NO_LIT = "\x1b[2A     1. Yes, I trust this folder\r\n   \x1b[32m❯\x1b[0m 2. No, exit\r\n";         // the redraw after Up
const YES_FIRST = "\x1b[2J Do you trust the files in this folder?\r\n \x1b[32m❯\x1b[0m 1. Yes, proceed\r\n   2. No, exit\r\n";
const ADD_DIR = "\x1b[2J Adding a new directory:\r\n /tmp/x\r\n Is this a directory you created or one you trust?\r\n \x1b[32m❯\x1b[0m 1. No, exit\r\n   2. Yes, add it\r\n";
const OTHER_MENU = "\x1b[2J Try the new fullscreen display?\r\n \x1b[32m❯\x1b[0m 1. Yes, turn it on\r\n   2. Not now\r\n";

// follow: what the TUI draws after each key ({ "\x1b[B": YES_LIT }); nothing for a key it does not react to
function rig(buf, { follow = {}, started = false, st = { id: "trust" }, needs = true, running = true } = {}) {
  const writes = [], calls = { answered: 0, stalled: [], update: 0 };
  const t = { id: "t1", cwd: "/home/you/app", buf, p: running ? {} : null, sessionStarted: started, trustMark: 0, needsInput: needs ? { type: "screen_startup", at: 1 } : null };
  const w = { scr: { st, busy: false } };
  const terms = { write: (id, k) => { writes.push(k); if (follow[k]) t.buf += follow[k]; return true; }, clearNeeds: () => false, permRequest: () => null };
  const sn = { answered: () => { calls.answered++; }, stalled: (_w, _t, why) => { calls.stalled.push(why); }, dialogOf: () => null };
  const ops = createOps({ terms, sn, notes: {}, restarts: { busy: () => false }, formOpts: {}, now: Date.now, sleep: async () => {}, interruptMs: 0, forceWaitMs: 0,
    bad: (msg, code) => Object.assign(new Error(msg), { code }), need: () => ({ t, w }), update: () => { calls.update++; }, serial: (id, fn) => fn(), images: {}, files: {} });
  return { ops, t, w, writes, calls };
}
const rejects = async (p, code) => { await assert.rejects(p, (e) => { assert.equal(e.code, code, e.message); return true; }); };

test("trust yes with No highlighted first: Down, then Enter only once Yes is highlighted", async () => {
  const r = rig(NO_FIRST, { follow: { "\x1b[B": YES_LIT } });
  const out = await r.ops.opAnswer({ id: "t1", choice: "trust", answer: "yes" });
  assert.deepEqual(r.writes, ["\x1b[B", "\r"]);
  assert.deepEqual(out, { op: "answer", choice: "trust", answer: "yes" });
  assert.equal(r.calls.answered, 1); assert.equal(r.w.scr.busy, false, "the busy guard is released");
});

test("trust no with No already highlighted: Enter alone", async () => {
  const r = rig(NO_FIRST);
  await r.ops.opAnswer({ id: "t1", choice: "trust", answer: "no" });
  assert.deepEqual(r.writes, ["\r"]);
});

test("trust no with Yes highlighted first: Up, then Enter once No is highlighted", async () => {
  const r = rig(YES_FIRST, { follow: { "\x1b[A": NO_LIT } });
  await r.ops.opAnswer({ id: "t1", choice: "trust", answer: "no" });
  assert.deepEqual(r.writes, ["\x1b[A", "\r"]);
});

test("trust yes with Yes already highlighted: Enter alone", async () => {
  const r = rig(YES_FIRST);
  await r.ops.opAnswer({ id: "t1", choice: "trust", answer: "yes" });
  assert.deepEqual(r.writes, ["\r"]);
});

test("a highlight that never reaches the row: no Enter, no_prompt, and the card is told it stalled", async () => {
  const r = rig(NO_FIRST);      // the TUI ignores Down
  await rejects(r.ops.opAnswer({ id: "t1", choice: "trust", answer: "yes" }), "no_prompt");
  assert.ok(!r.writes.includes("\r"), "never Enter on the wrong row: " + JSON.stringify(r.writes));
  assert.equal(r.calls.stalled.length, 1); assert.equal(r.calls.answered, 0); assert.equal(r.w.scr.busy, false);
});

test("a highlight that cannot be read: no key at all", async () => {
  const r = rig("\x1b[2J Do you trust the files in this folder?\r\n 1. Yes, proceed\r\n 2. No, exit\r\n");      // no cursor on either row
  await rejects(r.ops.opAnswer({ id: "t1", choice: "trust", answer: "yes" }), "no_prompt");
  assert.deepEqual(r.writes, []); assert.equal(r.calls.stalled.length, 1);
});

test("answers other than yes or no are bad_request and write nothing", async () => {
  for (const answer of ["", "maybe", "YES", undefined, 1, null, ["yes"]]) {
    const r = rig(NO_FIRST);
    await rejects(r.ops.opAnswer({ id: "t1", choice: "trust", answer }), "bad_request");
    assert.deepEqual(r.writes, [], JSON.stringify(answer));
  }
});

test("refused with no_prompt and zero writes: session started, another startup prompt, no prompt, add-directory, dialog gone, not running", async () => {
  const cases = {
    "the session has started": rig(NO_FIRST, { started: true }),
    "the startup prompt is a menu": rig(NO_FIRST, { st: { id: "menu" } }),
    "the startup prompt is setup": rig(NO_FIRST, { st: { id: "setup" } }),
    "the startup prompt is login": rig(NO_FIRST, { st: { id: "login" } }),
    "the startup prompt is the fullscreen offer": rig(NO_FIRST, { st: { id: "renderer" } }),
    "the startup prompt is waiting": rig(NO_FIRST, { st: { id: "waiting" } }),
    "no startup prompt": rig(NO_FIRST, { st: null }),
    "nothing is waiting": rig(NO_FIRST, { needs: false }),
    "the add-directory dialog": rig(ADD_DIR),
    "another menu is on the screen": rig(OTHER_MENU),
    "the dialog left the screen": rig("\x1b[2J> "),
    "the terminal is not running": rig(NO_FIRST, { running: false }),
  };
  for (const [name, r] of Object.entries(cases)) {
    await rejects(r.ops.opAnswer({ id: "t1", choice: "trust", answer: "yes" }), "no_prompt");
    assert.deepEqual(r.writes, [], name); assert.equal(r.calls.answered, 0, name);
  }
});

test("a quick double click sends at most one Enter", async () => {
  const r = rig(NO_FIRST, { follow: { "\x1b[B": YES_LIT } });
  const slow = createOps({ terms: { write: (id, k) => { r.writes.push(k); if (k === "\x1b[B") r.t.buf += YES_LIT; return true; }, clearNeeds: () => false, permRequest: () => null },
    sn: { answered() {}, stalled() {}, dialogOf: () => null }, notes: {}, restarts: { busy: () => false }, formOpts: {}, now: Date.now, sleep: () => new Promise((ok) => setTimeout(ok, 20)), interruptMs: 0, forceWaitMs: 0,
    bad: (msg, code) => Object.assign(new Error(msg), { code }), need: () => ({ t: r.t, w: r.w }), update() {}, serial: (id, fn) => fn(), images: {}, files: {} });
  const a = slow.opAnswer({ id: "t1", choice: "trust", answer: "yes" }), b = slow.opAnswer({ id: "t1", choice: "trust", answer: "yes" });
  const res = await Promise.allSettled([a, b]);
  assert.equal(r.writes.filter((k) => k === "\r").length, 1, JSON.stringify(r.writes));
  assert.deepEqual(res.map((x) => x.status).sort(), ["fulfilled", "rejected"]);
  assert.equal(res.find((x) => x.status === "rejected").reason.code, "busy");
});
