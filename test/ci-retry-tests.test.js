"use strict";
// npm run test:ci (scripts/tests/ci.js): one more try for the test files that failed, the summary, the warning and the record.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), cp = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const HEAD = 'const test = require("node:test"), assert = require("node:assert"), fs = require("fs");\n';
// counts its own runs in a file in the sample repo
const counted = (name, body) => HEAD + "const mark = () => { fs.appendFileSync(" + JSON.stringify(name + ".runs") + ', "x"); return fs.readFileSync(' + JSON.stringify(name + ".runs") + ', "utf8").length; };\n' + body;
const FLAKY = counted("flaky", 'test("fails once", () => { assert.equal(mark() > 1, true, "first try <b>|boom " + __filename); });');
const STEADY = counted("steady", 'test("steady", () => { mark(); });');
const ALWAYS = counted("always", 'test("always fails", () => { mark(); assert.fail("never works"); });');

/** a small repo with the scripts and these test files; runs ci.js in it */
function ci(t, sources, extra = {}, prepare = () => {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-ci-t-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  fs.cpSync(path.join(ROOT, "scripts"), path.join(dir, "scripts"), { recursive: true });
  for (const d of ["test", "test/helpers", "tmp", "runs"]) fs.mkdirSync(path.join(dir, d));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ scripts: { test: 'node scripts/run-tests.js --test-timeout=180000 "test/*.test.js"' } }));
  for (const [file, source] of Object.entries(sources)) fs.writeFileSync(path.join(dir, "test", file), source);
  prepare(dir);
  const tmp = path.join(dir, "tmp"), summary = path.join(dir, "summary.md"), record = path.join(dir, "out", "first-try.json");
  const env = { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp, BYX_TEST_RUN_PARENT: path.join(dir, "runs") };
  for (const k of ["NODE_OPTIONS", "NODE_TEST_CONTEXT", "GITHUB_ACTIONS", "GITHUB_STEP_SUMMARY", "BYX_TEST_RUN_MINUTES", "BYX_TEST_MEMORY_MAX"]) delete env[k];
  Object.assign(env, { GITHUB_STEP_SUMMARY: summary }, extra);
  const r = cp.spawnSync(process.execPath, [path.join(dir, "scripts", "tests", "ci.js"), "--record", record], { cwd: dir, env, encoding: "utf8", timeout: 150000 });
  const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "");
  return { dir, status: r.status, out: r.stdout + r.stderr, summary: read(summary), text: read(record), record: read(record) ? JSON.parse(read(record)) : null,
    runs: (name) => read(path.join(dir, name + ".runs")).length };
}

test("a test that passes on the second try: green, with a warning, the summary and the record; passing files run once", (t) => {
  const r = ci(t, { "flaky.test.js": FLAKY, "steady.test.js": STEADY });
  assert.equal(r.status, 0, r.out);
  assert.equal(r.runs("flaky"), 2);
  assert.equal(r.runs("steady"), 1);
  assert.match(r.out, /^::warning::.*fails once.*test\/flaky\.test\.js/m);
  assert.match(r.summary, /\| fails once \| test\/flaky\.test\.js \|.*\| passed \|/);
  assert.ok(!r.summary.includes("<b>"), "HTML is escaped");
  assert.equal(r.record.retried, true);
  assert.equal(r.record.tests.length, 1);
  assert.deepEqual([r.record.tests[0].name, r.record.tests[0].file, r.record.tests[0].second], ["fails once", "test/flaky.test.js", "passed"]);
  assert.match(r.record.tests[0].error, /first try/);
  for (const bad of [r.dir, os.tmpdir(), os.homedir()]) assert.ok(!r.text.includes(bad) && !r.text.includes(bad.replace(/\\/g, "\\\\")), "no folder of this machine in the record: " + r.text);
});

test("a green first run leaves no record and no summary", (t) => {
  const r = ci(t, { "steady.test.js": STEADY });
  assert.equal(r.status, 0, r.out);
  assert.equal(r.runs("steady"), 1);
  assert.equal(r.text + r.summary, "");
});

test("a test that fails twice stays red", (t) => {
  const r = ci(t, { "always.test.js": ALWAYS });
  assert.equal(r.status, 1, r.out);
  assert.equal(r.runs("always"), 2);
  assert.equal(r.record.tests[0].second, "failed");
  assert.doesNotMatch(r.out, /^::warning::/m);
});

test("another test of the same file failing in the second run is red; a parent that failed only for its subtest is left out", (t) => {
  const source = counted("swap", 'let n; test.before(() => { n = mark(); });\ntest("group", async (t) => { await t.test("first", () => assert.ok(n > 1)); await t.test("second", () => assert.ok(n < 2)); });');
  const r = ci(t, { "swap.test.js": source });
  assert.equal(r.status, 1, r.out);
  assert.deepEqual(r.record.tests.map((x) => [x.name, x.second]), [["first", "passed"]]);
});

test("a file that crashes while loading is tried once more", (t) => {
  const r = ci(t, { "crash.test.js": counted("crash", 'if (mark() < 2) throw new Error("no load");\ntest("loads", () => {});') });
  assert.equal(r.status, 0, r.out);
  assert.equal(r.runs("crash"), 2);
  assert.equal(r.record.tests[0].file, "test/crash.test.js");
  assert.equal(r.record.tests[0].second, "passed");
  assert.match(r.out, /^::warning::.*\(test\/crash\.test\.js\)$/m);
});

// node:test names these failures by the file, relative or absolute, and a second run that passes has no line with that name
const fileFails = (kind, when) => counted("whole", 'const bad = mark() ' + when + ';\ntest("fine", () => {});\n'
  + (kind === "exit code" ? 'process.on("exit", () => { if (bad) process.exitCode = 1; });' : 'test.after(() => { if (bad) throw new Error("clean-up broke"); });'));
for (const kind of ["exit code", "root after hook"]) {
  test("a file that fails by itself after its tests passed (" + kind + "): green on the second try, with a warning", (t) => {
    const r = ci(t, { "whole.test.js": fileFails(kind, "< 2") });
    assert.equal(r.status, 0, r.out);
    assert.equal(r.runs("whole"), 2);
    assert.deepEqual(r.record.tests.map((x) => [x.file, x.second]), [["test/whole.test.js", "passed"]]);
    assert.match(r.out, /^::warning::.*\(test\/whole\.test\.js\)$/m);
    assert.match(r.summary, /\| test\/whole\.test\.js \|.*\| passed \|/);
  });

  test("a file that fails by itself twice (" + kind + ") stays red", (t) => {
    const r = ci(t, { "whole.test.js": fileFails(kind, "> 0") });
    assert.equal(r.status, 1, r.out);
    assert.deepEqual(r.record.tests.map((x) => [x.file, x.second]), [["test/whole.test.js", "failed"]]);
    assert.doesNotMatch(r.out, /^::warning::/m);
  });
}

// a describe whose after hook throws: its tests all pass, only the suite itself fails
const hookFails = (name, when) => counted(name, 'test.describe("the group", () => { test.after(() => { if (' + when + ') throw new Error("clean-up broke"); }); test.it("fine", () => {}); });');

test("a suite that fails by itself counts as a failure of its file: with a flaky test in another file the run stays red", (t) => {
  const r = ci(t, { "a.test.js": FLAKY, "b.test.js": hookFails("hook", "mark() > 0") });
  assert.equal(r.status, 1, r.out);
  assert.equal(r.runs("flaky"), 2);
  assert.equal(r.runs("hook"), 2);
  assert.deepEqual(r.record.tests.map((x) => [x.name, x.file, x.error, x.second]).sort(), [["fails once", "test/a.test.js", r.record.tests.find((x) => x.name === "fails once").error, "passed"], ["the group", "test/b.test.js", "clean-up broke", "failed"]]);
});

test("a suite that fails by itself once is green on the second try, with a warning", (t) => {
  const r = ci(t, { "b.test.js": hookFails("hook", "mark() < 2") });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /^::warning::.*the group.*test\/b\.test\.js/m);
  assert.deepEqual(r.record.tests.map((x) => [x.name, x.second]), [["the group", "passed"]]);
});

test("a failure that is in the run's counts but not named is not tried again, also when another failure is named", (t) => {
  // a reporter that says nothing about the failed suite, as a kind of failure would that it does not know
  const deaf = (dir) => {
    const at = path.join(dir, "scripts", "tests");
    fs.renameSync(path.join(at, "times.js"), path.join(at, "times-real.js"));
    fs.writeFileSync(path.join(at, "times.js"), 'const real = require("./times-real");\nmodule.exports = async function* (source) { for await (const line of real(source)) if (!JSON.parse(line).suite) yield line; };\n');
  };
  const r = ci(t, { "a.test.js": FLAKY, "b.test.js": hookFails("hook", "mark() > 0") }, {}, deaf);
  assert.equal(r.status, 1, r.out);
  assert.equal(r.runs("flaky"), 1);
  assert.equal(r.record.retried, false);
  assert.match(r.out, /no second try: test\/b\.test\.js failed, but no failed test in it is named/);
});

test("a guard stop keeps its code and is not tried again", (t) => {
  const r = ci(t, { "hang.test.js": counted("hang", 'test("fails", () => assert.fail("x"));\ntest("hangs", () => { mark(); return new Promise(() => setInterval(() => {}, 1000)); });') }, { BYX_TEST_RUN_MINUTES: "0.1" });
  assert.equal(r.status, 124, r.out);
  assert.equal(r.runs("hang"), 1);
  assert.equal(r.record.retried, false);
  assert.match(r.out, /test:ci: no second try: .*124/);
  assert.match(r.summary, /No second try/);
});

test("six failed files are not tried again", (t) => {
  const six = Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => ["f" + n + ".test.js", counted("f" + n, 'test("f", () => { mark(); assert.fail("x"); });')]));
  const r = ci(t, six);
  assert.equal(r.status, 1, r.out);
  assert.equal(r.runs("f1"), 1);
  assert.match(r.out, /no second try: 6 test files failed/);
});

test("a failed test whose file is not a suite file is not tried again", (t) => {
  const r = ci(t, { "helpers/def.js": counted("helper", 'test("from a helper", () => { mark(); assert.fail("x"); });'), "uses.test.js": 'require("./helpers/def");\n' });
  assert.equal(r.status, 1, r.out);
  assert.equal(r.runs("helper"), 1);
  assert.match(r.out, /no second try: .*not a test file of the suite/);
});

test("--test-shard is left out of the second run, so the failed file really runs again", (t) => {
  // shard 2/2 of the two files is the second one by name
  const r = ci(t, { "a.test.js": STEADY, "b.test.js": ALWAYS }, { NODE_OPTIONS: "--test-shard=2/2" });
  assert.equal(r.status, 1, r.out);
  assert.equal(r.runs("always"), 2);
  assert.equal(r.runs("steady"), 0);
  assert.equal(r.record.shard, "2/2");
});

test("the record's mask takes a network path with its host name, plain or quoted", () => {
  const mask = require("../scripts/tests/ci").masker(ROOT);
  const BS = "\\", plain = BS + BS + "fileserver" + BS + "team" + BS + "x.txt";      // two backslashes, then the server
  for (const text of [plain, JSON.stringify(plain), "'" + plain + "'", "Error:" + plain, "cwd=" + plain, BS + BS + "fileserver", "//fileserver/team/x.txt"]) {
    const out = mask("ENOENT: open " + text);
    assert.match(out, /<path>/, text + " -> " + out);
    assert.doesNotMatch(out, /fileserver|team/, text + " -> " + out);
  }
  // a quoted drive path is still one path, and a doubled backslash inside a relative one is not a share
  assert.equal(mask(JSON.stringify(["C:", "work", "x.txt"].join(BS))), '"<path>"');
  assert.equal(mask(["test", "x.test.js"].join(BS + BS)), ["test", "x.test.js"].join(BS));
});

test("a test's name keeps a word that is also the user name, as \"runner\" on GitHub's machines; folders are masked in it, and the error text is masked in full", (t) => {
  t.mock.method(os, "userInfo", () => ({ username: "runner" }));
  const mask = require("../scripts/tests/ci").masker(ROOT);
  assert.equal(mask.testName("npm test goes through the runner"), "npm test goes through the runner");
  assert.equal(mask.testName(path.join(ROOT, "test", "x.test.js")), "<repo>" + path.sep + path.join("test", "x.test.js"));
  assert.equal(mask("not found for runner"), "not found for <user>");
  t.mock.restoreAll();
  const user = os.userInfo().username, word = "goes through the " + user;
  const r = ci(t, { "named.test.js": counted("named", "test(" + JSON.stringify(word) + ", () => { if (mark() < 2) throw new Error(" + JSON.stringify("no " + user + " here") + "); });") });
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.record.tests.map((x) => [x.name, x.error, x.second]), [[word, user.length > 2 ? "no <user> here" : "no " + user + " here", "passed"]]);
});

test("test.yml runs test:ci and keeps the record of a test job for 90 days", () => {
  const yml = fs.readFileSync(path.join(ROOT, ".github", "workflows", "test.yml"), "utf8").replace(/\r/g, "");
  assert.match(yml, /run: npm run test:ci "--" --record "\$\{\{ runner\.temp \}\}\/first-try\.json"\n        if: matrix\.shard != 0/);
  assert.match(yml, /name: first-try-\$\{\{ matrix\.os \}\}-\$\{\{ matrix\.shard \}\}-\$\{\{ github\.run_attempt \}\}/);
  assert.match(yml, /if: always\(\) && matrix\.shard != 0/);
  assert.match(yml, /if-no-files-found: ignore\n          retention-days: 90/);
});
