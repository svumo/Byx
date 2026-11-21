"use strict";
// The permission mode a running Claude Code is really in, read off the footer line of its screen. The mode is a launch flag, but Claude Code changes it by itself
// (answering a plan with "accept edits" or "bypass permissions", Shift+Tab in the raw tab), and no hook says so until much later, so the footer is the truth.
//   modeOfRows(rows) -> "plan" | "acceptEdits" | "bypassPermissions" | "auto" | "dontAsk" | "default" | null   (null: no footer on the screen, so nothing is known)
// Only a line that starts with the footer glyph counts, so Claude's own text never passes for one. Pure; test/v2-screenmode.test.js.
const FOOTER = /^\s*(?:\u23F8|\u23F5\u23F5?|>>)\s+(auto-accept edits|accept edits|plan|bypass permissions|auto|don'?t ask|manual|default)(?:\s+mode)?\s+on\b/i;
const OLD_DEFAULT = /^\s*\? for shortcuts/;      // older builds show no mode for the default one
const KIND = { "auto-accept edits": "acceptEdits", "accept edits": "acceptEdits", plan: "plan", "bypass permissions": "bypassPermissions", auto: "auto", manual: "default", default: "default" };

function modeOfRows(rows) {
  if (!Array.isArray(rows)) return null;
  for (let i = rows.length - 1; i >= 0; i--) {
    const l = String(rows[i] || ""), m = FOOTER.exec(l);
    if (m) { const k = m[1].toLowerCase(); return KIND[k] || (/^don/.test(k) ? "dontAsk" : null); }
    if (OLD_DEFAULT.test(l)) return "default";
  }
  return null;
}

module.exports = { modeOfRows };
