// What one tool call is and says (pure, unit-tested in node): its kind, its state and the words for a running one, read off the calls as the transcript readers give them
// (v2/terminal-bridge.README.md). lib/jobs.js sorts them into jobs. Every field a reader may leave out (times, mcp, lines, script links, and all of them from an older
// Linked Server) is left out here too: nothing is estimated, and a missing number is never shown as 0.

const KINDS = {
  edit: ["Edit", "MultiEdit", "Write", "NotebookEdit", "edit", "create", "apply_patch", "str_replace_editor"],
  read: ["Read", "view", "read_file", "view_image"],
  find: ["Grep", "Glob", "LSP", "grep", "glob", "rg", "file_search"],
  run: ["Bash", "PowerShell", "BashOutput", "KillShell", "powershell", "bash", "shell", "shell_command", "exec", "exec_command", "local_shell", "container.exec", "unified_exec", "write_stdin", "read_powershell", "write_powershell", "stop_powershell", "read_bash", "write_bash", "stop_bash"],
  web: ["WebFetch", "WebSearch", "web_fetch", "web_search"],
  agent: ["Task", "Agent", "task"],
};
const KIND_OF = new Map(Object.entries(KINDS).flatMap(([k, names]) => names.map((n) => [n, k])));

const QUIET = new Set(["Poll", "ToolSearch"]);
// A waiting call is no step, running or not (the live line under the chat covers the wait), so it never opens or keys a job. A failed one is shown.
export const isQuietStep = (s) => QUIET.has(s.name) && s.status !== "error";
/** A call that only waits or looks things up: it says what the chat is doing only when nothing else runs. */
export const isIdleCall = (s) => QUIET.has(s.name);
export const isScript = (s) => !!s.script || s.name === "REPL";
export const isInner = (s) => !!s.inner || String(s.id || "").startsWith("repl_");
export const isRunning = (s) => s.status === "running" || !!(s.script && s.script.state === "running");
/** The call to name out of several: the newest running one that does real work, else a waiting one (Poll), else null. */
export function workOf(steps) {
  let idle = null;
  for (let i = steps.length - 1; i >= 0; i--) { const s = steps[i]; if (!isRunning(s)) continue; if (!isIdleCall(s)) return s; idle = idle || s; }
  return idle;
}
const isFailed = (s) => s.status === "error" || !!(s.script && s.script.failed);

const plural = (n, [one, many]) => n + " " + (n === 1 ? one : many);
export const line = (v) => String(v == null ? "" : v).split("\n")[0].trim().slice(0, 120);
const base = (p) => String(p || "").split(/[\\/]/).filter(Boolean).pop() || "";
const inputOf = (s) => (s.input && typeof s.input === "object" ? s.input : {});

/** The MCP server and tool of a call: the reader's, else read from the tool name (older items). */
export function mcpOf(s) {
  if (s.mcp && s.mcp.server) return s.mcp;
  const name = String(s.name || ""); if (!name.startsWith("mcp__")) return null;
  const i = name.indexOf("__", 5); return i > 5 ? { server: name.slice(5, i), tool: name.slice(i + 2) } : null;
}
export function kindOf(s) {
  if (mcpOf(s)) return "mcp";
  if (isScript(s)) return "run";
  if (s.name === "str_replace_editor" && inputOf(s).command === "view") return "read";
  return KIND_OF.get(s.name) || "other";
}
export const pathsOf = (s) => { if (Array.isArray(s.files) && s.files.length) return s.files; const i = inputOf(s), p = i.file_path || i.path || i.notebook_path; return p ? [String(p)] : []; };
export function nameOf(s, kind) {
  const i = inputOf(s);
  if (isScript(s)) return "script";
  if (kind === "mcp") return mcpOf(s).tool || s.name;
  if (kind === "edit" || kind === "read") return pathsOf(s).map(base).join(", ") || s.label || s.name;
  if (kind === "run") return line(Array.isArray(i.command) ? s.label : i.command || i.cmd) || s.label || s.name;
  if (kind === "find") return line(i.pattern || i.query) || s.label || s.name;
  if (kind === "web" || kind === "agent") return s.label || line(i.description || i.query || i.url) || s.name;
  return s.name || "tool";
}

/** What a running call is doing, in words: a job's title and the live line under the chat. null for plumbing (Poll): the chat says Thinking then. */
export function nowText(s) {
  if (!s || isIdleCall(s)) return null;
  if (isScript(s)) return line(inputOf(s).description) || "Running a script";
  const kind = kindOf(s), i = inputOf(s);
  if (kind === "run") return line(i.description) || "Running " + nameOf(s, kind);
  if (kind === "read") return "Reading " + nameOf(s, kind);
  if (kind === "edit") return "Editing " + nameOf(s, kind);
  if (kind === "find") return "Searching for " + nameOf(s, kind);
  if (kind === "mcp") return "Using " + mcpOf(s).server;
  if (kind === "web") return "Looking on the web";
  if (kind === "agent") return "Running an agent";
  if (s.name === "AskUserQuestion" || s.name === "ask_user") return "Waiting for your answer";
  return "Using " + (s.name || "a tool");
}

/** What the file itself states about a result: a failed test count, a match count. "" otherwise. */
function stated(s) {
  const text = (s.result && typeof s.result.text === "string" && s.result.text) || "";
  if (isFailed(s)) { const m = /\b(\d+) tests? failed\b/i.exec(text) || /^Tests:\s+(\d+) failed\b/m.exec(text) || /^(?:#|ℹ) fail (\d+)\b/m.exec(text); return m && +m[1] ? plural(+m[1], ["test failed", "tests failed"]) : ""; }
  if (kindOf(s) === "find") { const m = /^Found (\d+) (files?|matche?s?|lines?)\b/.exec(text); return m ? m[1] + " " + m[2] : ""; }
  return "";
}

const time = (s) => (!isInner(s) && s.startedAt && s.endedAt ? Math.max(0, s.endedAt - s.startedAt) : null);
export function itemOf(s, kind, live, now) {
  const state = isRunning(s) && live ? "running" : s.status === "running" ? "noresult" : isFailed(s) ? "failed" : isRunning(s) ? "stopped" : "done";      // stopped: a script with an early result that never ended, in a chat that no longer runs
  const ms = state === "running" ? (s.startedAt && !isInner(s) ? Math.max(0, now - s.startedAt) : null) : state === "noresult" || state === "stopped" ? null : time(s);
  return { id: s.id, step: s, name: nameOf(s, kind), state, time: ms, lines: (state === "done" && s.lines) || null, note: stated(s) };      // an edit that failed or has not finished changed nothing yet
}
