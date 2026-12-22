// The activity card's sorting (pure, unit-tested in node): a card's tool calls, as the transcript readers give them (v2/terminal-bridge.README.md), into one row
// per kind of work, with a headline and the time. Every field a reader may leave out (times, mcp, lines, script links, and all of them from an older Linked
// Server) is left out here too: nothing is estimated, and a missing number is never shown as 0.

const KINDS = {
  edit: ["Edit", "MultiEdit", "Write", "NotebookEdit", "edit", "create", "apply_patch", "str_replace_editor"],
  read: ["Read", "view", "read_file", "view_image"],
  find: ["Grep", "Glob", "LSP", "grep", "glob", "rg", "file_search"],
  run: ["Bash", "PowerShell", "BashOutput", "KillShell", "powershell", "bash", "shell", "shell_command", "exec", "exec_command", "local_shell", "container.exec", "unified_exec", "write_stdin", "read_powershell", "write_powershell", "stop_powershell", "read_bash", "write_bash", "stop_bash"],
  web: ["WebFetch", "WebSearch", "web_fetch", "web_search"],
  agent: ["Task", "Agent", "task"],
};
const KIND_OF = new Map(Object.entries(KINDS).flatMap(([k, names]) => names.map((n) => [n, k])));
const WORDS = { edit: ["Editing", "Edited"], read: ["Reading", "Read"], find: ["Searching", "Searched"], run: ["Running", "Ran"], web: ["Web", "Web"], agent: ["Agents", "Agents"], other: ["Other", "Other"] };
const UNIT = { edit: ["file", "files"], read: ["file", "files"], find: ["time", "times"], run: ["command", "commands"], web: ["page", "pages"], agent: ["agent", "agents"], other: ["call", "calls"] };

const QUIET = new Set(["Poll", "ToolSearch"]);
export const isQuietStep = (s) => QUIET.has(s.name) && s.status !== "running" && s.status !== "error";
/** A call that only waits or looks things up: it says what the chat is doing only when nothing else runs. */
export const isIdleCall = (s) => QUIET.has(s.name);
export const isScript = (s) => !!s.script || s.name === "REPL";
const isInner = (s) => !!s.inner || String(s.id || "").startsWith("repl_");
export const isRunning = (s) => s.status === "running" || !!(s.script && s.script.state === "running");
/** The call to name out of several: the newest running one that does real work, else a waiting one (Poll), else null. */
export function workOf(steps) {
  let idle = null;
  for (let i = steps.length - 1; i >= 0; i--) { const s = steps[i]; if (!isRunning(s)) continue; if (!isIdleCall(s)) return s; idle = idle || s; }
  return idle;
}
const isFailed = (s) => s.status === "error" || !!(s.script && s.script.failed);

const plural = (n, [one, many]) => n + " " + (n === 1 ? one : many);
const line = (v) => String(v == null ? "" : v).split("\n")[0].trim().slice(0, 120);
const base = (p) => String(p || "").split(/[\\/]/).filter(Boolean).pop() || "";
const inputOf = (s) => (s.input && typeof s.input === "object" ? s.input : {});

/** The MCP server and tool of a call: the reader's, else read from the tool name (older items). */
function mcpOf(s) {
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
const pathsOf = (s) => { if (Array.isArray(s.files) && s.files.length) return s.files; const i = inputOf(s), p = i.file_path || i.path || i.notebook_path; return p ? [String(p)] : []; };
function nameOf(s, kind) {
  const i = inputOf(s);
  if (isScript(s)) return "script";
  if (kind === "mcp") return mcpOf(s).tool || s.name;
  if (kind === "edit" || kind === "read") return pathsOf(s).map(base).join(", ") || s.label || s.name;
  if (kind === "run") return line(Array.isArray(i.command) ? s.label : i.command || i.cmd) || s.label || s.name;
  if (kind === "find") return line(i.pattern || i.query) || s.label || s.name;
  if (kind === "web" || kind === "agent") return s.label || line(i.description || i.query || i.url) || s.name;
  return s.name || "tool";
}

/** What a running call is doing, in words: the card's headline and the live line under the chat. null for plumbing (Poll): the chat says Thinking then. */
export function nowText(s) {
  if (!s || isIdleCall(s)) return null;
  if (isScript(s)) return "Running a script";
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

/**
 * The finished scripts that add nothing to the card because their calls are listed. turns: the main thread's tool calls, one array per turn (a script and its
 * calls can land in different cards). A script goes when calls are linked to it, or when it is the only script of its turn with none and unlinked calls follow it.
 * One the file never saw end stays: it runs, or it was stopped with the chat.
 */
export function hiddenScripts(turns) {
  const linked = new Set(turns.flat().map((s) => s.scriptId).filter(Boolean)), out = new Set();
  for (const steps of turns) {
    const loose = steps.filter((s) => isScript(s) && !linked.has(s.id));
    for (const s of steps) {
      if (!isScript(s) || isFailed(s) || isRunning(s)) continue;
      if (linked.has(s.id) || (loose.length === 1 && loose[0] === s && steps.slice(steps.indexOf(s) + 1).some((x) => isInner(x) && !x.scriptId))) out.add(s.id);
    }
  }
  return out;
}

/** What the file itself states about a result: a failed test count, a match count. "" otherwise. */
function stated(s) {
  const text = (s.result && typeof s.result.text === "string" && s.result.text) || "";
  if (isFailed(s)) { const m = /\b(\d+) tests? failed\b/i.exec(text) || /^Tests:\s+(\d+) failed\b/m.exec(text) || /^(?:#|ℹ) fail (\d+)\b/m.exec(text); return m && +m[1] ? plural(+m[1], ["test failed", "tests failed"]) : ""; }
  if (kindOf(s) === "find") { const m = /^Found (\d+) (files?|matche?s?|lines?)\b/.exec(text); return m ? m[1] + " " + m[2] : ""; }
  return "";
}

const time = (s) => (!isInner(s) && s.startedAt && s.endedAt ? Math.max(0, s.endedAt - s.startedAt) : null);
function itemOf(s, kind, live, now) {
  const state = isRunning(s) && live ? "running" : s.status === "running" ? "noresult" : isFailed(s) ? "failed" : isRunning(s) ? "stopped" : "done";      // stopped: a script with an early result that never ended, in a chat that no longer runs
  const ms = state === "running" ? (s.startedAt && !isInner(s) ? Math.max(0, now - s.startedAt) : null) : state === "noresult" || state === "stopped" ? null : time(s);
  return { id: s.id, step: s, name: nameOf(s, kind), state, time: ms, lines: (state === "done" && s.lines) || null, note: stated(s) };      // an edit that failed or has not finished changed nothing yet
}

function sumLines(items) {
  const done = items.filter((i) => i.state === "done");
  if (!done.length || !done.every((i) => i.lines)) return null;
  return done.reduce((a, i) => ({ add: a.add + i.lines.add, del: a.del + i.lines.del }), { add: 0, del: 0 });
}
/** How many files: each once by its full path. On Windows one file can come as C:\a\b and C:/a/b. */
const filesIn = (items) => { const seen = new Set(); for (const i of items) { const p = pathsOf(i.step); if (p.length) p.forEach((x) => seen.add(String(x).replace(/\\/g, "/"))); else seen.add(i.id); } return seen.size; };
function shortList(names) { const u = [...new Set(names)]; return u.length > 3 ? u.slice(0, 2).join(", ") + ", " + (u.length - 2) + " more" : u.join(", "); }

function rowOf(key, kind, items) {
  const running = items.filter((i) => i.state === "running"), failed = items.filter((i) => i.state === "failed"), lost = items.filter((i) => i.state === "noresult"), stopped = items.filter((i) => i.state === "stopped");
  const state = running.length ? "running" : failed.length ? "failed" : lost.length ? "noresult" : stopped.length ? "stopped" : "done";
  const count = kind === "edit" || kind === "read" ? filesIn(items) : items.length;
  let word = kind === "mcp" ? mcpOf(items[0].step).server : WORDS[kind][state === "running" ? 0 : 1], names = shortList(items.map((i) => i.name)), tally = kind === "mcp" ? "MCP · " + count : plural(count, UNIT[kind]);
  if (state === "running") names = shortList(running.map((i) => i.name));
  else if (state === "noresult") { if (kind !== "mcp") word = "No result"; names = shortList(lost.map((i) => i.name)); }
  else if (state === "stopped") { word = "Stopped"; names = shortList(stopped.map((i) => i.name)); }
  else if (state === "failed") {
    if (kind === "run") { word = "Failed"; const note = failed.length === 1 ? failed[0].note : ""; names = shortList(failed.map((i) => i.name)) + (note ? ": " + note : ""); }
    tally = items.length > 1 ? failed.length + " of " + items.length : "failed";
  }
  return { key, kind, word, names, count, tally, state, failed: failed.length > 0, lines: kind === "edit" ? sumLines(items) : null, time: state === "running" ? running[running.length - 1].time : null, items };
}

/**
 * One card. steps: its tool calls in order. live: the chat is running. current: this is the card the chat is working in (nothing after it).
 * doing: the call the whole chat is busy with, named when only waiting calls run here (a script can run on from an earlier card).
 * hidden: hiddenScripts() over the whole chat (left out: worked out from these steps alone).
 * -> null when there is nothing to show, else { state: "working" | "done" | "failed", headline, sub, elapsed (ms or null), ticking, rows }.
 */
export function activityCard(steps, { live = false, current = false, now = Date.now(), doing = null, hidden = hiddenScripts([steps]) } = {}) {
  const groups = new Map(), all = [];
  for (const s of steps) {
    if (isQuietStep(s) || hidden.has(s.id)) continue;
    const kind = kindOf(s), key = kind === "mcp" ? "mcp:" + mcpOf(s).server : kind, item = itemOf(s, kind, live, now);
    if (!groups.has(key)) groups.set(key, { kind, items: [] });
    groups.get(key).items.push(item); all.push(item);
  }
  if (!all.length) return null;
  const rows = [...groups].map(([key, g]) => rowOf(key, g.kind, g.items));
  const running = all.filter((i) => i.state === "running"), failed = all.filter((i) => i.state === "failed"), ticking = running.length > 0;

  // hidden scripts still count for the time
  const first = Math.min(...steps.map((s) => (isInner(s) ? 0 : s.startedAt) || Infinity)), last = Math.max(0, ...steps.map((s) => s.endedAt || 0));
  const lost = all.some((i) => i.state === "noresult"), stopped = all.some((i) => i.state === "stopped");
  const elapsed = !Number.isFinite(first) ? null : ticking ? Math.max(0, now - first) : last >= first && !lost && !stopped ? last - first : null;

  const state = ticking || (live && current) ? "working" : failed.length ? "failed" : "done";
  let headline = "Finished", sub = "";
  if (state === "working") headline = nowText(workOf(running.map((i) => i.step))) || nowText(doing) || (ticking ? "Waiting" : "Working");
  else if (failed.length) {
    const runs = failed.every((i) => kindOf(i.step) === "run");
    sub = (failed.length === 1 && failed[0].note) || plural(failed.length, runs ? ["command failed", "commands failed"] : ["step failed", "steps failed"]);
  } else if (lost || stopped) headline = lost ? "No result" : "Stopped";
  else {
    const changed = filesIn(all.filter((i) => i.state === "done" && kindOf(i.step) === "edit"));
    if (changed) sub = plural(changed, ["file changed", "files changed"]);
  }
  return { state, headline, sub, elapsed, ticking, rows };
}
