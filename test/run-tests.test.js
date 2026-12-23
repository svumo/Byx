"use strict";
// scripts/run-tests.js (what npm test calls): one temp folder per run, removed at the end, leftovers of killed runs cleared at the next start.
// Every case gives the runner its own parent folder and its own sample test files, outside test/, so the suite never picks them up.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const cp = require("node:child_process");

const RUNNER = path.join(__dirname, "..", "scripts", "run-tests.js");
const WIN = process.platform === "win32";
const NO_SIGNALS = WIN && "Windows has no SIGINT or SIGTERM to send to one process; Ctrl+C goes through the console";

// each sample notes where it ran and leaves a temp folder behind
const sample = (body) => `const test = require("node:test"), fs = require("fs"), os = require("os"), path = require("path");
test("sample", async () => {
  const left = fs.mkdtempSync(path.join(os.tmpdir(), "left-behind-"));
  fs.writeFileSync(process.env.SAMPLE_NOTE + ".tmp", JSON.stringify({ pid: process.pid, left, run: process.env.BYX_TEST_RUN_DIR, base: process.env.BYX_TEST_BASE_TMP }));
  fs.renameSync(process.env.SAMPLE_NOTE + ".tmp", process.env.SAMPLE_NOTE);
  ${body}
});`;
const PASS = sample(""), FAIL = sample('throw new Error("boom");'), HANG = sample("await new Promise(() => setInterval(() => {}, 1000));");

function setup(t, source) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-runner-t-")), parent = path.join(dir, "p"), note = path.join(dir, "note.json"), file = path.join(dir, "sample.test.js");
  fs.mkdirSync(parent); fs.writeFileSync(file, source);
  const env = { ...process.env, BYX_TEST_RUN_PARENT: parent, SAMPLE_NOTE: note };
  delete env.NODE_TEST_CONTEXT;      // or the inner node --test would not really run
  delete env.NODE_OPTIONS;           // CI passes --test-shard this way, which would leave the one sample out
  const pids = [];
  t.after(() => { for (const p of pids) { try { process.kill(p, "SIGKILL"); } catch { /* gone */ } } fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });      // Windows: a process just killed can hold its folder for a moment
  const run = (...args) => cp.spawnSync(process.execPath, [RUNNER, ...args, file], { cwd: dir, env, encoding: "utf8", timeout: 60000 });
  const start = () => { const c = cp.spawn(process.execPath, [RUNNER, file], { cwd: dir, env, stdio: "ignore" }); pids.push(c.pid); c.done = new Promise((r) => c.once("exit", (code, signal) => r({ code, signal }))); return c; };
  const noted = async () => { await until(() => fs.existsSync(note), "the sample started"); const n = JSON.parse(fs.readFileSync(note, "utf8")); pids.push(n.pid); return n; };
  return { dir, parent, file, env, pids, run, start, noted, left: () => fs.readdirSync(parent) };
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
async function until(fn, what) { for (let i = 0; i < 600; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail("timed out waiting: " + what); }
const gonePid = () => cp.spawnSync(process.execPath, ["-e", ""]).pid;

const SLOW = sample("await new Promise((r) => setTimeout(r, 5000));");      // outlives the timeout below, then lets its process end
for (const [name, source, args] of [["passing", PASS, []], ["failing", FAIL, []], ["timed-out", SLOW, ["--test-timeout=1500"]]]) {
  test("a " + name + " run leaves no run folder and exits as node --test does", (t) => {
    const s = setup(t, source);
    const plain = cp.spawnSync(process.execPath, ["--test", ...args, s.file], { cwd: s.dir, env: { ...s.env, TMPDIR: s.dir, TMP: s.dir, TEMP: s.dir }, encoding: "utf8", timeout: 60000 });
    fs.rmSync(s.env.SAMPLE_NOTE, { force: true });
    const r = s.run(...args);
    assert.equal(r.status, plain.status, r.stdout + r.stderr);
    assert.equal(r.status === 0, name === "passing");
    const n = JSON.parse(fs.readFileSync(s.env.SAMPLE_NOTE, "utf8"));
    assert.match(path.basename(n.run), /^byxr-\d+-[A-Za-z0-9]{6}$/);
    assert.equal(path.dirname(n.left), n.run, "the sample's temp folder was inside the run folder");
    assert.ok(n.base, "the original temp folder is passed on");
    assert.deepEqual(s.left(), []);
  });
}

for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) {
  test(signal + " to the runner stops the tests, removes the run folder and exits " + code, { skip: NO_SIGNALS, timeout: 60000 }, async (t) => {
    const s = setup(t, HANG), runner = s.start(), n = await s.noted();
    runner.kill(signal);
    assert.equal((await runner.done).code, code);
    assert.deepEqual(s.left(), []);
    await until(() => !alive(n.pid), "the test file process is gone");
  });
}

test("runner and child killed outright: the folder stays, and the next run removes it", { timeout: 60000 }, async (t) => {
  const s = setup(t, HANG), runner = s.start(), n = await s.noted();
  const child = Number(fs.readFileSync(path.join(n.run, "child.pid"), "utf8"));
  runner.kill("SIGKILL"); await runner.done;
  for (const p of [child, n.pid]) { try { process.kill(p, "SIGKILL"); } catch { /* went with its parent */ } }
  await until(() => !alive(child) && !alive(n.pid), "the child is gone");
  assert.deepEqual(s.left(), [path.basename(n.run)]);
  fs.writeFileSync(s.file, PASS);
  assert.equal(s.run().status, 0);
  assert.deepEqual(s.left(), []);
});

test("the start-up sweep removes only what is surely left over", (t) => {
  const s = setup(t, PASS), dead = gonePid();
  const make = (name, childPid) => { const d = path.join(s.parent, name); fs.mkdirSync(d); if (childPid) fs.writeFileSync(path.join(d, "child.pid"), String(childPid)); return d; };
  const old = new Date(Date.now() - 2 * 3600 * 1000);
  const keep = ["byxr-" + process.pid + "-aaaaaa", "byxr-" + dead + "-bbbbbb", "byxr-" + dead + "-cccccc", "byxr-" + dead + "-toolongname", "byxr-x-dddddd", "old-byxr-" + dead + "-eeeeee"];
  make(keep[0], dead);                  // runner alive
  make(keep[1], process.pid);           // child alive
  make(keep[2]);                        // no child pid yet, and new
  for (const k of keep.slice(3)) make(k, dead);      // names that do not match exactly
  const target = path.join(s.dir, "target"); fs.mkdirSync(target); fs.writeFileSync(path.join(target, "child.pid"), String(dead));
  const link = "byxr-" + dead + "-ffffff"; fs.symlinkSync(target, path.join(s.parent, link), "junction"); keep.push(link);
  fs.utimesSync(make("byxr-" + dead + "-gggggg"), old, old);      // no child pid, over an hour old
  make("byxr-" + dead + "-hhhhhh", dead);
  assert.equal(s.run().status, 0);
  assert.deepEqual(s.left().sort(), keep.sort());
  assert.ok(fs.existsSync(path.join(target, "child.pid")), "nothing behind the link was touched");
});

test("a run folder that cannot be removed is reported, and the exit code stays the suite's", { skip: (WIN || process.getuid() === 0) && "needs file permissions that stop a delete (not Windows, not root)" }, (t) => {
  const s = setup(t, sample('const d = path.join(left, "locked"); fs.mkdirSync(d); fs.writeFileSync(path.join(d, "f"), ""); fs.chmodSync(d, 0o500);'));
  const r = s.run();
  const n = JSON.parse(fs.readFileSync(s.env.SAMPLE_NOTE, "utf8"));
  fs.chmodSync(path.join(n.left, "locked"), 0o700);      // so the clean-up of this test can delete it
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stderr, /could not remove .*byxr-/);
  assert.match(r.stderr, /locked/);
});

test("the Chrome test profiles: on Windows two runs share one fixed folder outside the run folder, elsewhere they are inside it", (t) => {
  const helper = path.join(__dirname, "helpers", "chrome-dir.js");
  const s = setup(t, sample("fs.writeFileSync(process.env.SAMPLE_NOTE + '.chrome', require(" + JSON.stringify(helper) + ").TEST_CHROME_DIR);"));
  const once = () => { const r = s.run(); assert.equal(r.status, 0, r.stdout + r.stderr); return { run: JSON.parse(fs.readFileSync(s.env.SAMPLE_NOTE, "utf8")).run, chrome: fs.readFileSync(s.env.SAMPLE_NOTE + ".chrome", "utf8") }; };
  const a = once(), b = once();
  assert.notEqual(a.run, b.run);
  for (const r of [a, b]) assert.equal(r.chrome.startsWith(r.run + path.sep), !WIN, r.chrome);
  if (WIN) assert.equal(a.chrome, b.chrome);
});

test("short-tmp: inside the run folder while that path is short, otherwise /tmp", { skip: WIN && "tmux sockets: Linux and macOS only" }, (t) => {
  const { shortTmp } = require("./helpers/short-tmp");
  const saved = process.env.BYX_TEST_RUN_DIR, made = [];
  const make = (run) => { if (run === undefined) delete process.env.BYX_TEST_RUN_DIR; else process.env.BYX_TEST_RUN_DIR = run; const d = shortTmp("byxz-"); made.push(d); return path.dirname(d); };
  t.after(() => { if (saved === undefined) delete process.env.BYX_TEST_RUN_DIR; else process.env.BYX_TEST_RUN_DIR = saved; for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
  assert.equal(make(undefined), "/tmp", "run without the runner");
  const short = made[0];      // a real folder with a short path
  assert.equal(make(short), short);
  assert.equal(make("/tmp/" + "x".repeat(40)), "/tmp", "too long for a socket path");
});

test("npm test goes through the runner, with the parity tests and the 180 s timeout", () => {
  assert.equal(require("../package.json").scripts.test, 'node scripts/run-tests.js --test-timeout=180000 "test/*.test.js" "test/parity/*.test.js"');
});

test("no test makes a temp folder at a fixed /tmp path outside test/helpers/short-tmp.js", () => {
  const found = fs.readdirSync(__dirname, { recursive: true }).map(String).filter((f) => /\.(js|ts)$/.test(f) && !f.includes("node_modules") && path.basename(f) !== "short-tmp.js")
    .filter((f) => /mkdtemp\w*\(\s*(path\.(posix\.)?join\(\s*)?["'`]\/tmp/.test(fs.readFileSync(path.join(__dirname, f), "utf8")));
  assert.deepEqual(found, []);
});
