"use strict";
// src/lib/wire.ts: one stringify per message per task, a fresh one after the object changed in a later task.
const test = require("node:test");
const assert = require("node:assert/strict");
const { wire } = require("../src/lib/wire.ts");

test("the same object sent to several sockets is serialised once; changed later, it is serialised again", async () => {
  let n = 0; const o = { type: "out", get data() { n++; return "x"; } };
  assert.equal(wire(o), '{"type":"out","data":"x"}'); wire(o); wire(o);
  assert.equal(n, 1, "one stringify for three sends");
  await Promise.resolve();
  const p = { a: 1 }; wire(p); await new Promise((r) => setImmediate(r)); p.a = 2;
  assert.equal(wire(p), '{"a":2}', "after the task, a change is seen");
  assert.equal(wire("s"), '"s"'); assert.equal(wire(null), "null");
});
