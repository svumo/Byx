"use strict";
// Library > Credentials on the screen Byx reads (v2/screen.js lines()): a loaded value is masked however its characters got there. Fake timers: the emulator parses on one.
const test = require("node:test");
const assert = require("node:assert/strict");
const MASK = require("../server/credential-mask");
const { createScreen } = require("../v2/screen");

function rig(t, cols = 40, rows = 5) {
  MASK._reset();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const s = createScreen(cols, rows);
  t.after(() => { s.dispose(); MASK._reset(); });
  return { s, write: (d) => { s.write(d); t.mock.timers.tick(1); return s.lines(); } };
}

test("screen: a value completed by a redraw is masked, and never readable in between", (t) => {
  const { write } = rig(t);
  MASK.add("k", "VALUE");
  assert.ok(!write("VAL").join("\n").includes("VALUE"));
  const done = write("\x1b[1;4HUE");
  assert.equal(done[0], "[credential k]");
  assert.ok(!done.join("\n").includes("VALUE"));
});

test("screen: a value wrapped over two rows is masked, the row count and widths kept", (t) => {
  const { write } = rig(t, 20, 4);
  const value = "wrapped-Value-0123456789";
  const before = write("t=" + value + " end").map((r) => r.length);
  assert.deepEqual(before, [20, 10, 0, 0]);
  MASK.add("k", value);
  const rows = write("\x1b[s\x1b[u");
  assert.deepEqual(rows.map((r) => r.length), before);
  assert.equal(rows.join(""), "t=[credential k]" + " ".repeat(value.length - 14) + " end");
});

test("screen: a masked value keeps the columns after it", (t) => {
  const { write } = rig(t);
  MASK.add("k", "a-rather-long-value-123");
  assert.deepEqual(write("| a-rather-long-value-123 |\r\nv=a-rather-long-value-123").slice(0, 2), ["| [credential k]" + " ".repeat(9) + " |", "v=[credential k]"]);
});

test("screen: nothing loaded leaves the rows alone, and an unchanged screen is the same frozen array", (t) => {
  const { s, write } = rig(t, 10, 3);
  const rows = write("abcdefghij  klm  ");
  assert.deepEqual([...rows], ["abcdefghij", "  klm  ", ""]);
  assert.ok(Object.isFrozen(rows));
  assert.equal(s.lines(), rows);
  MASK.add("k", "not-on-screen");
  const again = write("\x1b[s\x1b[u");
  assert.deepEqual([...again], [...rows]);
  assert.equal(s.lines(), again);
});
