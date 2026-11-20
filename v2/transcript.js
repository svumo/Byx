"use strict";
// Turns Claude Code transcript lines (the <session id>.jsonl a real terminal writes) into the stable item stream the v2 console renders.
// Pure and incremental: feed it bytes as the file grows; it returns the items that changed. Shapes are in v2/terminal-bridge.README.md.
// Built from one real capture (test/fixtures/v2-term/); compaction lines are handled from Claude Code's documented names and are not
// covered by a live capture (their fixture is synthetic).
const { StringDecoder } = require("string_decoder");

const MAX_INPUT_STR = 4000, MAX_INPUT_JSON = 20000, MAX_RESULT = 8000, MAX_TEXT = 200000, MAX_COMPACT = 4000;
const ts = (j) => { const n = Date.parse((j && j.timestamp) || ""); return Number.isFinite(n) ? n : 0; };
const clip = (s, n) => (s.length > n ? s.slice(0, n) : s);
const base = (p) => String(p || "").split(/[\\/]/).filter(Boolean).pop() || "";

// A short, human label for a tool call (never the whole input).
function toolLabel(name, input) {
  const i = input && typeof input === "object" ? input : {};
  const first = (v) => clip(String(v == null ? "" : v).split("\n")[0].trim(), 80);
  switch (name) {
    case "Write": case "Edit": case "MultiEdit": case "Read": case "NotebookEdit": return base(i.file_path || i.notebook_path);
    case "Bash": case "PowerShell": return first(i.command);
    case "Glob": case "Grep": return first(i.pattern);
    case "WebFetch": { try { return new URL(String(i.url)).hostname; } catch { return first(i.url); } }
    case "WebSearch": return first(i.query);
    case "Task": case "Agent": return first(i.description || i.subagent_type);
    case "TodoWrite": return "todo list";
    default: for (const v of Object.values(i)) if (typeof v === "string" && v) return first(v); return "";
  }
}

// Keeps a tool input small enough to send to a browser. -> { input, truncated }
function clampInput(input) {
  if (!input || typeof input !== "object") return { input: input == null ? {} : input, truncated: false };
  let json = ""; try { json = JSON.stringify(input); } catch { return { input: {}, truncated: true }; }
  if (json.length > MAX_INPUT_JSON) return { input: { preview: clip(json, 2000) }, truncated: true };
  let truncated = false; const out = Array.isArray(input) ? [...input] : { ...input };
  for (const k of Object.keys(out)) if (typeof out[k] === "string" && out[k].length > MAX_INPUT_STR) { out[k] = clip(out[k], MAX_INPUT_STR); truncated = true; }
  return { input: out, truncated };
}

function resultText(c) {
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return "";
  return c.map((b) => (b && b.type === "text" ? String(b.text || "") : b && b.type === "image" ? "[image]" : "")).filter(Boolean).join("\n");
}
// permissionDecision on the tool_result line: { decision:"accept", grantScope:"once" } -> "once" | "session" | "denied" | null
function decisionOf(d) {
  if (!d || typeof d !== "object") return null;
  const v = String(d.decision || "").toLowerCase();
  if (v === "accept" || v === "allow") return d.grantScope && d.grantScope !== "once" ? "session" : "once";
  if (v === "reject" || v === "deny" || v === "denied") return "denied";
  return null;
}
const usageOf = (u) => (u && typeof u === "object" ? { input: u.input_tokens || 0, output: u.output_tokens || 0, cacheWrite: u.cache_creation_input_tokens || 0, cacheRead: u.cache_read_input_tokens || 0 } : null);
// Text Claude Code injects around a prompt that the person never typed.
const INJECTED = /^\s*<(system-reminder|local-command-caveat|command-message|bash-input|task-notification)[\s>]/;

// The bridge saves chat images as <dataDir>/term-images/<id>-<ms>-<hex>.<ext> and names them in the prompt as "[image: <path>]" lines (terminal-bridge withImages).
// Only a file in a folder called term-images with exactly that name shape is ours; the page gets the bare file name, never the path.
const IMG_LINE = /^\[image: (.+)\]$/, IMG_NAME = /^[A-Za-z0-9]+-\d+-[0-9a-f]{6}\.(?:png|jpg|webp|gif)$/;
function imageRefs(text) {
  const parts = String(text).split("\n"), imgs = []; let i = 0;
  for (; i < parts.length; i++) {
    const m = IMG_LINE.exec(parts[i]); if (!m) break;
    const segs = m[1].split(/[\\/]/); if (segs.length < 2 || segs[segs.length - 2] !== "term-images" || !IMG_NAME.test(segs[segs.length - 1])) break;
    imgs.push({ type: "image", name: segs[segs.length - 1] });
  }
  return imgs.length ? { imgs, rest: parts.slice(i).join("\n") } : null;
}
function textBlocks(text, clean) {
  const r = imageRefs(text);
  if (!r) return String(text || "").trim() && !INJECTED.test(text) ? [{ type: "text", text: clean(text) }] : [];
  return [...r.imgs, ...(r.rest.trim() ? [{ type: "text", text: clean(r.rest) }] : [])];
}

function createNormalizer() {
  let order = [], byId = new Map(), tools = new Map(), seen = new Set(), partial = "", decoder = new StringDecoder("utf8");
  let title = null, errors = 0;
  const changed = new Map();           // id -> item, in the order first changed during one push()

  const touch = (item) => { if (!byId.has(item.id)) order.push(item.id); byId.set(item.id, item); changed.set(item.id, item); };
  const clean = (text) => clip(String(text || ""), MAX_TEXT);

  function userLine(j) {
    if (j.isMeta) return;
    if (j.isCompactSummary) { touch({ type: "compact", id: j.uuid || "compact-" + order.length, at: ts(j), text: clip(resultText(j.message && j.message.content), MAX_COMPACT) }); return; }
    const c = j.message && j.message.content, at = ts(j), blocks = [];
    if (typeof c === "string") blocks.push(...textBlocks(c, clean));
    else if (Array.isArray(c)) {
      for (const b of c) {
        if (!b || typeof b !== "object") continue;
        if (b.type === "text") blocks.push(...textBlocks(b.text, clean));
        else if (b.type === "image") blocks.push({ type: "image", mediaType: (b.source && b.source.media_type) || "image/*" });
        else if (b.type === "tool_result") {
          const res = { text: clip(resultText(b.content), MAX_RESULT), isError: !!b.is_error, decision: decisionOf(j.permissionDecision) };
          if (resultText(b.content).length > MAX_RESULT) res.truncated = true;
          const home = tools.get(b.tool_use_id), msg = home && byId.get(home);
          const blk = msg && msg.blocks.find((x) => x.type === "tool_use" && x.id === b.tool_use_id);
          if (blk) { const nb = msg.blocks.slice(); nb[nb.indexOf(blk)] = { ...blk, status: res.isError ? "error" : "done", result: res }; touch({ ...msg, blocks: nb }); }
          else blocks.push({ type: "tool_result", toolUseId: String(b.tool_use_id || ""), text: res.text, isError: res.isError });
        }
      }
    }
    if (!blocks.length) return;
    touch({ type: "message", id: j.uuid || "user-" + order.length, role: "user", at, sidechain: !!j.isSidechain, blocks });
  }

  function assistantLine(j) {
    const m = j.message; if (!m) return;
    const id = m.id || j.uuid || "assistant-" + order.length, at = ts(j);
    const prev = byId.get(id);
    const item = prev ? { ...prev, blocks: [...prev.blocks] } : { type: "message", id, role: "assistant", at, model: m.model || undefined, sidechain: !!j.isSidechain, blocks: [] };
    let added = false;
    for (const b of Array.isArray(m.content) ? m.content : []) {
      if (!b || typeof b !== "object") continue;
      if (b.type === "text") { if (String(b.text || "").trim()) { item.blocks.push({ type: "text", text: clean(b.text) }); added = true; } }
      else if (b.type === "thinking") { item.blocks.push({ type: "thinking", text: clean(b.thinking) }); added = true; }
      else if (b.type === "redacted_thinking") { item.blocks.push({ type: "thinking", text: "", redacted: true }); added = true; }
      else if (b.type === "tool_use" || b.type === "server_tool_use") {
        if (item.blocks.some((x) => x.type === "tool_use" && x.id === b.id)) continue;
        const { input, truncated } = clampInput(b.input);
        const blk = { type: "tool_use", id: String(b.id || ""), name: String(b.name || ""), label: toolLabel(b.name, b.input), input, status: "running", result: null };
        if (truncated) blk.truncated = true;
        item.blocks.push(blk); tools.set(blk.id, id); added = true;
      }
    }
    const u = usageOf(m.usage); if (u) item.usage = u;
    if (m.stop_reason) item.stopReason = m.stop_reason;
    if (added || (u && prev)) touch(item);
  }

  function line(raw) {
    if (!raw) return;
    let j; try { j = JSON.parse(raw); } catch { errors++; return; }
    if (!j || typeof j !== "object") return;
    if (j.uuid) { if (seen.has(j.uuid)) return; seen.add(j.uuid); }
    switch (j.type) {
      case "user": return userLine(j);
      case "assistant": return assistantLine(j);
      case "ai-title": if (typeof j.aiTitle === "string" && j.aiTitle) title = j.aiTitle.slice(0, 120); return;
      case "system":
        if (j.subtype === "turn_duration") touch({ type: "turn_end", id: j.uuid || "turn-" + order.length, at: ts(j), durationMs: j.durationMs || 0 });
        else if (j.subtype === "compact_boundary") touch({ type: "compact", id: j.uuid || "compact-" + order.length, at: ts(j), text: clip(String(j.content || ""), MAX_COMPACT) });
        return;
      default: return;       // attachments, bookkeeping, api-request*, file-history-*, ... never reach the browser
    }
  }

  // Feed bytes (Buffer) or text. A line that is not finished yet (no trailing newline) waits for the next call.
  function push(chunk) {
    changed.clear();
    const text = typeof chunk === "string" ? chunk : decoder.write(chunk);
    const lines = (partial + text).split("\n"); partial = lines.pop();
    for (const l of lines) line(l);
    return [...changed.values()];
  }
  // The file ended without a newline: use the last line if it is complete JSON.
  function flush() { changed.clear(); const p = partial; partial = ""; if (p) { try { JSON.parse(p); line(p); } catch { partial = p; } } return [...changed.values()]; }
  function reset() { order = []; byId = new Map(); tools = new Map(); seen = new Set(); partial = ""; decoder = new StringDecoder("utf8"); title = null; errors = 0; changed.clear(); }
  return { push, flush, reset, items: () => order.map((id) => byId.get(id)), get title() { return title; }, get errors() { return errors; } };
}

// Insert out-of-band items (account swaps) at the right place by time. Stable: equal times keep their order, markers after messages.
function mergeMarkers(items, markers) {
  if (!markers || !markers.length) return items;
  const out = [...items];
  for (const mk of [...markers].sort((a, b) => a.at - b.at)) {
    let i = out.length; while (i > 0 && out[i - 1].at > mk.at) i--;
    out.splice(i, 0, mk);
  }
  return out;
}

// Newest `limit` items. truncatedBefore says how many older ones were left out.
function snapshot(items, limit = 300) {
  const n = Math.max(1, Math.min(20000, limit | 0 || 300));      // the page pages back 500 at a time, so a long chat can be read all the way to its first message
  return items.length > n ? { items: items.slice(items.length - n), truncatedBefore: items.length - n } : { items, truncatedBefore: 0 };
}

// Context size of the newest main-thread assistant message (what the next request will carry). The window is a guess from the model name.
const contextWindowFor = (model) => (/\[1m\]|-1m\b/i.test(String(model || "")) ? 1000000 : 200000);
function contextStats(items) {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.type === "message" && it.role === "assistant" && !it.sidechain && it.usage) {
      const tokens = it.usage.input + it.usage.cacheWrite + it.usage.cacheRead, window = contextWindowFor(it.model);
      return { tokens, window, pct: Math.min(100, Math.round((tokens / window) * 100)), model: it.model || null };
    }
  }
  return { tokens: 0, window: 200000, pct: 0, model: null };
}

module.exports = { createNormalizer, mergeMarkers, snapshot, contextStats, contextWindowFor, toolLabel, clampInput, decisionOf, textBlocks };
