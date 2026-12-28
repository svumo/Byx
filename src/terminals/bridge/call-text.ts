// Show all (GET /api/v2/term/<id>/call, http.ts): the whole input and output of one call of a chat. The chat's session file is read again, in chunks, by a fresh reader
// that keeps that one call unshortened and saves no pictures; the live tail (transcript-tail.ts) is not touched.
import fs from "node:fs";
import MASK from "../../../server/credential-mask.js";      // masked before any cut: a value lying across a cut would no longer be recognised
import type { Cli } from "../agents/types.ts";

export const MAX_CALL_TEXT = 1_000_000;
const CHUNK = 1 << 20;

export interface CallText { id: string; input: unknown; output: string | null; isError: boolean; cut: boolean }

// One file is read at a time for the whole Server, so several presses do not read several large files side by side. A press for a call that is already waiting joins that
// one; one whose read has begun does not (the chat may have written more since).
// A read that takes longer than READ_LIMIT_MS (a disk or a network folder that does not answer) fails, which the page shows with a retry, and the next one runs.
export const READ_LIMIT_MS = 20_000;
let last: Promise<unknown> = Promise.resolve();
const waiting = new Map<string, Promise<CallText | null>>();
export function readCall(agent: Pick<Cli, "reader">, file: string, callId: string, limitMs = READ_LIMIT_MS): Promise<CallText | null> {
  const key = JSON.stringify([file, callId]), had = waiting.get(key); if (had) return had;
  const read = last.then(() => { waiting.delete(key); return limited((stop) => readNow(agent, file, callId, stop), limitMs); });
  waiting.set(key, read); last = read.catch(() => null);
  return read;
}

function limited<T>(read: (stop: { now: boolean }) => Promise<T>, ms: number): Promise<T> {
  const stop = { now: false }; let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_ok, fail) => { timer = setTimeout(() => { stop.now = true; fail(new Error("reading the chat's session file took too long")); }, ms); });
  return Promise.race([read(stop), late]).finally(() => clearTimeout(timer));
}

// A result a reader wrote itself, for a call that was cut off (base.ts closeRunning): the CLI's own can still follow.
const CLOSED = new Set(["Interrupted", "Session ended"]);
const callIn = (items: any[], callId: string): any => { for (const it of items) for (const b of it.blocks || []) if (b.type === "tool_use" && b.id === callId) return b; return null; };

/** null: the file cannot be read, or has no such call. input is what the call was given; as text when it is over the limit. output: null while there is no result. */
async function readNow(agent: Pick<Cli, "reader">, file: string, callId: string, stop: { now: boolean }): Promise<CallText | null> {
  const norm = agent.reader({ keep: callId });
  let fh: fs.promises.FileHandle; try { fh = await fs.promises.open(file, "r"); } catch { return null; }
  try {
    const b = Buffer.alloc(CHUNK);
    for (;;) { const { bytesRead } = await fh.read(b, 0, b.length, null); if (!bytesRead) break;
      if (stop.now) return null;      // nobody waits for it any more
      const blk = callIn(norm.push(b.subarray(0, bytesRead)), callId);
      if (blk && blk.result && !CLOSED.has(String(blk.result.text))) break;      // the call and its result are whole: a CLI writes a result once, as one line
    }
    norm.flush();
  } finally { await fh.close(); }
  const blk = callIn(norm.items() as any[], callId); if (!blk) return null;
  let input: unknown = MASK.maskDeep(blk.input), output: string | null = blk.result ? MASK.mask(String(blk.result.text || "")) : null, cut = false;
  const json = JSON.stringify(input) || "";
  if (json.length > MAX_CALL_TEXT) { input = json.slice(0, MAX_CALL_TEXT); cut = true; }
  if (output !== null && output.length > MAX_CALL_TEXT) { output = output.slice(0, MAX_CALL_TEXT); cut = true; }
  return { id: callId, input, output, isError: !!(blk.result && blk.result.isError), cut };
}
