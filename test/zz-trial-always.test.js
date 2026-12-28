"use strict";
// TEMPORARY, reverted before the merge: always fails, to see the second try in CI
const test = require("node:test"), assert = require("node:assert/strict");
test("trial: always fails", () => { assert.equal(1, 2, "the trial test that always fails"); });
