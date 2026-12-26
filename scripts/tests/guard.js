"use strict";
// The runaway guard of scripts/run-tests.js: a time limit for the whole run and, on Linux and macOS, a memory cap for node --test and
// everything below it. Windows has no process-tree reading here: it gets a heap limit per Node process through NODE_OPTIONS instead.
//   BYX_TEST_RUN_MINUTES   the time limit (default 30, on macOS 60, on Windows 90); 0 or off switches it off
//   BYX_TEST_MEMORY_MAX    a size such as 6G. Default on Linux half the machine's memory, at least 4G and at most 8G (never more than
//                          the machine has); on macOS three quarters of the machine's memory; on Windows the heap limit per process, 2G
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
  // macOS: a whole run on a slow 4-core machine took 1789 s, so 30 minutes is too near
  const mins = t ? minutes(t) : ci ? 0 : win ? 90 : platform === "darwin" ? 60 : 30;
  // macOS adds up resident sizes with nothing to confirm them. A whole run measured there peaked at 3.0 GB on a machine with 8 GB, so
  // three quarters of the memory is about twice a normal peak. A process that grows is compressed or swapped and its resident size
  // stays under the machine's memory, so this cap may never be reached: on macOS the time limit is the main protection.
  // Linux: a whole run peaked at 1.9 to 2.2 GB counted with shared pages once, so the cap is never under 4 GB (or the machine's memory).
  const own = platform === "darwin" ? Math.floor(totalmem * 0.75) : Math.min(totalmem, Math.max(4 * GB, Math.min(Math.floor(totalmem / 2), 8 * GB)));
  const mem = m ? size(m) : ci ? 0 : win ? 2 * GB : own;
  return { timeMs: Math.round(mins * 60000), memBytes: win ? 0 : mem, heapMB: win ? Math.floor(mem / MB) : 0 };
}

/** one line to print when CI switched both limits off, or "" */
function offNote(env) {
  const ci = !!env.CI && !/^(0|false)$/i.test(env.CI);
  if (!ci || (env.BYX_TEST_RUN_MINUTES || "").trim() || (env.BYX_TEST_MEMORY_MAX || "").trim()) return "";
  return "run-tests: CI is set, so the time limit and the memory cap are off. BYX_TEST_RUN_MINUTES or BYX_TEST_MEMORY_MAX switches one on.";
}

/** NODE_OPTIONS with a heap limit added; what it already holds stays (CI passes --test-shard this way) */
function nodeOptions(existing, heapMB) {
  const old = existing || "";
  if (!heapMB || HEAP_FLAG.test(old)) return old;
  return (old ? old + " " : "") + "--max-old-space-size=" + heapMB;
}

const PS = ["/bin/ps", ["-A", "-ww", "-o", "pid=,ppid=,rss=,lstart=,command="]];
// the timeout: a ps that hangs must not hold up a stop
const psOptions = () => ({ encoding: "utf8", env: { ...process.env, LC_ALL: "C" }, maxBuffer: 64 * MB, timeout: 15000, killSignal: "SIGKILL" });
/** the text of ps on macOS -> the table; a line that cannot be read is left out */
function parsePs(out) {
  const table = new Map();
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s+(.*)$/.exec(line);
    if (m) table.set(Number(m[1]), { ppid: Number(m[2]), start: m[4], rss: Number(m[3]) * 1024, command: m[5] });
  }
  return table;
}

let pageBytes = 0;
/** the size of a memory page: 4096 on most systems, 16K or 64K on some ARM kernels */
function pageSize() {
  if (!pageBytes) {
    try { pageBytes = Number(cp.execFileSync("getconf", ["PAGESIZE"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim()); } catch { /* below */ }
    if (!Number.isInteger(pageBytes) || pageBytes < 1024) pageBytes = 4096;
  }
  return pageBytes;
}

/** pid -> { ppid, start, rss (bytes), command? } of every process we can see */
function readTable(platform = process.platform) {
  const table = new Map();
  if (platform === "linux") {
    const page = pageSize();
    for (const name of fs.readdirSync("/proc")) {
      if (!/^\d+$/.test(name)) continue;
      try {
        const stat = fs.readFileSync("/proc/" + name + "/stat", "utf8");
        const f = stat.slice(stat.lastIndexOf(")") + 2).split(" ");      // from field 3, the state
        table.set(Number(name), { ppid: Number(f[1]), start: f[19], rss: Number(f[21]) * page });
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

/** proportional set size on Linux: shared pages (Chrome has many) counted once. 0 for a process that has ended, null when it cannot be read. */
function pss(proc) {
  try { return Number(/^Pss:\s+(\d+)/m.exec(fs.readFileSync("/proc/" + proc.pid + "/smaps_rollup", "utf8"))[1]) * 1024; }
  catch (e) { return e && (e.code === "ENOENT" || e.code === "ESRCH") && !fs.existsSync("/proc/" + proc.pid) ? 0 : null; }
}

/**
 * What the tree uses, against the cap. macOS: the added-up resident sizes. Linux: those only say "maybe"; over the cap, shared pages are
 * counted once (Pss), and a process whose Pss cannot be read counts with its resident size. When no process can be read that way
 * (WSL 1, an old kernel, a sandbox) there is nothing to confirm with: unknown, and the caller switches the cap off.
 * -> { used, over, confirmed: was Pss read, unknown }
 */
function usage(procs, memBytes, platform, readPss = pss) {
  const rss = procs.reduce((sum, p) => sum + p.rss, 0);
  if (rss <= memBytes || platform !== "linux") return { used: rss, over: rss > memBytes, confirmed: false, unknown: false };
  let used = 0, read = 0;
  for (const p of procs) { const v = readPss(p); if (v === null) used += p.rss; else { used += v; read++; } }
  if (!read) return { used: rss, over: false, confirmed: false, unknown: true };
  return { used, over: used > memBytes, confirmed: true, unknown: false };
}

function commandOf(proc) {
  let c = proc.command;
  if (!c) try { c = fs.readFileSync("/proc/" + proc.pid + "/cmdline", "utf8").replace(/\0/g, " ").trim(); } catch { c = ""; }
  return c.length > 160 ? c.slice(0, 160) + "..." : c || "?";
}

const signal = (pid, sig) => { try { process.kill(pid, sig); } catch { /* gone */ } };

/**
 * Freeze the tree until nothing new shows up in it, so nothing can start a process behind our back, then kill all of it.
 * A read of the process table can fail part-way (ps timing out on a busy Mac): whatever was frozen by then is killed all the same,
 * never left stopped, and the error goes on to the caller with frozenKilled, the number of processes that got that kill. Processes seen
 * in earlier looks are not killed from memory: without a table there is no telling whether a pid is still the same process.
 */
function killTree(update, platform, read = readTable) {
  const frozen = new Set(), killed = new Set();
  const kill = (pid) => { if (!killed.has(pid)) { signal(pid, "SIGKILL"); killed.add(pid); } };
  try {
    for (let round = 0; round < 10; round++) {
      const fresh = update(read(platform)).filter((p) => !frozen.has(p.pid));
      if (!fresh.length) break;
      for (const p of fresh) { signal(p.pid, "SIGSTOP"); frozen.add(p.pid); }
    }
    for (const p of update(read(platform))) kill(p.pid);
  } catch (e) {
    e.frozenKilled = frozen.size;
    throw e;
  } finally { for (const pid of frozen) kill(pid); }
}

/** what to add to the message when a stop did not go through: only what was done, and no word on whether any process has ended */
function stopTrouble(tree, reason, frozenKilled = 0) {
  const sent = !tree ? "a kill was sent to node --test itself only"
    : "a kill was sent to node --test" + (frozenKilled ? " and to the " + frozenKilled + " process" + (frozenKilled === 1 ? "" : "es") + " already frozen" : ", and to nothing else");
  return "\n  The whole run could not be stopped (" + reason + "): " + sent + ". Processes the run started may still be running.";
}

/**
 * Linux, resident sizes over the cap: is it time to count shared pages once (Pss) again? That count is slow, so after one that came
 * out under the cap it waits (state.after), unless the resident sizes have grown by more than a tenth of the cap since.
 */
function recount(now, rss, state, memBytes) {
  return now >= state.after || rss - state.rss > memBytes / 10;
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
    let trouble = "";
    const big = procs.slice().sort((a, b) => b.rss - a.rss)[0];
    const largest = big ? "pid " + big.pid + ", " + mb(big.rss) + ": " + commandOf(big) : "not known on this system";
    try {
      if (tree) killTree(update, platform);
      else {
        const r = cp.spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: 60000 });
        if (r.error || r.status !== 0) throw new Error("taskkill " + (r.error ? "did not run (" + r.error.message + ")" : "gave code " + r.status));
      }
    } catch (e) {
      child.kill("SIGKILL");
      trouble = stopTrouble(tree, e.message, e.frozenKilled);
    }
    onHit(EXIT[kind], "run-tests: " + (trouble ? "tried to stop" : "stopped") + " the test run: " + what + "\n  Largest process: " + largest + trouble);
  };
  if (limit.timeMs) timer = setTimeout(() => {
    hit("time", "it passed the time limit of " + limit.timeMs / 60000 + " minutes (ran " + Math.round((Date.now() - started) / 1000) + " s). Change it with BYX_TEST_RUN_MINUTES (0 or off for none).", tree ? look() : []);
  }, Math.min(limit.timeMs, 2 ** 31 - 1));
  if (tree) {
    // one look a second, the next one only after this one has ended
    const last = { after: 0, rss: 0 };      // Linux: the last count with shared pages once
    const sample = async () => {
      let table = null;
      try { table = await readTableLater(platform); } catch { /* no reading this time */ }
      if (done) return;
      const procs = table ? update(table) : [];
      const rss = procs.reduce((sum, p) => sum + p.rss, 0);
      if (limit.memBytes && rss > limit.memBytes && recount(Date.now(), rss, last, limit.memBytes)) {
        const began = Date.now(), u = usage(procs, limit.memBytes, platform);
        if (u.unknown) {
          limit = { ...limit, memBytes: 0 };
          console.error("run-tests: the memory cap is off on this system: memory with shared pages counted once (/proc/<pid>/smaps_rollup) cannot be read, and resident sizes alone count them many times. The time limit stays.");
        } else if (u.over) hit("memory", "it used " + mb(u.used) + ", over the memory cap of " + mb(limit.memBytes) + ". Change it with BYX_TEST_MEMORY_MAX (0 or off for none).", procs);
        // reading every process's pages holds the runner up: not again for 5 s, or 20 times what it took, unless the sizes grow (recount)
        else if (u.confirmed) { last.after = Date.now() + Math.max(5000, 20 * (Date.now() - began)); last.rss = rss; }
      }
      if (!done) poll = setTimeout(sample, 1000);
    };
    sample();
  }
  return stop;
}

module.exports = { limits, offNote, nodeOptions, parsePs, pageSize, readTable, readTableLater, tracker, usage, recount, killTree, stopTrouble, watch, EXIT };
