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
  delete env.BYX_TEST_RUN_MINUTES; delete env.BYX_TEST_MEMORY_MAX;      // a case that wants a limit gives it
  const pids = [];
  t.after(() => { for (const p of pids) { try { process.kill(p, "SIGKILL"); } catch { /* gone */ } } fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });      // Windows: a process just killed can hold its folder for a moment
  const run = (...args) => cp.spawnSync(process.execPath, [RUNNER, ...args, file], { cwd: dir, env, encoding: "utf8", timeout: 90000 });
  const start = () => { const c = cp.spawn(process.execPath, [RUNNER, file], { cwd: dir, env, stdio: "ignore" }); pids.push(c.pid); c.done = new Promise((r) => c.once("exit", (code, signal) => r({ code, signal }))); return c; };
  const noted = async () => { await until(() => fs.existsSync(note), "the sample started"); const n = JSON.parse(fs.readFileSync(note, "utf8")); pids.push(n.pid); return n; };
  return { dir, parent, file, env, pids, run, start, noted, left: () => fs.readdirSync(parent) };
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
async function until(fn, what) { for (let i = 0; i < 600; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail("timed out waiting: " + what); }
const gonePid = () => cp.spawnSync(process.execPath, ["-e", ""]).pid;

const SLOW = sample("await new Promise((r) => setTimeout(r, 5000));");      // outlives the timeout below, then lets its process end
for (const [name, source, args] of [["passing", PASS, []], ["failing", FAIL, []], ["timed-out", SLOW, ["--test-timeout=1500"]]]) {
  test("a " + name + " run leaves no run folder and exits as node --test does, with the guard watching", (t) => {
    const s = setup(t, source);
    s.env.BYX_TEST_RUN_MINUTES = "10"; s.env.BYX_TEST_MEMORY_MAX = "4G";      // given, so the guard is on in CI too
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

test("a run past BYX_TEST_RUN_MINUTES is stopped: exit 124, the limit and its setting named, nothing left", { timeout: 150000 }, async (t) => {
  const s = setup(t, HANG);
  s.env.BYX_TEST_RUN_MINUTES = "0.05";
  const r = s.run();
  assert.equal(r.status, 124, r.stdout + r.stderr);
  assert.match(r.stderr, /time limit of 0\.05 minutes.*BYX_TEST_RUN_MINUTES/);
  const n = await s.noted();
  await until(() => !alive(n.pid), "the sample is gone");
  assert.deepEqual(s.left(), []);
});

// the sample starts a child that leaves a detached grandchild behind, and the child grows past the cap
const GROW = sample(`const cp = require("child_process");
  const grow = "const cp = require('child_process'); const g = cp.spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });"
    + "require('fs').writeFileSync(process.env.SAMPLE_NOTE + '.pids', JSON.stringify([process.pid, g.pid])); const held = [];"
    + "setTimeout(() => { setInterval(() => { if (held.length < 12) held.push(Buffer.alloc(64 << 20, 1)); }, 100); }, 2000);";
  cp.spawn(process.execPath, ["-e", grow], { stdio: "ignore" });
  await new Promise(() => setInterval(() => {}, 1000));`);

test("a run over BYX_TEST_MEMORY_MAX is stopped: exit 137, the cap and the largest process named, the detached grandchild gone too", { skip: WIN && "Windows gets a heap limit per process instead", timeout: 150000 }, async (t) => {
  const s = setup(t, GROW);
  s.env.BYX_TEST_MEMORY_MAX = "500M";
  const r = s.run();
  assert.equal(r.status, 137, r.stdout + r.stderr);
  assert.match(r.stderr, /over the memory cap of 500 MB.*BYX_TEST_MEMORY_MAX/);
  assert.match(r.stderr, /Largest process: pid \d+, \d+ MB: .*node/);
  const n = await s.noted(), pids = JSON.parse(fs.readFileSync(s.env.SAMPLE_NOTE + ".pids", "utf8"));
  s.pids.push(...pids);
  await until(() => [n.pid, ...pids].every((p) => !alive(p)), "the whole tree is gone");
  assert.deepEqual(s.left(), []);
});

test("a setting that cannot be read stops the run and says so", (t) => {
  const s = setup(t, PASS);
  s.env.BYX_TEST_MEMORY_MAX = "lots";
  const r = s.run();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /BYX_TEST_MEMORY_MAX=lots cannot be read/);
  assert.equal(fs.existsSync(s.env.SAMPLE_NOTE), false, "no test ran");
});

// its parent ends after 15 s, so the helper belongs to nobody the runner started: it is known only because it was seen under its parent
const ORPHAN = sample(`const cp = require("child_process");
  const mid = "const g = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' }); g.unref();"
    + "require('fs').writeFileSync(process.env.SAMPLE_NOTE + '.pids', JSON.stringify([process.pid, g.pid])); setTimeout(() => process.exit(0), 15000);";
  cp.spawn(process.execPath, ["-e", mid], { stdio: "ignore" });
  await new Promise(() => setInterval(() => {}, 1000));`);

test("a detached helper whose parent has ended is stopped with the run", { skip: WIN && "taskkill follows parents only", timeout: 150000 }, async (t) => {
  const s = setup(t, ORPHAN);
  s.env.BYX_TEST_RUN_MINUTES = "0.5";
  const runner = s.start(), n = await s.noted(), file = s.env.SAMPLE_NOTE + ".pids";
  await until(() => fs.existsSync(file) && fs.readFileSync(file, "utf8"), "the helper started");
  const [mid, helper] = JSON.parse(fs.readFileSync(file, "utf8"));
  s.pids.push(mid, helper);
  await until(() => !alive(mid), "the helper's parent ended");
  assert.ok(alive(helper), "the helper outlives its parent");
  assert.equal((await runner.done).code, 124);
  await until(() => !alive(helper) && !alive(n.pid), "the helper and the test are gone");
  assert.deepEqual(s.left(), []);
});

test("the limits: 30 minutes (60 on macOS, 90 on Windows); Linux half the memory within 4 to 8 GB, macOS three quarters; off in CI unless set; 0 or off switches one off", () => {
  const { limits } = require("../scripts/tests/guard"), GB = 2 ** 30;
  const linux = (gb) => limits({}, "linux", gb * GB).memBytes / GB;
  assert.deepEqual(limits({}, "linux", 32 * GB), { timeMs: 30 * 60000, memBytes: 8 * GB, heapMB: 0 });
  assert.deepEqual([2, 4, 6, 8, 12, 16, 64].map(linux), [2, 4, 4, 4, 6, 8, 8], "never under 4 GB, never over the machine's memory");
  // macOS has only added-up resident sizes: a healthy run was measured at 3.0 GB on 8 GB and took 1789 s
  assert.deepEqual(limits({}, "darwin", 8 * GB), { timeMs: 60 * 60000, memBytes: 6 * GB, heapMB: 0 });
  assert.deepEqual(limits({}, "darwin", 32 * GB), { timeMs: 60 * 60000, memBytes: 24 * GB, heapMB: 0 });
  assert.deepEqual(limits({}, "win32", 32 * GB), { timeMs: 90 * 60000, memBytes: 0, heapMB: 2048 });
  for (const os_ of ["linux", "darwin", "win32"]) assert.deepEqual(limits({ CI: "true" }, os_, 32 * GB), { timeMs: 0, memBytes: 0, heapMB: 0 });
  assert.deepEqual(limits({ CI: "true", BYX_TEST_RUN_MINUTES: "5", BYX_TEST_MEMORY_MAX: "6G" }, "linux", 32 * GB), { timeMs: 300000, memBytes: 6 * GB, heapMB: 0 });
  assert.deepEqual(limits({ BYX_TEST_RUN_MINUTES: "off", BYX_TEST_MEMORY_MAX: "0" }, "linux", 32 * GB), { timeMs: 0, memBytes: 0, heapMB: 0 });
  assert.throws(() => limits({ BYX_TEST_RUN_MINUTES: "half an hour" }, "linux", GB), /BYX_TEST_RUN_MINUTES/);
  assert.throws(() => limits({ BYX_TEST_MEMORY_MAX: "6000" }, "linux", GB), /BYX_TEST_MEMORY_MAX/);
});

test("with CI set and no setting, the run says once that the guard is off; with a setting it does not", (t) => {
  const s = setup(t, PASS);
  s.env.CI = "true";
  const off = s.run();
  assert.equal(off.status, 0, off.stdout + off.stderr);
  assert.equal(off.stderr.match(/CI is set, so the time limit and the memory cap are off/g).length, 1, off.stderr);
  s.env.BYX_TEST_RUN_MINUTES = "10";
  assert.doesNotMatch(s.run().stderr, /CI is set/);
  delete s.env.CI; delete s.env.BYX_TEST_RUN_MINUTES;
  assert.doesNotMatch(s.run().stderr, /CI is set/);
});

test("Linux: resident sizes over the cap do not stop a run whose memory, shared pages counted once, is under it", () => {
  const { usage } = require("../scripts/tests/guard"), MB = 2 ** 20;
  const procs = [1, 2, 3, 4].map((pid) => ({ pid, rss: 300 * MB }));      // 1200 MB added up, most of it the same pages
  let reads = 0;
  const shared = (p) => { reads++; return 100 * MB; };
  assert.deepEqual(usage(procs, 1000 * MB, "linux", shared), { used: 400 * MB, over: false, confirmed: true, unknown: false });
  assert.equal(usage(procs, 1000 * MB, "linux", (p) => 280 * MB).over, true, "over the cap that way too: stopped");
  reads = 0;
  assert.deepEqual(usage(procs, 2000 * MB, "linux", shared), { used: 1200 * MB, over: false, confirmed: false, unknown: false });
  assert.equal(reads, 0, "under the cap nothing more is read");
  // one process that cannot be read counts with its resident size; one that has ended counts nothing
  assert.equal(usage(procs, 1000 * MB, "linux", (p) => (p.pid === 1 ? null : p.pid === 2 ? 0 : 100 * MB)).used, 500 * MB);
  // none can be read: there is nothing to confirm with, so the caller switches the cap off instead of stopping
  assert.deepEqual(usage(procs, 1000 * MB, "linux", () => null), { used: 1200 * MB, over: false, confirmed: false, unknown: true });
  // macOS has the resident sizes only
  assert.deepEqual(usage(procs, 1000 * MB, "darwin", shared), { used: 1200 * MB, over: true, confirmed: false, unknown: false });
});

test("Linux: over the cap on resident sizes, shared pages are counted again after the wait, or at once when the sizes grew by a tenth of the cap", () => {
  const { recount } = require("../scripts/tests/guard"), GB = 2 ** 30, cap = 8 * GB;
  assert.equal(recount(1000, 9 * GB, { after: 0, rss: 0 }, cap), true, "the first time");
  const last = { after: 6000, rss: 9 * GB };
  assert.equal(recount(2000, 9 * GB, last, cap), false, "nothing grew: wait");
  assert.equal(recount(2000, 9.7 * GB, last, cap), false, "grew by less than a tenth of the cap");
  assert.equal(recount(2000, 9.9 * GB, last, cap), true, "grew by more: now");
  assert.equal(recount(6000, 9 * GB, last, cap), true, "the wait is over");
});

test("a stop whose second or third look at the processes fails still kills what it had frozen", { skip: WIN && "no SIGSTOP on Windows" }, async (t) => {
  const { killTree } = require("../scripts/tests/guard");
  for (const failAt of [2, 3]) {
    const kids = [1, 2].map(() => cp.spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }));
    t.after(() => { for (const k of kids) k.kill("SIGKILL"); });
    const ended = kids.map((k) => new Promise((r) => k.once("exit", (code, signal) => r(signal))));
    let reads = 0;
    const read = () => { if (++reads === failAt) throw new Error("ps timed out"); return reads; };
    // the first look shows one process, later ones both
    const update = (n) => kids.slice(0, n === 1 ? 1 : 2).map((k) => ({ pid: k.pid }));
    assert.throws(() => killTree(update, "darwin", read), /ps timed out/);
    // frozen by then: the first process at look 2, both at look 3. A stopped process that was not killed would never end.
    const frozen = failAt === 2 ? 1 : 2;
    assert.deepEqual(await Promise.all(ended.slice(0, frozen)), Array(frozen).fill("SIGKILL"), "fail at look " + failAt);
    if (frozen === 1) { assert.equal(kids[1].signalCode, null, "a process never seen is not touched"); kids[1].kill("SIGKILL"); await ended[1]; }
  }
});

test("a stop whose first look at the processes fails kills nothing from memory, and the message says only what was done", { skip: WIN && "no SIGSTOP on Windows" }, async (t) => {
  const { killTree } = require("../scripts/tests/guard");
  const kid = cp.spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  t.after(() => kid.kill("SIGKILL"));
  let error = null;
  try { killTree(() => [{ pid: kid.pid }], "darwin", () => { throw new Error("ps timed out"); }); } catch (e) { error = e; }
  assert.match(error.message, /ps timed out/);
  assert.equal(error.frozenKilled, 0);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(kid.signalCode, null, "seen in an earlier look, not frozen now: not touched");
  assert.equal(kid.exitCode, null);
});

test("the message of a stop that did not go through: Windows names node --test only, elsewhere the frozen processes too, never that anything ended", () => {
  const { stopTrouble } = require("../scripts/tests/guard");
  const win = stopTrouble(false, "taskkill gave code 1"), none = stopTrouble(true, "ps timed out", 0), some = stopTrouble(true, "ps timed out", 3);
  assert.match(win, /could not be stopped \(taskkill gave code 1\): a kill was sent to node --test itself only\. Processes the run started may still be running\./);
  assert.match(none, /\(ps timed out\): a kill was sent to node --test, and to nothing else\./);
  assert.match(some, /a kill was sent to node --test and to the 3 processes already frozen\./);
  assert.match(stopTrouble(true, "x", 1), /the 1 process already frozen/);
  for (const m of [win, none, some]) { assert.doesNotMatch(m, /\bended\b|every process/); assert.match(m, /may still be running/); }
});

test("Linux: the page size comes from the system, and a process's own size is read with it", { skip: process.platform !== "linux" && "reads /proc" }, () => {
  const { pageSize, readTable } = require("../scripts/tests/guard");
  assert.equal(pageSize(), Number(cp.execFileSync("getconf", ["PAGESIZE"], { encoding: "utf8" })));
  const mine = readTable().get(process.pid), real = process.memoryUsage.rss();
  assert.equal(mine.ppid, process.ppid);
  assert.ok(mine.rss > real / 2 && mine.rss < real * 2, mine.rss + " against " + real);
});

test("macOS: the lines of ps are read into pid, parent, size, start and command", () => {
  const { parsePs } = require("../scripts/tests/guard");
  const table = parsePs([
    "    1     0  20508 Fri Dec 25 13:50:08 2026     /sbin/launchd",
    "  412     1 148480 Sat Dec  5 09:01:59 2026     /Applications/Some Browser.app/Contents/MacOS/Some Browser --headless=new --user-data-dir=/tmp/x y",
    "17237 17236  57064 Fri Dec 25 14:54:11 2026     node --test --test-timeout=180000 test/*.test.js",
    "17301 17237      0 Fri Dec 25 14:54:30 2026     (node)",
    "not a line of ps",
    "",
  ].join("\n"));
  assert.deepEqual([...table.keys()], [1, 412, 17237, 17301]);
  assert.deepEqual(table.get(412), { ppid: 1, start: "Sat Dec  5 09:01:59 2026", rss: 148480 * 1024, command: "/Applications/Some Browser.app/Contents/MacOS/Some Browser --headless=new --user-data-dir=/tmp/x y" });
  assert.deepEqual(table.get(17301), { ppid: 17237, start: "Fri Dec 25 14:54:30 2026", rss: 0, command: "(node)" });
  assert.equal(table.get(17237).ppid, 17236);
});

test("Windows: the heap limit goes into NODE_OPTIONS and keeps what is there", () => {
  const { nodeOptions } = require("../scripts/tests/guard");
  assert.equal(nodeOptions("--test-shard=1/4", 2048), "--test-shard=1/4 --max-old-space-size=2048");
  assert.equal(nodeOptions(undefined, 2048), "--max-old-space-size=2048");
  assert.equal(nodeOptions("--max_old_space_size=512", 2048), "--max_old_space_size=512");
  assert.equal(nodeOptions("--test-shard=1/4", 0), "--test-shard=1/4");
});

test("a re-parented process stays counted, a reused pid and the runner do not", () => {
  const { tracker } = require("../scripts/tests/guard");
  const p = (ppid, start) => ({ ppid, start, rss: 1 }), ids = (procs) => procs.map((x) => x.pid).sort();
  const update = tracker(10, 5);
  assert.deepEqual(ids(update(new Map([[5, p(1, "r")], [10, p(5, "a")], [11, p(10, "b")], [12, p(11, "c")], [20, p(1, "z")]]))), [10, 11, 12]);
  assert.deepEqual(ids(update(new Map([[10, p(5, "a")], [12, p(1, "c")], [11, p(1, "new")]]))), [10, 12]);
});

test("npm test goes through the runner, with the parity tests and the 180 s timeout", () => {
  assert.equal(require("../package.json").scripts.test, 'node scripts/run-tests.js --test-timeout=180000 "test/*.test.js" "test/parity/*.test.js"');
});

test("no test makes a temp folder at a fixed /tmp path outside test/helpers/short-tmp.js", () => {
  const found = fs.readdirSync(__dirname, { recursive: true }).map(String).filter((f) => /\.(js|ts)$/.test(f) && !f.includes("node_modules") && path.basename(f) !== "short-tmp.js")
    .filter((f) => /mkdtemp\w*\(\s*(path\.(posix\.)?join\(\s*)?["'`]\/tmp/.test(fs.readFileSync(path.join(__dirname, f), "utf8")));
  assert.deepEqual(found, []);
});
