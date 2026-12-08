"use strict";
// What a parity test saw, compared with the one recorded answer in test/parity/expected/<name>.json (the same file for every OS). An OS that answers differently
// fails, unless the difference is in test/parity/differences.js and the test reads it from there.
//   shape(value)                 the JSON's structure: keys, and the type of each value (not the value: paths, times and ids differ from run to run)
//   matchExpected(name, seen)    assert.deepEqual against the file; with BYX_PARITY_WRITE=1 the file is written instead (to record a deliberate change, then review the diff)
const fs = require("fs"), path = require("path");
const assert = require("node:assert/strict");

function shape(v, depth = 0) {
  if (v === null) return "null";
  if (Array.isArray(v)) return v.length ? ["array of", shape(v[0], depth + 1)] : ["empty array"];
  if (typeof v === "object") { if (depth > 5) return "object"; const o = {}; for (const k of Object.keys(v).sort()) o[k] = shape(v[k], depth + 1); return o; }
  return typeof v;
}

function matchExpected(name, seen) {
  const f = path.join(__dirname, "expected", name + ".json");
  if (process.env.BYX_PARITY_WRITE === "1") { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(seen, null, 1) + "\n"); return; }
  const want = JSON.parse(fs.readFileSync(f, "utf8"));
  assert.deepEqual(seen, want, name + ": this OS (" + process.platform + ") answers differently from test/parity/expected/" + name + ".json. If the difference is intended, put it in test/parity/differences.js and docs/platform-differences.md and read it from there");
}

module.exports = { shape, matchExpected };
