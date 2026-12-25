"use strict";
// A node:test reporter: one JSON line per real test (name, file, ms). Suite totals are left out, so only tests are judged.
//   --test-reporter=./scripts/tests/times.js --test-reporter-destination=<file>
module.exports = async function* times(source) {
  for await (const { type, data } of source) {
    if (type !== "test:pass" && type !== "test:fail") continue;
    if (data.details.type === "suite" || data.skip !== undefined) continue;
    yield JSON.stringify({ name: data.name, file: data.file, ms: Math.round(data.details.duration_ms), ok: type === "test:pass" }) + "\n";
  }
};
