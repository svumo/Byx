// Pure logic for the Claude-terminal chat (no DOM, unit-tested in node): the terminal list, the normalised stream
// (v2/terminal-bridge.README.md), the permission dialog and the account-swap sheet. Shapes follow that contract exactly.

export const isTermId = (id) => /^t\d{1,8}$/.test(String(id || ""));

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
    case "v2_term_status": case "v2_term_snapshot": return put(m.summary);
    case "v2_term_created": return put(m.terminal);
    case "v2_term_state": {
      if (!m.id) return list;
      const patch = { id: m.id, status: m.status, needs: m.needs || null, failure: m.failure || null };
      if (m.name) patch.name = m.name;
      if (m.project !== undefined) patch.project = m.project;
      return put(patch);
    }
    default: return list;
  }
}

/** Terminals as rows the sidebar already knows how to draw (its session rows), with `cstatus` carrying the real status. */
export function termRows(terms) {
  return (terms || []).filter((t) => t && isTermId(t.id)).map((t) => ({
    id: t.id, name: t.title || t.name || "Claude terminal", cwd: t.cwd || "", running: t.status === "running", alive: t.status !== "stopped",
    cstatus: t.status || "idle", lastAt: t.lastActiveAt || t.createdAt || 0, started: t.createdAt || 0, acc: t.account || "", kind: "claude",
  }));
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
 *  turn (duration), compact, swap. Subagent (sidechain) messages are hidden and counted on the tool group that precedes them.
 */
export function buildTimeline(items, { sidechain = false } = {}) {
  const out = []; let last = null;
  const push = (e) => { out.push(e); last = e; return e; };
  for (const it of items || []) {
    if (!it) continue;
    if (it.type === "message") {
      if (it.sidechain && !sidechain) { if (last && last.kind === "tools") last.side = (last.side || 0) + 1; continue; }
      if (it.role === "user") {
        const text = textOf(it.blocks), images = it.blocks.filter((b) => b.type === "image").length, notes = it.blocks.filter((b) => b.type === "tool_result");
        if (text || images) push({ kind: "user", key: it.id, text, images, at: it.at });
        for (const n of notes) push({ kind: "note", key: it.id + "#r" + n.toolUseId, text: n.text, bad: !!n.isError });
        continue;
      }
      it.blocks.forEach((b, i) => {
        if (b.type === "text") { if (b.text && b.text.trim()) push({ kind: "text", key: it.id + "#" + i, text: b.text, at: it.at, side: it.sidechain || undefined }); }
        else if (b.type === "thinking") push({ kind: "thinking", key: it.id + "#" + i, text: b.text || "", redacted: !!b.redacted });
        else if (b.type === "tool_use") {
          if (last && last.kind === "tools") last.steps.push(b);
          else push({ kind: "tools", key: "tools:" + b.id, steps: [b] });
        } else if (b.type === "image") push({ kind: "note", key: it.id + "#img" + i, text: "[image]" });
      });
    } else if (it.type === "turn_end") push({ kind: "turn", key: it.id, ms: it.durationMs || 0 });
    else if (it.type === "compact") push({ kind: "compact", key: it.id, text: it.text || "", at: it.at });
    else if (it.type === "swap") push({ kind: "swap", key: it.id, from: it.from, to: it.to, at: it.at });
  }
  return out;
}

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
export function needsView(needs) {
  if (!needs) return null;
  const options = Array.isArray(needs.options) ? needs.options : [];
  let primary = false;
  const buttons = options.map((o) => {
    const friendly = FRIENDLY[o.choice] || null, raw = String(o.label || "").trim();
    const b = { n: o.n, label: friendly || (raw.length > 64 ? raw.slice(0, 63) + "…" : raw), title: raw, choice: o.choice || null, primary: false, danger: o.choice === "deny" };
    if (o.choice === "allow_once" && !primary) { b.primary = true; primary = true; }
    return b;
  });
  if (!primary && buttons.length && !buttons[0].danger) buttons[0].primary = true;
  const kind = needs.kind === "question" ? "question" : "permission";
  const q = String(needs.question || "").trim(), msg = String(needs.message || "").trim();
  return { kind, title: q || msg || (kind === "question" ? "Claude is asking you a question" : "Claude needs your permission"), message: q && msg && q !== msg ? msg : "", buttons, onScreen: buttons.length > 0 };
}

export const answerMessage = (id, n) => ({ type: "v2_term_answer", id, choice: "option", n });

// ---- failure copy

export function failureView(f) {
  if (!f) return null;
  const titles = { rate_limit: "Usage limit reached", auth: "Not signed in", billing: "Billing problem", error: "The last turn failed" };
  return { kind: f.kind || "error", title: titles[f.kind] || titles.error, message: String(f.message || "").slice(0, 300), canMove: f.kind === "rate_limit" };
}

// ---- account swap

/** The move suggestion for an account: the server decides (v2/usage.js suggestSwap) and attaches `suggest` to each usage_all row. The page only reads it. */
export function suggestionFor(rows, accountId) {
  const row = (Array.isArray(rows) ? rows : []).find((a) => a && a.id === accountId);
  return (row && row.suggest) || null;
}

/** Only these statuses can be moved (the server answers `busy` otherwise). */
export const canSwapNow = (status) => status === "idle" || status === "failed" || status === "stopped";
export const swapBlockedReason = (status) => canSwapNow(status) ? "" : status === "needs_you" ? "Claude is waiting for you. Answer it first, then move the chat." : status === "starting" ? "The terminal is still starting." : "Claude is working. Wait for it to finish (or stop it), then move the chat.";

export const hhmm = (ms) => { if (!ms) return ""; const d = new Date(ms); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };

/**
 * Rows of the swap sheet: the accounts the server offers (v2_term_list `accounts`), with usage when known.
 * usage: { spare: { pct, resetAt } }; accounts: [{ name, loggedIn?, email?, error? }]; suggestion: { to } | null.
 */
export function swapRows({ accounts, usage, current, suggestion }) {
  const rows = (accounts || []).map((a) => {
    const name = String(a.name || a), u = (usage || {})[name] || null, isCur = name === current;
    const noLogin = a.loggedIn === false;
    let sub = "Claude";
    if (u && u.resetAt) sub += " · resets " + hhmm(u.resetAt);
    if (noLogin) sub = "Not logged in on this machine";
    return { id: name, pct: u ? u.pct : null, sub, tag: isCur ? "Current" : "", disabled: isCur || noLogin, current: isCur };
  });
  const free = rows.filter((r) => !r.disabled && r.pct != null).sort((a, b) => a.pct - b.pct || a.id.localeCompare(b.id));
  if (free.length) free[0].tag = "Most free";
  const pick = suggestion && rows.find((r) => r.id === suggestion.to && !r.disabled) ? suggestion.to : free.length ? free[0].id : (rows.find((r) => !r.disabled) || {}).id || "";
  return { rows, pick };
}

export const SWAP_STEPS = ["copying", "stopping", "resuming", "done"];
export const SWAP_LABEL = { copying: "Copying the conversation", stopping: "Stopping the terminal on the old account", resuming: "Resuming on the new account", done: "Moved", failed: "Move failed" };

/** Account trail for the header: the account before the first move, then each account moved to. [] when the chat never moved. */
export function swapTrail(items) {
  const swaps = (items || []).filter((i) => i.type === "swap");
  if (!swaps.length) return [];
  const trail = [{ name: swaps[0].from || "default", note: hhmm(swaps[0].at) }];
  swaps.forEach((s, i) => trail.push({ name: s.to, note: i === swaps.length - 1 ? "now" : hhmm((swaps[i + 1] || {}).at) }));
  return trail;
}

// ---- the usage guard's "which account should carry on?" prompt (terminal-guard.js, row.guard from GET /api/terminals)
// When a terminal's account reaches the stop point (93%) the server compacts the chat, then waits in phase `choose`. The page
// answers with POST /api/v2/term/<id>/swap { to, reason: "guard" }; to "" means "stay on this account".

const WINDOW = { five_hour: "5-hour", seven_day: "weekly" };
export const guardWindow = (kind) => WINDOW[kind] || String(kind || "usage").replace(/_/g, "-");

/** What the guard says about one terminal row, as copy for a banner; null when there is nothing to say (no guard, or declined). */
export function guardView(row) {
  const g = row && row.guard;
  if (!g || !g.phase || g.phase === "declined") return null;
  const acct = row.account || "This account", pct = g.percent, win = guardWindow(g.kind), at = acct + " is at " + pct + "% of its " + win + " limit";
  switch (g.phase) {
    case "compacting": return { phase: "compacting", tone: "wait", title: at + ".", text: "Saving the conversation (compacting) so another account can pick it up. This usually takes under a minute." };
    case "choose": return { phase: "choose", tone: "warn", key: row.id + ":" + (g.key || ""), title: at + ".", text: g.compacted ? "The conversation is compacted. Pick the account that should carry on." : "Pick the account that should carry on.", error: g.error || "" };
    case "moving": return { phase: "moving", tone: "wait", title: at + ".", text: "Moving to " + (g.to || "the new account") + "…" };
    case "moved": {                                            // the same terminal id: it is now on g.to, so a live one needs no banner unless the carry-on message failed
      if (row.live && !g.error && !g.handoff) return null;       // a hand-off leaves THIS terminal running on the old account: say so, on every device
      const to = g.to || "another account";
      return { phase: "moved", tone: "info", title: (g.from || "The previous account") + " hit its " + win + " limit (" + pct + "%).", error: g.error || "",
        text: g.handoff ? "A new terminal on " + to + " was started with a short hand-off note; this one stayed as it was." : row.live ? "This conversation was compacted and moved to " + to + " in this terminal." : "This conversation was compacted and moved to " + to + ". This terminal is stopped: resume it to carry on there." };
    }
    default: return null;
  }
}

/**
 * Rows of the guard's account list, same shape as swapRows. accounts: ["spare", ...] (GET /api/terminals `accounts`);
 * usage: the guard's own rows [{ name, percent, ok, loggedIn }] (GET /api/terminals `usage`). An account that is signed
 * out or at the stop point too is shown but cannot be picked (the server refuses it as well).
 */
export function guardRows({ accounts, usage, current }) {
  const rows = (accounts || []).map((a) => {
    const name = String(a && a.name ? a.name : a), u = (usage || []).find((x) => x && x.name === name) || null, isCur = name === current;
    const pct = u && Number.isFinite(u.percent) ? u.percent : null, signedOut = !!u && u.loggedIn === false, full = !!u && !signedOut && u.ok === false;
    const sub = isCur ? "This terminal's account" : signedOut ? "Not logged in on this machine" : full ? (pct != null ? "At " + pct + "% of its limit too" : "Too full") : "Claude";
    return { id: name, pct, sub, tag: isCur ? "Current" : full && !signedOut ? "Too full" : "", disabled: isCur || signedOut || full, current: isCur };
  });
  const free = rows.filter((r) => !r.disabled && r.pct != null).sort((a, b) => a.pct - b.pct || a.id.localeCompare(b.id));
  if (free.length) free[0].tag = "Most free";
  const pick = free.length ? free[0].id : (rows.find((r) => !r.disabled) || {}).id || "";
  return { rows, pick };
}

/**
 * The POST /api/v2/term/<id>/swap reply -> what the page should do (both the Move sheet, reason "user", and the guard's answer, reason "guard").
 * A move keeps the terminal id; only a hand-off (the history could not be copied) opens a different terminal. An empty `to` with reason guard is "stay".
 */
export function swapOutcome(r, currentId) {
  if (!r || r.ok === false) return { ok: false, error: (r && r.error) || "the move failed", code: (r && r.code) || "failed" };
  if (r.declined) return { ok: true, declined: true, id: currentId, stayed: true, note: "Staying on this account. The question comes back when the limit window changes." };
  const handoff = !!r.handoff, id = r.id || currentId;
  return { ok: true, id, handoff, stayed: id === currentId, to: r.to, from: r.from, resumed: !!r.resumed, note: handoff ? "The conversation could not be copied, so a new terminal on " + r.to + " started with a short hand-off note." : r.resumed ? "Resumed on " + r.to + "." : "Moved to " + r.to + ". Resume it to start it there." };
}
