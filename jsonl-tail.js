"use strict";
// Follow a file that another process appends JSON lines to (hook events, Claude's session transcript).
//
//   const tail = createTail(file, { lastBytes });
//   tail.read() -> { lines, reset, backlog }
//
// lines     the whole lines that are new since the last read. A line still being written waits for its newline, and offsets are bytes,
//           so a multibyte character cut by a read boundary is never damaged. At most 4 MB is read per call; the next call goes on from there.
// reset     the file got shorter (it was replaced or truncated), so reading started over.
// backlog   these lines were already in the file when reading (re)started, rather than appearing while it was followed.
// lastBytes start this far from the end, at the next line start, instead of reading the whole file (default: the whole file).
// A missing or unreadable file is simply no lines; the next read tries again.
const fs = require("fs");

const CHUNK = 4 << 20, NEWLINE = 0x0a, EMPTY = Buffer.alloc(0);

function createTail(file, { lastBytes = Infinity } = {}) {
  let started = false, off = 0, rest = EMPTY, dropFirst = false, backlog = true;
  // Starting mid-file begins one byte early: whatever comes before the first newline is then always safe to drop, even when the window began exactly on a line start.
  function begin(size) {
    const start = Math.max(0, size - lastBytes);
    started = true; off = start > 0 ? start - 1 : 0; dropFirst = start > 0; rest = EMPTY; backlog = true;
  }
  function readChunk(size) {
    const fd = fs.openSync(file, "r");
    try { const b = Buffer.allocUnsafe(Math.min(size - off, CHUNK)); return b.subarray(0, fs.readSync(fd, b, 0, b.length, off)); }
    finally { fs.closeSync(fd); }
  }
  function read() {
    let size; try { size = fs.statSync(file).size; } catch { return { lines: [], reset: false, backlog: false }; }
    const reset = started && size < off;
    if (!started || reset) begin(size);
    const out = { lines: [], reset, backlog: false };
    if (size === off) return out;
    let chunk; try { chunk = readChunk(size); } catch { return out; }
    off += chunk.length;
    const buf = rest.length ? Buffer.concat([rest, chunk]) : chunk, cut = buf.lastIndexOf(NEWLINE);
    if (cut < 0) { rest = Buffer.from(buf); return out; }
    rest = Buffer.from(buf.subarray(cut + 1));
    const lines = buf.subarray(0, cut).toString("utf8").split("\n");
    if (dropFirst) { lines.shift(); dropFirst = false; }
    out.lines = lines.filter(Boolean); out.backlog = backlog; backlog = false;
    return out;
  }
  return { file, read };
}

module.exports = { createTail };
