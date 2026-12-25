// Has a chat's transcript moved past a permission question for open_my_chrome (status.ts takeAsked)? Read at the moment the question's note is used, so it holds with
// nobody watching the chat. The question carries no tool call id (PermissionRequest gives the tool's name and input only), so it is the question's time that counts:
// a result of a call of the tool since then (allowed or refused, a call that asks Byx has none yet), a later message, or an interrupt. A sub-agent has its own file.
// Unreadable, or a file whose part read here does not reach back to the question, is answered yes: that only means asking again, a wrong no could open Chrome.
import fs from "node:fs";
import path from "node:path";

const TAIL = 4 << 20;
const INTERRUPTED = /^\[Request interrupted by user/;

// The file's last entries. cut: it is longer than what was read.
interface Tail { list: any[]; cut: boolean }
function tailOf(file: string): Tail {
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size, b = Buffer.alloc(Math.min(size, TAIL));
    const n = fs.readSync(fd, b, 0, b.length, size - b.length);
    const list = b.subarray(0, n).toString("utf8").split("\n").flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });      // (a first line cut in half, a last one half written)
    return { list, cut: size > TAIL };
  } finally { fs.closeSync(fd); }
}
const reaches = ({ list, cut }: Tail, since: number): boolean => !cut || list.some((e) => Date.parse(e?.timestamp) < since);
const blocksOf = (e: any): any[] => { const c = e?.message?.content; return Array.isArray(c) ? c : typeof c === "string" ? [{ type: "text", text: c }] : []; };
const interrupted = (e: any, since: number): boolean => e?.type === "user" && Date.parse(e.timestamp) >= since && blocksOf(e).some((b) => b?.type === "text" && INTERRUPTED.test(String(b.text)));

function answered({ list, cut }: Tail, since: number, tool: string): boolean {
  const calls = new Set<string>(), others = new Set<string>(), asking = new Set<string>();      // the tool's calls, every other tool's, and the model's messages that made the tool's
  for (const e of list) for (const b of e?.type === "assistant" ? blocksOf(e) : []) if (b?.type === "tool_use") { if (b.name === tool) { calls.add(b.id); asking.add(e.message.id); } else others.add(b.id); }
  const ours = (id: string): boolean => calls.has(id) || (cut && !others.has(id));      // a result whose call is before the part read may be this tool's
  return list.some((e) => {
    const at = Date.parse(e?.timestamp);
    if (!(at >= since)) return false;
    // isVirtual: a call a script tool made, written only when the script ends, so it says nothing about the turn
    if (e.type === "assistant") return at > since && !e.isVirtual && !asking.has(e.message?.id);
    if (e.type !== "user") return false;
    return blocksOf(e).some((b) => (b?.type === "tool_result" ? ours(b.tool_use_id) : b?.type === "text" && !e.isMeta && !!String(b.text).trim()));
  });
}

// <session>.jsonl -> <session>/subagents/agent-<id>.jsonl, or one folder per workflow below that
function agentFile(transcript: string, agent: string): string {
  const dir = path.join(transcript.replace(/\.jsonl$/, ""), "subagents"), name = "agent-" + agent.replace(/[^\w-]/g, "") + ".jsonl";
  const own = path.join(dir, name), at = [own];
  try { for (const w of fs.readdirSync(path.join(dir, "workflows"))) at.push(path.join(dir, "workflows", w, name)); } catch { /* no workflows */ }
  return at.find((f) => fs.existsSync(f)) || own;
}

export function movedPast(transcript: string, { since, agent, tool }: { since: number; agent: string; tool: string }): boolean {
  try {
    const all = tailOf(transcript), main = { list: all.list.filter((e) => e && !e.isSidechain), cut: all.cut };
    if (!reaches(all, since) || main.list.some((e) => interrupted(e, since))) return true;      // any interrupt, whoever asked
    if (!agent) return answered(main, since, tool);
    const own = tailOf(agentFile(transcript, agent));
    return !reaches(own, since) || own.list.some((e) => interrupted(e, since)) || answered(own, since, tool);
  } catch { return true; }
}
