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

// Library > Credentials: a redraw (tmux) puts cursor moves in the middle of a loaded value. The real screen emulator, fake timers only.
const MASK = require("../server/credential-mask");
const VALUE = "VALUE-9f8e7d6c";
function redrawRig(t, extra = {}) {
  MASK._reset(); MASK.add("k", VALUE);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let emit = () => {};
  const p = { pid: 4242, onData(cb) { emit = cb; }, onExit() {}, write() {}, resize() {}, kill() {} };
  const r = createPtyRunner({ pty: { spawn: () => p }, platform: "linux", notify() {}, syncPid: () => true, exited() {}, ...extra });
  const term = { id: "t1", sid: "s1", p: null, pid: null, buf: "", screen: null, killed: false };
  t.after(() => { if (term.screen) term.screen.dispose(); MASK._reset(); });
  const screen = () => { t.mock.timers.tick(1); return term.screen.lines().join("\n"); };      // the emulator parses on a timer
  return { r, term, screen, emit: (d) => emit(d) };
}

test("credentials: a value split by the hold and then a redraw never shows on the screen Byx reads", (t) => {
  const { r, term, screen, emit } = redrawRig(t);
  r.start(term, "claude", [], { cwd: "/", env: {}, label: "Claude Code" });
  emit(VALUE.slice(0, 3));
  t.mock.timers.tick(301);
  assert.ok(!screen().includes(VALUE));
  emit("\x1b[1;4H" + VALUE.slice(3));
  const s = screen();
  assert.ok(!s.includes(VALUE), "not on the screen");
  assert.ok(s.includes("[credential k]"));
});

test("credentials: both halves inside the hold, a cursor move between them: the ring buffer holds the label", (t) => {
  const { r, term, screen, emit } = redrawRig(t);
  r.start(term, "claude", [], { cwd: "/", env: {}, label: "Claude Code" });
  emit("x=" + VALUE.slice(0, 7));
  t.mock.timers.tick(100);
  emit("\x1b[1;10H" + VALUE.slice(7));
  t.mock.timers.tick(301);
  assert.equal(term.buf, "x=[credential k]");
  assert.ok(!screen().includes(VALUE));
});

test("win32 (ConPTY): a value split by a cursor hide and a move, CRLF line ends, is masked in the ring buffer and on the screen", (t) => {
  const { r, term, screen, emit } = redrawRig(t, { platform: "win32" });
  r.start(term, "claude", [], { cwd: "C:\\", env: {}, label: "Claude Code" });
  emit("ready\r\nx=" + VALUE.slice(0, 5) + "\x1b[?25l");
  t.mock.timers.tick(100);
  emit("\x1b[2;8H" + VALUE.slice(5) + "\x1b[?25h\r\n> ");
  t.mock.timers.tick(301);
  assert.ok(!term.buf.includes(VALUE), "not in the ring buffer");
  assert.ok(term.buf.includes("[credential k]"));
  const s = screen();
  assert.ok(!s.includes(VALUE) && s.includes("[credential k]"), "nor on the screen");
});

test("credentials: the reattach seed is masked the same way", (t) => {
  const seed = "x=VAL\x1b[1;6H" + VALUE.slice(3);
  const pty = { pid: 4242, onData() {}, onExit() {}, write() {}, resize() {}, kill() {} };
  const { r, term, screen } = redrawRig(t, { tmux: { attach: () => pty, capture: () => seed } });
  r.reattach(term, { name: "byx-t1", cols: 120, rows: 36 });
  assert.equal(term.buf, "x=[credential k]");
  const s = screen();
  assert.ok(s.includes("[credential k]") && !s.includes(VALUE));
});

for (const platform of ["linux", "darwin"]) {
  test(platform + ": a natural exit never calls kill() (the pid may be reused)", () => {
    const { p, exits } = setup(platform);
    p.exit({ exitCode: 0 });
    assert.equal(p.kills, 0); assert.equal(exits.length, 1);
  });
}

test("resize: a new size resizes the PTY; the same size again does nothing (no repaint when a viewer re-sends its size)", () => {
  const pty = { spawned: [], spawn() { const p = { pid: 4242, sizes: [], onData() {}, onExit() {}, write() {}, resize(c, r) { p.sizes.push([c, r]); }, kill() {} }; this.spawned.push(p); return p; } };
  const r = createPtyRunner({ pty, platform: "linux", screen: fakeScreen, notify() {}, syncPid: () => true, exited() {} });
  const t = { id: "t1", sid: "s1", p: null, pid: null, buf: "", screen: null, killed: false };
  r.start(t, "claude", [], { cwd: "/", env: {}, label: "Claude Code" });
  const p = pty.spawned[0], c0 = t.cols, r0 = t.rows;
  r.resize(t, c0, r0);
  assert.deepEqual(p.sizes, [], "same size as the PTY: no resize");
  r.resize(t, 100, 30); r.resize(t, 100, 30); r.resize(t, 80, 24);
  assert.deepEqual(p.sizes, [[100, 30], [80, 24]]);
  assert.equal(t.cols, 80); assert.equal(t.rows, 24);
});
