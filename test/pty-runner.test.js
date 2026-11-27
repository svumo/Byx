"use strict";
// The PTY runner (src/terminals/pty-runner.ts) with a fake node-pty: on Windows a PTY whose program ends on its own is let go with kill() (node-pty #965, the
// ConPTY handles, a thread and about 16 MB stay in Byx otherwise); never on Unix, where the pid may already be another process's.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createPtyRunner } = require("../src/terminals/pty-runner.ts");

function fakePty() {
  const spawned = [];
  return { spawned, spawn() { const ex = [], p = { pid: 4242, kills: 0, onData() {}, onExit(cb) { ex.push(cb); }, write() {}, resize() {}, kill() { p.kills++; }, exit(e) { for (const f of ex) f(e); } }; spawned.push(p); return p; } };
}
const fakeScreen = () => ({ write() {}, resize() {}, dispose() {} });
function setup(platform) {
  const pty = fakePty(), exits = [];
  const r = createPtyRunner({ pty, platform, screen: fakeScreen, notify() {}, syncPid: () => true, exited: (t, e) => { t.p = null; t.pid = null; exits.push({ killed: t.killed, e }); } });
  const t = { id: "t1", sid: "s1", p: null, pid: null, buf: "", screen: null, killed: false };
  r.start(t, "claude", [], { cwd: "/", env: {}, label: "Claude Code" });
  return { r, t, p: pty.spawned[0], exits };
}

test("win32: a natural exit runs the cleanup once, then releases the PTY with kill(), without marking it stopped", () => {
  const { t, p, exits } = setup("win32");
  p.exit({ exitCode: 0 });
  assert.equal(p.kills, 1, "kill() after the exit");
  assert.deepEqual(exits, [{ killed: false, e: { exitCode: 0 } }]);
  assert.equal(t.killed, false);
  p.exit({ exitCode: 0 });
  assert.equal(p.kills, 1, "a repeated exit event does nothing more"); assert.equal(exits.length, 1);
});

test("win32: after stop() the exit does not kill() a second time", () => {
  const { r, t, p, exits } = setup("win32");
  r.stop(t); assert.equal(p.kills, 1);
  p.exit({ exitCode: 1 });
  assert.equal(p.kills, 1); assert.equal(exits.length, 1); assert.equal(exits[0].killed, true);
});

for (const platform of ["linux", "darwin"]) {
  test(platform + ": a natural exit never calls kill() (the pid may be reused)", () => {
    const { p, exits } = setup(platform);
    p.exit({ exitCode: 0 });
    assert.equal(p.kills, 0); assert.equal(exits.length, 1);
  });
}
