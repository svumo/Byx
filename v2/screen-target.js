"use strict";
// Who the input line of a running Claude Code talks to, and where its keyboard is, read off its screen. With a background agent running, the line can be pointed at
// the agent ("❯ Message @Explore…", "● Explore" in the agent list under the footer) instead of the main conversation, and then a message typed or pasted goes to it.
//   readScreen(rows) -> { target, cursor, tasks, box } | null   (null: no input box on the screen, a dialog, not Claude Code: nothing is known)
//     target  "main" | "<agent name>"
//     cursor  the agent-list row the "❯" cursor is on ("main" | "<agent name>"), or null: the list does not have the keyboard
//     tasks   the footer's tasks item has the keyboard ("enter to view tasks"), the step between the input line and the list
//     box     the text of the input box as shown
//     scrolled  the text is taller than the box: its upper rule says "↑ 8 more", and the box shows the end of the text, not its start
//   targetOfRows(rows) -> readScreen(rows).target | null
// Only the input box (the rows between the two lowest ──── rules, the first starting with ❯, or scrolled under a "↑ 8 more" rule) and what is under it count, so Claude's own text never passes for a
// target. Screens of Claude Code 2.1.333: test/fixtures/v2-term/screens/agent-focus-*.txt. Pure; test/v2-screentarget.test.js.
const RULE = /^\s*[╭╰]?[─━]{10,}[╮╯]?\s*$/;
// the box's upper rule may carry a label: the viewed agent's task ("──── Look through the app ─") or "─── History 1/1 ────"
const LABELLED = /^[─━]{2,} [^─━].*? [─━]+\s*$/;      // (from the first column: a line typed in the box is indented)
// A text taller than the box scrolls in it: the upper rule then says how many rows are above ("─── ↑ 8 more ────"), and the row with the ❯ is one of them
// (a long message in a phone-wide terminal). Screen: test/fixtures/v2-term/screens/input-box-scrolled-47.txt.
const MORE = /^[─━]{2,} ↑ \d+ more [─━]+\s*$/;
// The placeholder of an empty box that targets an agent: "Message @Explore…" (the three dots may be one character or three). Typed text that looks alike is not a placeholder: it follows text.
const PLACEHOLDER = /^\s*Message\s+@([^\s…]+?)\s*(?:…|\.{3})?\s*$/;
// a row of the agent list: "❯ ◯ main", "  ● Explore  <what it is doing>   12s · …" (● is the one the input line talks to)
const ENTRY = /^\s*(❯)?\s*([●◯○])\s+(\S+(?: \S+)*)/;
const TASKS = /\benter to view tasks\b/i;

// the input box without its frame, and the index of its lower rule, or null when the screen has none
function findBox(rows) {
  if (!Array.isArray(rows) || !rows.length) return null;
  let b = -1, a = -1;
  for (let i = rows.length - 1; i >= 0; i--) {
    const l = String(rows[i] || "");
    if (b < 0) { if (RULE.test(l)) b = i; } else if (RULE.test(l) || LABELLED.test(l)) { a = i; break; }
  }
  if (a < 0 || b - a < 2) return null;
  const inner = rows.slice(a + 1, b).map((r) => String(r || "").replace(/^\s*[│┃]/, "").replace(/[│┃]\s*$/, ""));
  const scrolled = MORE.test(String(rows[a] || ""));
  return scrolled || /^\s*[❯>!]/.test(inner[0] || "") ? { inner, end: b, scrolled } : null;      // ("!": a shell command, Claude Code draws it in place of the ❯)
}
// The rows of the input box without its frame. typed: the same screen without its dim words (v2/screen.js typedLines); the box's rows are then taken from that one, without the marker.
function boxRows(rows, typed) {
  const b = findBox(rows); if (!b || !typed) return b ? b.inner : null;
  const from = b.end - b.inner.length;
  return b.inner.map((r, i) => { const raw = String(rows[from + i] || ""), cut = raw.indexOf(r), mark = i ? 0 : (/^\s*[❯>!]/.exec(r) || [""])[0].length; return String(typed[from + i] || "").slice(cut + mark, cut + r.length); });
}
// the agent a box shows as its placeholder (an empty box only), else null
function placeholderOf(inner) {
  if (!inner) return null;
  const first = String(inner[0] || "").replace(/^\s*[❯>]/, "");
  if (inner.slice(1).some((r) => String(r).trim())) return null;
  const m = PLACEHOLDER.exec(first);
  return m ? m[1] : null;
}
// the agent list under the footer: it begins at its "main" row (so a footer item such as "● high · /effort" is never taken for an agent) and ends at the first other row
function agentList(below) {
  const out = [];
  for (const row of below) {
    const m = ENTRY.exec(row), name = m ? m[3] : "";
    if (!out.length && name !== "main") continue;
    if (!m) break;
    out.push({ name, cursor: !!m[1], viewed: m[2] === "●" });
  }
  return out;
}
function readScreen(rows) {
  const found = findBox(rows);
  if (!found) return null;
  const below = rows.slice(found.end + 1).map((r) => String(r || "")), list = agentList(below);
  // the placeholder goes away once something is typed on the line, the list's ● stays: either one naming an agent is enough
  const viewed = list.length && !list[0].viewed ? list.find((e) => e.viewed) : null, at = list.find((e) => e.cursor);      // (list[0] is main: its ● settles it)
  return {
    target: placeholderOf(found.inner) || (viewed ? viewed.name : "main"),
    cursor: at ? at.name : null,
    tasks: below.some((r) => TASKS.test(r)),
    box: found.inner.join("\n"),
    scrolled: found.scrolled,
  };
}
function targetOfRows(rows) { const s = readScreen(rows); return s ? s.target : null; }

module.exports = { readScreen, targetOfRows, placeholderOf, boxRows };
