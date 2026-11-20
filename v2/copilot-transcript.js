"use strict";
// Turns GitHub Copilot CLI session lines (<COPILOT_HOME>/session-state/<sid>/events.jsonl) into the same item stream v2/transcript.js
// produces for Claude Code, so the chat page renders both CLIs with no Copilot-specific code. Same interface as createNormalizer():
// push(bytes) -> items that changed, flush, reset, items(), title, errors. Plus usage(): context size, window and session cost.
// Mapping and edge cases: research ticket #117 (branch research/copilot-items); cost fields: #115 (branch research/copilot-cost).
// Observed with copilot 1.0.114. Never forwarded: model.*, instruction.*, system.message, session.usage_* bodies (up to ~17 KB a line).
const { StringDecoder } = require("string_decoder");
const TR = require("./transcript");

const MAX_RESULT = 8000, MAX_TEXT = 200000, MAX_COMPACT = 4000;
const clip = (s, n) => (s.length > n ? s.slice(0, n) : s);
const str = (v) => (typeof v === "string" ? v : v == null ? "" : String(v));
const first = (v) => clip(str(v).split("\n")[0].trim(), 80);
const base = (p) => str(p).split(/[\\/]/).filter(Boolean).pop() || "";

// A short label for a Copilot tool call. Copilot names its tools in lower case (view, create, edit, powershell, grep, glob, task ...).
function toolLabel(r) {
  const a = r.arguments && typeof r.arguments === "object" ? r.arguments : {};
  if (r.toolTitle) return first(r.toolTitle);
  switch (str(r.name).toLowerCase()) {
    case "view": case "create": case "edit": case "str_replace_editor": return base(a.path || a.file_path);
    case "powershell": case "bash": case "shell": return first(a.command);
    case "grep": case "glob": return first(a.pattern);
    case "task": return first(a.description || a.name || a.agent_type);
    case "web_fetch": { try { return new URL(str(a.url)).hostname; } catch { return first(a.url); } }
    case "ask_user": return first(a.question);
    case "sql": return first(a.description || a.query);
    default: return r.intentionSummary ? first(r.intentionSummary) : TR.toolLabel(r.name, a);
  }
}

function decisionFor(kind, allowAll) {
  const k = str(kind).toLowerCase();
  if (k === "approved") return allowAll ? "session" : "once";
  if (/^(denied|rejected)/.test(k)) return "denied";
  return null;
}

function createNormalizer() {
  let order = [], byId = new Map(), tools = new Map(), seen = new Set(), partial = "", decoder = new StringDecoder("utf8");
  let errors = 0, allowAll = false, lastMainHadTools = false, lastUserAt = 0, model = null;
  let turns = new Map(), reqs = new Map(), decisions = new Map(), ctx = null, nanoBase = 0, nanoSince = 0, premium = 0, priced = true;
  const changed = new Map();

  const touch = (item) => { if (!byId.has(item.id)) order.push(item.id); byId.set(item.id, item); changed.set(item.id, item); };
  const ts = (j) => { const n = Date.parse((j && j.timestamp) || ""); return Number.isFinite(n) ? n : 0; };
  const clean = (t) => clip(str(t), MAX_TEXT);

  const setBlock = (callId, fn) => {
    const home = tools.get(callId), msg = home && byId.get(home); if (!msg) return false;
    const i = msg.blocks.findIndex((b) => b.type === "tool_use" && b.id === callId); if (i < 0) return false;
    const blocks = msg.blocks.slice(); blocks[i] = fn(blocks[i]); touch({ ...msg, blocks }); return true;
  };
  // Tools that were started and never completed (an interrupt, a crash) would show as running for ever.
  const closeRunning = (text) => {
    for (const msg of [...byId.values()]) {
      if (msg.type !== "message" || !msg.blocks.some((b) => b.type === "tool_use" && b.status === "running")) continue;
      touch({ ...msg, blocks: msg.blocks.map((b) => (b.type === "tool_use" && b.status === "running" ? { ...b, status: "error", result: { text, isError: true, decision: null } } : b)) });
    }
  };

  function toolBlock(r) {
    const { input, truncated } = TR.clampInput(r.arguments);
    const b = { type: "tool_use", id: str(r.toolCallId), name: str(r.name), label: toolLabel(r), input, status: "running", result: null };
    if (truncated) b.truncated = true; return b;
  }

  function userMessage(j, d) {
    if (d.source || (Array.isArray(d.causalDependencies) && d.causalDependencies.length)) return;      // background-agent notifications, not the person
    const blocks = TR.textBlocks(str(d.content), clean); if (!blocks.length) return;
    closeRunning("Interrupted"); lastMainHadTools = false; lastUserAt = ts(j);
    touch({ type: "message", id: str(d.messageId) || "user-" + order.length, role: "user", at: ts(j), sidechain: false, blocks });
  }

  function assistantMessage(j, d) {
    const side = turns.get(str(d.turnId)), blocks = [];
    if (str(d.reasoningText).trim()) blocks.push({ type: "thinking", text: clean(d.reasoningText) });
    else if (d.reasoningOpaque) blocks.push({ type: "thinking", text: "", redacted: true });
    if (str(d.content).trim()) blocks.push({ type: "text", text: clean(d.content) });
    const calls = Array.isArray(d.toolRequests) ? d.toolRequests : [];
    const id = str(d.messageId) || "assistant-" + order.length;
    for (const r of calls) { if (!r || !r.toolCallId) continue; blocks.push(toolBlock(r)); tools.set(str(r.toolCallId), id); }
    if (!side) lastMainHadTools = calls.length > 0;
    if (!blocks.length) return;
    const item = { type: "message", id, role: "assistant", at: ts(j), model: d.model || model || undefined, sidechain: !!side, blocks };
    if (side) item.parentToolUseId = side;
    touch(item);
  }

  function toolComplete(d) {
    const id = str(d.toolCallId), ok = d.success !== false;
    const text = ok ? str(d.result && d.result.content) : str((d.error && d.error.message) || (d.result && d.result.content) || "failed");
    const res = { text: clip(text, MAX_RESULT), isError: !ok, decision: decisions.get(id) || null };
    if (text.length > MAX_RESULT) res.truncated = true;
    setBlock(id, (b) => ({ ...b, status: ok ? "done" : "error", result: res }));
  }

  function usage(j, d) {
    const u = d && d.usage; if (!u) return;
    const sub = j.agentId || u.initiator === "sub-agent";
    if (!sub) ctx = { tokens: +u.inputTokens || 0, window: +u.maxPromptTokens || 0, model: str(u.model) || null };
    nanoSince += +(u.copilotUsage && u.copilotUsage.totalNanoAiu) || 0;
    if (u.aiCreditsStatus && u.aiCreditsStatus !== "complete") priced = false;
  }
  function checkpoint(d) {
    if (typeof d.totalNanoAiu === "number") { nanoBase = d.totalNanoAiu; nanoSince = 0; }
    if (typeof d.totalPremiumRequests === "number") premium = d.totalPremiumRequests;
  }

  function line(raw) {
    if (!raw) return;
    let j; try { j = JSON.parse(raw); } catch { errors++; return; }
    if (!j || typeof j.type !== "string") return;
    if (j.id) { if (seen.has(j.id)) return; seen.add(j.id); }
    const d = j.data && typeof j.data === "object" ? j.data : {};
    switch (j.type) {
      case "user.message": return userMessage(j, d);
      case "assistant.message": return assistantMessage(j, d);
      case "assistant.turn_start": if (d.parentToolCallId) turns.set(str(d.turnId), str(d.parentToolCallId)); return;
      case "assistant.turn_end":
        if (!turns.has(str(d.turnId)) && !d.parentToolCallId && !lastMainHadTools) touch({ type: "turn_end", id: "turn-" + str(d.turnId) + "-" + order.length, at: ts(j), durationMs: lastUserAt ? Math.max(0, ts(j) - lastUserAt) : 0 });
        return;
      case "tool.execution_start": {
        const id = str(d.toolCallId); if (!id || tools.has(id)) return;
        const mid = "tool-" + id; tools.set(id, mid);
        touch({ type: "message", id: mid, role: "assistant", at: ts(j), sidechain: !!turns.get(str(d.turnId)), blocks: [toolBlock({ toolCallId: id, name: d.toolName, arguments: d.arguments, toolTitle: d.toolTitle })] }); return;
      }
      case "tool.execution_complete": return toolComplete(d);
      case "permission.requested": if (d.requestId && d.permissionRequest && d.permissionRequest.toolCallId) reqs.set(str(d.requestId), str(d.permissionRequest.toolCallId)); return;
      case "permission.completed": {
        const id = str(d.toolCallId) || reqs.get(str(d.requestId)), dec = decisionFor(d.result && d.result.kind, allowAll); if (!id || !dec) return;
        decisions.set(id, dec); setBlock(id, (b) => (b.result ? { ...b, result: { ...b.result, decision: dec } } : b)); return;
      }
      case "session.permissions_changed": allowAll = !!d.allowAllPermissions; return;
      case "session.model_change": if (d.newModel) model = str(d.newModel); return;
      case "session.compaction_complete":
        if (d.success && d.outcome === "applied") touch({ type: "compact", id: str(d.compactionAttemptId) || "compact-" + order.length, at: ts(j), text: clip(str(d.summaryContent), MAX_COMPACT) });
        return;
      case "abort": closeRunning("Interrupted"); return;
      case "session.shutdown": closeRunning("Session ended"); checkpoint(d); return;
      case "session.usage_record": return usage(j, d);
      case "session.usage_checkpoint": return checkpoint(d);
      default: return;
    }
  }

  function push(chunk) {
    changed.clear();
    const text = typeof chunk === "string" ? chunk : decoder.write(chunk);
    const lines = (partial + text).split("\n"); partial = lines.pop();
    for (const l of lines) line(l);
    return [...changed.values()];
  }
  function flush() { changed.clear(); const p = partial; partial = ""; if (p) { try { JSON.parse(p); line(p); } catch { partial = p; } } return [...changed.values()]; }
  function reset() { order = []; byId = new Map(); tools = new Map(); seen = new Set(); partial = ""; decoder = new StringDecoder("utf8"); errors = 0; allowAll = false; lastMainHadTools = false; lastUserAt = 0; model = null; turns = new Map(); reqs = new Map(); decisions = new Map(); ctx = null; nanoBase = 0; nanoSince = 0; premium = 0; priced = true; changed.clear(); }
  // Context: the newest main-thread model call (input already includes cache). Cost: the newest checkpoint plus the calls since, 1 AI credit = 1e9 nanoAIU = $0.01.
  function usageNow() {
    const c = ctx || { tokens: 0, window: 200000, model }, window = c.window || 200000, nano = nanoBase + nanoSince;
    return { tokens: c.tokens, window, pct: Math.min(100, Math.round((c.tokens / window) * 100)), model: c.model || model || null, aic: nano / 1e9, usd: nano / 1e11, premium, estimated: !priced };
  }
  return { push, flush, reset, items: () => order.map((id) => byId.get(id)), usage: usageNow, get title() { return null; }, get errors() { return errors; } };
}

module.exports = { createNormalizer, toolLabel };
