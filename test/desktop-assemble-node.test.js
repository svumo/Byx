// desktop/scripts/assemble.js bundles the node that runs it, so any other major than 24 is refused by name before it touches npm or a file. The version is
// faked here; requiring the script must not start a build.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const A = require("../desktop/scripts/assemble");
const pkg = require("../desktop/package.json");

test("assemble refuses any Node but 24, naming the version it found", () => {
  for (const v of ["22.0.0", "22.11.0", "26.0.0", "26.1.0", "v22.11.0"]) {
    assert.throws(() => A.checkNode(v), (e) => e.message.includes("use Node 24") && e.message.includes(v.replace(/^v/, "")), v);
  }
  for (const v of ["24.0.0", "24.19.0", "v24.1.0"]) assert.doesNotThrow(() => A.checkNode(v), v);
});

test("desktop/package.json says the same range", () => {
  assert.equal(pkg.engines.node, ">=24 <25");
});
