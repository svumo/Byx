"use strict";
// Claude Code sessions that run OUTSIDE Byx: a `claude` somebody started in an ordinary terminal on one of the Claude accounts of this machine.
//
// Claude Code writes <config folder>/sessions/<pid>.json for every live session (pid, sessionId, cwd, startedAt, procStart, kind, entrypoint, name ...).
// This module reads those files and keeps only the ones that are really running:
//   - the process is alive (a file left by a crash or a kill points at a dead pid);
//   - the process is the same one that wrote the file. Windows reuses pids, so `procStart` (the process creation time as a FILETIME, 100 ns ticks since
//     1601) is compared with the live process's creation time. A mismatch means the pid now belongs to something else: the file is stale.
//   - it is an interactive session (headless `sdk-cli` runs are not conversations a person could resume);
//   - it is not one of Byx's own terminals (their pid and session id are excluded through ownPids / ownSids).
//
// The result is what Byx shows as "running outside Byx" and what terminals.js checks before it starts or resumes a session: two claude
// processes must never write one conversation.
//
// Reading is cheap and cached for `ttlMs`; `fresh: true` (the guard before a resume) always re-reads. A pid that has not been checked against its
// creation time yet counts as running (the safe answer) until the check, which runs in the background, says otherwise. `fresh` checks it on the spot.
const fs = require("fs"), path = require("path"), { execFile, execFileSync } = require("child_process");
const { scrubEnv } = require("./child-env");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOLERANCE_TICKS = 20000000n;      // 2 s: the same process, whatever rounding sits between the two readers

function pidAlive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return !!e && e.code === "EPERM"; } }

// Process creation time as a FILETIME string, or null when it cannot be read (not Windows, no access, the process is gone).
const PS_ARGS = (pid) => ["-NoProfile", "-NonInteractive", "-Command", "try { [Console]::Out.Write([System.Diagnostics.Process]::GetProcessById(" + (pid | 0) + ").StartTime.ToFileTimeUtc()) } catch { }"];
const clean = (s) => { const v = String(s || "").trim(); return /^\d{15,20}$/.test(v) ? v : null; };
const defaultStartTime = {
  sync(pid) { if (process.platform !== "win32") return null; try { return clean(execFileSync("powershell.exe", PS_ARGS(pid), { encoding: "utf8", windowsHide: true, timeout: 8000, env: scrubEnv(process.env) })); } catch { return null; } },
  async(pid) { return new Promise((resolve) => { if (process.platform !== "win32") return resolve(null); try { execFile("powershell.exe", PS_ARGS(pid), { encoding: "utf8", windowsHide: true, timeout: 8000, env: scrubEnv(process.env) }, (err, out) => resolve(err ? null : clean(out))); } catch { resolve(null); } }); },
};

/** The same process? `procStart` from the session file against the creation time read from the live process. null = cannot tell. */
function sameProcess(procStart, actual) {
  const a = clean(procStart), b = clean(actual); if (!a || !b) return null;
  const d = BigInt(a) - BigInt(b); return (d < 0n ? -d : d) <= TOLERANCE_TICKS;
}

/**
 * o.profiles    [{ account, dir }] or a function returning that   the Claude config folders to read (dir/sessions/*.json); a function is asked on every read, so accounts added in Settings count at once
 * o.ownPids()   Set of pids Byx started          o.ownSids()   Set of session ids Byx is running
 * o.alive(pid)  injectable for tests                 o.startTime   { sync(pid), async(pid) } injectable for tests
 */
function createOutside(o = {}) {
  const profilesOf = typeof o.profiles === "function" ? o.profiles : () => o.profiles || [], ownPids = o.ownPids || (() => new Set()), ownSids = o.ownSids || (() => new Set());
  const alive = o.alive || pidAlive, startTime = o.startTime || defaultStartTime, now = o.now || Date.now, log = o.log || (() => {});
  const ttlMs = o.ttlMs != null ? o.ttlMs : 2000;
  const checked = new Map();                 // "pid:procStart" -> true | false (the creation time matched / did not) ; absent = not checked yet
  const pending = new Set();
  let cache = null, cacheAt = 0, onChange = o.onChange || null;

  function read() {
    const rows = [];
    for (const p of profilesOf()) {
      let names = []; try { names = fs.readdirSync(path.join(p.dir, "sessions")); } catch { continue; }
      for (const n of names) {
        if (!/^\d{1,10}\.json$/.test(n)) continue;
        let j; try { j = JSON.parse(fs.readFileSync(path.join(p.dir, "sessions", n), "utf8").replace(/^﻿/, "")); } catch { continue; }
        if (!j || !Number.isInteger(j.pid) || j.pid <= 0 || !UUID.test(String(j.sessionId || ""))) continue;
        if (j.kind && j.kind !== "interactive") continue;
        if (String(j.entrypoint || "") === "sdk-cli") continue;
        rows.push({ sid: String(j.sessionId).toLowerCase(), pid: j.pid, account: p.account, cwd: typeof j.cwd === "string" ? j.cwd : "", name: typeof j.name === "string" ? j.name.slice(0, 80) : "",
          startedAt: +j.startedAt || 0, entrypoint: String(j.entrypoint || ""), procStart: j.procStart != null ? String(j.procStart) : "" });
      }
    }
    return rows;
  }
  const key = (r) => r.pid + ":" + r.procStart;
  // Check a pid against its creation time in the background; when it turns out to be someone else's, the next read drops it.
  function verifyLater(r) {
    const k = key(r); if (pending.has(k) || checked.has(k) || !r.procStart) return;
    pending.add(k);
    Promise.resolve(startTime.async(r.pid)).then((t) => { const same = sameProcess(r.procStart, t); if (same !== null) { checked.set(k, same); if (!same) { cache = null; if (onChange) try { onChange(); } catch {} } } }, () => {}).finally(() => pending.delete(k));
  }
  function verifyNow(r) {
    const k = key(r); if (checked.has(k)) return checked.get(k);
    if (!r.procStart) return true;
    const same = sameProcess(r.procStart, startTime.sync(r.pid)); if (same === null) return true;      // cannot read the creation time: trust that the pid is alive
    checked.set(k, same); return same;
  }
  function scan(fresh) {
    const own = { pids: ownPids(), sids: ownSids() }, out = [], seen = new Set();
    for (const r of read()) {
      if (own.pids.has(r.pid) || own.sids.has(r.sid) || r.pid === process.pid) continue;
      if (!alive(r.pid)) continue;
      const k = key(r); let ok = checked.get(k);
      if (ok === undefined) { if (fresh) ok = verifyNow(r); else { verifyLater(r); ok = true; } }
      if (!ok) continue;
      if (seen.has(r.sid)) continue; seen.add(r.sid);      // a session resumed twice leaves two files for one id: one entry
      out.push({ sid: r.sid, pid: r.pid, account: r.account, cwd: r.cwd, name: r.name, startedAt: r.startedAt, entrypoint: r.entrypoint });
    }
    if (checked.size > 500) for (const k of [...checked.keys()].slice(0, 250)) checked.delete(k);
    return out;
  }
  function list({ fresh = false } = {}) {
    if (!fresh && cache && now() - cacheAt < ttlMs) return cache;
    cache = scan(fresh); cacheAt = now(); return cache;
  }
  const get = (sid, opts) => { const s = String(sid || "").toLowerCase(); return list(opts).find((x) => x.sid === s) || null; };
  return { list, get, setOnChange(fn) { onChange = fn; }, _checked: checked };
}

module.exports = { createOutside, sameProcess, pidAlive, UUID };
