"use strict";
// Where OpenAI Codex CLI keeps a conversation, and how to find the one a terminal just started. Read-only: this file only lists folders and reads the first line
// of a rollout file (its session_meta). It never opens auth.json or anything else in the Codex folder.
//
//   <CODEX_HOME>/sessions/YYYY/MM/DD/rollout-<local time>-<session id>.jsonl      one file per conversation, appended to for as long as it lives (also after `codex resume`)
//
// Codex picks the session id itself (there is no flag to choose it, unlike `claude --session-id`), and it writes the file when the first message is sent.
// So a new Codex terminal finds its file afterwards: the newest rollout that appeared since the terminal started, in the terminal's folder, that no other terminal owns.
// Format notes: public descriptions of the rollout files and the open-source codex-rs sources; the layout can change between Codex versions (checked against codex-cli 0.171).
const fs = require("fs"), path = require("path");
const { pathKey } = require("../src/platform/index.ts");

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const ROLLOUT = new RegExp("^rollout-.*?(" + UUID + ")(?:_[^.]*)?\\.jsonl$", "i");
const META_MAX = 512 * 1024;      // the first line (session_meta) carries the base instructions: tens of KB

const dirs = (p) => { try { return fs.readdirSync(p, { withFileTypes: true }).filter((e) => e.isDirectory() && /^\d+$/.test(e.name)).map((e) => e.name).sort((a, b) => Number(b) - Number(a)); } catch { return []; } };

/** The newest day folders under <codexDir>/sessions, newest first (at most `limit`). */
function recentDays(codexDir, limit = 3) {
  const root = path.join(codexDir, "sessions"), out = [];
  for (const y of dirs(root)) for (const m of dirs(path.join(root, y))) for (const d of dirs(path.join(root, y, m))) { out.push(path.join(root, y, m, d)); if (out.length >= limit) return out; }
  return out;
}
/** [{ file, sid, mtime }] for the rollout files in one folder. */
function rolloutsIn(dir) {
  const out = [];
  let names; try { names = fs.readdirSync(dir); } catch { return out; }
  for (const n of names) { const m = ROLLOUT.exec(n); if (!m) continue; const f = path.join(dir, n); try { out.push({ file: f, sid: m[1].toLowerCase(), mtime: fs.statSync(f).mtimeMs }); } catch { /* gone */ } }
  return out;
}
/** The rollout file of a known session id (any day), or null. Looks through at most `maxDays` day folders, newest first. */
function findBySid(codexDir, sid, maxDays = 800) {
  const want = String(sid || "").toLowerCase(); if (!new RegExp("^" + UUID + "$").test(want)) return null;
  for (const day of recentDays(codexDir, maxDays)) { const hit = rolloutsIn(day).find((r) => r.sid === want); if (hit) return hit.file; }
  return null;
}
/** The first line of a rollout file as { id, cwd } (from its session_meta record), or null. */
function readMeta(file) {
  let fd; try { fd = fs.openSync(file, "r"); } catch { return null; }
  try {
    const b = Buffer.alloc(META_MAX), n = fs.readSync(fd, b, 0, META_MAX, 0), nl = b.subarray(0, n).indexOf(10);
    if (nl < 0 && n === META_MAX) return null;
    const j = JSON.parse(b.subarray(0, nl < 0 ? n : nl).toString("utf8"));
    if (!j || j.type !== "session_meta" || !j.payload || typeof j.payload !== "object") return null;
    const p = j.payload.meta && typeof j.payload.meta === "object" ? { ...j.payload.meta, ...j.payload } : j.payload;
    return { id: typeof p.id === "string" ? p.id.toLowerCase() : null, cwd: typeof p.cwd === "string" ? p.cwd : null };
  } catch { return null; } finally { try { fs.closeSync(fd); } catch { /* closed */ } }
}
const norm = (p) => pathKey(String(p || "").replace(/^\\\\\?\\/, "").replace(/\\/g, "/").replace(/\/+$/, ""));      // case folded only where the file system ignores case (src/platform)
const sameDir = (a, b) => !!a && !!b && norm(a) === norm(b);

/**
 * The rollout file a terminal that started at `since` (ms) in folder `cwd` is writing: written to since then, its session_meta names this folder, and `claimed` (a Set of files other
 * terminals already own) does not hold it. Newest first. -> { file, sid } or null (the first message has not been sent yet).
 */
function discover(codexDir, { since = 0, cwd, claimed = new Set() } = {}) {
  const hits = [];
  for (const day of recentDays(codexDir, 3)) for (const r of rolloutsIn(day)) if (r.mtime >= since - 2000 && !claimed.has(r.file)) hits.push(r);
  hits.sort((a, b) => b.mtime - a.mtime);
  for (const r of hits) { const m = readMeta(r.file); if (m && m.id && sameDir(m.cwd, cwd)) return { file: r.file, sid: m.id }; }
  return null;
}

module.exports = { recentDays, rolloutsIn, findBySid, readMeta, discover, sameDir, ROLLOUT };
