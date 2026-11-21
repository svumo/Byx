"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { sum, mean } = require("../src/num");

test("sum adds numbers", () => {
  assert.equal(sum([1, 2, 3]), 6);
});
test("mean averages, and is 0 for an empty list", () => {
  assert.equal(mean([2, 4]), 3);
  assert.equal(mean([]), 0);
});
