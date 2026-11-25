"use strict";
// src/terminals/scheduler.ts: one timer, each job's work spread over its period by slot.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createScheduler, slotOf } = require("../src/terminals/scheduler.ts");

test("slotOf: terminal ids spread evenly, any id gets a stable slot, one slot is always 0", () => {
  const counts = [0, 0, 0, 0, 0]; for (let i = 1; i <= 30; i++) counts[slotOf("t" + i, 5)]++;
  assert.deepEqual(counts, [6, 6, 6, 6, 6]);
  assert.equal(slotOf("other", 7), slotOf("other", 7)); assert.ok(slotOf("other", 7) < 7);
  assert.equal(slotOf("t9", 1), 0);
});

test("a job runs every slice with the slot to do; every item is visited once per period; off() stops the timer", async () => {
  const s = createScheduler({ sliceMs: 10 }), seen = [];
  const off = s.add(50, (slice, slices) => { assert.equal(slices, 5); for (let i = 1; i <= 10; i++) if (slotOf("t" + i, slices) === slice) seen.push(i); });
  await new Promise((r) => setTimeout(r, 130));
  off(); assert.equal(s.size(), 0);
  const first = seen.slice(0, 10).sort((a, b) => a - b);
  assert.deepEqual(first, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], "one period visits each item once");
  const n = seen.length; await new Promise((r) => setTimeout(r, 40)); assert.equal(seen.length, n, "nothing runs after off()");
});
