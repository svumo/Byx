"use strict";
// ONE fixed, persistent Chrome profile folder per purpose, shared by every process that drives a browser (workflow screenshots, Quick change screenshots, their tests).
//
// Why: Chrome makes one Windows logon attempt that FAILS (security event 4625 against the signed-in account) the first time it sees a profile folder. A reused folder
// costs none. A new folder per launch, per process or per restart is therefore a steady trickle of failed logons, and Windows only resets its lockout counter after 10 QUIET
// minutes, so a trickle of one or two a few minutes apart still adds up to the threshold (10): the owner's account gets locked for 10 minutes and SSH key logins to the
// host stop working. (That is exactly what happened on 2026-11-15, nine times, the last two after the first fix: every test file and every restart started a new profile.)
//
// A profile folder can only be used by one browser at a time, so use is serialised with a lock file that works across processes (node --test runs files in parallel,
// the live server is another process). A lock whose owner died is broken after `staleMs` without a heartbeat.
const fs = require("fs"), os = require("os"), path = require("path");
const { execFile } = require("child_process");
const { scrubEnv } = require("./child-env");

const KIND = /^[a-z][a-z0-9-]{0,29}$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function baseDir(over) {
  return over || process.env.BYX_CHROME_DIR || (process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "byx", "chrome-profiles") : path.join(os.homedir(), ".byx", "chrome-profiles"));
}
function dirFor(kind, base) {
  if (typeof kind !== "string" || !KIND.test(kind)) throw new Error("bad profile name");
  return path.join(baseDir(base), kind);
}

// Runs fn(profileDir) while holding the profile's lock. Rejects if the lock cannot be had within waitMs. The lock is always released.
async function withProfile(kind, fn, { base, waitMs = 240000, staleMs = 120000, heartbeatMs = 20000 } = {}) {
  const dir = dirFor(kind, base), lock = dir + ".lock", t0 = Date.now();
  fs.mkdirSync(dir, { recursive: true });
  for (;;) {
    try { const fd = fs.openSync(lock, "wx"); try { fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() })); } finally { fs.closeSync(fd); } break; }
    catch (e) {
      if (e.code !== "EEXIST") throw e;
      let m = 0; try { m = fs.statSync(lock).mtimeMs; } catch { continue; }                 // released between the two calls: try again at once
      if (Date.now() - m > staleMs) { try { if (fs.statSync(lock).mtimeMs === m) fs.unlinkSync(lock); } catch { /* someone else broke it */ } continue; }   // only break the lock that was seen stale
      if (Date.now() - t0 > waitMs) throw new Error("another browser has held the " + kind + " profile for too long");
      await sleep(200);
    }
  }
  const hb = setInterval(() => { try { const n = new Date(); fs.utimesSync(lock, n, n); } catch { /* released */ } }, heartbeatMs); if (hb.unref) hb.unref();
  try { return await fn(dir); } finally { clearInterval(hb); try { fs.unlinkSync(lock); } catch { /* already gone */ } }
}

// Stops every process whose command line carries this profile folder (a killed browser leaves helper processes behind that keep the folder locked, and the next launch
// then hands over to them and never opens its debugging port). The folder path is passed through the environment, never put into the command.
function killHolders(dir) {
  return new Promise((resolve) => {
    if (!dir) return resolve();
    const env = { ...scrubEnv(process.env), QPROF: dir };
    if (process.platform === "win32") execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:QPROF) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"], { env, windowsHide: true, timeout: 15000 }, () => resolve());
    else execFile("pkill", ["-f", "--", dir], { timeout: 10000 }, () => resolve());
  });
}

module.exports = { withProfile, dirFor, baseDir, killHolders };
