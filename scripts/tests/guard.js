"use strict";
// The runaway guard of scripts/run-tests.js: a time limit for the whole run and, on Linux and macOS, a memory cap for node --test and
// everything below it. Windows has no process-tree reading here: it gets a heap limit per Node process through NODE_OPTIONS instead.
//   BYX_TEST_RUN_MINUTES   the time limit (default 30, on Windows 90); 0 or off switches it off
//   BYX_TEST_MEMORY_MAX    a size such as 6G (default on Linux half the machine's memory, at most 8G; on macOS the machine's memory;
//                          on Windows the heap limit per process, 2G)
// With CI set, a limit is on only when its setting is given.
const fs = require("fs"), os = require("os"), cp = require("child_process");

const GB = 2 ** 30, MB = 2 ** 20;
const EXIT = { time: 124, memory: 137 };
const HEAP_FLAG = /--max[-_]old[-_]space[-_]size/;

const isOff = (v) => /^(0|off)$/i.test(v);
function minutes(v) {
  if (isOff(v)) return 0;
  if (!/^\d+(\.\d+)?$/.test(v)) throw new Error("BYX_TEST_RUN_MINUTES=" + v + " cannot be read: give a number of minutes, or 0 or off");
  return Number(v);
}
function size(v) {
  if (isOff(v)) return 0;
  const m = /^(\d+(?:\.\d+)?)\s*([KMG])i?B?$/i.exec(v);
  if (!m) throw new Error("BYX_TEST_MEMORY_MAX=" + v + " cannot be read: give a size such as 6G or 800M, or 0 or off");
  return Math.round(Number(m[1]) * { K: 1024, M: MB, G: GB }[m[2].toUpperCase()]);
}

/** { timeMs, memBytes (Linux, macOS), heapMB (Windows) }; 0 = no limit. Throws on a setting that cannot be read. */
function limits(env, platform = process.platform, totalmem = os.totalmem()) {
  const given = (k) => (env[k] || "").trim();
  const ci = !!env.CI && !/^(0|false)$/i.test(env.CI), win = platform === "win32";
  const t = given("BYX_TEST_RUN_MINUTES"), m = given("BYX_TEST_MEMORY_MAX");
  const mins = t ? minutes(t) : ci ? 0 : win ? 90 : 30;
  // macOS adds up resident sizes with nothing to confirm them (shared pages are counted once per process), and a whole run measured there
  // peaked at 3.0 GB on a 4-core machine with 8 GB, which is over 70% of half its memory: so the cap is the machine's memory
  const mem = m ? size(m) : ci ? 0 : win ? 2 * GB : platform === "darwin" ? totalmem : Math.min(Math.floor(totalmem / 2), 8 * GB);
  return { timeMs: Math.round(mins * 60000), memBytes: win ? 0 : mem, heapMB: win ? Math.floor(mem / MB) : 0 };
}

/** NODE_OPTIONS with a heap limit added; what it already holds stays (CI passes --test-shard this way) */
function nodeOptions(existing, heapMB) {
  const old = existing || "";
  if (!heapMB || HEAP_FLAG.test(old)) return old;
  return (old ? old + " " : "") + "--max-old-space-size=" + heapMB;
}

const PS = ["/bin/ps", ["-A", "-ww", "-o", "pid=,ppid=,rss=,lstart=,command="]];
const psOptions = () => ({ encoding: "utf8", env: { ...process.env, LC_ALL: "C" }, maxBuffer: 64 * MB });
function parsePs(out) {
  const table = new Map();
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s+(.*)$/.exec(line);
    if (m) table.set(Number(m[1]), { ppid: Number(m[2]), start: m[4], rss: Number(m[3]) * 1024, command: m[5] });
  }
  return table;
}

/** pid -> { ppid, start, rss (bytes), command? } of every process we can see */
function readTable(platform = process.platform) {
  const table = new Map();
  if (platform === "linux") {
    for (const name of fs.readdirSync("/proc")) {
      if (!/^\d+$/.test(name)) continue;
      try {
        const stat = fs.readFileSync("/proc/" + name + "/stat", "utf8");
        const f = stat.slice(stat.lastIndexOf(")") + 2).split(" ");      // from field 3, the state
        table.set(Number(name), { ppid: Number(f[1]), start: f[19], rss: Number(f[21]) * 4096 });
      } catch { /* gone */ }
    }
  } else if (platform === "darwin") {
    return parsePs(cp.execFileSync(...PS, psOptions()));
  }
  return table;
}

/**
 * The same for the once-a-second look, without holding the runner up: on macOS the table comes from ps, which can take seconds on a slow
 * or busy machine, and a runner that waits for it cannot answer a signal.
 */
function readTableLater(platform = process.platform) {
  if (platform !== "darwin") return Promise.resolve().then(() => readTable(platform));
  return new Promise((resolve, reject) => cp.execFile(...PS, psOptions(), (e, out) => (e ? reject(e) : resolve(parsePs(out)))));
}

/**
 * The processes below `root`, remembered with their start time: one that was re-parented (tmux, a detached helper) stays counted, and a
 * pid reused by another process is not ours. `self` (the runner) is never in it. Returns update(table) -> [{ pid, ppid, rss, command }].
 */
function tracker(root, self = process.pid) {
  const known = new Map();      // pid -> start
  return function update(table) {
    const mine = new Set();
    for (const [pid, p] of table) if (pid !== self && (known.get(pid) === p.start || (pid === root && !known.has(pid)))) mine.add(pid);
    for (let more = true; more;) {
      more = false;
      for (const [pid, p] of table) if (pid !== self && !mine.has(pid) && mine.has(p.ppid)) { mine.add(pid); more = true; }
    }
    return [...mine].map((pid) => { const p = table.get(pid); known.set(pid, p.start); return { pid, ...p }; });
  };
}

/** proportional set size on Linux: shared pages (Chrome has many) counted once. RSS when it cannot be read. */
function pss(proc) {
  try { return Number(/^Pss:\s+(\d+)/m.exec(fs.readFileSync("/proc/" + proc.pid + "/smaps_rollup", "utf8"))[1]) * 1024; }
  catch { return proc.rss; }
}

function commandOf(proc) {
  let c = proc.command;
  if (!c) try { c = fs.readFileSync("/proc/" + proc.pid + "/cmdline", "utf8").replace(/\0/g, " ").trim(); } catch { c = ""; }
  return c.length > 160 ? c.slice(0, 160) + "..." : c || "?";
}

const signal = (pid, sig) => { try { process.kill(pid, sig); } catch { /* gone */ } };

/** freeze the tree until nothing new shows up in it, so nothing can start a process behind our back, then kill all of it */
function killTree(update, platform) {
  const frozen = new Set();
  for (let round = 0; round < 10; round++) {
    const fresh = update(readTable(platform)).filter((p) => !frozen.has(p.pid));
    if (!fresh.length) break;
    for (const p of fresh) { signal(p.pid, "SIGSTOP"); frozen.add(p.pid); }
  }
  for (const p of update(readTable(platform))) signal(p.pid, "SIGKILL");
}

const mb = (n) => Math.round(n / MB) + " MB";

/**
 * Watch `child` against the limits. On a hit the whole tree is stopped, then onHit(exitCode, message) is called once.
 * Returns stop(), to call when the child has ended.
 */
function watch(child, limit, onHit, platform = process.platform) {
  if (!child.pid || (!limit.timeMs && !limit.memBytes)) return () => {};
  const tree = platform === "linux" || platform === "darwin", update = tracker(child.pid), started = Date.now();
  let timer = null, poll = null, done = false;
  const stop = () => { done = true; clearTimeout(timer); clearTimeout(poll); };
  const look = () => { try { return update(readTable(platform)); } catch { return []; } };
  const hit = (kind, what, procs) => {
    if (done) return;
    stop();
    const big = procs.slice().sort((a, b) => b.rss - a.rss)[0];
    const largest = big ? "pid " + big.pid + ", " + mb(big.rss) + ": " + commandOf(big) : "not known on this system";
    try {
      if (tree) killTree(update, platform);
      else cp.spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    } catch (e) { console.error("run-tests: " + e.message); child.kill("SIGKILL"); }
    onHit(EXIT[kind], "run-tests: stopped the test run: " + what + "\n  Largest process: " + largest);
  };
  if (limit.timeMs) timer = setTimeout(() => {
    hit("time", "it passed the time limit of " + limit.timeMs / 60000 + " minutes (ran " + Math.round((Date.now() - started) / 1000) + " s). Change it with BYX_TEST_RUN_MINUTES (0 or off for none).", tree ? look() : []);
  }, Math.min(limit.timeMs, 2 ** 31 - 1));
  if (tree) {
    // one look a second, the next one only after this one has ended
    const sample = async () => {
      let table = null;
      try { table = await readTableLater(platform); } catch { /* no reading this time */ }
      if (done) return;
      const procs = table ? update(table) : [];
      if (limit.memBytes) {
        let used = procs.reduce((sum, p) => sum + p.rss, 0);
        if (used > limit.memBytes && platform === "linux") used = procs.reduce((sum, p) => sum + pss(p), 0);
        if (used > limit.memBytes) hit("memory", "it used " + mb(used) + ", over the memory cap of " + mb(limit.memBytes) + ". Change it with BYX_TEST_MEMORY_MAX (0 or off for none).", procs);
      }
      if (!done) poll = setTimeout(sample, 1000);
    };
    sample();
  }
  return stop;
}

module.exports = { limits, nodeOptions, readTable, readTableLater, tracker, watch, EXIT };
