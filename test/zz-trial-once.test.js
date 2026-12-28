"use strict";
// TEMPORARY, reverted before the merge: fails on the first run of a job and passes on the second
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("fs"), path = require("path");
const mark = path.join(__dirname, "..", "node_modules", ".trial-once");
test("trial: fails once", () => { const again = fs.existsSync(mark); fs.writeFileSync(mark, "1"); assert.ok(again, "the first run of the trial test"); });
