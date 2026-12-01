"use strict";
// Who the input line of a running Claude Code talks to, read off its screen. With a background agent running, the line can be pointed at the agent ("❯ Message @Explore…")
// instead of the main conversation, and then a message typed or pasted goes to that agent.
//   targetOfRows(rows) -> "main" | "<agent name>" | null   (null: no input box on the screen, a dialog, not Claude Code: nothing is known)
// Only the input box counts (the rows between the last two ──── rules, the first starting with ❯), so Claude's own text never passes for a target. Pure; test/v2-screentarget.test.js.
const RULE = /^\s*[╭╰]?[─━]{10,}[╮╯]?\s*$/;
// The placeholder of an empty box that targets an agent: "Message @Explore…" (the three dots may be one character or three). Typed text that looks alike is not a placeholder: it follows text.
const PLACEHOLDER = /^\s*Message\s+@([^\s…]+?)\s*(?:…|\.{3})?\s*$/;

// the rows of the input box without its frame, or null when the screen has none
function boxRows(rows) {
  if (!Array.isArray(rows) || !rows.length) return null;
  let b = -1, a = -1;
  for (let i = rows.length - 1; i >= 0; i--) if (RULE.test(String(rows[i] || ""))) { if (b < 0) b = i; else { a = i; break; } }
  if (a < 0 || b - a < 2) return null;
  const inner = rows.slice(a + 1, b).map((r) => String(r || "").replace(/^\s*[│┃]/, "").replace(/[│┃]\s*$/, ""));
  return /^\s*[❯>]/.test(inner[0] || "") ? inner : null;
}
// the agent a box shows as its placeholder (an empty box only), else null
function placeholderOf(inner) {
  if (!inner) return null;
  const first = String(inner[0] || "").replace(/^\s*[❯>]/, "");
  if (inner.slice(1).some((r) => String(r).trim())) return null;
  const m = PLACEHOLDER.exec(first);
  return m ? m[1] : null;
}
function targetOfRows(rows) {
  const inner = boxRows(rows);
  if (!inner) return null;
  return placeholderOf(inner) || "main";
}

module.exports = { targetOfRows, placeholderOf, boxRows };
