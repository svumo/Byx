"use strict";
// Turns OpenAI Codex CLI session lines (<CODEX_HOME>/sessions/YYYY/MM/DD/rollout-*.jsonl) into the same item stream v2/transcript.js produces for Claude Code, so the chat page
// renders every CLI with no Codex-specific code. Same interface as createNormalizer(): push(bytes) -> items that changed, flush, reset, items(), title, errors. Plus usage(): context size and window.
//
// Lines are { timestamp, type, payload }. Used here:
//   response_item / message              role user (typed text) and assistant (output_text; phase commentary or final_answer). Role developer and the text Codex injects as a
//                                        "user" message (environment, AGENTS.md, instructions) are never shown.
//   response_item / reasoning            a "thinking" block, only when Codex wrote a summary
//   response_item / function_call, custom_tool_call, local_shell_call, web_search_call     -> a tool_use block, closed by the matching *_output
//   event_msg / task_complete            -> turn_end        event_msg / turn_aborted -> tools still running are closed as interrupted
//   event_msg / token_count              -> context size (last_token_usage) and window (model_context_window)
//   compacted                            -> compact marker
// event_msg user_message / agent_message are mirrors of the response_item messages in some Codex versions and are ignored, so nothing shows twice.
// Never forwarded: encrypted reasoning, turn_context, world_state, session_meta (base instructions are huge), rate limits.
// Shapes: public descriptions of the rollout files and the open-source codex-rs sources, codex-cli 0.171. Unknown record types are skipped, never an error.
const { StringDecoder } = require("string_decoder");
const TR = require("./transcript");

const MAX_RESULT = 8000, MAX_TEXT = 200000, MAX_COMPACT = 4000;
const clip = (s, n) => (s.length > n ? s.slice(0, n) : s);
const str = (v) => (typeof v === "string" ? v : v == null ? "" : String(v));
const first = (v) => clip(str(v).split("\n")[0].trim(), 80);
const base = (p) => str(p).split(/[\\/]/).filter(Boolean).pop() || "";

// What Codex puts in the conversation as a "user" message that the person did not type.
const SYNTHETIC = /^\s*(?:<(?:user_instructions|environment_context|environments_instructions|apps_instructions|catalog_apps_instructions|skills_instructions|plugins_instructions|collaboration_mode|multi_agent_mode|realtime_conversation|context_window|context_window_guidance|tools|turn_aborted|subagent_notification|user_shell_command|permissions instructions)\b|# AGENTS\.md instructions|<INSTRUCTIONS>)/i;
const REQUEST_PREFIX = /^\s*## My request for Codex:\s*/;

const textOf = (content) => (Array.isArray(content) ? content.filter((c) => c && (c.type === "input_text" || c.type === "output_text" || c.type === "text")).map((c) => str(c.text)).join("") : str(content));

/** "apply_patch" input -> the file it touches ("*** Update File: src/a.js"). */
const patchFile = (s) => { const m = /\*\*\* (?:Update|Add|Delete) File:\s*(.+)/.exec(str(s)); return m ? base(m[1].trim()) : "patch"; };
/** The command of a shell-like call: a string, or an argv array ["bash", "-lc", "..."]. */
function commandOf(a) {
  const c = a && (a.command != null ? a.command : a.cmd);
  if (Array.isArray(c)) { const n = c.length; return str(n >= 3 && /^(?:bash|sh|zsh|powershell|pwsh|cmd)(?:\.exe)?$/i.test(str(c[0])) && /^[-/]\w*c(?:ommand)?$/i.test(str(c[1])) ? c[n - 1] : c.join(" ")); }
  return str(c);
}
function toolLabel(name, args, input) {
  const a = args && typeof args === "object" ? args : {};
  switch (name) {
    case "shell": case "exec": case "exec_command": case "shell_command": case "local_shell": case "container.exec": case "unified_exec": return first(commandOf(a) || (typeof input === "string" ? input : ""));
    case "apply_patch": return patchFile(a.input || a.patch || input);
    case "update_plan": return "plan";
    case "web_search": return first(a.query || (a.action && a.action.query));
    case "view_image": return base(a.path);
    default: return TR.toolLabel(name, a);
  }
}
const parseArgs = (s) => { if (s && typeof s === "object") return s; try { const j = JSON.parse(str(s)); return j && typeof j === "object" ? j : { value: j }; } catch { return { raw: clip(str(s), 4000) }; } };

/** A tool's output as { text, isError }: a plain string, a JSON string { output, metadata: { exit_code } } (older Codex), or a list of content items. */
function outputOf(o) {
  if (Array.isArray(o)) return { text: o.map((c) => (c && typeof c.text === "string" ? c.text : "")).join(""), isError: false };
  if (o && typeof o === "object") return { text: str(o.content != null ? textOf(o.content) : o.output), isError: o.success === false };
  const s = str(o);
  if (s.charCodeAt(0) === 123) {
    try { const j = JSON.parse(s); if (j && typeof j === "object" && "output" in j) { const code = j.metadata && j.metadata.exit_code; return { text: str(j.output), isError: typeof code === "number" && code !== 0 }; } } catch { /* plain text */ }
  }
  return { text: s, isError: false };
}

function createNormalizer() {
  let order = [], byId = new Map(), tools = new Map(), partial = "", decoder = new StringDecoder("utf8");
  let errors = 0, seq = 0, lastUserAt = 0, ctx = null, window = 0, model = null, total = null;
  const changed = new Map();

  const touch = (item) => { if (!byId.has(item.id)) order.push(item.id); byId.set(item.id, item); changed.set(item.id, item); };
  const ts = (j) => { const n = Date.parse((j && j.timestamp) || ""); return Number.isFinite(n) ? n : 0; };
  const clean = (t) => clip(str(t), MAX_TEXT);
  const nid = (p) => p + "-" + (++seq);

  const setBlock = (callId, fn) => {
    const home = tools.get(callId), msg = home && byId.get(home); if (!msg) return false;
    const i = msg.blocks.findIndex((b) => b.type === "tool_use" && b.id === callId); if (i < 0) return false;
    const blocks = msg.blocks.slice(); blocks[i] = fn(blocks[i]); touch({ ...msg, blocks }); return true;
  };
  const closeRunning = (text) => {
    for (const msg of [...byId.values()]) {
      if (msg.type !== "message" || !msg.blocks.some((b) => b.type === "tool_use" && b.status === "running")) continue;
      touch({ ...msg, blocks: msg.blocks.map((b) => (b.type === "tool_use" && b.status === "running" ? { ...b, status: "error", result: { text, isError: true, decision: null } } : b)) });
    }
  };

  function toolMessage(j, callId, name, args, input) {
    const { input: inp, truncated } = TR.clampInput(args);
    const b = { type: "tool_use", id: callId, name, label: toolLabel(name, args, input), input: inp, status: "running", result: null };
    if (truncated) b.truncated = true;
    const id = nid("tool-" + callId); tools.set(callId, id);
    touch({ type: "message", id, role: "assistant", at: ts(j), model: model || undefined, sidechain: false, blocks: [b] });
  }
  function toolDone(callId, output) {
    const o = outputOf(output), res = { text: clip(o.text, MAX_RESULT), isError: o.isError, decision: null };
    if (o.text.length > MAX_RESULT) res.truncated = true;
    setBlock(callId, (b) => ({ ...b, status: o.isError ? "error" : "done", result: res }));
  }

  function message(j, p) {
    const role = str(p.role);
    if (role === "user") {
      let text = textOf(p.content); if (!text.trim() || SYNTHETIC.test(text)) return;
      text = text.replace(REQUEST_PREFIX, "");
      const blocks = TR.textBlocks(text, clean); if (!blocks.length) return;
      closeRunning("Interrupted"); lastUserAt = ts(j);
      touch({ type: "message", id: str(p.id) || nid("user"), role: "user", at: ts(j), sidechain: false, blocks });
    } else if (role === "assistant") {
      const text = textOf(p.content); if (!text.trim()) return;
      touch({ type: "message", id: str(p.id) || nid("assistant"), role: "assistant", at: ts(j), model: model || undefined, sidechain: false, blocks: [{ type: "text", text: clean(text) }] });
    }
  }
  function reasoning(j, p) {
    const text = (Array.isArray(p.summary) ? p.summary : []).map((s) => str(s && s.text)).filter(Boolean).join("\n\n");
    if (text.trim()) touch({ type: "message", id: str(p.id) || nid("thinking"), role: "assistant", at: ts(j), sidechain: false, blocks: [{ type: "thinking", text: clean(text) }] });
  }
  function tokens(p) {
    const info = p && p.info; if (!info) return;
    const last = info.last_token_usage || info.total_token_usage;
    if (last) ctx = (+last.total_tokens || (+last.input_tokens || 0) + (+last.output_tokens || 0)) || 0;
    if (+info.model_context_window) window = +info.model_context_window;
    if (info.total_token_usage) total = info.total_token_usage;
  }

  function line(raw) {
    if (!raw) return;
    let j; try { j = JSON.parse(raw); } catch { errors++; return; }
    if (!j || typeof j.type !== "string") return;
    const p = j.payload && typeof j.payload === "object" ? j.payload : {};
    switch (j.type) {
      case "turn_context": if (p.model) model = str(p.model); return;
      case "compacted": touch({ type: "compact", id: nid("compact"), at: ts(j), text: clip(str(p.message), MAX_COMPACT) }); return;
      case "response_item":
        switch (p.type) {
          case "message": return message(j, p);
          case "reasoning": return reasoning(j, p);
          case "function_call": return toolMessage(j, str(p.call_id) || nid("call"), str(p.name), parseArgs(p.arguments));
          case "custom_tool_call": return toolMessage(j, str(p.call_id) || nid("call"), str(p.name), p.name === "apply_patch" ? { input: str(p.input) } : { input: clip(str(p.input), 4000) }, str(p.input));
          case "local_shell_call": return toolMessage(j, str(p.call_id) || nid("call"), "shell", { command: p.action && p.action.command });
          case "web_search_call": return toolMessage(j, nid("search"), "web_search", { query: p.action && p.action.query });
          case "function_call_output": case "custom_tool_call_output": return toolDone(str(p.call_id), p.output);
          default: return;
        }
      case "event_msg":
        switch (p.type) {
          case "task_complete": touch({ type: "turn_end", id: nid("turn"), at: ts(j), durationMs: Number.isFinite(+p.duration_ms) && p.duration_ms != null ? Math.max(0, +p.duration_ms) : lastUserAt ? Math.max(0, ts(j) - lastUserAt) : 0 }); return;
          case "turn_aborted": closeRunning("Interrupted"); return;
          case "token_count": return tokens(p);
          case "task_started": if (+p.model_context_window) window = +p.model_context_window; return;
          default: return;
        }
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
  function reset() { order = []; byId = new Map(); tools = new Map(); partial = ""; decoder = new StringDecoder("utf8"); errors = 0; seq = 0; lastUserAt = 0; ctx = null; window = 0; model = null; total = null; changed.clear(); }
  // Context: what the newest model call used (input + output). Codex bills a ChatGPT plan, not per token, so there is no price here.
  function usageNow() {
    const w = window || 258400, tokens = ctx || 0;
    return { tokens, window: w, pct: Math.min(100, Math.round((tokens / w) * 100)), model, session: total ? { input: +total.input_tokens || 0, cached: +total.cached_input_tokens || 0, output: +total.output_tokens || 0 } : null };
  }
  return { push, flush, reset, items: () => order.map((id) => byId.get(id)), usage: usageNow, get title() { return null; }, get errors() { return errors; } };
}

module.exports = { createNormalizer, toolLabel, SYNTHETIC };
