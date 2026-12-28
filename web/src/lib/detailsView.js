// The details panel's pure parts (ui/overview.js, ui/files.js, ui/tabContent.js): what the Overview tab's chips, context card, limit tiles, cost line and
// "Running now" card say, the Chats tab's rows, and the Files tab's changed-file rows and diff lines. No DOM; tested in node (test/v2-details-view.test.js).
import { statusInfo } from "./termData.js";
import { shownActivity, liveStatus, runningText } from "./activity.js";
import { autoTag, modeLabel } from "./termControls.js";
import { accountKind, toolFull, toolWord } from "./accounts.js";
import { ROWS } from "./slashCatalog.js";
import { listFor, labelIn, pickOf } from "./modelList.js";

// ---- Overview

/** The context card's state at or above this share of the window: red "Context is full" with Carry on and Compact now (build choice: 90%, where Claude Code is about to compact). */
export const CONTEXT_FULL = 90;
/**
 * The context card from usageView's context ({ pct, text: "41% · 82k of 200k" }) -> { full, pct, used: "82k of 200k", note, tool, compact } or null when the window
 * is not known. kind: the chat's account kind, for its own tool's name ("Codex will compact soon") and compact: whether that tool has a /compact to offer.
 */
export function contextCard(context, kind = "") {
  if (!context) return null;
  const pct = Math.max(0, Math.round(+context.pct || 0)), used = String(context.text || "").replace(/^\d+% · /, ""), tool = toolWord(kind), compact = hasCompact(kind);
  if (pct >= CONTEXT_FULL) return { full: true, pct, used, tool, compact, note: tool + " will compact soon. A new chat keeps a short summary of this one." };
  return { full: false, pct, used, tool, compact, note: pct < 50 ? "Plenty of room." : pct < 75 ? "About half used." : compact ? "Getting full. Compact or carry on in a new chat soon." : "Getting full. Carry on in a new chat soon." };
}
const SLASH_TOOL = { Claude: "cl", Codex: "co", Copilot: "cp" };
/** Whether the chat's tool has a /compact (lib/slashCatalog.js, the commands each tool's own version lists). */
export const hasCompact = (kind) => ROWS.some((r) => r[0] === SLASH_TOOL[toolWord(kind)] && r[1] === "/compact");
const TILE_TITLE = { "5h": "5-hour limit", Weekly: "Weekly limit" };
/** usageView's limit rows ([{ label, pct, text: "42% · resets 14:00" }]) as the Overview's tiles: [{ title, pct, sub, hint }]. */
export const limitTiles = (rows) => (rows || []).map((r) => ({
  title: TILE_TITLE[r.label] || (/^\d+(h|d|w|m|mo)$/.test(r.label) ? r.label + " limit" : String(r.label || "Limit")),
  pct: Math.max(0, Math.min(100, Math.round(+r.pct || 0))), sub: String(r.text || "").replace(/^\d+%( · )?/, ""), hint: r.title || "",
}));

const count = (v) => (Array.isArray(v) ? v.length : Number.isFinite(+v) && v !== null && v !== "" ? Math.max(0, Math.round(+v)) : null);
/**
 * What the chat has running now, for the Overview's "Running now" card: [{ key, label, value }]. The main turn (from the status), then sub-agents,
 * background jobs and monitors from the server's activity counts (summary.activity = { subagents, background, monitors }, src/terminals/bridge/activity.ts;
 * absent when nothing runs, so each row says "None"). Older names (jobs / bgJobs / subAgents, a number or a list) still read.
 */
export function runningNow(t) {
  if (!t) return [];
  const st = t.status || "idle", named = Array.isArray(t.work), a = named ? shownActivity(t) || {} : (t.activity && typeof t.activity === "object") ? t.activity : t;
  const main = st === "stopped" || t.alive === false ? "Stopped" : st === "running" ? "Working" : st === "needs_you" ? "Waiting for you" : st === "failed" || st === "error" ? "Failed" : st === "starting" ? "Starting" : "Idle";
  const rows = [{ key: "main", label: "Main turn", value: main }];
  if (st === "stopped" || t.alive === false) return rows;
  const pick = (...ks) => { for (const k of ks) if (a[k] != null) return count(a[k]) || 0; return 0; };
  const sub = pick("subagents", "subAgents"), jobs = pick("background", "jobs", "bgJobs"), mon = pick("monitors");
  rows.push({ key: "subagents", label: "Sub-agents", value: sub ? sub + " running" : "None", ...(named ? { list: true } : {}) });
  rows.push({ key: "jobs", label: "Background jobs", value: jobs ? jobs + " running" : "None" });
  rows.push({ key: "monitors", label: "Monitors", value: mon ? mon + " watching" : "None" });
  return rows;
}
/** The status chip: { kind: run|need|err|idle, text }. Background work counts as running ("Running · 1 sub-agent · 2 background jobs", lib/activity.js). */
export function statusChip(t) {
  if (!t || t.status === "stopped" || t.alive === false) return { kind: "idle", text: "Stopped" };
  const s = liveStatus(t), k = s === "running" ? "run" : s === "needs_you" ? "need" : s === "failed" || s === "error" ? "err" : "idle";
  return { kind: k, text: s === "running" ? runningText(shownActivity(t)) : statusInfo(s).label };
}
/** The chip row under the tabs: status, kind · model, account, mode ([{ key, text, tone? }]); the mode chip is red when nothing asks first. */
export function overviewChips(session, origin = "") {      // origin: the Linked Server the chat runs on ("" = this computer), whose model lists name its model
  if (!session) return [];
  const of = accountKind(session.account || ""), kind = toolFull(of), model = autoTag(pickOf(session, of), session.model) + (labelIn(listFor(origin, session.account), session.model) || shortModel(session.model));
  const mode = session.mode || "default", danger = mode === "bypassPermissions";
  return [
    { key: "status", ...statusChip(session) },
    { key: "kind", text: kind + (model ? " · " + model : "") },
    ...(session.acc ? [{ key: "account", text: session.acc }] : []),
    { key: "mode", text: danger ? "Bypass perms" : modeLabel(mode), tone: danger ? "err" : "" },
  ];
}
/** "claude-opus-5-5" -> "Opus 5.5", "claude-sonnet-5-5" -> "Sonnet 5.5", "opus" -> "Opus", "" -> "". */
export function shortModel(m) {
  const s = String(m || "").replace(/^claude-/, "").replace(/\[1m\]$/i, "");
  if (!s) return "";
  const v = /^([a-z]+)-(\d+)(?:-(\d+))?/.exec(s);
  if (v) return v[1].charAt(0).toUpperCase() + v[1].slice(1) + " " + v[2] + (v[3] && v[3].length < 3 ? "." + v[3] : "");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ---- Chats

/** One row of "Other chats in this folder" (a folderTerminals entry): { dot: running|needs|failed|idle|stopped, tone, sub }. */
export function otherChatRow(t) {
  const st = t.status || "idle", who = t.account || "";
  const dot = st === "running" ? "running" : st === "needs_you" ? "needs" : st === "failed" || st === "error" ? "failed" : st === "stopped" ? "stopped" : "idle";
  const word = st === "running" ? "Running" : st === "stopped" ? "Stopped" : statusInfo(st).label;
  return { dot, tone: dot === "running" ? "run" : dot === "needs" ? "need" : dot === "failed" ? "err" : "", sub: [word, who].filter(Boolean).join(" · ") };
}

// ---- Files

/** "+212 -88", "+6", "-3", "binary" (a count git could not give), "" for nothing. */
export function changeCounts(f) {
  if (!f) return "";
  if (f.add == null && f.del == null) return "binary";
  return [f.add ? "+" + f.add : "", f.del ? "-" + f.del : ""].filter(Boolean).join(" ");
}
/** Does a path match the "Find a file" box? Every word must appear (any case). */
export function matchesFind(p, q) {
  const words = String(q || "").toLowerCase().split(/\s+/).filter(Boolean), s = String(p || "").toLowerCase();
  return words.every((w) => s.includes(w));
}
/**
 * A unified diff -> rows to draw: [{ kind: "meta"|"hunk"|"add"|"del"|"ctx"|"note", text, a, b }] (a / b: the old and new line numbers). The "diff --git", index and
 * ---/+++ lines are left out (the view shows the file's name above); "\ No newline at end of file" becomes a note.
 */
export function parseDiff(text) {
  const out = []; let a = 0, b = 0, inHunk = false;
  for (const line of String(text || "").split("\n")) {
    const hk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
    if (hk) { a = +hk[1]; b = +hk[2]; inHunk = true; out.push({ kind: "hunk", text: line, a: null, b: null }); continue; }
    if (!inHunk) { if (/^(Binary files|new file mode|deleted file mode)/.test(line)) out.push({ kind: "meta", text: line, a: null, b: null }); continue; }
    if (/^diff --git /.test(line)) { inHunk = false; continue; }
    if (line.startsWith("+")) out.push({ kind: "add", text: line.slice(1), a: null, b: b++ });
    else if (line.startsWith("-")) out.push({ kind: "del", text: line.slice(1), a: a++, b: null });
    else if (line.startsWith("\\")) out.push({ kind: "note", text: line.slice(2), a: null, b: null });
    else if (line.startsWith(" ") || line === "") { if (line === "" ) continue; out.push({ kind: "ctx", text: line.slice(1), a: a++, b: b++ }); }
  }
  return out;
}
