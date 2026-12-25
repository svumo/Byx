"use strict";
// npm run test:fast and test:slow (scripts/tests/tier.js): the slow list, the split of the suite, and the check on a slow test.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const cp = require("node:child_process");
const { split, slowList, LIMIT_MS } = require("../scripts/tests/tier");
const { suite } = require("../scripts/tests/suite");

const ROOT = path.join(__dirname, "..");

test("every file in test/slow-tests.json exists, with a reason", () => {
  for (const [file, why] of Object.entries(slowList(ROOT))) {
    assert.ok(fs.existsSync(path.join(ROOT, file)), file);
    assert.ok(typeof why === "string" && why.length > 3, file + " has a reason");
    assert.ok(!file.endsWith("-browser.test.js"), file + " is slow by rule already");
  }
});

test("fast and slow together are exactly the files npm test runs, and none is in both", () => {
  const { flags, files } = suite(ROOT), { fast, slow } = split(files, slowList(ROOT));
  assert.deepEqual(flags, ["--test-timeout=180000"]);
  const all = fs.readdirSync(path.join(ROOT, "test"), { recursive: true }).map((f) => "test/" + String(f).split(path.sep).join("/")).filter((f) => /^test\/(parity\/)?[^/]+\.test\.js$/.test(f));
  assert.deepEqual([...fast, ...slow].sort(), all.sort());
  assert.deepEqual(fast.filter((f) => slow.includes(f)), []);
  assert.ok(slow.some((f) => f.endsWith("-browser.test.js")));
});

/** a small repo with the scripts and one test file that sleeps */
function fastRun(t, source) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-tier-t-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  fs.cpSync(path.join(ROOT, "scripts"), path.join(dir, "scripts"), { recursive: true });
  fs.mkdirSync(path.join(dir, "test"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ scripts: { test: 'node scripts/run-tests.js --test-timeout=180000 "test/*.test.js"' } }));
  fs.writeFileSync(path.join(dir, "test", "sample.test.js"), 'const test = require("node:test"), fs = require("fs");\n' + source);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT; delete env.NODE_OPTIONS;
  return cp.spawnSync(process.execPath, [path.join(dir, "scripts", "tests", "tier.js"), "fast"], { cwd: dir, env, encoding: "utf8", timeout: 120000 });
}
const sleep = (ms) => "new Promise((r) => setTimeout(r, " + ms + "))";

test("a slow test fails the fast tier and is named with its file and time", (t) => {
  const r = fastRun(t, 'test("sleeps too long", () => ' + sleep(LIMIT_MS + 300) + ");");
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /\d\.\d s  test\/sample\.test\.js  "sleeps too long"/);
  assert.match(r.stderr, /test\/slow-tests\.json/);
});

test("a test that is slow in the full run and once alone passes on its second run alone", (t) => {
  const r = fastRun(t, 'test("slow twice", () => { fs.appendFileSync("seen", "x"); if (fs.readFileSync("seen", "utf8").length < 3) return ' + sleep(LIMIT_MS + 300) + "; });");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Running the file again/);
});

test("a test between 1 s and the limit does not fail", (t) => {
  const r = fastRun(t, 'test("a second and a half", () => ' + sleep(1500) + ");");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /Running the file again/);
});
