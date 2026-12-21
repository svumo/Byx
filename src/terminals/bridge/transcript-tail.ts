// The bridge's read of a terminal's session file: tailed incrementally into the terminal's reader (src/terminals/transcript/*), only while someone has the chat open;
// and the title of a chat nobody has open, from the start and the end of the file only.
import fs from "node:fs";
import MASK from "../../../server/credential-mask.js";      // Library > Credentials: a value Byx loaded reads "[credential <name>]" in the chat's items
import type { ImageSaver, Normalizer } from "../transcript/base.ts";
import * as claude from "../transcript/claude.ts";
import type { Ledger } from "../transcript/claude.ts";
import * as codex from "../transcript/codex.ts";
import * as copilot from "../transcript/copilot.ts";

export const MAX_INITIAL_BYTES = 12 << 20, READ_CHUNK = 8 << 20;

/** The part of a watcher (terminal-bridge.js) this reads and keeps. cli: "codex" | "copilot" | null (Claude Code); cop: not Claude Code. image: where a tool's pictures are saved. */
export interface TailState { cli: string | null; cop: boolean; image?: ImageSaver | null; norm: Normalizer | null; trFile: string | null; trOff: number; partialRead: boolean; title: string | null; titleAt: number; titleKey: string }

/**
 * The newest entry of a chat's items made after `since` that shows the CLI has moved on: an assistant message (of the main thread), a prompt typed in, the end of a turn
 * or a compaction. 0 when there is none. Used to drop a "needs you" card the transcript has gone past (terminal-bridge.js). An assistant message that still has a call
 * of `tool` running is not counted (the request may be about that very call); with no tool named, no message with a running call counts. Only the last `look` items are read.
 */
export function movedOnAt(items: readonly any[], since: number, tool = "", look = 60): number {
  if (!(since > 0) || !Array.isArray(items)) return 0;
  for (let i = items.length - 1, n = 0; i >= 0 && n < look; i--, n++) {
    const it = items[i]; if (!it || it.sidechain) continue;
    const at = Number(it.at) || 0; if (at <= since) continue;
    if (it.type === "turn_end" || it.type === "compact") return at;
    if (it.type !== "message" || !Array.isArray(it.blocks)) continue;
    if (it.role === "user" && it.blocks.some((b: any) => b && b.type === "text" && String(b.text || "").trim())) return at;
    if (it.role === "assistant" && !it.blocks.some((b: any) => b && b.type === "tool_use" && b.status === "running" && (!tool || b.name === tool))) return at;
  }
  return 0;
}

/** The reader for the terminal's CLI, with the watcher's picture saver (bridge/images.ts saveToolImage) when it has one. */
export const readerFor = (w: { cli: string | null; cop: boolean; image?: ImageSaver | null }): Normalizer => (w.cli === "codex" ? codex : w.cop ? copilot : claude).createNormalizer({ image: w.image || null });

/** Read what was added to the file since the last call. reset: the reader started over (a new file, or the file got shorter). null: the file cannot be read. */
export function readTail(w: TailState, file: string): { reset: boolean; changed: unknown[] } | null {
  let st: fs.Stats; try { st = fs.statSync(file); } catch { return null; }
  let reset = false;
  if (w.trFile !== file || st.size < w.trOff) { w.norm = readerFor(w); w.trFile = file; w.trOff = 0; w.partialRead = false; reset = true; }
  if (!w.norm) { w.norm = readerFor(w); w.trOff = 0; reset = true; }
  let changed: unknown[] = [];
  let fd: number; try { fd = fs.openSync(file, "r"); } catch { return null; }
  try {
    if (w.trOff === 0 && st.size > MAX_INITIAL_BYTES) {          // a huge session: keep the newest part, from a whole line
      w.trOff = st.size - MAX_INITIAL_BYTES; w.partialRead = true;
      const b = Buffer.alloc(Math.min(1 << 20, st.size - w.trOff)); const n = fs.readSync(fd, b, 0, b.length, w.trOff); const nl = b.slice(0, n).indexOf(10);
      w.trOff += nl >= 0 ? nl + 1 : n;
    }
    for (let guard = 0; guard < 4 && w.trOff < st.size; guard++) {
      const b = Buffer.alloc(Math.min(st.size - w.trOff, READ_CHUNK)); const n = fs.readSync(fd, b, 0, b.length, w.trOff); if (!n) break;
      w.trOff += n; changed = changed.concat(MASK.maskDeep(w.norm!.push(b.slice(0, n))) as unknown[]);
    }
  } finally { fs.closeSync(fd); }
  return { reset, changed };
}

// Background work (a sub-agent, a shell job, a Monitor) of a Claude Code chat, read off its session file by a light scan that runs whether or not anyone has the chat open:
// only the lines that can launch or end such work are parsed (claude.ts createLedger). A server start reads the newest BG_TAIL_BYTES of the file; after that only what was added.
export const BG_TAIL_BYTES = 4 << 20, BG_READ_MAX = 8 << 20;
const BG_WORDS = ["task-notification", "backgroundTaskId", "async_launched", '"persistent"'];

/** The part of a watcher this keeps: the ledger, the file and offset it has read to, and the bytes of an unfinished last line. */
export interface BgScan { bg: Ledger; bgFile: string | null; bgOff: number; bgRest: Buffer }

/** Feed the ledger what was added to the session file since the last call. since: when this process started (ms): launches before it are from an earlier run. -> true when the file could be read. */
export function readBackground(w: BgScan, file: string, since = 0): boolean {
  let st: fs.Stats; try { st = fs.statSync(file); } catch { return false; }
  let skipFirst = false;
  if (w.bgFile !== file || st.size < w.bgOff) { w.bg.clear(); w.bgFile = file; w.bgRest = Buffer.alloc(0); w.bgOff = Math.max(0, st.size - BG_TAIL_BYTES); skipFirst = w.bgOff > 0; }
  if (st.size === w.bgOff) return true;
  let fd: number; try { fd = fs.openSync(file, "r"); } catch { return false; }
  try {
    const n0 = Math.min(st.size - w.bgOff, BG_READ_MAX), b = Buffer.alloc(n0), n = fs.readSync(fd, b, 0, n0, w.bgOff);
    w.bgOff += n;
    let buf = Buffer.concat([w.bgRest, b.slice(0, n)]);
    if (skipFirst) { const nl = buf.indexOf(10); buf = nl >= 0 ? buf.slice(nl + 1) : Buffer.alloc(0); }       // a start in the middle of the file: from the first whole line
    const last = buf.lastIndexOf(10); w.bgRest = last >= 0 ? buf.slice(last + 1) : buf;
    if (last < 0) return true;
    for (const l of buf.slice(0, last).toString("utf8").split("\n")) {
      if (!BG_WORDS.some((x) => l.includes(x))) continue;
      let j: unknown; try { j = JSON.parse(l); } catch { continue; }
      w.bg.feed(j, since);
    }
  } finally { fs.closeSync(fd); }
  return true;
}

// The title of a terminal nobody has open: look only at the start and the end of the file (ai-title lines are small). At most every 10 s, and only when the file changed.
export function scanTitle(w: TailState, file: string | null, now: number): void {
  if (!file || now - w.titleAt < 10000) return;
  w.titleAt = now; let st: fs.Stats; try { st = fs.statSync(file); } catch { return; }
  const key = file + ":" + st.size; if (key === w.titleKey) return; w.titleKey = key;
  let fd: number; try { fd = fs.openSync(file, "r"); } catch { return; }
  try {
    const parts: string[] = [], size = st.size, span = 96 * 1024;
    const rd = (pos: number, len: number) => { const b = Buffer.alloc(len); const n = fs.readSync(fd, b, 0, len, pos); return b.slice(0, n).toString("utf8"); };
    parts.push(rd(0, Math.min(size, span))); if (size > span * 2) parts.push(rd(size - span, span));
    for (const part of parts) for (const l of part.split("\n")) if (l.includes('"ai-title"')) { try { const j = JSON.parse(l); if (j.type === "ai-title" && typeof j.aiTitle === "string" && j.aiTitle) w.title = j.aiTitle.slice(0, 120); } catch {} }
  } finally { fs.closeSync(fd); }
}
