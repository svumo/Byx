"use strict";
// The table of intended differences (test/parity/differences.js) is the one place they are written down, and docs/platform-differences.md says the same:
//   - every key is read by a parity test or the visual parity script (a difference nobody checks is not a known difference, it is a guess)
//   - the doc's table has the same rows, with the same value for each OS
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { DIFFERENCES, OSES, expect, osKey } = require("./differences");

const ROOT = path.join(__dirname, "..", "..");
const cell = (v) => "`" + JSON.stringify(v) + "`";

test("table: every intended difference has a value for each OS and a reason, and expect() refuses a key that is not listed", () => {
  const keys = new Set();
  for (const d of DIFFERENCES) {
    assert.ok(!keys.has(d.key), "listed once: " + d.key); keys.add(d.key);
    assert.match(d.key, /^(platform|terminals|usage|look)\.[A-Za-z]+$/);
    for (const o of OSES) assert.ok(d[o] !== undefined, d.key + " has a value for " + o);
    assert.ok(d.what && d.why, d.key + " says what and why");
    assert.ok(OSES.some((a) => JSON.stringify(d[a]) !== JSON.stringify(d[OSES[0]])), d.key + " really differs between the OSes (else it does not belong here)");
  }
  assert.throws(() => expect("terminals.nothing"), /not in test\/parity\/differences\.js/);
  assert.equal(osKey("freebsd"), "linux"); assert.equal(osKey("win32"), "win32"); assert.equal(osKey("darwin"), "darwin");
});

test("table: every key is read by a parity test or by scripts/parity (a difference nobody checks does not count)", () => {
  const files = [...fs.readdirSync(__dirname).filter((n) => n.endsWith(".js") && n !== "differences.js" && n !== "table.test.js").map((n) => path.join(__dirname, n)),
    ...fs.readdirSync(path.join(ROOT, "scripts", "parity")).filter((n) => n.endsWith(".js")).map((n) => path.join(ROOT, "scripts", "parity", n))];
  const code = files.map((f) => fs.readFileSync(f, "utf8")).join("\n");
  const unread = DIFFERENCES.filter((d) => !code.includes('"' + d.key + '"')).map((d) => d.key);
  assert.deepEqual(unread, [], "these keys are not read anywhere: check them in a parity test, or take them out of the table");
});

test("table: docs/platform-differences.md has the same rows and values", () => {
  const doc = fs.readFileSync(path.join(ROOT, "docs", "platform-differences.md"), "utf8");
  const rows = doc.split(/\r?\n/).filter((l) => /^\| `[a-z]+\.[A-Za-z]+` \|/.test(l)).map((l) => l.split("|").slice(1, -1).map((c) => c.trim()));
  assert.deepEqual(rows.map((r) => r[0]), DIFFERENCES.map((d) => "`" + d.key + "`"), "the same keys in the same order");
  for (const d of DIFFERENCES) {
    const r = rows.find((x) => x[0] === "`" + d.key + "`");
    assert.deepEqual(r.slice(2, 5), OSES.map((o) => cell(d[o])), d.key + ": Windows, Linux and macOS cells match the table");
  }
});
