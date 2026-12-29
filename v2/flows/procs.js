"use strict";
// Ending a step or a Check with everything it started, also when the first process has already gone and something it left behind is still running.
const path = require("path"), cp = require("child_process");
const PLAT = require("../../src/platform/index.ts");
const { scrubEnv } = require("../../server/child-env");

const system32 = (...p) => path.join(process.env.SystemRoot || "C:\\Windows", "System32", ...p);
// Every process with its parent and when it was created (ms since 1970), one per line. PowerShell only lists: which ones to end is chosen below.
const LIST = "Get-CimInstance Win32_Process | ForEach-Object { if($_.CreationDate){ '{0} {1} {2}' -f $_.ProcessId,$_.ParentProcessId,[int64]($_.CreationDate.ToUniversalTime()-[datetime]'1970-01-01').TotalMilliseconds } }";
const CLOCK_MS = 50;      // the two clocks that are compared (Date.now and Windows' creation times) differ by a few milliseconds at most
const parseList = (text) => String(text || "").split("\n").map((l) => l.trim().split(/\s+/).map(Number)).filter((r) => r.length === 3 && r.every(Number.isFinite)).map(([pid, ppid, created]) => ({ pid, ppid, created }));

/** Which processes a Byx child left behind. Windows keeps a dead parent's number on its children and gives numbers out again, so a number alone proves nothing:
 *  - a live process holding the root's number that was not created while the root ran is a stranger: end nothing;
 *  - below a root that has exited (exitedAt), count only children created between the start (since) and the exit;
 *  - a child is never older than its parent. */
function chooseLeft(list, { root, since, exitedAt = null, self = process.pid }) {
  const until = exitedAt == null ? Infinity : exitedAt + CLOCK_MS, from = since - CLOCK_MS;
  const holder = list.find((p) => p.pid === root);
  if (holder && (holder.created < from || holder.created > until)) return [];
  const found = new Map(), todo = [{ pid: root, created: holder ? holder.created : from, last: until }];
  while (todo.length) {
    const parent = todo.shift();
    for (const c of list) {
      if (c.ppid !== parent.pid || c.pid === root || c.pid === self || found.has(c.pid) || c.created < parent.created || c.created > parent.last) continue;
      found.set(c.pid, c); todo.push({ pid: c.pid, created: c.created, last: Infinity });
    }
  }
  return [...found.keys()];
}

const ps = () => [system32("WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command", LIST], { windowsHide: true, env: scrubEnv(process.env), encoding: "utf8", maxBuffer: 8 << 20 }];
const taskkill = (pids) => [system32("taskkill.exe"), [...pids.flatMap((p) => ["/PID", String(p)]), "/T", "/F"], { windowsHide: true, stdio: "ignore", env: scrubEnv(process.env) }];
/** End what is left below these roots. at: when taskkill returned, taken before PowerShell starts: a stranger that gets a root's number while PowerShell is
 *  still answering keeps its children. */
function sweep(text, jobs, at) {
  const list = parseList(text);
  for (const { pid, since, exitedAt } of jobs) {
    for (const id of chooseLeft(list, { root: pid, since, exitedAt: exitedAt == null ? at : exitedAt })) { try { process.kill(id); } catch { /* gone */ } }
  }
}
/** Windows, while Byx is going: one taskkill and one listing for every run together, as Byx Desktop waits only 3 seconds. */
function endNow(jobs) {
  if (!jobs.length) return;
  const alive = jobs.filter((j) => j.alive).map((j) => j.pid);
  if (alive.length) {
    const [file, args, options] = taskkill(alive), r = cp.spawnSync(file, args, { ...options, timeout: 1500 });
    // A busy computer can need longer than that: then each step is ended directly, and the listing below finds what it started. Node still holds their handles, so the numbers are theirs.
    if (r.error || r.status !== 0) for (const pid of alive) { try { process.kill(pid); } catch { /* gone */ } }
  }
  const at = Date.now(), [file, args, options] = ps();
  sweep(cp.spawnSync(file, args, { ...options, timeout: 2000 }).stdout, jobs, at);
}
let held = null;
/** Run fn, then end in one go everything it asked killAll to end while quitting. */
function together(fn) {
  const jobs = held = [];
  try { return fn(); } finally { held = null; endNow(jobs); }
}

/** pid: a child Byx started in a group of its own. since: when (ms). exitedAt: when it exited, if it has. quitting: Byx is going, so nothing asynchronous
 *  would run; otherwise nothing here holds the server up. */
function killAll(pid, { since = 0, quitting = false, alive = true, exitedAt = null } = {}) {
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) return;
  if (process.platform !== "win32") {
    if (alive) PLAT.killTree(pid).catch(() => {});
    try { process.kill(-pid, alive ? "SIGTERM" : "SIGKILL"); } catch { /* the group is empty */ }
    return;
  }
  const job = { pid, since, alive, exitedAt };
  if (quitting) return held ? void held.push(job) : endNow([job]);
  const list = () => { const at = Date.now(), [file, args, options] = ps(); cp.execFile(file, args, { ...options, timeout: 15000 }, (error, stdout) => { if (!error) sweep(stdout, [job], at); }); };
  if (!alive) return list();
  const [file, args, options] = taskkill([pid]);
  cp.execFile(file, args, { ...options, timeout: 10000 }, list);
}

/** Resolves with the child's exit code soon after it exits, even when something it started still holds its output open; then ends whatever is left. */
function settled(child, { since = Date.now(), graceMs = 1000 } = {}) {
  return new Promise((resolve) => {
    let done = false, timer = null, exitedAt = null;
    const finish = (code) => {
      if (done) return; done = true; clearTimeout(timer);
      if (child.pid) killAll(child.pid, { since, alive: false, exitedAt });
      if (child.stdout) child.stdout.destroy();
      if (child.stderr) child.stderr.destroy();
      resolve(code);
    };
    child.on("error", () => finish(-1));
    child.on("close", finish);
    child.on("exit", (code) => { exitedAt = Date.now(); timer = setTimeout(() => finish(code), graceMs); });
  });
}

/** When a process started, as the platform tells it, or "". Never holds the server up. */
const startTime = (pid) => { try { const v = PLAT.procStartTime.sync(pid); return v == null || typeof v === "symbol" ? "" : String(v); } catch { return ""; } };
const startTimeAsync = async (pid) => { try { const v = await PLAT.procStartTime.async(pid); return v == null || typeof v === "symbol" ? "" : String(v); } catch { return ""; } };

module.exports = { killAll, together, settled, startTime, startTimeAsync, chooseLeft };
