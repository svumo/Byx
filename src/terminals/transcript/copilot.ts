// GitHub Copilot CLI session lines (<COPILOT_HOME>/session-state/<sid>/events.jsonl) -> the same item stream claude.ts gives for Claude Code (base.ts does the reading),
// so the chat page renders both CLIs with no Copilot-specific code. Plus usage(): context size, window and session cost.
// Mapping and edge cases: research ticket #117 (branch research/copilot-items); cost fields: #115 (branch research/copilot-cost).
// Observed with copilot 1.0.114. Never forwarded: model.*, instruction.*, system.message, session.usage_* bodies (up to ~17 KB a line).
import { MAX_COMPACT, strBase as base, cleanStr as clean, clip, createNormalizer as makeNormalizer, first, lineCount, resultClip, str, textBlocks, toolInput, toolLabel as claudeLabel, ts, withImages } from "./base.ts";
import type { Block, Hooks, J, Normalizer, ReaderOptions, Store } from "./base.ts";

// A short label for a Copilot tool call. Copilot names its tools in lower case (view, create, edit, powershell, grep, glob, task ...).
export function toolLabel(r: J): string {
  const a: J = r.arguments && typeof r.arguments === "object" ? r.arguments : {};
  if (r.toolTitle) return first(r.toolTitle);
  switch (str(r.name).toLowerCase()) {
    case "view": case "create": case "edit": case "str_replace_editor": return base(a.path || a.file_path);
    case "powershell": case "bash": case "shell": return first(a.command);
    case "grep": case "glob": return first(a.pattern);
    case "task": return first(a.description || a.name || a.agent_type);
    case "web_fetch": { try { return new URL(str(a.url)).hostname; } catch { return first(a.url); } }
    case "ask_user": return first(a.question);
    case "sql": return first(a.description || a.query);
    default: return r.intentionSummary ? first(r.intentionSummary) : claudeLabel(r.name, a);
  }
}

function decisionFor(kind: unknown, allowAll: boolean): "once" | "session" | "denied" | null {
  const k = str(kind).toLowerCase();
  if (k === "approved") return allowAll ? "session" : "once";
  if (/^(denied|rejected)/.test(k)) return "denied";
  return null;
}

// A tool's pictures (copilot 1.0.114, a view of a .png): the bytes come first, on their own line, session.binary_asset { assetId: "sha256:...", type: "image", mimeType,
// data: base64 }, and the tool.execution_complete right after names them in result.binaryResultsForLlm [{ type: "image", assetId }]. The newest few assets are kept
// until a result names them (only when the reader has somewhere to save pictures); an asset no result names is never saved.
const KEEP_ASSETS = 4;

function copilotHooks(s: Store, opts: ReaderOptions = {}): Hooks {
  const seen = new Set<string>();
  let allowAll = false, lastMainHadTools = false, lastUserAt = 0, model: string | null = null;
  const turns = new Map<string, string>(), reqs = new Map<string, string>(), decisions = new Map<string, string>(), assets = new Map<string, { data: unknown; mediaType: unknown }>();
  let ctx: { tokens: number; window: number; model: string | null } | null = null, nanoBase = 0, nanoSince = 0, premium = 0, priced = true;
  const touch = s.touch;

  function toolBlock(r: J): Block {
    const { input, truncated } = toolInput(r.arguments, str(r.toolCallId), opts.keep);
    const b: Block = { type: "tool_use", id: str(r.toolCallId), name: str(r.name), label: toolLabel(r), input, status: "running", result: null };
    if (truncated) b.truncated = true;
    if (r.mcpServerName && r.mcpToolName) b.mcp = { server: str(r.mcpServerName), tool: str(r.mcpToolName) };
    if (b.name === "create" && r.arguments && typeof r.arguments.file_text === "string") b.lines = { add: lineCount(r.arguments.file_text), del: 0 };      // a new file: every line of the whole text, before it is shortened
    return b;
  }

  function userMessage(j: J, d: J): void {
    if (d.source || (Array.isArray(d.causalDependencies) && d.causalDependencies.length)) return;      // background-agent notifications, not the person
    const blocks = textBlocks(str(d.content), clean); if (!blocks.length) return;
    s.closeRunning("Interrupted"); lastMainHadTools = false; lastUserAt = ts(j);
    touch({ type: "message", id: str(d.messageId) || "user-" + s.order.length, role: "user", at: ts(j), sidechain: false, blocks });
  }

  function assistantMessage(j: J, d: J): void {
    const side = turns.get(str(d.turnId)), blocks: Block[] = [];
    if (str(d.reasoningText).trim()) blocks.push({ type: "thinking", text: clean(d.reasoningText) });
    else if (d.reasoningOpaque) blocks.push({ type: "thinking", text: "", redacted: true });      // a synced copy holds sync-redact.js's marker here instead of the blob: the same
    if (str(d.content).trim()) blocks.push({ type: "text", text: clean(d.content) });
    const calls: J[] = Array.isArray(d.toolRequests) ? d.toolRequests : [];
    const id = str(d.messageId) || "assistant-" + s.order.length;
    for (const r of calls) { if (!r || !r.toolCallId) continue; blocks.push(toolBlock(r)); s.tools.set(str(r.toolCallId), id); }
    if (!side) lastMainHadTools = calls.length > 0;
    if (!blocks.length) return;
    const item: J = { type: "message", id, role: "assistant", at: ts(j), model: d.model || model || undefined, sidechain: !!side, blocks };
    if (side) item.parentToolUseId = side;
    touch(item as never);
  }

  function toolComplete(j: J, d: J): void {
    const endedAt = ts(j);
    const id = str(d.toolCallId), ok = d.success !== false;
    const text = ok ? str(d.result && d.result.content) : str((d.error && d.error.message) || (d.result && d.result.content) || "failed");
    const named: J[] = d.result && Array.isArray(d.result.binaryResultsForLlm) ? d.result.binaryResultsForLlm.filter((b: J) => b && b.type === "image") : [];
    const pics = named.map((b: J) => assets.get(str(b.assetId)) || { data: null, mediaType: b.mimeType });      // a picture whose bytes were not kept is counted, not shown
    const shown = resultClip(text, id, opts.keep), res: J = withImages({ text: shown, isError: !ok, decision: decisions.get(id) || null }, pics, opts.image);      // its pictures by file name (base.ts resultImages)
    if (shown.length < text.length) res.truncated = true;
    s.setBlock(id, (b) => ({ ...b, status: ok ? "done" : "error", result: res, ...(endedAt ? { endedAt } : {}) }));
  }

  function usage(j: J, d: J): void {
    const u = d && d.usage; if (!u) return;
    const sub = j.agentId || u.initiator === "sub-agent";
    if (!sub) ctx = { tokens: +u.inputTokens || 0, window: +u.maxPromptTokens || 0, model: str(u.model) || null };
    nanoSince += +(u.copilotUsage && u.copilotUsage.totalNanoAiu) || 0;
    if (u.aiCreditsStatus && u.aiCreditsStatus !== "complete") priced = false;
  }
  function checkpoint(d: J): void {
    if (typeof d.totalNanoAiu === "number") { nanoBase = d.totalNanoAiu; nanoSince = 0; }
    if (typeof d.totalPremiumRequests === "number") premium = d.totalPremiumRequests;
  }

  return {
    line(raw) {
      const j = raw as J | null;
      if (!j || typeof j.type !== "string") return;
      if (j.id) { if (seen.has(j.id)) return; seen.add(j.id); }
      const d: J = j.data && typeof j.data === "object" ? j.data : {};
      switch (j.type) {
        case "user.message": return userMessage(j, d);
        case "assistant.message": return assistantMessage(j, d);
        case "assistant.turn_start": if (d.parentToolCallId) turns.set(str(d.turnId), str(d.parentToolCallId)); return;
        case "assistant.turn_end":
          if (!turns.has(str(d.turnId)) && !d.parentToolCallId && !lastMainHadTools) touch({ type: "turn_end", id: "turn-" + str(d.turnId) + "-" + s.order.length, at: ts(j), durationMs: lastUserAt ? Math.max(0, ts(j) - lastUserAt) : 0 });
          return;
        case "tool.execution_start": {
          const id = str(d.toolCallId); if (!id) return;
          const startedAt = ts(j), b = toolBlock({ toolCallId: id, name: d.toolName, arguments: d.arguments, toolTitle: d.toolTitle, mcpServerName: d.mcpServerName, mcpToolName: d.mcpToolName });
          if (s.tools.has(id)) { if (startedAt || b.mcp) s.setBlock(id, (old) => ({ ...old, ...(startedAt ? { startedAt } : {}), ...(b.mcp ? { mcp: b.mcp } : {}) })); return; }      // already known from assistant.message: it has started now
          const mid = "tool-" + id; s.tools.set(id, mid);
          touch({ type: "message", id: mid, role: "assistant", at: ts(j), sidechain: !!turns.get(str(d.turnId)), blocks: [startedAt ? { ...b, startedAt } : b] }); return;
        }
        case "session.binary_asset":
          if (opts.image && d.type === "image" && typeof d.data === "string" && d.assetId) { assets.delete(str(d.assetId)); assets.set(str(d.assetId), { data: d.data, mediaType: d.mimeType }); while (assets.size > KEEP_ASSETS) assets.delete(assets.keys().next().value!); }
          return;
        case "tool.execution_complete": return toolComplete(j, d);
        case "permission.requested": if (d.requestId && d.permissionRequest && d.permissionRequest.toolCallId) reqs.set(str(d.requestId), str(d.permissionRequest.toolCallId)); return;
        case "permission.completed": {
          const id = str(d.toolCallId) || reqs.get(str(d.requestId)), dec = decisionFor(d.result && d.result.kind, allowAll); if (!id || !dec) return;
          decisions.set(id, dec); s.setBlock(id, (b) => (b.result ? { ...b, result: { ...(b.result as J), decision: dec } } : b)); return;
        }
        case "session.permissions_changed": allowAll = !!d.allowAllPermissions; return;
        case "session.model_change": if (d.newModel) model = str(d.newModel); return;
        case "session.compaction_complete":
          if (d.success && d.outcome === "applied") touch({ type: "compact", id: str(d.compactionAttemptId) || "compact-" + s.order.length, at: ts(j), text: clip(str(d.summaryContent), MAX_COMPACT) });
          return;
        case "abort": s.closeRunning("Interrupted"); return;
        case "session.shutdown": s.closeRunning("Session ended"); checkpoint(d); return;
        case "session.usage_record": return usage(j, d);
        case "session.usage_checkpoint": return checkpoint(d);
        default: return;
      }
    },
    title: () => null,
    // Context: the newest main-thread model call (input already includes cache). Cost: the newest checkpoint plus the calls since, 1 AI credit = 1e9 nanoAIU = $0.01.
    usage() {
      const c = ctx || { tokens: 0, window: 200000, model }, window = c.window || 200000, nano = nanoBase + nanoSince;
      return { tokens: c.tokens, window, pct: Math.min(100, Math.round((c.tokens / window) * 100)), model: c.model || model || null, aic: nano / 1e9, usd: nano / 1e11, premium, estimated: !priced };
    },
  };
}

/** A reader for one Copilot events.jsonl: push(bytes) -> items that changed, flush, reset, items(), title (always null), errors, usage(). opts.image: where a tool's pictures are saved (base.ts resultImages). */
export function createNormalizer(opts: ReaderOptions = {}): Normalizer { return makeNormalizer((s) => copilotHooks(s, opts)); }
