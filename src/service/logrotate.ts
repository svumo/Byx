// Log rotation for the launchd agent: launchd writes the server's stdout and stderr to ~/Library/Logs/byx/byx.log and never rotates it (systemd's journal does that on Linux).
// Only under Byx's own agent (XPC_SERVICE_NAME is com.byx.server), at startup and every 30 minutes:
//   - only when fd 1 is a regular file, it is the agent's log file (same device and inode), and it is larger than 20 MB;
//   - the log is copied to byx.log.1.tmp (created exclusively, so it gets the log's own 600 mode), locked down through secure-file, and renamed over byx.log.1
//     (a failed copy keeps the previous byx.log.1);
//   - then fd 1 is truncated to 0. launchd opened the file with O_APPEND, so the next write lands at the start.
// This is "copytruncate": a line written between the copy and the truncate is lost. The rotation never chmods anything itself (secure-file.js does, SG-6).
import fs from "node:fs";
import type { Env } from "../platform/types.ts";
import { agentPaths } from "./launchd.ts";
import { underLaunchd } from "./profile.ts";

export const ROTATE_BYTES = 20 * 1024 * 1024;
export const ROTATE_EVERY_MS = 30 * 60 * 1000;

type StatLike = { isFile(): boolean; size: number; dev: number; ino: number };
export interface RotateFs {
  fstatSync(fd: number): StatLike;
  statSync(p: string): StatLike;
  rmSync(p: string, o: { force: boolean }): void;
  copyFileSync(src: string, dst: string, mode: number): void;
  ftruncateSync(fd: number, len: number): void;
  renameSync(from: string, to: string): void;
}

export interface RotateDeps {
  /** the log file (agentPaths(home).log) */
  log: string;
  secure: { lockDownFile(file: string): void };
  /** the file descriptor launchd gave the log (1, stdout) */
  fd?: number;
  /** a test passes its own */
  fs?: RotateFs;
  limit?: number;
}

/** One rotation pass. -> "rotated", or why not ("not-a-file", "other-file", "small", or "failed: ..."). */
export function rotateOnce(d: RotateDeps): string {
  const f = d.fs || (fs as unknown as RotateFs), fd = d.fd ?? 1, limit = d.limit ?? ROTATE_BYTES;
  let out: StatLike, file: StatLike;
  try { out = f.fstatSync(fd); } catch { return "not-a-file"; }
  if (!out.isFile()) return "not-a-file";
  try { file = f.statSync(d.log); } catch { return "other-file"; }
  if (file.dev !== out.dev || file.ino !== out.ino) return "other-file";      // stdout is some other file: leave it alone
  if (out.size <= limit) return "small";
  const old = d.log + ".1", tmp = old + ".tmp";
  try {
    // copy to a temp file first and rename it over .1 only once it is complete and locked: a failed copy (a full disk) keeps the previous .1
    f.rmSync(tmp, { force: true });
    f.copyFileSync(d.log, tmp, fs.constants.COPYFILE_EXCL);
    d.secure.lockDownFile(tmp);
    f.renameSync(tmp, old);
    f.ftruncateSync(fd, 0);
    return "rotated";
  } catch (e) { return "failed: " + String((e as { code?: string; message?: string } | null)?.code || (e as Error)?.message || e).slice(0, 80); }
}

/** Starts the rotation when Byx runs under its launchd agent: once now, then every 30 minutes (the timer does not keep node alive). -> the timer, or null. */
export function startLogRotation(o: { env: Env; home: string; secure: RotateDeps["secure"]; log?: (s: string) => void; every?: number }): ReturnType<typeof setInterval> | null {
  if (!underLaunchd(o.env)) return null;
  const pass = () => { const r = rotateOnce({ log: agentPaths(o.home).log, secure: o.secure }); if (o.log && (r === "rotated" || r.startsWith("failed"))) o.log("log rotation: " + r); };
  pass();
  const t = setInterval(pass, o.every ?? ROTATE_EVERY_MS); t.unref();
  return t;
}
