"use strict";
// A node:test reporter: one JSON line per real test (name, file, ms). Suite totals are left out, so only tests are judged.
//   --test-reporter=./scripts/tests/times.js --test-reporter-destination=<file>
// For test:ci (scripts/tests/ci.js) there are two more kinds of line, without ms, so nothing times them: a suite that failed by itself, for example in
// its after hook ({ suite: true, ok: false }), and the counts of each file and, without a file, of the whole run ({ summary: true, ok, failed }).
// A test with subtests (t.test) is timed without them: ms is its own time, so many small subtests do not add up to one slow test.
// Each subtest has its own line. Subtests that run side by side can add up to more than their parent took: then its own time is 0.
module.exports = async function* times(source) {
  const below = new Map();      // file -> [ms of the tests that ended at each depth and whose parent has not ended yet]
  for await (const { type, data } of source) {
    if (type === "test:summary") { yield JSON.stringify({ summary: true, file: data.file, ok: data.success === true, failed: data.counts.failed + data.counts.cancelled }) + "\n"; continue; }
    if (type !== "test:pass" && type !== "test:fail") continue;
    const depth = data.nesting || 0, key = data.file || "";
    if (!below.has(key)) below.set(key, []);
    const sums = below.get(key), total = data.details.duration_ms, children = sums[depth + 1] || 0;
    sums.length = depth + 1;      // its subtests are accounted for
    sums[depth] = (sums[depth] || 0) + total;
    const suite = data.details.type === "suite", ok = type === "test:pass";
    if (data.skip !== undefined || (suite && (ok || (data.details.error || {}).failureType === "subtestsFailed"))) continue;
    const line = suite ? { name: data.name, file: data.file, suite, ok } : { name: data.name, file: data.file, ms: Math.round(Math.max(0, total - children)), ok };
    if (!line.ok) {      // why it failed, for test:ci (scripts/tests/ci.js): the first line of the error
      const error = data.details.error || {}, cause = error.cause ?? error;
      line.error = String(cause.message ?? cause).split(/\r?\n/)[0].slice(0, 300);
      if (error.failureType === "subtestsFailed") line.parent = true;      // it failed only because a subtest did
      if (data.todo !== undefined) line.todo = true;      // does not fail the run
    }
    yield JSON.stringify(line) + "\n";
  }
};
