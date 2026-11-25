"use strict";
// Typing a message into a terminal whose program never started its session (a startup dialog is on the screen: Claude Code's folder trust, where the highlighted line
// is "No, exit"): Byx must not press Enter blind after the paste did not show; the send fails with not_ready and the dialog is left to the person.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { createTerminals } = require("../terminals");

function fakePty() {
  const spawned = [];
  return { spawned, spawn(file, args, opts) { const h = { written: [], dataCb: null, exitCb: null }; h.p = { pid: 5000 + spawned.length, onData: (cb) => (h.dataCb = cb), onExit: (cb) => (h.exitCb = cb), resize() {}, kill() { if (h.exitCb) h.exitCb({ exitCode: 0 }); }, write: (d) => h.written.push(d) }; spawned.push(h); return h.p; } };
}
function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-sub-")), cwd = fs.mkdtempSync(path.join(os.tmpdir(), "byx-sub-cwd-")), pty = fakePty();
  const m = createTerminals({ pty, claudeBin: process.execPath, dataDir: dir, pollMs: 15, quietMs: 40, idleGoMs: 120, submitMs: 150, pasteWaitMs: 150, pasteQuietMs: 30, hookScript: "x.js", nodeBin: process.execPath, env: { PATH: "", HOME: dir, USERPROFILE: dir } });
  t.after(() => { try { m.stop && m.stop(); } catch {} fs.rmSync(cwd, { recursive: true, force: true }); });      // (the data folder stays in the temp folder: removing a folder the OS still watches kept the test process alive on Windows)
  return { m, pty, cwd };
}

test("a message sent while a startup dialog is open (no SessionStart yet, paste not shown) is refused and Enter is never pressed", async (t) => {
  const S = setup(t), term = S.m.create({ cwd: S.cwd, name: "x", account: "" }), h = S.pty.spawned[0];
  h.dataCb(" Do you trust the files in this folder?\r\n ❯ No, exit\r\n   Yes, I trust this folder\r\n Enter to confirm · Esc to cancel");
  await assert.rejects(S.m.submit(term.id, "please build the thing"), (e) => e.code === "not_ready" && /not at its prompt/.test(e.message));
  assert.ok(h.written.some((w) => w.startsWith("\x1b[200~")), "the text was offered as a paste");
  assert.ok(!h.written.includes("\r"), "Enter was not pressed on the dialog");
});

test("once the session has started, an unseen paste is still sent with Enter (a slow TUI must not lose the prompt)", async (t) => {
  const S = setup(t), term = S.m.create({ cwd: S.cwd, name: "x", account: "" }), h = S.pty.spawned[0];
  fs.appendFileSync(term.eventsFile, JSON.stringify({ t: Date.now(), hook_event_name: "SessionStart", session_id: term.sid }) + "\n");
  await new Promise((r) => setTimeout(r, 120));
  await S.m.submit(term.id, "hello");
  assert.ok(h.written.includes("\r"), "Enter pressed after the wait");
});
