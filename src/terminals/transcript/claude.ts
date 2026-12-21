// Claude Code transcript lines (the <session id>.jsonl a real terminal writes) -> the item stream (base.ts does the reading; this is what Claude Code's lines mean).
// Built from one real capture (test/fixtures/v2-term/); compaction lines are handled from Claude Code's documented names and are not
// covered by a live capture (their fixture is synthetic).
import { MAX_COMPACT, MAX_RESULT, clampInput, clean, clip, createNormalizer as makeNormalizer, textBlocks, toolLabel, ts, withImages } from "./base.ts";
import type { Block, Hooks, J, Normalizer, ReaderOptions, Store } from "./base.ts";

export { mergeMarkers, snapshot, contextStats, contextWindowFor, toolLabel, clampInput, textBlocks } from "./base.ts";

function resultText(c: unknown): string {
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return "";
  return c.map((b: J) => (b && b.type === "text" ? String(b.text || "") : b && b.type === "image" ? "[image]" : "")).filter(Boolean).join("\n");
}
// The pictures in a tool_result's content: Claude Code writes an image block { type: "image", source: { type: "base64", media_type, data } } for a Read of a picture and for
// an MCP tool's screenshot. A source of any other kind (a synced record's byx-image, sync-redact.js) has no bytes here and stays "[image]" in the text.
function resultPictures(c: unknown): { data: unknown; mediaType: unknown }[] {
  if (!Array.isArray(c)) return [];
  return c.filter((b: J) => b && b.type === "image" && b.source && b.source.type === "base64").map((b: J) => ({ data: b.source.data, mediaType: b.source.media_type }));
}
// permissionDecision on the tool_result line: { decision:"accept", grantScope:"once" } -> "once" | "session" | "denied" | null
export function decisionOf(d: unknown): "once" | "session" | "denied" | null {
  if (!d || typeof d !== "object") return null;
  const x = d as J, v = String(x.decision || "").toLowerCase();
  if (v === "accept" || v === "allow") return x.grantScope && x.grantScope !== "once" ? "session" : "once";
  if (v === "reject" || v === "deny" || v === "denied") return "denied";
  return null;
}
const usageOf = (u: J | null | undefined) => (u && typeof u === "object" ? { input: u.input_tokens || 0, output: u.output_tokens || 0, cacheWrite: u.cache_creation_input_tokens || 0, cacheRead: u.cache_read_input_tokens || 0 } : null);

/** Background work a chat still has open: sub-agents (Agent with run_in_background), shell jobs (Bash with run_in_background) and Monitor watches. */
export interface Background { agents: number; jobs: number; monitors: number }

// What Claude Code writes (test/fixtures/v2-term/claude-background.jsonl, v2/terminal-bridge.README.md "Background work"):
//   launch: the tool_result line's toolUseResult has backgroundTaskId (a Bash job), or isAsync + status "async_launched" + agentId (an Agent), or taskId + timeoutMs + persistent (a Monitor)
//   end:    a <task-notification> with the same <task-id> and a <status> (completed, failed, killed or stopped), as a user line, or as a queued_command attachment when it arrived mid-turn
//           (a Monitor's event notification has no <status>: the watch goes on)
const NOTE_START = /^\s*<task-notification[\s>]/, NOTE_ID = /<task-id>([^<\s]{1,100})<\/task-id>/, NOTE_STATUS = /<status>[A-Za-z_]{1,30}<\/status>/;

/** The open background work of one Claude Code process, read line by line off its transcript. feed(line, since): a launch older than `since` (ms, the process's start) is from an earlier run and is not counted. */
export function createLedger() {
  const open = { agents: new Set<string>(), jobs: new Set<string>(), monitors: new Set<string>() };
  const ended = (text: unknown): void => {
    if (typeof text !== "string" || !NOTE_START.test(text) || !NOTE_STATUS.test(text)) return;
    const id = NOTE_ID.exec(text); if (!id) return;
    for (const s of Object.values(open)) s.delete(id[1]!);
  };
  return {
    feed(raw: unknown, since = 0): void {
      const j = raw as J | null; if (!j || typeof j !== "object") return;
      if (j.type === "attachment") { const a = j.attachment; if (a && a.type === "queued_command") ended(a.prompt); return; }
      if (j.type !== "user" || j.isSidechain) return;
      const c = j.message && j.message.content;
      if (typeof c === "string") { ended(c); return; }
      if (!Array.isArray(c)) return;
      for (const b of c as J[]) if (b && b.type === "text") ended(b.text);
      const r = j.toolUseResult; if (!r || typeof r !== "object" || (since > 0 && ts(j) > 0 && ts(j) < since)) return;
      if (typeof r.backgroundTaskId === "string" && r.backgroundTaskId) open.jobs.add(r.backgroundTaskId);
      else if (r.isAsync === true && r.status === "async_launched" && typeof r.agentId === "string" && r.agentId) open.agents.add(r.agentId);
      else if (typeof r.taskId === "string" && r.taskId && typeof r.timeoutMs === "number" && typeof r.persistent === "boolean") open.monitors.add(r.taskId);
    },
    /** background work does not outlive its process: a resume, an exit and a restart start from nothing */
    clear(): void { for (const s of Object.values(open)) s.clear(); },
    counts: (): Background => ({ agents: open.agents.size, jobs: open.jobs.size, monitors: open.monitors.size }),
    total: (): number => open.agents.size + open.jobs.size + open.monitors.size,
  };
}
export type Ledger = ReturnType<typeof createLedger>;

function claudeHooks(s: Store, opts: ReaderOptions = {}): Hooks {
  const seen = new Set<string>();
  let title: string | null = null;
  const touch = s.touch;
  const ledger = createLedger();

  function userLine(j: J): void {
    if (j.isMeta) return;
    if (j.isCompactSummary) { touch({ type: "compact", id: j.uuid || "compact-" + s.order.length, at: ts(j), text: clip(resultText(j.message && j.message.content), MAX_COMPACT) }); return; }
    const c = j.message && j.message.content, at = ts(j), blocks: Block[] = [];
    if (typeof c === "string") blocks.push(...textBlocks(c, clean));
    else if (Array.isArray(c)) {
      for (const b of c as J[]) {
        if (!b || typeof b !== "object") continue;
        if (b.type === "text") blocks.push(...textBlocks(b.text, clean));
        else if (b.type === "image") {
          const src = b.source || {}, blk: Block = { type: "image", mediaType: src.media_type || "image/*" };
          if (src.type === "byx-image" && typeof src.sha256 === "string" && /^[0-9a-f]{64}$/.test(src.sha256)) blk.sha256 = src.sha256;      // a picture a Byx Desktop synced (sync-redact.js): stored on the Server by its hash
          blocks.push(blk);
        }
        else if (b.type === "tool_result") {
          const res: J = withImages({ text: clip(resultText(b.content), MAX_RESULT), isError: !!b.is_error, decision: decisionOf(j.permissionDecision) }, resultPictures(b.content), opts.image);      // its pictures by file name (base.ts resultImages)
          if (resultText(b.content).length > MAX_RESULT) res.truncated = true;
          const home = s.tools.get(b.tool_use_id), msg = home && s.byId.get(home);
          const blk = msg && msg.blocks && msg.blocks.find((x) => x.type === "tool_use" && x.id === b.tool_use_id);
          if (msg && msg.blocks && blk) { const nb = msg.blocks.slice(); nb[nb.indexOf(blk)] = { ...blk, status: res.isError ? "error" : "done", result: res }; touch({ ...msg, blocks: nb }); }
          else blocks.push({ type: "tool_result", toolUseId: String(b.tool_use_id || ""), text: res.text, isError: res.isError });
        }
      }
    }
    if (!blocks.length) return;
    touch({ type: "message", id: j.uuid || "user-" + s.order.length, role: "user", at, sidechain: !!j.isSidechain, blocks });
  }

  function assistantLine(j: J): void {
    const m = j.message; if (!m) return;
    const id = m.id || j.uuid || "assistant-" + s.order.length, at = ts(j);
    const prev = s.byId.get(id);
    const item: J = prev ? { ...prev, blocks: [...(prev.blocks || [])] } : { type: "message", id, role: "assistant", at, model: m.model || undefined, sidechain: !!j.isSidechain, blocks: [] };
    let added = false;
    for (const b of (Array.isArray(m.content) ? m.content : []) as J[]) {
      if (!b || typeof b !== "object") continue;
      if (b.type === "text") { if (String(b.text || "").trim()) { item.blocks.push({ type: "text", text: clean(b.text) }); added = true; } }
      else if (b.type === "thinking") { item.blocks.push({ type: "thinking", text: clean(b.thinking) }); added = true; }
      else if (b.type === "redacted_thinking") { item.blocks.push({ type: "thinking", text: "", redacted: true }); added = true; }
      else if (b.type === "tool_use" || b.type === "server_tool_use") {
        if (item.blocks.some((x: Block) => x.type === "tool_use" && x.id === b.id)) continue;
        const { input, truncated } = clampInput(b.input);
        const blk: Block = { type: "tool_use", id: String(b.id || ""), name: String(b.name || ""), label: toolLabel(b.name, b.input), input, status: "running", result: null };
        if (truncated) blk.truncated = true;
        item.blocks.push(blk); s.tools.set(blk.id!, id); added = true;
      }
    }
    const u = usageOf(m.usage); if (u) item.usage = u;
    if (m.stop_reason) item.stopReason = m.stop_reason;
    if (added || (u && prev)) touch(item as never);
  }

  return {
    line(raw) {
      const j = raw as J | null;
      if (!j || typeof j !== "object") return;
      if (j.uuid) { if (seen.has(j.uuid)) return; seen.add(j.uuid); }
      ledger.feed(j);
      switch (j.type) {
        case "user": return userLine(j);
        case "assistant": return assistantLine(j);
        case "ai-title": if (typeof j.aiTitle === "string" && j.aiTitle) title = j.aiTitle.slice(0, 120); return;
        case "system":
          if (j.subtype === "turn_duration") touch({ type: "turn_end", id: j.uuid || "turn-" + s.order.length, at: ts(j), durationMs: j.durationMs || 0 });
          else if (j.subtype === "compact_boundary") touch({ type: "compact", id: j.uuid || "compact-" + s.order.length, at: ts(j), text: clip(String(j.content || ""), MAX_COMPACT) });
          return;
        default: return;       // attachments, bookkeeping, api-request*, file-history-*, ... never reach the browser
      }
    },
    title: () => title,
    background: () => ledger.counts(),
  };
}

/** A reader for one Claude Code transcript: push(bytes) -> items that changed, flush, reset, items(), title, errors. opts.image: where a tool's pictures are saved (base.ts resultImages). */
export function createNormalizer(opts: ReaderOptions = {}): Normalizer { return makeNormalizer((s) => claudeHooks(s, opts)); }
