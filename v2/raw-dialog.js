"use strict";
// Reading a numbered menu out of a terminal's RAW output bytes (what terminals.js keeps in t.buf). This is the older way of reading a dialog; the live
// way is the headless screen emulator (v2/dialog.js, v2/screen-needs.js). It is still used where no emulator row is available or the dialog is not one the
// emulator path knows: the "Switch model?" question after /model (v2/terminal-bridge.js confirmModelSwitch), and a hook prompt when no emulator is running.
//   screenText(raw)               the bytes turned back into text lines
//   classify(label)               what a "Yes"/"No" option means: allow_once, allow_task, deny, or null
//   parseDialog(raw)              the newest numbered menu -> { question, options:[{ n, label, choice }], choices } | null
//   pickOption(dialog, choice, n) the option a choice maps to

// ---- Claude's TUI draws with cursor moves (a space is "ESC[1C", a new row is "ESC[r;cH"), so the raw bytes are turned back into text lines.
function screenText(raw) {
  return String(raw)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[(\d*)C/g, (m, n) => " ".repeat(Math.min(+n || 1, 200)))
    .replace(/\x1b\[\d*(?:;\d*)?[Hf]/g, "\n").replace(/\x1b\[\d*[BEF]/g, "\n")
    .replace(/\x1b\[[0-9;?<>=]*[ -\/]*[@-~]/g, "").replace(/\x1b[()][A-Za-z0-9]|\x1b[=>MNOP78c]/g, "")
    .replace(/\r\n?/g, "\n");
}
const OPTION = /^[│┃|\s]*(?:[❯›>]\s*)?([1-9])\.?\s+(\S.*?)[│┃|\s]*$/;
// What a "Yes" means: once, or "for this session / don't ask again / accept edits" (allow_task).
function classify(label) {
  if (/^no\b/i.test(label)) return "deny";
  if (/^yes\b/i.test(label)) return /don'?t ask again|do not ask again|allow all|this session|for the session|always|accept edits|auto-?accept|and remember/i.test(label) ? "allow_task" : "allow_once";
  return null;
}
// The newest numbered menu on the screen -> { question, options:[{ n, label, choice }], choices } | null
function parseDialog(raw) {
  const lines = screenText(raw).split("\n").map((l) => l.replace(/\s+$/g, "")).filter((l) => l.trim());
  let start = -1;
  for (let i = lines.length - 1; i >= 0; i--) { const m = OPTION.exec(lines[i]); if (m && m[1] === "1") { start = i; break; } }
  if (start < 0) return null;
  const options = []; let next = 1;
  for (let i = start; i < lines.length; i++) {
    const m = OPTION.exec(lines[i]); if (!m || +m[1] !== next) break;
    const label = m[2].replace(/\s+/g, " ").trim(); options.push({ n: next, label, choice: classify(label) }); next++;
  }
  let question = "";
  for (let i = start - 1; i >= 0; i--) { const l = lines[i].replace(/[│┃|]/g, "").trim(); if (l && !/^[─━═\-\s╌]+$/.test(l)) { question = l.slice(0, 300); break; } }
  if (options.length < 2 && !/\?$/.test(question)) return null;
  const choices = [];
  for (const c of ["allow_once", "allow_task", "deny"]) if (options.some((o) => o.choice === c)) choices.push(c);
  return { question, options, choices };
}
// A key the dialog assigns to one choice: allow_once -> first plain "Yes", allow_task -> first "Yes ... session", deny -> the last "No".
function pickOption(dialog, choice, n) {
  if (!dialog) return null;
  if (choice === "option") return dialog.options.find((o) => o.n === n) || null;
  const hits = dialog.options.filter((o) => o.choice === choice);
  return hits.length ? (choice === "deny" ? hits[hits.length - 1] : hits[0]) : null;
}

module.exports = { screenText, classify, parseDialog, pickOption };
