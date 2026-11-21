"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { capitalize, words } = require("../src/text");

test("capitalize upper-cases the first letter", () => {
  assert.equal(capitalize("hello"), "Hello");
});
test("words splits on whitespace", () => {
  assert.deepEqual(words("  a  b c "), ["a", "b", "c"]);
});
