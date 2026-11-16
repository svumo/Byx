// What Claude Code is asking, read from the rows of its screen (v2/screen.js). Layouts below were captured from Claude Code 2.1.x, in both the
// fullscreen and the classic renderer (test/fixtures/v2-term/screens/*.txt). A screen that is not one of these gives null, never a guess.
//
//   question  - AskUserQuestion: a tab bar ("☐ Colour  ☐ Size  ✔ Submit"), the question, numbered options (with a description line each), a
//               "Type something" row (free text) and a "Chat about this" row; multi-select adds "[ ]" boxes and an unnumbered "Submit" row
//   review    - the last page of a multi-question form: "Review your answers" with each answer, then 1. Submit answers / 2. Cancel
//   plan      - a numbered menu asking "Would you like to proceed" / "Ready to code" (plan mode approval)
//   permission- any other numbered menu with an Esc-to-cancel footer ("Do you want to ...?")

const RULE = /^\s*[─━═╌╍┄┈\-]{6,}\s*$/;
const OPT = /^(\s*)(?:[❯›>]\s*)?([1-9])\.\s+(\S.*?)\s*$/;
const CURSOR = /^\s*[❯›>]\s/;
const FOOTER = /(Enter to (?:select|confirm)|Esc to cancel)/;
const TABBAR = /^\s*(?:←\s+)?[☐☒]\s+\S/;
const BOX = /^\[([ ✔xX✓])\]\s+(.*)$/;

const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();

/** "←  ☒ Colour  ☐ Size  ✔ Submit  →" -> [{ label, done }] (the Submit tab is left out) */
function tabsOf(line) {
  const tabs = [], re = /([☐☒])\s+(.+?)(?=\s+[☐☒✔→]|\s*$)/g; let m;
  while ((m = re.exec(line))) tabs.push({ label: clean(m[2]), done: m[1] === "☒" });
  return tabs;
}

function questionDialog(L, footer) {
  let bar = -1;
  for (let i = footer - 1; i >= 0; i--) if (TABBAR.test(L[i])) { bar = i; break; }
  if (bar < 0) return null;
  let q = bar + 1; while (q < footer && !L[q].trim()) q++;
  if (q >= footer) return null;
  const question = clean(L[q]);
  const options = []; let submitRow = false, cursor = null, cur = null;
  for (let i = q + 1; i < footer; i++) {
    const line = L[i]; if (!line.trim() || RULE.test(line)) continue;
    const m = OPT.exec(line);
    if (m && +m[2] === options.length + 1) {
      let label = clean(m[3]), checked = null; const b = BOX.exec(label); if (b) { checked = b[1] !== " "; label = clean(b[2]); }
      const selected = /\s✔$/.test(label); if (selected) label = clean(label.replace(/\s*✔$/, ""));      // a single-choice row that was answered earlier carries a tick after its label
      cur = { n: options.length + 1, label, description: "", checked, selected, other: /^type something/i.test(label), chat: /^chat about this/i.test(label), indent: m[1].length };
      if (CURSOR.test(line)) cursor = cur.n; options.push(cur); continue;
    }
    if (/^\s*(?:[❯›>]\s*)?Submit\s*$/.test(line) && options.some((o) => o.checked !== null)) { submitRow = true; if (CURSOR.test(line)) cursor = "submit"; cur = null; continue; }
    if (cur) cur.description = clean(cur.description + " " + line);     // a description (or a wrapped label) belongs to the option above it
  }
  for (const o of options) delete o.indent;
  if (options.length < 2) return null;
  const multi = options.some((o) => o.checked !== null);
  let header = ""; for (let i = bar - 1; i >= Math.max(0, bar - 3); i--) { const h = /^\s*▍\s*(.+?)\s*$/.exec(L[i]); if (h) { header = clean(h[1]); break; } }
  return { kind: "question", question, header, tabs: tabsOf(L[bar]), multi, options, submitRow, cursor };
}

function reviewDialog(L) {
  let r = -1; for (let i = L.length - 1; i >= 0; i--) if (/Review your answers/i.test(L[i])) { r = i; break; }
  if (r < 0) return null;
  const answers = []; let warning = "", ask = -1;
  for (let i = r + 1; i < L.length; i++) {
    const t = L[i].trim();
    if (/Ready to submit/i.test(t)) { ask = i; break; }
    const q = /^●\s+(.*)$/.exec(t); if (q) { answers.push({ question: clean(q[1]), answer: "" }); continue; }
    const a = /^→\s+(.*)$/.exec(t); if (a && answers.length) { answers[answers.length - 1].answer = clean(a[1]); continue; }
    const w = /^⚠\s+(.*)$/.exec(t); if (w) warning = clean(w[1]);
  }
  if (ask < 0) return null;
  const options = []; let cursor = null;
  for (let i = ask + 1; i < L.length; i++) { const m = OPT.exec(L[i]); if (m && +m[2] === options.length + 1) { options.push({ n: options.length + 1, label: clean(m[3]) }); if (CURSOR.test(L[i])) cursor = options.length; } else if (options.length) break; }
  if (options.length < 2) return null;
  return { kind: "review", question: "Ready to submit your answers?", answers, warning, options, cursor };
}

/** The newest numbered menu above the footer: a permission or a plan-approval dialog. Wrapped labels are joined. */
function menuDialog(L, footer) {
  let start = -1;
  for (let i = footer - 1; i >= 0; i--) { const m = OPT.exec(L[i]); if (m && m[2] === "1") { start = i; break; } }
  if (start < 0) return null;
  const options = []; let cursor = null;
  for (let i = start; i < footer; i++) {
    const line = L[i]; if (!line.trim()) continue;
    const m = OPT.exec(line);
    if (m && +m[2] === options.length + 1) { options.push({ n: options.length + 1, label: clean(m[3]), description: "" }); if (CURSOR.test(line)) cursor = options.length; }
    else if (options.length && !RULE.test(line)) options[options.length - 1].label = clean(options[options.length - 1].label + " " + line);
  }
  let question = ""; for (let i = start - 1; i >= 0; i--) { const l = L[i].replace(/[│┃|]/g, "").trim(); if (l && !RULE.test(l)) { question = l.slice(0, 300); break; } }
  if (options.length < 2) return null;
  const plan = /would you like to proceed|ready to code|keep planning|exit plan mode/i.test(question + " " + options.map((o) => o.label).join(" "));
  return { kind: plan ? "plan" : "permission", question, options, cursor };
}

/** rows of the screen -> { kind, ... } | null */
function parseScreen(rows) {
  const L = (rows || []).map((l) => String(l == null ? "" : l).replace(/\s+$/, ""));
  const review = reviewDialog(L); if (review) return review;
  let footer = -1; for (let i = L.length - 1; i >= 0; i--) if (FOOTER.test(L[i])) { footer = i; break; }
  if (footer < 0) {
    // the plan-approval dialog has no footer line: found by its title, so a numbered list in Claude's own text is never taken for a menu
    let t = -1; for (let i = L.length - 1; i >= 0; i--) if (/^\s*(?:Exit plan mode\?|Ready to code\?|Would you like to proceed)/i.test(L[i])) { t = i; break; }
    if (t < 0) return null;
    const rest = L.slice(t); return menuDialog(rest, rest.length);
  }
  return questionDialog(L, footer) || menuDialog(L, footer);
}

module.exports = { parseScreen, tabsOf };
