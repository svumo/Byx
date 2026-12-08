// src/sysstats/ring.ts: the fixed-size history ring.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createRing } = require("../src/sysstats/ring.ts");

test("createRing: keeps the newest cap items, oldest first; last(), size() and clear()", () => {
  const r = createRing(3);
  assert.deepEqual(r.list(), []); assert.equal(r.last(), undefined); assert.equal(r.size(), 0);
  r.push(1); r.push(2); assert.deepEqual(r.list(), [1, 2]); assert.equal(r.last(), 2);
  r.push(3); r.push(4); r.push(5);
  assert.deepEqual(r.list(), [3, 4, 5]); assert.equal(r.last(), 5); assert.equal(r.size(), 3);
  for (let i = 6; i <= 100; i++) r.push(i);
  assert.deepEqual(r.list(), [98, 99, 100]);
  const l = r.list(); l.push(0); assert.equal(r.size(), 3, "list() is a copy");
  r.clear(); assert.deepEqual(r.list(), []); assert.equal(r.last(), undefined);
  r.push(7); assert.deepEqual(r.list(), [7]);
});
test("createRing: a cap of one, and a bad cap is refused", () => {
  const r = createRing(1); r.push("a"); r.push("b"); assert.deepEqual(r.list(), ["b"]);
  for (const c of [0, -1, 1.5, NaN]) assert.throws(() => createRing(c));
});
