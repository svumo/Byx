"use strict";
// Ending a step or a Check with everything it started, also when the first process has already gone and something it left behind is still running.
const path = require("path"), cp = require("child_process");
const PLAT = require("../../src/platform/index.ts");
const { scrubEnv } = require("../../server/child-env");

const system32 = (...p) => path.join(process.env.SystemRoot || "C:\\Windows", "System32", ...p);
// Windows keeps a dead parent's number on its children, so the tree can still be walked after the shell has gone. Only processes started after `since` count,
// so a number that was used again does not pull in a stranger.
const WALK = "$root=[int]$env:BYX_ROOT; $since=[DateTime]::Parse($env:BYX_SINCE).ToUniversalTime(); $all=Get-CimInstance Win32_Process; $todo=@($root); $seen=@{}; while($todo.Count){ $p=$todo[0]; $todo=@($todo|Select-Object -Skip 1); foreach($c in $all){ if($c.ParentProcessId -eq $p -and $c.ProcessId -ne $PID -and -not $seen[$c.ProcessId] -and $c.CreationDate.ToUniversalTime() -ge $since){ $seen[$c.ProcessId]=$true; $todo+=$c.ProcessId } } }; foreach($id in $seen.Keys){ Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }";

/** pid: a child Byx started in a group of its own. since: when (ms). sync: Byx may be quitting, so nothing asynchronous would run. */
function killAll(pid, { since = 0, sync = true, alive = true } = {}) {
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) return;
  if (process.platform === "win32") {
    const run = sync ? cp.spawnSync : (c, a, o) => { const p = cp.spawn(c, a, o); p.on("error", () => {}); p.unref(); };
    if (alive) run(system32("taskkill.exe"), ["/PID", String(pid), "/T", "/F"], { windowsHide: true, timeout: 10000, stdio: "ignore" });
    run(system32("WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command", WALK],
      { windowsHide: true, timeout: 15000, stdio: "ignore", env: { ...scrubEnv(process.env), BYX_ROOT: String(pid), BYX_SINCE: new Date(since - 2000).toISOString() } });
    return;
  }
  if (alive) PLAT.killTree(pid).catch(() => {});
  try { process.kill(-pid, alive ? "SIGTERM" : "SIGKILL"); } catch { /* the group is empty */ }
}

/** Resolves with the child's exit code soon after it exits, even when something it started still holds its output open; then ends whatever is left. */
function settled(child, { since = Date.now(), graceMs = 1000 } = {}) {
  return new Promise((resolve) => {
    let done = false, timer = null;
    const finish = (code) => {
      if (done) return; done = true; clearTimeout(timer);
      if (child.pid) killAll(child.pid, { since, sync: false, alive: false });
      if (child.stdout) child.stdout.destroy();
      if (child.stderr) child.stderr.destroy();
      resolve(code);
    };
    child.on("error", () => finish(-1));
    child.on("close", finish);
    child.on("exit", (code) => { timer = setTimeout(() => finish(code), graceMs); });
  });
}

const startTime = (pid) => { try { const v = PLAT.procStartTime.sync(pid); return v == null || typeof v === "symbol" ? "" : String(v); } catch { return ""; } };

module.exports = { killAll, settled, startTime };
