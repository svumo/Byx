"use strict";
// Claude Code sessions that run OUTSIDE Byx: a `claude` somebody started in an ordinary terminal on one of the Claude accounts of this machine.
//
// Claude Code writes <config folder>/sessions/<pid>.json for every live session (pid, sessionId, cwd, startedAt, procStart, kind, entrypoint, name ...).
// This module reads those files and keeps only the ones that are really running:
//   - the process is alive (a file left by a crash or a kill points at a dead pid);
//   - the process is the same one that wrote the file. Pids get reused, so `procStart` (the process creation time: on Windows a FILETIME, 100 ns ticks since
//     1601; on Linux field 22 of /proc/<pid>/stat, clock ticks since boot; on macOS the text of `ps -o lstart=` in UTC, which the reader's fromFile() turns into
//     epoch seconds) is compared with the live process's own. A mismatch, or a pid that now belongs to another user, means the pid belongs to something else:
//     the file is stale. On macOS a whole number of quarter hours apart is a time-zone mix-up instead, and the session's startedAt decides (sameProcess).
//   - it is an interactive session (headless `sdk-cli` runs are not conversations a person could resume);
//   - it is not one of Byx's own terminals (their pid and session id are excluded through ownPids / ownSids).
//
// The result is what Byx shows as "running outside Byx" and what terminals.js checks before it starts or resumes a session: two claude
// processes must never write one conversation.
//
// Reading is cheap and cached for `ttlMs`; `fresh: true` (the guard before a resume) always re-reads. A pid that has not been checked against its
// creation time yet counts as running (the safe answer) until the check, which runs in the background, says otherwise. `fresh` checks it on the spot.
const fs = require("fs"), path = require("path");
const PLAT = require("../src/platform/index.ts");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOLERANCE_TICKS = 20000000n;      // 2 s of FILETIME ticks: the default for a reader that does not give its own (each platform's reader says how far apart its readings may be)

function pidAlive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return !!e && e.code === "EPERM"; } }

// Process creation time as a string of digits (a FILETIME on Windows, clock ticks on Linux, epoch seconds on macOS), or null when it cannot be read (no reader on this
// OS, no access, the process is gone): the platform layer reads it (src/platform: win32.ts, linux.ts, darwin.ts). It says PLAT.OTHER_USER for a pid that is now another user's process.
const clean = (s) => { const v = String(s || "").trim(); return /^\d{1,20}$/.test(v) ? v : null; };
const defaultStartTime = PLAT.procStartTime;

const MAX_TZ_SKEW = 14n * 3600n;      // seconds: no time zone is further than 14 hours from UTC

/**
 * The same process? `procStart` from the session file against the creation time read from the live process, at most `tolerance` apart. null = cannot tell.
 * reader     the StartTimeReader: its fromFile() turns what Claude Code wrote into the reader's digits first (macOS: lstart text to epoch seconds); without one the file
 *            must hold the digits already (Windows, Linux).
 * startedAt  the session file's startedAt (ms), used when the reader has a tzStep: two readings a whole number of quarter hours apart are a time-zone mix-up (an
 *            older CLI, another TZ), not proof of another process. Then the pid is the session's own only if the live process started no later than the session did:
 *            a process that reused the pid started after it. That keeps the dangerous mistake (calling a live outside session stale, so Byx resumes it too) off.
 */
function sameProcess(procStart, actual, tolerance = TOLERANCE_TICKS, reader = null, startedAt = 0) {
  const fromFile = reader && typeof reader.fromFile === "function" ? reader.fromFile(String(procStart == null ? "" : procStart)) : null;
  const a = fromFile || clean(procStart); if (!a) return null;
  if (actual === PLAT.OTHER_USER) return false;      // another user's process: never the one that wrote a session file in our own config folder
  const b = clean(actual); if (!b) return null;
  const tol = BigInt(tolerance), d = BigInt(a) - BigInt(b), ad = d < 0n ? -d : d;
  if (ad <= tol) return true;
  const step = reader && Number.isInteger(reader.tzStep) && reader.tzStep > 0 ? BigInt(reader.tzStep) : 0n;
  if (step && ad <= MAX_TZ_SKEW + tol) {
    const r = ad % step;
    if (r <= tol || step - r <= tol) {
      const s = Number(startedAt); if (!Number.isFinite(s) || s <= 0) return null;      // no startedAt to decide by: cannot tell (the live pid is trusted)
      return BigInt(b) <= BigInt(Math.floor(s / 1000)) + tol;
    }
  }
  return false;
}

/**
 * o.profiles    [{ account, dir, own }] (own: the account names that folder itself) or a function returning that   the Claude config folders to read (dir/sessions/*.json); a function is asked on every read, so accounts added in Settings count at once
 * o.ownPids()   Set of pids Byx started          o.ownSids()   Set of session ids Byx is running
 * o.alive(pid)  injectable for tests                 o.startTime   { sync(pid), async(pid) } injectable for tests
 */
function createOutside(o = {}) {
  const profilesOf = typeof o.profiles === "function" ? o.profiles : () => o.profiles || [], ownPids = o.ownPids || (() => new Set()), ownSids = o.ownSids || (() => new Set());
  const alive = o.alive || pidAlive, startTime = o.startTime || defaultStartTime, now = o.now || Date.now, log = o.log || (() => {});
  const tolerance = startTime.tolerance != null ? BigInt(startTime.tolerance) : TOLERANCE_TICKS;
  const ttlMs = o.ttlMs != null ? o.ttlMs : 2000;
  const checked = new Map();                 // "pid:procStart" -> true | false (the creation time matched / did not) ; absent = not checked yet
  const pending = new Set();
  let cache = null, cacheAt = 0, onChange = o.onChange || null;

  // Two accounts can name the same folder (the "default" one follows CLAUDE_CONFIG_DIR, which may be another account's folder): read each folder once, for the
  // account that names it itself (own: true), so a session taken over is resumed on that account and not on one whose folder depends on how Byx was started.
  function profiles() {
    const byDir = new Map();
    for (const p of profilesOf()) { if (!p || !p.dir) continue; const r = path.resolve(String(p.dir)), k = process.platform === "win32" || process.platform === "darwin" ? r.toLowerCase() : r; const was = byDir.get(k); if (!was || (p.own && !was.own)) byDir.set(k, p); }      // folder names ignore case on Windows and macOS only const was = byDir.get(k); if (!was || (p.own && !was.own)) byDir.set(k, p); }
    return [...byDir.values()];
  }
  function read() {
    const rows = [];
    for (const p of profiles()) {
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
    Promise.resolve(startTime.async(r.pid)).then((t) => { const same = sameProcess(r.procStart, t, tolerance, startTime, r.startedAt); if (same !== null) { checked.set(k, same); if (!same) { cache = null; if (onChange) try { onChange(); } catch {} } } }, () => {}).finally(() => pending.delete(k));
  }
  function verifyNow(r) {
    const k = key(r); if (checked.has(k)) return checked.get(k);
    if (!r.procStart) return true;
    const same = sameProcess(r.procStart, startTime.sync(r.pid), tolerance, startTime, r.startedAt); if (same === null) return true;      // cannot read the creation time: trust that the pid is alive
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
