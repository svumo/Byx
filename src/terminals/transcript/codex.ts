// OpenAI Codex CLI session lines (<CODEX_HOME>/sessions/YYYY/MM/DD/rollout-*.jsonl) -> the same item stream claude.ts gives for Claude Code (base.ts does the reading),
// so the chat page renders every CLI with no Codex-specific code. Plus usage(): context size and window.
//
// Lines are { timestamp, type, payload }. Used here:
//   response_item / message              role user (typed text) and assistant (output_text; phase commentary or final_answer). Role developer and the text Codex injects as a
//                                        "user" message (environment, AGENTS.md, instructions) are never shown.
//   response_item / reasoning            a "thinking" block, only when Codex wrote a summary
//   response_item / function_call, custom_tool_call, local_shell_call, web_search_call     -> a tool_use block, closed by the matching *_output
//   event_msg / task_complete            -> turn_end        event_msg / turn_aborted -> tools still running are closed as interrupted
//   event_msg / token_count              -> context size (last_token_usage) and window (model_context_window), and the account's rate-limit windows (rate_limits: primary and
//                                           secondary, each { used_percent, window_minutes, resets_at (unix seconds) or, in older Codex, resets_in_seconds }). Read from the file
//                                           on this machine, no network call: they are what OpenAI told Codex with its last reply, shown in the Context tab's "Usage and cost".
//   compacted                            -> compact marker
// event_msg user_message / agent_message are mirrors of the response_item messages in some Codex versions and are ignored, so nothing shows twice.
// Never forwarded: encrypted reasoning, turn_context, world_state, session_meta (base instructions are huge).
// Shapes: public descriptions of the rollout files and the open-source codex-rs sources, codex-cli 0.171. Unknown record types are skipped, never an error.
import { MAX_COMPACT, strBase as base, cleanStr as clean, clip, createNormalizer as makeNormalizer, dataUrlPicture, first, mcpFromName, resultClip, str, textBlocks, toolInput, toolLabel as claudeLabel, ts, withImages } from "./base.ts";
import type { Block, Hooks, J, Normalizer, ReaderOptions, Store } from "./base.ts";

// What Codex puts in the conversation as a "user" message that the person did not type.
export const SYNTHETIC = /^\s*(?:<(?:user_instructions|environment_context|environments_instructions|apps_instructions|catalog_apps_instructions|skills_instructions|plugins_instructions|collaboration_mode|multi_agent_mode|realtime_conversation|context_window|context_window_guidance|tools|turn_aborted|subagent_notification|user_shell_command|permissions instructions)\b|# AGENTS\.md instructions|<INSTRUCTIONS>)/i;
const REQUEST_PREFIX = /^\s*## My request for Codex:\s*/;

const textOf = (content: unknown): string => (Array.isArray(content) ? content.filter((c: J) => c && (c.type === "input_text" || c.type === "output_text" || c.type === "text")).map((c: J) => str(c.text)).join("") : str(content));

/** "apply_patch" input -> the file it touches ("*** Update File: src/a.js"). */
const patchFile = (s: unknown): string => { const m = /\*\*\* (?:Update|Add|Delete) File:\s*(.+)/.exec(str(s)); return m ? base(m[1]!.trim()) : "patch"; };
/** A whole apply_patch text -> every file it names, and the exact lines added and removed (none for a delete: the patch does not hold the removed file's lines). */
function patchFacts(text: string): { files: string[]; lines: { add: number; del: number } | null } {
  const files: string[] = []; let add = 0, del = 0, exact = true, inFile = false;
  for (const l of text.split("\n")) {
    const m = /^\*\*\* (Update|Add|Delete) File:\s*(.+)/.exec(l);
    if (m) { files.push(m[2]!.trim()); inFile = true; if (m[1] === "Delete") exact = false; }
    else if (l.startsWith("*** End Patch")) inFile = false;
    else if (inFile && l[0] === "+") add++;
    else if (inFile && l[0] === "-") del++;
  }
  return { files, lines: exact && files.length ? { add, del } : null };
}
/** The command of a shell-like call: a string, or an argv array ["bash", "-lc", "..."]. */
function commandOf(a: J): string {
  const c = a && (a.command != null ? a.command : a.cmd);
  if (Array.isArray(c)) { const n = c.length; return str(n === 3 && /^(?:bash|sh|zsh|powershell|pwsh|cmd)(?:\.exe)?$/i.test(str(c[0])) && /^[-/]\w*c(?:ommand)?$/i.test(str(c[1])) ? c[2] : c.join(" ")); }
  return str(c);
}
export function toolLabel(name: string, args: unknown, input?: unknown): string {
  const a: J = args && typeof args === "object" ? (args as J) : {};
  switch (name) {
    case "shell": case "exec": case "exec_command": case "shell_command": case "local_shell": case "container.exec": case "unified_exec": return first(commandOf(a) || (typeof input === "string" ? input : ""));
    case "apply_patch": return patchFile(a.input || a.patch || input);
    case "update_plan": return "plan";
    case "web_search": return first(a.query || (a.action && a.action.query));
    case "view_image": return base(a.path);
    default: return claudeLabel(name, a);
  }
}
// cut: the arguments were not JSON and only their start is kept (whole: all of them, Show all)
const parseArgs = (s: unknown, whole: boolean): { args: J; cut: boolean } => {
  if (s && typeof s === "object") return { args: s as J, cut: false };
  try { const j = JSON.parse(str(s)); return { args: j && typeof j === "object" ? j : { value: j }, cut: false }; } catch { const raw = str(s); return { args: { raw: whole ? raw : clip(raw, 4000) }, cut: !whole && raw.length > 4000 }; }
};

/** A tool's output as { text, isError }: a plain string, a JSON string { output, metadata: { exit_code } } (older Codex), or a list of content items. */
function outputOf(o: unknown): { text: string; isError: boolean } {
  if (Array.isArray(o)) return { text: o.map((c: J) => (c && typeof c.text === "string" ? c.text : "")).join(""), isError: false };
  if (o && typeof o === "object") { const x = o as J; return { text: str(x.content != null ? textOf(x.content) : x.output), isError: x.success === false }; }
  const s = str(o);
  if (s.charCodeAt(0) === 123) {
    try { const j = JSON.parse(s); if (j && typeof j === "object" && "output" in j) { const code = j.metadata && j.metadata.exit_code; return { text: str(j.output), isError: typeof code === "number" && code !== 0 }; } } catch { /* plain text */ }
  }
  return { text: s, isError: false };
}

// The pictures in a tool's output: a list of content items can hold { type: "input_image", image_url: "data:image/png;base64,..." } (codex-rs FunctionCallOutputContentItem,
// an MCP tool's picture or view_image). Written from the open-source sources; no live capture had one.
function outputPictures(o: unknown): { data: string; mediaType: string }[] {
  const list = Array.isArray(o) ? o : o && typeof o === "object" && Array.isArray((o as J).content) ? (o as J).content : [];
  return list.map((c: J) => (c && c.type === "input_image" ? dataUrlPicture(c.image_url) : null)).filter(Boolean) as { data: string; mediaType: string }[];
}

function codexHooks(s: Store, opts: ReaderOptions = {}): Hooks {
  let seq = 0, lastUserAt = 0, ctx: number | null = null, window = 0, model: string | null = null, total: J | null = null, limits: J[] = [];
  const touch = s.touch;
  const nid = (p: string): string => p + "-" + (++seq);

  function toolMessage(j: J, callId: string, name: string, args: J, input?: string, namespace?: string, cut = false): void {
    const { input: inp, truncated } = toolInput(args, callId, opts.keep);
    const b: Block = { type: "tool_use", id: callId, name, label: toolLabel(name, args, input), input: inp, status: "running", result: null };
    if (truncated || cut) b.truncated = true;
    const at = ts(j); if (at) b.startedAt = at;
    // A server is named only when the file names it: an "mcp__server__tool" name or namespace here, or the mcp_tool_call event below. Unverified against a live Codex session.
    const mcp = mcpFromName(name) || (namespace && namespace.startsWith("mcp__") ? { server: namespace.slice(5).replace(/__$/, ""), tool: name } : null);
    if (mcp && mcp.server) b.mcp = mcp;
    if (name === "apply_patch") { const f = patchFacts(str(args.input || args.patch || input)); if (f.files.length) b.files = f.files; if (f.lines) b.lines = f.lines; }
    const id = nid("tool-" + callId); s.tools.set(callId, id);
    touch({ type: "message", id, role: "assistant", at: ts(j), model: model || undefined, sidechain: false, blocks: [b] });
  }
  function toolDone(j: J, callId: string, output: unknown): void {
    const endedAt = ts(j);
    const o = outputOf(output), text = resultClip(o.text, callId, opts.keep), res: J = withImages({ text, isError: o.isError, decision: null }, outputPictures(output), opts.image);      // its pictures by file name (base.ts resultImages)
    if (text.length < o.text.length) res.truncated = true;
    s.setBlock(callId, (b) => ({ ...b, status: o.isError ? "error" : "done", result: res, ...(endedAt ? { endedAt } : {}) }));
  }

  function message(j: J, p: J): void {
    const role = str(p.role);
    if (role === "user") {
      let text = textOf(p.content); if (!text.trim() || SYNTHETIC.test(text)) return;
      text = text.replace(REQUEST_PREFIX, "");
      const blocks = textBlocks(text, clean); if (!blocks.length) return;
      s.closeRunning("Interrupted"); lastUserAt = ts(j);
      touch({ type: "message", id: str(p.id) || nid("user"), role: "user", at: ts(j), sidechain: false, blocks });
    } else if (role === "assistant") {
      const text = textOf(p.content); if (!text.trim()) return;
      touch({ type: "message", id: str(p.id) || nid("assistant"), role: "assistant", at: ts(j), model: model || undefined, sidechain: false, blocks: [{ type: "text", text: clean(text) }] });
    }
  }
  function reasoning(j: J, p: J): void {
    const text = (Array.isArray(p.summary) ? p.summary : []).map((x: J) => str(x && x.text)).filter(Boolean).join("\n\n");
    if (text.trim()) touch({ type: "message", id: str(p.id) || nid("thinking"), role: "assistant", at: ts(j), sidechain: false, blocks: [{ type: "thinking", text: clean(text) }] });
  }
  function tokens(p: J): void {
    const info = p && p.info; if (!info) return;
    const last = info.last_token_usage || info.total_token_usage;
    if (last) ctx = (+last.total_tokens || (+last.input_tokens || 0) + (+last.output_tokens || 0)) || 0;
    if (+info.model_context_window) window = +info.model_context_window;
    if (info.total_token_usage) total = info.total_token_usage;
  }
  // The account's rate-limit windows as of this event: [{ key, minutes, pct, resetAt (ms) }]. A token_count with rate_limits null (or no usable window) keeps the last ones,
  // so a reply that came without them does not wipe what an earlier one said. resets_in_seconds counts from the event's own time, so an old file still gives the right clock.
  function rateLimits(j: J, p: J): void {
    const r = p && p.rate_limits; if (!r || typeof r !== "object") return;
    const at = ts(j), out: J[] = [];
    for (const key of ["primary", "secondary"]) {
      const w = r[key]; if (!w || typeof w !== "object" || w.used_percent == null || !Number.isFinite(+w.used_percent)) continue;
      const abs = +w.resets_at, rel = w.resets_in_seconds == null ? NaN : +w.resets_in_seconds;
      const resetAt = Number.isFinite(abs) && abs > 0 ? (abs > 1e12 ? abs : abs * 1000) : Number.isFinite(rel) && at ? at + Math.max(0, rel) * 1000 : null;
      out.push({ key, minutes: +w.window_minutes > 0 ? +w.window_minutes : null, pct: Math.max(0, Math.min(100, Math.round(+w.used_percent))), resetAt, at: at || null });
    }
    if (out.length) limits = out;
  }

  return {
    line(raw) {
      const j = raw as J | null;
      if (!j || typeof j.type !== "string") return;
      const p: J = j.payload && typeof j.payload === "object" ? j.payload : {};
      switch (j.type) {
        case "turn_context": if (p.model) model = str(p.model); return;
        case "compacted": touch({ type: "compact", id: nid("compact"), at: ts(j), text: clip(str(p.message), MAX_COMPACT) }); return;
        case "response_item":
          switch (p.type) {
            case "message": return message(j, p);
            case "reasoning": return reasoning(j, p);
            case "function_call": {
              const id = str(p.call_id) || nid("call"), { args, cut } = parseArgs(p.arguments, opts.keep === id);
              return toolMessage(j, id, str(p.name), args, undefined, str(p.namespace), cut);
            }
            case "custom_tool_call": {
              const id = str(p.call_id) || nid("call"), raw = str(p.input), all = p.name === "apply_patch" || opts.keep === id;
              return toolMessage(j, id, str(p.name), { input: all ? raw : clip(raw, 4000) }, raw, undefined, !all && raw.length > 4000);
            }
            case "local_shell_call": return toolMessage(j, str(p.call_id) || nid("call"), "shell", { command: p.action && p.action.command });
            case "web_search_call": {      // no output line follows: the call's own status says it is over
              const id = nid("search"); toolMessage(j, id, "web_search", { query: p.action && p.action.query });
              if (p.status === "completed") s.setBlock(id, (b) => ({ ...b, status: "done" }));
              return;
            }
            case "function_call_output": case "custom_tool_call_output": return toolDone(j, str(p.call_id), p.output);
            default: return;
          }
        case "event_msg":
          switch (p.type) {
            case "mcp_tool_call_begin": case "mcp_tool_call_end": {
              const v: J = p.invocation || {};
              if (v.server && v.tool) s.setBlock(str(p.call_id), (b) => ({ ...b, mcp: { server: str(v.server), tool: str(v.tool) } }));
              return;
            }
            case "task_complete": touch({ type: "turn_end", id: nid("turn"), at: ts(j), durationMs: Number.isFinite(+p.duration_ms) && p.duration_ms != null ? Math.max(0, +p.duration_ms) : lastUserAt ? Math.max(0, ts(j) - lastUserAt) : 0 }); return;
            case "turn_aborted": s.closeRunning("Interrupted"); return;
            case "token_count": rateLimits(j, p); return tokens(p);
            case "task_started": if (+p.model_context_window) window = +p.model_context_window; return;
            default: return;
          }
        default: return;
      }
    },
    title: () => null,
    // Context: what the newest model call used (input + output). Codex bills a ChatGPT plan, not per token, so there is no price here.
    // limits: the account's rate-limit windows from the newest token_count that had them (rateLimits), or null when the file has none yet.
    usage() {
      const w = window || 258400, tokens = ctx || 0;
      return { tokens, window: w, pct: Math.min(100, Math.round((tokens / w) * 100)), model, session: total ? { input: +total.input_tokens || 0, cached: +total.cached_input_tokens || 0, output: +total.output_tokens || 0 } : null, limits: limits.length ? limits.map((l) => ({ ...l })) : null };
    },
  };
}

/** A reader for one Codex rollout file: push(bytes) -> items that changed, flush, reset, items(), title (always null), errors, usage(). opts.image: where a tool's pictures are saved (base.ts resultImages). */
export function createNormalizer(opts: ReaderOptions = {}): Normalizer { return makeNormalizer((s) => codexHooks(s, opts)); }
