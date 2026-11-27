// A log file that rotates by size: the desktop profile's <data>/logs/engine.log (spec 4.4). A Server never uses it (systemd's journal, launchd's file, or the terminal).
//   const log = createRotatingLog({ file: path.join(data, "logs", "engine.log") });   log.write("a line\n")
// When a write would take the file past maxBytes (default 5 MB), engine.log becomes engine.log.1, .1 becomes .2 and so on; keep (default 5) counts engine.log itself,
// so at most 5 x 5 MB is kept and the oldest is deleted. Writes are synchronous (a crash loses nothing already logged), and a failure never throws:
// a log must never break the engine. Each new file is made by createLocked (server.js passes secure-file.js's createLockedFile: owner-only, SG-6) before it is opened.
//   captureStream(stream, log, { echo })  sends everything written to process.stdout or process.stderr to the log; echo: also to the stream itself. -> the stream's own write
import fs from "node:fs";
import path from "node:path";

export const LOG_MAX_BYTES = 5 * 1024 * 1024;
export const LOG_KEEP = 5;

export interface RotatingLog { write(chunk: string | Uint8Array): void; close(): void; readonly file: string }

export function createRotatingLog(o: { file: string; maxBytes?: number; keep?: number; createLocked?: (file: string) => unknown }): RotatingLog {
  const file = o.file, max = o.maxBytes ?? LOG_MAX_BYTES, keep = Math.max(1, o.keep ?? LOG_KEEP);
  let fd: number | null = null, size = 0;
  const open = () => {
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); if (o.createLocked) o.createLocked(file); fd = fs.openSync(file, "a"); size = fs.fstatSync(fd).size; }
    catch { fd = null; size = 0; }
  };
  const close = () => { if (fd !== null) { try { fs.closeSync(fd); } catch { /* already closed */ } fd = null; } };
  const rotate = () => {
    close();
    try {
      if (keep === 1) fs.rmSync(file, { force: true });
      else {
        fs.rmSync(file + "." + (keep - 1), { force: true });
        for (let i = keep - 2; i >= 1; i--) { try { fs.renameSync(file + "." + i, file + "." + (i + 1)); } catch { /* not there yet */ } }
        fs.renameSync(file, file + ".1");
      }
    } catch { /* a rename that fails (a reader holding the file on Windows) keeps appending to the same file */ }
    open();
  };
  open();
  return {
    file,
    write(chunk) {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk);
      if (fd === null) open();
      if (fd === null) return;
      if (size > 0 && size + buf.length > max) rotate();
      if (fd === null) return;
      try { fs.writeSync(fd, buf); size += buf.length; } catch { /* a full disk drops the line */ }
    },
    close,
  };
}

type Write = (chunk: string | Uint8Array, enc?: unknown, cb?: unknown) => boolean;
interface WritableLike { write: Write }
export function captureStream(stream: WritableLike, log: RotatingLog, o: { echo?: boolean } = {}): Write {
  const own = stream.write.bind(stream) as Write;
  stream.write = ((chunk: string | Uint8Array, enc?: unknown, cb?: unknown) => {
    log.write(typeof chunk === "string" && typeof enc === "string" && enc !== "utf8" && enc !== "utf-8" ? Buffer.from(chunk, enc as BufferEncoding) : chunk);
    if (o.echo) return own(chunk, enc, cb);
    const done = typeof enc === "function" ? enc : cb;
    if (typeof done === "function") process.nextTick(done as () => void);
    return true;
  }) as Write;
  return own;
}
