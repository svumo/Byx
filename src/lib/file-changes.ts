// Which files changed, from the operating system's file events (fs.watch: inotify on Linux, ReadDirectoryChangesW on Windows), so a poll can skip a file nothing touched.
//   import { changeCount, dirChangeCount, rewatch } from "../lib/file-changes.ts";      (CommonJS: require("./src/lib/file-changes.ts"))
//   const c = changeCount(file);      // a number that moves when the file (or its folder as a whole) may have changed; null when its folder cannot be watched
// One watcher per FOLDER, shared by every reader of a file in it (the terminals' data folder holds every events file, each .perm folder is one more), opened on first use
// and closed after IDLE_MS nobody asked. A folder that cannot be watched (missing, or out of inotify watches) is tried again after SLOW_MS; meanwhile null: poll as before.
// The events are a hint, never the truth: a reader still reads its file at least every SLOW_MS (jsonl-tail.js lazy reads), so an event the OS dropped costs at most that delay.
import fs from "node:fs";
import path from "node:path";

export const SLOW_MS = 2000, IDLE_MS = 5 * 60000;

interface Dir { w: fs.FSWatcher | null; all: number; files: Map<string, number>; usedAt: number; failedAt: number }
const dirs = new Map<string, Dir>();
let sweeper: ReturnType<typeof setInterval> | null = null;
const fold = process.platform === "win32" || process.platform === "darwin" ? (s: string) => s.toLowerCase() : (s: string) => s;

function open(dir: string, d: Dir): void {
  d.w = null;
  try {
    // the real path: libuv on Windows aborts the process when the folder is named through an 8.3 short name (C:\Users\ABCDEF~1\...) and an event comes back with the long one
    const w = fs.watch(fs.realpathSync.native(dir), { persistent: false }, (_ev, name) => {
      if (name == null) { d.all++; return; }
      const n = fold(String(name)); d.files.set(n, (d.files.get(n) || 0) + 1);
    });
    w.on("error", () => { try { w.close(); } catch { /* closed */ } if (d.w === w) { d.w = null; d.failedAt = Date.now(); d.all++; } });
    d.w = w;
  } catch { d.failedAt = Date.now(); }
}
function dirOf(dir: string): Dir {
  const now = Date.now();
  let d = dirs.get(dir);
  if (!d) { d = { w: null, all: 0, files: new Map(), usedAt: now, failedAt: 0 }; dirs.set(dir, d); open(dir, d); startSweeper(); }
  else if (!d.w && now - d.failedAt >= SLOW_MS) open(dir, d);
  d.usedAt = now;
  return d;
}
function startSweeper(): void {
  if (sweeper) return;
  sweeper = setInterval(() => {
    const now = Date.now();
    for (const [k, d] of dirs) if (now - d.usedAt > IDLE_MS) { try { if (d.w) d.w.close(); } catch { /* closed */ } dirs.delete(k); }
    if (!dirs.size && sweeper) { clearInterval(sweeper); sweeper = null; }
  }, 60000);
  if (sweeper.unref) sweeper.unref();
}

/** A counter that moves whenever this file may have changed; null when its folder is not watched (the caller polls as before). */
export function changeCount(file: string): number | null {
  if (typeof file !== "string" || !file) return null;
  const d = dirOf(path.dirname(path.resolve(file)));
  return d.w ? d.all + (d.files.get(fold(path.basename(file))) || 0) : null;
}
/** The same for anything in a folder (one of the .perm folders); `ignore`: names whose changes do not count (the server's own heartbeat file). */
export function dirChangeCount(dir: string, ignore: string[] = []): number | null {
  if (typeof dir !== "string" || !dir) return null;
  const d = dirOf(path.resolve(dir)); if (!d.w) return null;
  let n = d.all; const skip = new Set(ignore.map(fold));
  for (const [k, v] of d.files) if (!skip.has(k)) n += v;
  return n;
}
/** The folder was (re)made: a watcher on the old one would hear nothing. Close it so the next ask opens a fresh one. */
export function rewatch(dir: string): void {
  const k = path.resolve(dir), d = dirs.get(k); if (!d) return;
  try { if (d.w) d.w.close(); } catch { /* closed */ }
  dirs.delete(k);
}
/** How many folders are watched now (the load test and the doctor report it). */
export const watchedDirs = (): number => [...dirs.values()].filter((d) => d.w).length;
