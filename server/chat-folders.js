// The folders Claude Code and Codex chats on this computer ran in (docs/adr/0002-project-discovery.md). From each session file only the first few KB are
// read, and only the folder (cwd) and a time are kept: no chat text, no other field. Only .jsonl session files are opened (never a credential or settings
// file), links are not followed, and nothing runs unless discovery asked.
//   chatFolders(homes, { maxFiles, deadline }) -> { folders: [{ cwd, at, chats }], sources, limitReached }
//   Login folders: src/accounts/detect.ts scanFolders, plus the tools' own ~/.claude and ~/.codex. Claude Code: <login>/projects/<folder>/<id>.jsonl;
//   Codex: <login>/sessions/YYYY/MM/DD/rollout-*.jsonl (its first line, session_meta).
const fs = require("fs"), path = require("path");
const { scanFolders, PREFIX } = require("../src/accounts/detect.ts");

const HEAD_BYTES = 16 * 1024;
const cache = new Map();      // session file -> { sig, cwd, at }: an unchanged file (same size and mtime) is never read twice

const entriesOf = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } };
const realDir = (dir) => { try { return fs.lstatSync(dir).isDirectory(); } catch { return false; } };      // a link is not one

// The folder and time in the start of one session file. A bad line is skipped; the last line of a cut read is half a record, so only its cwd is picked out.
function headOf(file, size) {
  let text = "";
  const fd = fs.openSync(file, "r");
  try { const b = Buffer.alloc(Math.min(size, HEAD_BYTES)); text = b.toString("utf8", 0, fs.readSync(fd, b, 0, b.length, 0)); }
  finally { fs.closeSync(fd); }
  const lines = text.split("\n"), half = size > HEAD_BYTES ? lines.pop() : "";
  let cwd = "", at = 0;
  for (const line of lines) {
    let j; try { j = JSON.parse(line); } catch { continue; }
    if (!j || typeof j !== "object") continue;
    const p = j.type === "session_meta" && j.payload && typeof j.payload === "object" ? { ...j.payload.meta, ...j.payload } : j;
    if (!at) at = Date.parse(j.timestamp || p.timestamp) || 0;
    if (typeof p.cwd === "string" && p.cwd) { cwd = p.cwd; break; }
  }
  if (!cwd && half) { const m = /"cwd"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(half); if (m) { try { cwd = JSON.parse(m[1]); } catch { /* not a string after all */ } } }
  cwd = cwd.replace(/^\\\\\?\\/, "");      // Windows' \\?\ long-path prefix
  return { cwd: cwd.length <= 1000 && path.isAbsolute(cwd) ? cwd : "", at };
}

// The session files of one login folder.
function* claudeFiles(login) {
  const root = path.join(login, "projects"); if (!realDir(root)) return;
  for (const d of entriesOf(root)) if (d.isDirectory()) for (const f of entriesOf(path.join(root, d.name))) if (f.isFile() && f.name.endsWith(".jsonl") && !f.name.startsWith("agent-")) yield path.join(root, d.name, f.name);
}
function* codexFiles(dir, depth = 0) {
  if (!depth && !realDir(dir)) return;
  for (const e of entriesOf(dir).sort((a, b) => b.name.localeCompare(a.name))) {      // newest day first
    if (e.isDirectory() && depth < 3) yield* codexFiles(path.join(dir, e.name), depth + 1);
    else if (e.isFile() && e.name.startsWith("rollout-") && e.name.endsWith(".jsonl")) yield path.join(dir, e.name);
  }
}
const KINDS = [["claude", "Claude Code history", (dir) => claudeFiles(dir)], ["codex", "Codex history", (dir) => codexFiles(path.join(dir, "sessions"))]];

function chatFolders(homes, { maxFiles = 20000, deadline = Infinity } = {}) {
  const byCwd = new Map(), sources = new Set();
  let seen = 0;
  for (const home of homes || []) {
    const logins = scanFolders(home);
    for (const [kind, label, files] of KINDS) {
      for (const dir of new Set([path.join(home, PREFIX[kind]), ...logins.filter((l) => l.kind === kind).map((l) => l.dir)])) {
        for (const file of files(dir)) {
          if (seen >= maxFiles || Date.now() > deadline) return { folders: [...byCwd.values()], sources: [...sources], limitReached: true };
          seen++;
          let hit;
          try {
            const st = fs.lstatSync(file), sig = st.size + ":" + st.mtimeMs;
            hit = cache.get(file);
            if (!hit || hit.sig !== sig) { const h = headOf(file, st.size); hit = { sig, cwd: h.cwd, at: Math.round(Math.max(h.at, st.mtimeMs)) }; cache.set(file, hit); }
          } catch { continue; }      // gone, or not readable
          if (!hit.cwd) continue;
          sources.add(label);
          const row = byCwd.get(hit.cwd) || { cwd: hit.cwd, at: 0, chats: 0 };
          row.at = Math.max(row.at, hit.at); row.chats++; byCwd.set(hit.cwd, row);
        }
      }
    }
  }
  return { folders: [...byCwd.values()], sources: [...sources], limitReached: false };
}

module.exports = { chatFolders, HEAD_BYTES };
