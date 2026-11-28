// A log file that rotates by size: the desktop profile's <data>/logs/engine.log (spec 4.4). A Server never uses it (systemd's journal, launchd's file, or the terminal).
//   const log = createRotatingLog({ file: path.join(data, "logs", "engine.log") });   log.write("a line\n")
// When a write would take the file past maxBytes (default 5 MB), engine.log becomes engine.log.1, .1 becomes .2 and so on; keep (default 5) counts engine.log itself,
// so at most 5 x 5 MB is kept and the oldest is deleted. Writes are synchronous (a crash loses nothing already logged), and a failure never throws:
// a log must never break the engine. Each new file is made by createLocked (server.js passes secure-file.js's createLockedFile: owner-only, SG-6) before it is opened.
//   captureStream(stream, log, { echo, fallback })  sends everything written to process.stdout or process.stderr to the log; echo: also to the stream itself, and a line the log
//                                         could not take goes to fallback (default: the stream) rather than nowhere (a data folder that cannot be written: its refusal still reaches
//                                         the shell). server.js gives stdout's capture stderr as its fallback, so stdout never carries anything but the ready line. -> the stream's own write
// (Only what goes through stream.write: a native abort's message still goes straight to fd 2.)
import fs from "node:fs";
import path from "node:path";

export const LOG_MAX_BYTES = 5 * 1024 * 1024;
export const LOG_KEEP = 5;

/** write -> false when the line could not be written (the file cannot be opened, a full disk) */
export interface RotatingLog { write(chunk: string | Uint8Array): boolean; close(): void; readonly file: string }

export function createRotatingLog(o: { file: string; maxBytes?: number; keep?: number; createLocked?: (file: string) => unknown }): RotatingLog {
  const file = o.file, max = o.maxBytes ?? LOG_MAX_BYTES, keep = Math.max(1, o.keep ?? LOG_KEEP);
  let fd: number | null = null, size = 0;
  const open = () => {
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); if (o.createLocked) o.createLocked(file); fd = fs.openSync(file, "a"); size = fs.fstatSync(fd).size; }
    catch { fd = null; size = 0; }
  };
  const close = () => { if (fd !== null) { try { fs.closeSync(fd); } catch { /* already closed */ } fd = null; } };
  // engine.log is moved aside first: only once that worked are the older files shifted. When it cannot be moved (a reader holding it on Windows), nothing older is
  // touched and the same file grows by up to another maxBytes before the next try.
  const aside = file + ".rotating";
  // The file moved aside becomes .1 once the older ones are shifted up (the oldest is deleted).
  const shiftIn = () => {
    if (keep === 1) { fs.rmSync(aside, { force: true }); return; }
    fs.rmSync(file + "." + (keep - 1), { force: true });
    for (let i = keep - 2; i >= 1; i--) { try { fs.renameSync(file + "." + i, file + "." + (i + 1)); } catch { /* not there yet */ } }
    fs.renameSync(aside, file + ".1");
  };
  const rotate = () => {
    close();
    // A .rotating file an earlier rotation could not finish is shifted in first; while it is still there, engine.log is not moved over it (that would lose its history).
    if (fs.existsSync(aside)) { try { shiftIn(); } catch { /* still held */ } }
    let moved = false;
    if (!fs.existsSync(aside)) { try { fs.renameSync(file, aside); moved = true; } catch { /* held open: keep appending */ } }
    if (moved) { try { shiftIn(); } catch { /* a numbered file held open: the older history may be one short, the new engine.log still starts empty */ } }
    open();
    if (!moved) size = 0;
  };
  open();
  return {
    file,
    write(chunk) {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk);
      if (fd === null) open();
      if (fd === null) return false;
      if (size > 0 && size + buf.length > max) rotate();
      if (fd === null) return false;
      try { fs.writeSync(fd, buf); size += buf.length; return true; } catch { return false; }
    },
    close,
  };
}

type Write = (chunk: string | Uint8Array, enc?: unknown, cb?: unknown) => boolean;
interface WritableLike { write: Write }
export function captureStream(stream: WritableLike, log: RotatingLog, o: { echo?: boolean; fallback?: Write } = {}): Write {
  const own = stream.write.bind(stream) as Write, refused = o.fallback || own;
  stream.write = ((chunk: string | Uint8Array, enc?: unknown, cb?: unknown) => {
    const kept = log.write(typeof chunk === "string" && typeof enc === "string" && enc !== "utf8" && enc !== "utf-8" ? Buffer.from(chunk, enc as BufferEncoding) : chunk);
    if (o.echo) return own(chunk, enc, cb);
    if (!kept) return refused(chunk, enc, cb);
    const done = typeof enc === "function" ? enc : cb;
    if (typeof done === "function") process.nextTick(done as () => void);
    return true;
  }) as Write;
  return own;
}
