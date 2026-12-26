"use strict";
// A node:test reporter: one JSON line per real test (name, file, ms). Suite totals are left out, so only tests are judged.
//   --test-reporter=./scripts/tests/times.js --test-reporter-destination=<file>
// A test with subtests (t.test) is timed without them: ms is its own time, so many small subtests do not add up to one slow test.
// Each subtest has its own line. Subtests that run side by side can add up to more than their parent took: then its own time is 0.
module.exports = async function* times(source) {
  const below = new Map();      // file -> [ms of the tests that ended at each depth and whose parent has not ended yet]
  for await (const { type, data } of source) {
    if (type !== "test:pass" && type !== "test:fail") continue;
    const depth = data.nesting || 0, key = data.file || "";
    if (!below.has(key)) below.set(key, []);
    const sums = below.get(key), total = data.details.duration_ms, children = sums[depth + 1] || 0;
    sums.length = depth + 1;      // its subtests are accounted for
    sums[depth] = (sums[depth] || 0) + total;
    if (data.details.type === "suite" || data.skip !== undefined) continue;
    const line = { name: data.name, file: data.file, ms: Math.round(Math.max(0, total - children)), ok: type === "test:pass" };
    if (!line.ok) {      // why it failed, for test:ci (scripts/tests/ci.js): the first line of the error
      const error = data.details.error || {}, cause = error.cause ?? error;
      line.error = String(cause.message ?? cause).split(/\r?\n/)[0].slice(0, 300);
      if (error.failureType === "subtestsFailed") line.parent = true;      // it failed only because a subtest did
      if (data.todo !== undefined) line.todo = true;      // does not fail the run
    }
    yield JSON.stringify(line) + "\n";
  }
};
