// Earlier chats: the read-only list of the old chats (GET /api/v2/earlier-chats) and what the sidebar and the read-only view make of it.
// Pure helpers, no DOM, unit-tested in node.
import { baseName } from "./group.js";

export const EARLIER_ROUTE = "earlier";
export const earlierHash = (id) => "#/" + EARLIER_ROUTE + "/" + encodeURIComponent(id);

/** The server's list -> only well-formed rows (an id and a time), newest first. */
export function cleanEarlierChats(list) {
  return (Array.isArray(list) ? list : []).filter((c) => c && typeof c.id === "string" && c.id).map((c) => ({ id: c.id, name: String(c.name || ""), cwd: String(c.cwd || ""), model: String(c.model || ""), at: +c.at || 0 }))
    .sort((a, b) => b.at - a.at);
}

export const earlierTitle = (c) => (c && (c.name || baseName(c.cwd))) || "Earlier chat";

/** Case-insensitive filter by title or folder name; an empty query keeps everything. */
export function filterEarlierChats(list, q) {
  q = String(q || "").trim().toLowerCase();
  if (!q) return list;
  return list.filter((c) => earlierTitle(c).toLowerCase().includes(q) || baseName(c.cwd).toLowerCase().includes(q));
}

/**
 * The sidebar's empty line: "" when the draw put anything on screen (live chats, other-folder chats or earlier chats, counted AFTER the search filter),
 * else "Nothing matches <q>" while searching, or the first-run hint.
 */
export function sidebarEmptyNote({ q = "", heads = 0, others = 0, earlier = 0 } = {}) {
  if (heads || others || earlier) return "";
  return q ? "Nothing matches " + q : "No chats yet. Start one with New session.";
}

/** "12 Nov 2026, 10:21" without a locale surprise: the same text for the same time everywhere. */
export function earlierWhen(ms) {
  if (!ms) return "";
  const d = new Date(ms), mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()], p = (n) => String(n).padStart(2, "0");
  return d.getDate() + " " + mon + " " + d.getFullYear() + ", " + p(d.getHours()) + ":" + p(d.getMinutes());
}

/** The page header's month: "November" in the current year, "October 2025" for another year ("" without a time). */
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export function earlierMonth(ms, now = Date.now()) {
  if (!ms) return "";
  const d = new Date(ms);
  return MONTHS[d.getMonth()] + (d.getFullYear() === new Date(now).getFullYear() ? "" : " " + d.getFullYear());
}
/** The page header's sub line (spec 6.10): "Earlier chat · read only · November". */
export const earlierSub = (row, now = Date.now()) => ["Earlier chat", "read only", earlierMonth(row && row.at, now)].filter(Boolean).join(" · ");

/**
 * A tool call's arguments as the log shows them: { label, text }. The server sends a small object as it is, and a big one as a clipped JSON string
 * ("...\n[cut: N more characters]"). A string that is valid JSON is parsed back (so it is pretty-printed like an object); a clipped one cannot be
 * parsed, so its text is shown as it is with the clip marker kept and the label is picked out of the first fields that did arrive.
 */
const LABEL_KEYS = ["command", "path", "file_path", "pattern", "query", "url"];
const short = (s, n = 70) => { s = String(s == null ? "" : s).replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
export function toolArgsView(args) {
  if (args == null) return { label: "", text: "" };
  let val = args;
  if (typeof args === "string") {
    const t = args.trim(); if (!t) return { label: "", text: "" };
    if (t[0] === "{" || t[0] === "[") { try { val = JSON.parse(t); } catch { val = null; } }
    if (val === args) return { label: short(t), text: args };                      // plain text, not JSON
    if (val === null) {                                                            // clipped JSON: show what arrived, find a label in it
      for (const k of LABEL_KEYS) {
        const m = new RegExp("\"" + k + "\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)").exec(t); if (!m) continue;
        let v = m[1]; try { v = JSON.parse("\"" + m[1] + "\""); } catch { /* a cut escape: show it raw */ }
        return { label: short(v), text: args };
      }
      return { label: short(t.replace(/\s*\n\[cut:.*$/s, "")), text: args };
    }
  }
  if (typeof val !== "object") return { label: short(val), text: String(val) };
  const keys = Object.keys(val);
  if (!keys.length) return { label: "", text: "" };
  const first = LABEL_KEYS.map((k) => val[k]).find((x) => typeof x === "string" && x);
  return { label: short(first || JSON.stringify(val)), text: JSON.stringify(val, null, 2) };
}

/** What the read-only view tells the person after "Continue in Claude Code" worked, when the folder could not be used. */
export function continueNote(handoff) {
  if (!handoff || !handoff.folderFellBack) return "";
  return "The old chat's folder is not one of your registered projects, so this terminal started in your home folder. The hand-off note says where the old chat was working.";
}
