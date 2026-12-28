// Show all (GET /api/v2/term/<id>/call, http.ts): the whole input and output of one call of a chat. The chat's session file is read again, in chunks, by a fresh reader
// that keeps that one call unshortened and saves no pictures; the live tail (transcript-tail.ts) is not touched.
import fs from "node:fs";
import MASK from "../../../server/credential-mask.js";      // masked before any cut: a value lying across a cut would no longer be recognised
import type { Cli } from "../agents/types.ts";

export const MAX_CALL_TEXT = 1_000_000;
const CHUNK = 1 << 20;

export interface CallText { id: string; input: unknown; output: string | null; isError: boolean; cut: boolean }

/** null: the file cannot be read, or has no such call. input is what the call was given; as text when it is over the limit. output: null while there is no result. */
export async function readCall(agent: Pick<Cli, "reader">, file: string, callId: string): Promise<CallText | null> {
  const norm = agent.reader({ keep: callId });
  let fh: fs.promises.FileHandle; try { fh = await fs.promises.open(file, "r"); } catch { return null; }
  try {
    const b = Buffer.alloc(CHUNK);
    for (;;) { const { bytesRead } = await fh.read(b, 0, b.length, null); if (!bytesRead) break; norm.push(b.subarray(0, bytesRead)); }
    norm.flush();
  } finally { await fh.close(); }
  for (const item of norm.items() as any[]) {
    const blk = (item.blocks || []).find((x: any) => x.type === "tool_use" && x.id === callId);
    if (!blk) continue;
    let input: unknown = MASK.maskDeep(blk.input), output: string | null = blk.result ? MASK.mask(String(blk.result.text || "")) : null, cut = false;
    const json = JSON.stringify(input) || "";
    if (json.length > MAX_CALL_TEXT) { input = json.slice(0, MAX_CALL_TEXT); cut = true; }
    if (output !== null && output.length > MAX_CALL_TEXT) { output = output.slice(0, MAX_CALL_TEXT); cut = true; }
    return { id: callId, input, output, isError: !!(blk.result && blk.result.isError), cut };
  }
  return null;
}
