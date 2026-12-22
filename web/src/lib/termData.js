// Pure logic for the Claude-terminal chat (no DOM, unit-tested in node): the terminal list, the normalised stream
// (v2/terminal-bridge.README.md), and the permission dialog. Shapes follow that contract exactly.
import { statusText, reachable } from "./machines.js";
import { activityOf, liveStatus } from "./activity.js";

export const isTermId = (id) => /^t\d{1,8}$/.test(String(id || ""));

/**
 * One-off messages for terminals that are not on screen yet (a note for a chat that is opened a moment later).
 * At most `maxIds` terminals and `perId` messages each (the oldest go first); prune() forgets terminals that no longer exist.
 */
export function createNoteBox({ maxIds = 20, perId = 5 } = {}) {
  const m = new Map();
  return {
    park(id, note) {
      id = String(id); const list = m.get(id) || []; m.delete(id); list.push(note); m.set(id, list.slice(-perId));
      while (m.size > maxIds) m.delete(m.keys().next().value);
    },
    take(id) { id = String(id); const l = m.get(id) || []; m.delete(id); return l; },
    prune(live) { const ok = new Set(live); for (const id of [...m.keys()]) if (!ok.has(id)) m.delete(id); },
    size: () => m.size,
  };
}

/**
 * The first message of a chat that New chat has just started. The server sends it into the terminal only once Claude Code is ready (after the folder-trust question,
 * for a new folder), so for a moment the transcript is empty: the chat shows it at once as the person's own bubble, "sending…", until the transcript has a message of theirs.
 * At most `maxIds` chats, each kept at most `ttlMs`.
 */
export function createPendingFirst({ now = Date.now, maxIds = 20, ttlMs = 30 * 60 * 1000 } = {}) {
  const m = new Map();
  return {
    park(id, { text = "", images = 0, files = 0 } = {}) {
      id = String(id); const t = String(text || "").trim(), i = Number(images) || 0, f = Number(files) || 0;
      if (!t && !i && !f) return false;
      m.delete(id); m.set(id, { text: t.slice(0, 4000), images: i, files: f, at: now() });
      while (m.size > maxIds) m.delete(m.keys().next().value);
      return true;
    },
    get(id) { id = String(id); const e = m.get(id); if (!e) return null; if (now() - e.at > ttlMs) { m.delete(id); return null; } return e; },
    clear(id) { m.delete(String(id)); },
    prune(live) { const ok = new Set(live); for (const id of [...m.keys()]) if (!ok.has(id)) m.delete(id); },
  };
}
export const pendingFirst = createPendingFirst();      // shared by the New chat screens (which park) and the chat view (which shows and clears)

/**
 * The transcript with the not-yet-sent first message at the end as the person's bubble (pending: true), pure.
 * -> { entries, settled }. settled: the transcript has a message of the person's own now, so the parked one can go.
 * Nothing is added for a stopped chat, nor while the chat waits on a question that has not been answered yet (answered: the person has clicked on the card): the message is not on its way then.
 */
export function withPendingFirst(entries, pending, { status = "", answered = false } = {}) {
  if (!pending) return { entries, settled: false };
  if (entries.some((e) => e.kind === "user")) return { entries, settled: true };
  if (status === "stopped" || (status === "needs_you" && !answered)) return { entries, settled: false };
  return { entries: [...entries, { kind: "user", key: "pending-first", text: pending.text, images: pending.images, ...(pending.files ? { fileCount: pending.files } : {}), pending: true }], settled: false };
}

/**
 * The account the sidebar footer shows. A terminal chat always takes it from the terminal's own summary; any other screen takes `own` when the
 * caller knows one ({ known, acc }), else the account new chats start on.
 */
export function viewAccount({ routeId, terms, own, fallback }) {
  if (isTermId(routeId)) { const t = (terms || []).find((x) => x.id === routeId); return t && t.account ? t.account : fallback; }
  return own && own.known && own.acc ? own.acc : fallback;
}

// ---- status language: running green, idle grey, needs-you amber, failed red, stopped hollow grey
export const STATUS = {
  starting: { label: "Starting", dot: "idle", pill: "idle" },
  running: { label: "Running", dot: "running", pill: "running" },
  idle: { label: "Idle", dot: "idle", pill: "idle" },
  needs_you: { label: "Needs you", dot: "needs", pill: "needs" },
  failed: { label: "Failed", dot: "failed", pill: "failed" },
  stopped: { label: "Stopped", dot: "stopped", pill: "idle" },
};
export const statusInfo = (s) => STATUS[s] || STATUS.idle;

// ---- the list of terminals (kept in the app store, fed by v2_term_list / _state / _status / _created / _snapshot)

/** state: the previous array of summaries. Returns a new array (or the same one when the message is not about terminals). */
export function reduceTerms(terms, m) {
  const list = Array.isArray(terms) ? terms : [];
  if (!m || typeof m.type !== "string") return list;
  const put = (s) => { if (!s || !s.id) return list; const i = list.findIndex((t) => t.id === s.id); const next = list.slice(); if (i < 0) next.push(s); else next[i] = { ...list[i], ...s }; return next; };
  switch (m.type) {
    case "v2_term_list": return Array.isArray(m.terminals) ? m.terminals.slice() : list;
    case "v2_term_status": case "v2_term_snapshot": return put(m.summary && { activity: null, ...m.summary });      // a summary with no activity: none runs (the field is left out then)
    case "v2_term_created": return put(m.terminal);
    case "v2_term_state": {
      if (!m.id) return list;
      const patch = { id: m.id, status: m.status, needs: m.needs || null, failure: m.failure || null, activity: m.activity || null };
      if (typeof m.turns === "number") patch.turns = m.turns;      // which turn this status belongs to (lib/doneSound.js names a finish by it)
      if (m.name) patch.name = m.name;
      if (m.project !== undefined) patch.project = m.project;
      return put(patch);
    }
    default: return list;
  }
}

/** Terminals as rows the sidebar already knows how to draw (its session rows), with `cstatus` carrying the real status. Background work (lib/activity.js): an idle chat
 *  with a sub-agent, job or monitor still going is running, and `activity` says what runs. */
export function termRows(terms) {
  return (terms || []).filter((t) => t && isTermId(t.id)).map((t) => ({
    id: t.id, name: t.title || t.name || "Claude terminal", cwd: t.cwd || "", running: liveStatus(t) === "running", alive: t.status !== "stopped",
    cstatus: liveStatus(t) || "idle", activity: activityOf(t), lastAt: t.lastActiveAt || t.createdAt || 0, started: t.createdAt || 0, acc: t.account || "", kind: "claude", pid: t.pid || null, project: t.project || null,
  }));
}

/**
 * One terminal summary (v2_term_* / GET /api/v2/term) as the "session" the right panel draws:
 * { cwd, model, account, mode (the permission mode), pid, alive, running, started } plus the id, name and the flags the panel reads (`term`, `acc` / `accKnown`).
 */
export function termAsSession(t) {
  if (!t || !isTermId(t.id)) return null;
  return {
    id: t.id, name: t.title || t.name || "Claude terminal", cwd: t.cwd || "", model: t.model || "", account: t.account || "", acc: t.account || "", accKnown: !!t.account,
    mode: t.permissionMode || "default", project: t.project || null, pid: t.pid || null, alive: t.status !== "stopped", running: liveStatus(t) === "running", started: t.createdAt || 0, term: true, status: t.status || "idle",
    activity: activityOf(t),      // what runs beside the main turn (sub-agents, background jobs, monitors; lib/activity.js): lib/detailsView.js runningNow
  };
}

export const needsYouCount = (terms) => (terms || []).filter((t) => t && t.status === "needs_you").length;

// ---- the stream

/** Same id replaces the old item in place; a new id is appended. */
export function upsertItems(items, ups) {
  const out = (items || []).slice(), at = new Map(out.map((it, i) => [it.id, i]));
  for (const it of ups || []) {
    if (!it || it.id == null) continue;
    if (at.has(it.id)) out[at.get(it.id)] = it; else { at.set(it.id, out.length); out.push(it); }
  }
  return out;
}

const textOf = (blocks) => (blocks || []).filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();

/**
 * Items -> ordered timeline entries with stable keys, so the view can update one row at a time:
 *  user (text, images, notes), text (assistant markdown), thinking, tools (consecutive tool calls folded into one group),
 *  turn (duration), compact. Subagent (sidechain) messages are hidden and counted on the tool group that precedes them.
 *  shots: the pictures a tool returned (result.images: file names, src/terminals/transcript/base.ts resultImages), right under the group with that call, so they show
 *  without opening it; the calls after them start a new group.
 */
export function buildTimeline(items, { sidechain = false } = {}) {
  const out = []; let last = null;
  const push = (e) => { out.push(e); last = e; return e; };
  for (const it of items || []) {
    if (!it) continue;
    if (it.type === "message") {
      if (it.sidechain && !sidechain) { if (last && last.kind === "tools") last.side = (last.side || 0) + 1; continue; }
      if (it.role === "user") {
        const text = textOf(it.blocks), imgs = it.blocks.filter((b) => b.type === "image"), images = imgs.length, notes = it.blocks.filter((b) => b.type === "tool_result");
        const fileNames = it.blocks.filter((b) => b.type === "file" && b.name).map((b) => String(b.name));      // files attached to the message (the transcript's "[file: ...]" lines): their names, never a path
        const ev = userEvent(text);
        if (ev && !ev.hide) push({ kind: "event", key: it.id + "#ev", tone: ev.tone, label: ev.label, sub: ev.sub || "", at: it.at });
        const rest = ev ? ev.rest || "" : text;
        if (rest || images || fileNames.length) push({ kind: "user", key: it.id, text: rest, images, imageNames: imgs.filter((b) => b.name).map((b) => b.name), ...(fileNames.length ? { fileNames } : {}), at: it.at, src: [it] });
        for (const n of notes) push({ kind: "note", key: it.id + "#r" + n.toolUseId, text: n.text, bad: !!n.isError });
        continue;
      }
      it.blocks.forEach((b, i) => {
        if (b.type === "text") { if (b.text && b.text.trim()) push({ kind: "text", key: it.id + "#" + i, text: b.text, at: it.at, side: it.sidechain || undefined, src: [b] }); }
        else if (b.type === "thinking") { if (b.text && b.text.trim()) push({ kind: "thinking", key: it.id + "#" + i, text: b.text, src: [b] }); }      // Claude Code keeps most thinking as a signature only: an empty block is not drawn, so the tool groups around it join up
        else if (b.type === "tool_use") {
          if (last && last.kind === "tools") { last.steps.push(b); last.src.push(b); }
          else push({ kind: "tools", key: "tools:" + b.id, steps: [b], src: [b] });
          const pics = b.result && Array.isArray(b.result.images) ? b.result.images.filter((p) => p && typeof p.name === "string" && p.name) : [];
          if (pics.length) push({ kind: "shots", key: "shots:" + b.id, tool: String(b.name || ""), names: pics.map((p) => p.name), left: Number(b.result.imagesLeft) || 0, src: [b] });
        } else if (b.type === "image") push({ kind: "note", key: it.id + "#img" + i, text: "[image]" });
      });
    } else if (it.type === "turn_end") push({ kind: "turn", key: it.id, ms: it.durationMs || 0 });
    else if (it.type === "compact") push({ kind: "compact", key: it.id, text: it.text || "", at: it.at });
  }
  return out;
}

/**
 * A "user" message that Claude Code wrote itself, not the person: the interrupt marker, a slash command, its output, the caveat before it.
 * -> { tone, label, sub, rest } for an event line in the transcript (rest: words the person typed after the marker), { hide: true } for noise, null for a real message.
 */
export function userEvent(text) {
  const t = String(text || "").trim();
  let m = /^\[Request interrupted by user( for tool use)?\]\s*/.exec(t);
  if (m) return { tone: "stop", label: m[1] ? "You interrupted a tool call" : "You interrupted Claude", sub: "interrupted", rest: t.slice(m[0].length).trim() };
  if (/^Caveat: The messages below were generated by the user while running local commands/.test(t)) return { hide: true };
  m = /<command-name>\s*\/?([^<\s]+)\s*<\/command-name>/.exec(t);
  if (m) { const a = /<command-args>([\s\S]*?)<\/command-args>/.exec(t), args = a ? a[1].trim() : ""; return { tone: "cmd", label: "/" + m[1], sub: args.length > 80 ? args.slice(0, 79) + "…" : args, rest: "" }; }
  m = /^<local-command-(stdout|stderr)>([\s\S]*?)<\/local-command-\1>$/.exec(t);
  if (m) { const out = m[2].replace(/\x1b\[[0-9;]*m/g, "").trim(); return out ? { tone: m[1] === "stderr" ? "stop" : "cmd", label: out.length > 120 ? out.slice(0, 119) + "…" : out, sub: "", rest: "" } : { hide: true }; }
  return null;
}

/**
 * Same rows as last time? Each entry carries `src`, the stream objects it was built from; the stream replaces an object when it changes and keeps
 * the rest, so comparing them by identity (plus the few numbers an entry adds itself) tells the view what to rebuild without serialising big tool outputs.
 */
export function sameEntry(a, b) {
  if (!a || !b || a.kind !== b.kind || a.key !== b.key) return false;
  if (!a.src || !b.src) return JSON.stringify(a) === JSON.stringify(b);
  if (a.src.length !== b.src.length || (a.side || 0) !== (b.side || 0)) return false;
  for (let i = 0; i < a.src.length; i++) if (a.src[i] !== b.src[i]) return false;
  return true;
}

// Tools that are plumbing, not work: left out of a group's title and list (a running or failed one still shows).
const QUIET = new Set(["Poll", "ToolSearch"]);
export const isQuietStep = (s) => QUIET.has(s.name) && s.status !== "running" && s.status !== "error";
const VERB = [
  [/^(Bash|REPL|PowerShell|BashOutput|KillShell)$/, "Ran", "command", "commands"],
  [/^Read$/, "Read", "file", "files"],
  [/^(Edit|MultiEdit|Write|NotebookEdit)$/, "Edited", "file", "files"],
  [/^(Grep|Glob|LSP)$/, "Searched", "time", "times", "Searched the code"],
  [/^(WebFetch|WebSearch)$/, "Looked up", "page", "pages", "Searched the web"],
  [/^(Agent|Task)$/, "Ran", "agent", "agents"],
  [/^mcp__.*browser/, "Used the browser", "", ""],
  [/^TodoWrite$/, "Updated the to-do list", "", ""],
  [/^AskUserQuestion$/, "Asked you", "question", "questions"],
  [/^ExitPlanMode$/, "Proposed a plan", "", ""],
  [/^Skill$/, "Loaded", "skill", "skills"],
];
/** What a tool group did, in words: "Ran 3 commands, edited 2 files". Plumbing (Poll) is left out; an empty group says "Waited". */
export function toolsActivity(steps) {
  const counts = new Map(), files = new Map();
  for (const s of steps) {
    if (isQuietStep(s)) continue;
    const v = VERB.find(([re]) => re.test(s.name || "")), k = v ? v[1] + "|" + v[2] : "Used " + String(s.name || "a tool").replace(/^mcp__[^_]+__/, "");
    counts.set(k, { v, n: ((counts.get(k) || {}).n || 0) + 1 });
    if (v && v[2] === "file") { const p = (s.input && (s.input.file_path || s.input.path)) || s.label || ""; if (!files.has(k)) files.set(k, new Set()); files.get(k).add(p); }
  }
  const parts = [...counts.entries()].map(([k, { v, n }]) => {
    if (!v) return k;
    if (!v[2]) return v[1];
    if (v[4] && n === 1) return v[4];
    const m = files.has(k) ? files.get(k).size || n : n;
    return v[1] + " " + (m === 1 ? (v[2] === "command" ? "a command" : v[2] === "agent" ? "an agent" : "1 " + v[2]) : m + " " + v[3]);
  });
  if (!parts.length) return "Waited";
  const shown = parts.slice(0, 3).map((p, i) => (i ? p[0].toLowerCase() + p.slice(1) : p)).join(", ");
  return shown + (parts.length > 3 ? " +" + (parts.length - 3) + " more" : "");
}

/**
 * The words for a plan-approval option. Claude Code's three lines get fixed names; any other line keeps Claude's own words, without the bracketed part and "for this session"
 * (its wording changes between versions). The button keeps Claude's full line as its tooltip.
 */
export function planLabel(raw) {
  const s = String(raw || "").replace(/\s+/g, " ").trim();
  if (/bypass permissions/i.test(s)) return "Yes, and switch to Bypass permissions";
  if (/manually approve edits/i.test(s)) return "Yes, manually approve edits";
  if (/^tell \w+ what to change/i.test(s)) return "Tell Claude what to change";
  const t = s.replace(/\s*\([^)]*\)/g, "").replace(/\s+for this session\b/i, "").replace(/[\s,.:;]+$/, "").trim() || s;
  return t.length > 48 ? t.slice(0, 47) + "…" : t;
}
/** The plan line that opens Claude's feedback field ("Tell Claude what to change"): it is not answered by a click alone, the person types first. */
export const isPlanFeedback = (raw) => /^tell \w+ what to change/i.test(String(raw || "").trim());

/** "Read, Grep, Write" for a tool group, and how many of its steps are running or failed. */
export function toolsSummary(steps) {
  const names = [...new Set(steps.map((s) => s.name))];
  const shown = names.slice(0, 3).join(", ") + (names.length > 3 ? " +" + (names.length - 3) : "");
  return { names: shown, n: steps.length, running: steps.filter((s) => s.status === "running").length, failed: steps.filter((s) => s.status === "error").length };
}

export function decisionLabel(d) { return d === "once" ? "allowed once" : d === "session" ? "allowed for the session" : d === "denied" ? "denied" : ""; }

/** When the current turn began: the newest main-thread user message after the last turn_end. null when nothing is running. */
export function runningSince(items) {
  let since = null;
  for (const it of items || []) {
    if (it.type === "turn_end") since = null;
    else if (it.type === "message" && it.role === "user" && !it.sidechain && textOf(it.blocks)) since = it.at || null;
  }
  return since;
}

/**
 * The client's guard against a stale permission card (the server drops it too: src/terminals/status.ts settleNeeds): a "needs you" permission whose request is older
 * than the chat's latest activity (an assistant message, a prompt, the end of a turn) is over, so the summary is shown without it: no card, and the composer is free.
 * Claude's own questions, plans and startup screens are left as they are (the screen says when those end). Returns s itself when nothing changes.
 */
export function withoutStaleNeeds(s, items) {
  if (!s || s.status !== "needs_you" || !s.needs || (s.needs.kind && s.needs.kind !== "permission")) return s;
  const since = Number(s.needs.at) || 0, tool = s.needs.via === "hook" ? String(s.needs.tool || "") : "", list = items || [];
  if (!(since > 0)) return s;
  let moved = 0, ended = false;
  for (let i = list.length - 1, n = 0; i >= 0 && n < 60 && !moved; i--, n++) {
    const it = list[i]; if (!it || it.sidechain || !((Number(it.at) || 0) > since)) continue;
    if (it.type === "turn_end" || it.type === "compact") { moved = it.at; ended = it.type === "turn_end"; }
    else if (it.type === "message" && it.role === "user" && textOf(it.blocks)) moved = it.at;
    else if (it.type === "message" && it.role === "assistant" && !(it.blocks || []).some((b) => b.type === "tool_use" && b.status === "running" && (!tool || b.name === tool))) moved = it.at;
  }
  return moved ? { ...s, status: ended ? "idle" : "running", needs: null } : s;
}

/** The newest tool call that has no result yet: what a permission dialog is most likely about. */
export function pendingTool(items) {
  for (let i = (items || []).length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.type !== "message" || it.role !== "assistant" || it.sidechain) continue;
    for (let j = it.blocks.length - 1; j >= 0; j--) { const b = it.blocks[j]; if (b.type === "tool_use" && b.status === "running") return b; }
  }
  return null;
}

/** Short mono preview of a tool call's input (never the whole thing). */
export function inputPreview(block) {
  if (!block) return "";
  const i = block.input || {};
  const first = i.command || i.file_path || i.path || i.pattern || i.url || i.query || i.description || i.preview || "";
  const s = String(first || block.label || "");
  return s.length > 600 ? s.slice(0, 600) + "…" : s;
}

// ---- the permission dialog (needs)

const FRIENDLY = { allow_once: "Allow once", allow_task: "Allow for this task", deny: "Deny" };

/**
 * needs -> what to draw. Every numbered line on the screen is a button; a button always answers with the number that line has on
 * the screen ({ choice:"option", n }), so two similar lines can never be mixed up. `null` when nothing is waiting.
 */
export function needsView(needs, tool = "Claude") {      // tool: "Claude", "Copilot" or "Codex", the name in the card's default title
  if (!needs) return null;
  const options = Array.isArray(needs.options) ? needs.options : [];
  let primary = false;
  const buttons = options.map((o) => {
    const friendly = FRIENDLY[o.choice] || null, raw = String(o.label || "").trim();
    const b = { n: o.n, label: friendly || (raw.length > 64 ? raw.slice(0, 63) + "…" : raw), title: raw, choice: o.choice || null, primary: false, danger: o.choice === "deny" };
    if (o.choice === "allow_once" && !primary) { b.primary = true; primary = true; }
    return b;
  });
  const kind = ["question", "plan", "review", "startup"].includes(needs.kind) ? needs.kind : "permission";
  if (kind === "plan") {       // Claude's own three choices, in Claude's words: never the permission names. Calm: nothing is red, and "manually approve edits" is the one primary button.
    primary = false;
    buttons.forEach((b) => { b.label = planLabel(b.title); b.danger = false; b.primary = false; b.feedback = isPlanFeedback(b.title); });
    const main = buttons.find((b) => /manually approve edits/i.test(b.title)) || buttons.find((b) => !b.feedback);
    if (main) main.primary = true;
    primary = true;
  }
  if (!primary && buttons.length && !buttons[0].danger) buttons[0].primary = true;
  const q = String(needs.question || "").trim(), msg = String(needs.message || "").trim();
  const dflt = { question: tool + " is asking you a question", plan: tool + " has a plan ready", review: "Submit your answers?", startup: tool + " is waiting for you in the terminal" }[kind] || tool + " needs your permission";
  const deny = kind === "permission" ? buttons.find((b) => b.choice === "deny") : null;       // Deny with a note: pressing it ends the prompt, and the note is sent as the next message
  const out = { kind, title: kind === "plan" ? tool + " has a plan ready" : q || msg || dflt, message: q && msg && q !== msg ? msg : "", buttons, onScreen: buttons.length > 0, denyN: deny ? deny.n : null, via: needs.via === "hook" ? "hook" : null,
    held: needs.via === "hook" ? { tool: String(needs.tool || ""), preview: String(needs.preview || "") } : null,
    stalled: typeof needs.stalled === "string" ? needs.stalled.trim().slice(0, 300) : "" };      // set when typing the answer into the terminal did not get through: the card says why and offers the Terminal tab
  if (kind === "question") {
    // all of Claude's questions at once when the server knows them (the transcript's call); otherwise the one page the screen is on
    out.form = needs.form && Array.isArray(needs.form.questions) && needs.form.questions.length ? { page: false, canOther: true, questions: needs.form.questions }
      : pageForm(needs);
    out.onScreen = !!out.form; out.title = out.form && out.form.questions.length > 1 ? "Claude has " + out.form.questions.length + " questions for you" : out.form ? "Claude has a question for you" : out.title;
  }
  if (kind === "startup") { out.onScreen = false; out.prompt = String(needs.prompt || ""); out.screen = Array.isArray(needs.screen) ? needs.screen.map((l) => String(l).slice(0, 160)).slice(0, 10) : [];      // Claude Code stopped at its own question before the chat started: the person answers in the Terminal tab ...
    out.cwd = String(needs.cwd || "").slice(0, 400); out.home = needs.home === true; out.answerable = out.prompt === "trust"; }      // ... or, for the folder-trust question only, with the card's two buttons (a click is the only thing that answers it)
  if (kind === "plan") { out.plan = typeof needs.plan === "string" ? needs.plan : ""; out.planTitle = typeof needs.planTitle === "string" ? needs.planTitle.trim().slice(0, 200) : ""; out.message = ""; }
  if (kind === "review") { out.review = needs.review && Array.isArray(needs.review.answers) ? needs.review : { answers: [], warning: "" }; }
  return out;
}

/** The page the screen is on, as a one-question form (the page's own options; the free-text row is `canOther`). null when the options could not be read. */
function pageForm(needs) {
  const all = Array.isArray(needs.options) ? needs.options : [], opts = all.filter((o) => o && !o.other && !o.chat);
  if (opts.length < 2) return null;
  const pg = needs.page || {};
  return { page: true, canOther: all.some((o) => o && o.other), questions: [{ question: String(needs.question || ""), header: String(pg.header || ""), multiSelect: !!pg.multi, options: opts.map((o) => ({ label: String(o.label || ""), description: String(o.description || "") })) }] };
}

/**
 * The selection of the question card. Single choice: one option or the person's own words, never both. Multiple choice: any options and words together.
 * answers() is exactly what the server's "form" answer takes: [{ picks: [option index], other: text }].
 */
export function createForm(questions) {
  const qs = Array.isArray(questions) ? questions : [], st = qs.map(() => ({ picks: new Set(), other: "" }));
  const multi = (i) => !!(qs[i] && qs[i].multiSelect);
  return {
    pick(i, j) { const s = st[i]; if (!s) return; if (multi(i)) { s.picks.has(j) ? s.picks.delete(j) : s.picks.add(j); } else { s.picks = new Set([j]); s.other = ""; } },
    setOther(i, text) { const s = st[i]; if (!s) return; s.other = String(text || "").slice(0, 500); if (!multi(i) && s.other.trim()) s.picks = new Set(); },
    picked: (i, j) => !!st[i] && st[i].picks.has(j),
    other: (i) => (st[i] ? st[i].other : ""),
    done: (i) => !!st[i] && (st[i].picks.size > 0 || !!st[i].other.trim()),
    complete: () => qs.length > 0 && st.every((s) => s.picks.size > 0 || !!s.other.trim()),
    answers: () => st.map((s) => ({ picks: [...s.picks].sort((a, b) => a - b), other: s.other.trim() })),
  };
}

/**
 * An AskUserQuestion call (and its result, once there is one) as plain data: [{ question, header, multiSelect, options: [label], answer }].
 * The result text is "Your questions have been answered: \"<question>\"=\"<answer>\", ... You can now continue", and the question itself may contain quotes, so the
 * answer is cut out between this question's marker and the next marker, not with a quote pattern. answer: null while open, "(declined)" when the person declined.
 */
export function askView(step) {
  const qs = step && step.input && Array.isArray(step.input.questions) ? step.input.questions : null;
  if (!qs || !qs.length) return null;
  const txt = step.result && typeof step.result.text === "string" ? step.result.text : "", has = !!step.result;
  const marks = qs.map((q) => txt.indexOf('"' + String(q.question || "") + '"="'));
  return qs.map((q, i) => {
    let answer = null;
    if (has && marks[i] >= 0) {
      const from = marks[i] + String(q.question || "").length + 4; let to = txt.length;
      for (const k of marks) if (k > marks[i] && k < to) to = k;
      const tail = txt.indexOf('". You can now continue', from); if (tail >= 0 && tail < to) to = tail;
      answer = txt.slice(from, to).replace(/",?\s*$/, "").trim();
    } else if (has && /declined/i.test(txt)) answer = "(declined)";
    return { question: String(q.question || ""), header: String(q.header || ""), multiSelect: !!q.multiSelect, options: (Array.isArray(q.options) ? q.options : []).map((o) => String((o && o.label) || "")).filter(Boolean), answer };
  });
}

export const trustMessage = (id, answer) => ({ type: "v2_term_answer", id, choice: "trust", answer: answer === "yes" ? "yes" : "no" });      // the folder-trust question's two buttons: "Trust" is yes, "No, exit" is no
export const answerMessage = (id, n, note) => ({ type: "v2_term_answer", id, choice: "option", n, ...(note ? { note } : {}) });      // note: a denial's reason, passed to Claude with it (only a prompt held by the hook takes one)
/** The whole question form in one answer. page: true when only the screen's current page was shown (the server then answers that page alone). */
export const formMessage = (id, answers, page) => ({ type: "v2_term_answer", id, choice: "form", answers, page: !!page });

// ---- failure copy

export function failureView(f) {
  if (!f) return null;
  const titles = { rate_limit: "Usage limit reached", auth: "Not signed in", billing: "Billing problem", error: "The last turn failed" };
  return { kind: f.kind || "error", title: titles[f.kind] || titles.error, message: String(f.message || "").slice(0, 300) };
}

// ---- banners (spec 5.6 item 11): one kind per reason, today's words. The chat view draws them with components.js banner(kind, title, text, actions).
// Kinds: "e" error, "need" needs you (amber), "n" stopped. action: what the one button does ("signin", "terminal", "resume"), or "".

/** Why Byx closed a stopped terminal (closedIdle.why), and the lead and text its banner shows. "" is a terminal that simply has no running process. */
export const CLOSED_REASONS = ["", "idle", "recycled", "memory"];
export function closedBanner(why, { closed = !!why, who = "Claude", account = "", byxText = (/** @type {string} */ x) => x } = {}) {
  const w = String(why || "");
  const title = w === "memory" ? "Closed (memory limit), resume to continue." : closed ? "Closed (idle), resume to continue." : "This terminal has no running process.";
  const text = byxText((w === "memory" ? "Byx closed it because it used too much memory, or the machine ran short. " : w === "recycled" ? "Byx closed it to make room for a new chat. " : w ? "Byx closed it after it sat idle. " : "") + "The history below is read from its session file. Resume starts " + who + " again" + (account ? " on " + account : "") + ".");
  return { key: "stopped", kind: "n", title, text, action: "resume" };
}
/** A failed turn: the failure's title and the CLI's own message. A usage limit or a lost login offers "Sign in again" (the account's sign-in chat, at its Terminal tab); never a move or a limit-triggered offer (spec 4). */
export const FAILURE_KINDS = ["rate_limit", "auth", "billing", "error"];
export function failureBanner(f) {
  const v = failureView(f); if (!v) return null;
  return { key: "failure", kind: "e", title: v.title + ".", text: v.message, action: v.kind === "rate_limit" || v.kind === "auth" ? "signin" : "" };
}
/** How the tool's own sign-in screen is reached, per account kind. */
export const signInHow = (kind) => (kind === "codex" ? "choose how to sign in" : kind === "copilot" ? "type /login" : "sign in (or type /login)");
/**
 * Every banner over a terminal chat, in order, from its summary s. o: { who: the tool's name, mem: lib/fleet.js memWarnText(s), kind: the account's kind }.
 * Reasons: a failed turn, the account not signed in, the memory watchdog, a tmux chat an older version started, a credential not loaded, and stopped (closed by the app or no process).
 * byxText: brand.js byxText in the page (the words carry the name), the identity in tests; a text is then a string or its parts.
 */
export function termBanners(s, { who = "Claude", mem = "", kind = "", byxText = (/** @type {string} */ x) => x } = {}) {
  if (!s) return [];
  const out = [], acct = s.account || "";
  const f = failureBanner(s.failure); if (f) out.push(f);
  if (s.needsLogin && s.live && !(s.status === "needs_you" && s.needs && s.needs.kind === "startup"))       // the startup card says the same when the sign-in screen is what stopped the chat
    out.push({ key: "login", kind: "need", title: "This account is not signed in.", text: "Open the Terminal tab and " + signInHow(kind) + ". The login stays in this account's own folder.", action: "terminal" });
  if (mem && s.status !== "stopped") out.push({ key: "mem", kind: "need", title: "Near its memory limit.", text: mem, action: "" });
  if (s.browserRestart && s.live) out.push({ key: "restart", kind: "need", title: "Restart this chat to use its browser.", text: byxText("It was started by an earlier Byx and kept running, so its built-in browser cannot reach this one. Stop it and press Resume: the conversation carries on."), action: "" });
  // Library > Credentials: a credential that should have been loaded into this chat's environment at its start and was not (names and why, never a value). It started anyway.
  if (s.resumeNote) out.push({ key: "model", kind: "need", title: String(s.resumeNote), text: "", action: "" });      // the pinned model version is gone (src/terminals/bridge/model.ts)
  if (Array.isArray(s.credentialNotes) && s.credentialNotes.length && s.status !== "stopped") out.push({ key: "creds", kind: "need", title: s.credentialNotes.length === 1 ? String(s.credentialNotes[0]) : s.credentialNotes.length + " credentials were not loaded.",
    text: (s.credentialNotes.length > 1 ? s.credentialNotes.join(" ") + " " : "") + "The chat started without " + (s.credentialNotes.length === 1 ? "it" : "them") + ". Fix it in Library > Credentials, then stop and resume the chat.", action: "" });
  if (s.status === "stopped") out.push(closedBanner(s.closedIdle ? s.closedIdle.why : "", { closed: !!s.closedIdle, who, account: acct, byxText }));
  return out;
}

/**
 * The connection banners of a chat on a Linked Server (ui/remoteChat.js), one kind per state: reconnecting (needs you, Retry now), offline (stopped, Try again),
 * a version problem or a revoked device (error, Check again / Link again), and a Server's quiet note (info) while connected. Today's words.
 */
export function remoteBanners(m, now = Date.now()) {
  if (!m) return [];
  const out = [];
  if (m.status === "reconnecting") out.push({ key: "wait", kind: "need", text: "Lost " + m.name + ". Reconnecting… The chat keeps running there; nothing is lost.", action: "retry" });
  else if (m.status === "offline" && m.problem) out.push({ key: "bad", kind: "e", text: m.problem + " Showing the last copy, read only.", action: "check" });
  else if (m.status === "offline") out.push({ key: "off", kind: "n", text: m.name + " is " + statusText(m, now).toLowerCase() + ". Showing the last copy, read only. It may still be running there.", action: "again" });
  else if (m.status === "revoked") out.push({ key: "bad", kind: "e", text: "This Server removed this device. Link it again to see its chats here.", action: "link" });
  if (reachable(m) && m.note) out.push({ key: "note", kind: "i", text: m.note, action: "" });
  return out;
}

export const hhmm = (ms) => { if (!ms) return ""; const d = new Date(ms); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };
