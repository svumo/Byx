"use strict";
// npm run test:fast and test:slow (scripts/tests/tier.js): the slow list, the split of the suite, and the check on a slow test.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const cp = require("node:child_process");
const { split, choose, slowList, LIMIT_MS } = require("../scripts/tests/tier");
const { suite, GUARDS, SECURITY } = require("../scripts/tests/suite");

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

test("test:fast also runs every security test, slow or not; test:slow runs every slow file", () => {
  const { files } = suite(ROOT), list = slowList(ROOT), fast = choose("fast", files, list), slow = choose("slow", files, list);
  for (const f of [...GUARDS, ...SECURITY]) { assert.ok(files.includes(f), f + " exists"); assert.ok(fast.run.includes(f), f + " is in test:fast"); }
  assert.ok(SECURITY.some((f) => Object.hasOwn(list, f)), "some of them are on the slow list");
  assert.deepEqual([...fast.run, ...fast.left].sort(), files);
  assert.deepEqual(slow.run, split(files, list).slow);
  assert.deepEqual(fast.left, slow.run.filter((f) => !SECURITY.includes(f)));
});

test("every test that docs/SECURITY-FIXES.md names as proof of a fix runs in test:fast", () => {
  const { files } = suite(ROOT), fast = choose("fast", files, slowList(ROOT)).run;
  const named = [...new Set(fs.readFileSync(path.join(ROOT, "docs", "SECURITY-FIXES.md"), "utf8").match(/test\/[\w./-]+\.test\.js/g))].filter((f) => files.includes(f));
  assert.ok(named.length > 10, "the document names its tests");
  assert.deepEqual(named.filter((f) => !fast.includes(f)), [], "add these to SECURITY in scripts/tests/suite.js");
});

const WIN = process.platform === "win32";
/** a small repo with the scripts and one test file; its temp folders and run folders stay inside it */
function sampleRepo(t, source, limit) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-tier-t-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  fs.cpSync(path.join(ROOT, "scripts"), path.join(dir, "scripts"), { recursive: true });
  for (const d of ["test", "tmp", "runs"]) fs.mkdirSync(path.join(dir, d));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ scripts: { test: 'node scripts/run-tests.js --test-timeout=180000 "test/*.test.js"' } }));
  fs.writeFileSync(path.join(dir, "test", "sample.test.js"), 'const test = require("node:test"), fs = require("fs");\n' + source);
  const tmp = path.join(dir, "tmp");
  const env = { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp, BYX_TEST_RUN_PARENT: path.join(dir, "runs"), BYX_TEST_FAST_LIMIT_MS: String(limit) };
  delete env.NODE_TEST_CONTEXT; delete env.NODE_OPTIONS; delete env.BYX_TEST_RUN_MINUTES; delete env.BYX_TEST_MEMORY_MAX;
  return { dir, env, tier: path.join(dir, "scripts", "tests", "tier.js"), left: () => [...fs.readdirSync(tmp), ...fs.readdirSync(path.join(dir, "runs"))] };
}
// the limit is set for each case, far from what the sample takes, so that no case races the clock of a busy machine
function fastRun(t, source, limit, ...args) {
  const s = sampleRepo(t, source, limit);
  const r = cp.spawnSync(process.execPath, [s.tier, "fast", ...args], { cwd: s.dir, env: s.env, encoding: "utf8", timeout: 170000 });
  assert.deepEqual(s.left(), [], "no temp folder and no run folder is left");
  return r;
}
const sleep = (ms) => "new Promise((r) => setTimeout(r, " + ms + "))";

test("a slow test fails the fast tier and is named with its file and time", (t) => {
  const r = fastRun(t, 'test("sleeps too long", () => ' + sleep(1500) + ");", 1000);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /\d\.\d s  test\/sample\.test\.js  "sleeps too long"/);
  assert.match(r.stderr, /test\/slow-tests\.json/);
  assert.match(r.stdout, /test:fast: 1 of 1 test files\. 0 left out, listed by: npm run test:fast -- --list/);
  assert.match(r.stdout, /BYX_TEST_FAST_LIMIT_MS is set, so a test is called slow over 1 s, not \d s\./);
});

test("a test that is slow in the full run and once alone passes on its second run alone", (t) => {
  const r = fastRun(t, 'test("slow twice", () => { fs.appendFileSync("seen", "x"); if (fs.readFileSync("seen", "utf8").length < 3) return ' + sleep(6500) + "; });", 6000);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Running the file again/);
});

test("a test under the limit does not fail, and is not run again", (t) => {
  const r = fastRun(t, 'test("a second and a half", () => ' + sleep(1500) + ");", 120000);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /Running the file again/);
});

test("a test with subtests is judged by its own time: many small subtests are not one slow test", (t) => {
  const body = 'test("many", async (t) => { for (const n of [1, 2, 3]) await t.test("part " + n, () => ' + sleep(1200) + "); });";
  const s = sampleRepo(t, body, 0), out = path.join(s.dir, "times.jsonl");
  const { pathToFileURL } = require("node:url");
  const r = cp.spawnSync(process.execPath, ["--test", "--test-reporter=" + pathToFileURL(path.join(s.dir, "scripts", "tests", "times.js")).href, "--test-reporter-destination=" + out, path.join(s.dir, "test", "sample.test.js")], { cwd: s.dir, env: s.env, encoding: "utf8", timeout: 120000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const lines = fs.readFileSync(out, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((l) => !l.summary);
  assert.deepEqual(lines.map((l) => l.name), ["part 1", "part 2", "part 3", "many"]);
  const parts = lines.slice(0, 3).reduce((sum, l) => sum + l.ms, 0), many = lines[3].ms;
  assert.ok(parts >= 3500, "each part is timed: " + parts);
  assert.ok(many < parts, "the parent's time is without its parts: " + many + " against " + parts);
});

test("the times reporter on made-up events: own time per test, suites and skipped tests left out, files kept apart", async () => {
  const times = require("../scripts/tests/times");
  const ev = (type, name, file, nesting, ms, more = {}) => ({ type, data: { name, file, nesting, details: { duration_ms: ms, type: more.suite ? "suite" : "test" }, ...(more.skip ? { skip: true } : {}) } });
  async function* source() {
    yield ev("test:start", "x", "a", 0, 0);
    yield ev("test:pass", "a1", "a", 1, 1000);
    yield ev("test:pass", "other file", "b", 0, 50);
    yield ev("test:fail", "a2", "a", 1, 2000);
    yield ev("test:pass", "parent", "a", 0, 3100);
    yield ev("test:pass", "alone", "a", 0, 400);
    yield ev("test:pass", "in suite", "a", 1, 700);
    yield ev("test:pass", "suite", "a", 0, 700, { suite: true });
    yield ev("test:pass", "skipped", "a", 0, 0, { skip: true });
    yield ev("test:pass", "side by side 1", "a", 1, 900);
    yield ev("test:pass", "side by side 2", "a", 1, 900);
    yield ev("test:pass", "short parent", "a", 0, 1000);
  }
  const got = [];
  for await (const line of times(source())) { const l = JSON.parse(line); got.push([l.name, l.ms, l.ok]); }
  assert.deepEqual(got, [["a1", 1000, true], ["other file", 50, true], ["a2", 2000, false], ["parent", 100, true], ["alone", 400, true], ["in suite", 700, true],
    ["side by side 1", 900, true], ["side by side 2", 900, true], ["short parent", 0, true]]);
});

test("the times reporter names a suite that failed by itself, without a time, and passes the counts on", async () => {
  const times = require("../scripts/tests/times");
  const suite = (name, failureType, more = {}) => ({ type: "test:fail", data: { name, file: "a", nesting: 0, details: { duration_ms: 9999, type: "suite", error: { failureType, cause: new Error("boom\nmore") } }, ...more } });
  async function* source() {
    yield suite("its hook threw", "hookFailed");
    yield suite("only a test in it failed", "subtestsFailed");
    yield suite("to do", "hookFailed", { todo: true });
    yield { type: "test:summary", data: { file: "a", success: false, counts: { failed: 1, cancelled: 2 } } };
    yield { type: "test:summary", data: { success: true, counts: { failed: 0, cancelled: 0 } } };
  }
  const got = [];
  for await (const line of times(source())) got.push(JSON.parse(line));
  assert.deepEqual(got, [{ name: "its hook threw", file: "a", suite: true, ok: false, error: "boom" }, { name: "to do", file: "a", suite: true, ok: false, error: "boom", todo: true },
    { summary: true, file: "a", ok: false, failed: 3 }, { summary: true, ok: true, failed: 0 }]);
});

test("--list names the files a tier runs and leaves out, and runs nothing", (t) => {
  const r = fastRun(t, 'test("ran", () => fs.writeFileSync("ran.txt", ""));', 1000, "--list");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /test:fast: 1 of 1 test files\. 0 left out:\n  run   test\/sample\.test\.js/);
});

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
async function until(fn, what) { for (let i = 0; i < 1200; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail("timed out waiting: " + what); }

for (const tier of ["fast", "slow"]) {
  test("SIGTERM to test:" + tier + " alone (not its group) stops the run: no process, no run folder and no temp folder is left", { skip: WIN && "Windows has no SIGTERM to send to one process", timeout: 120000 }, async (t) => {
    const s = sampleRepo(t, 'test("hangs", async () => { fs.writeFileSync("pid", String(process.pid)); await new Promise(() => setInterval(() => {}, 1000)); });', 1000);
    if (tier === "slow") fs.writeFileSync(path.join(s.dir, "test", "slow-tests.json"), JSON.stringify({ "test/sample.test.js": "hangs" }));
    const wrapper = cp.spawn(process.execPath, [s.tier, tier], { cwd: s.dir, env: s.env, stdio: "ignore" });
    const done = new Promise((r) => wrapper.once("exit", (code, signal) => r({ code, signal })));
    let pid = 0;
    t.after(() => { for (const p of [wrapper.pid, pid]) { try { process.kill(p, "SIGKILL"); } catch { /* gone */ } } });
    const note = path.join(s.dir, "pid");
    await until(() => fs.existsSync(note) && fs.readFileSync(note, "utf8"), "the sample started");
    pid = Number(fs.readFileSync(note, "utf8"));
    assert.ok(s.left().some((f) => f.startsWith("byxr-")), "the run folder is there while it runs");
    wrapper.kill("SIGTERM");
    assert.deepEqual(await done, { code: 143, signal: null });
    await until(() => !alive(pid), "the test process is gone");
    assert.deepEqual(s.left(), []);
  });
}
