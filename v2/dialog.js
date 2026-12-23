// What Claude Code is asking, read from the rows of its screen (v2/screen.js). Layouts below were captured from Claude Code 2.1.x, in both the
// fullscreen and the classic renderer (test/fixtures/v2-term/screens/*.txt). A screen that is not one of these gives null, never a guess.
// OpenAI Codex's approval overlay ("Would you like to run the following command?", a "› 1. Yes, proceed (y)" menu, "Press enter to confirm or esc to cancel") reads as a permission
// dialog too; its layout is from the open-source TUI and a hand-made fixture (test/fixtures/codex-term/), not a capture of a live session.
//
//   question  - AskUserQuestion: a tab bar ("☐ Colour  ☐ Size  ✔ Submit"), the question, numbered options (with a description line each), a
//               "Type something" row (free text) and a "Chat about this" row; multi-select adds "[ ]" boxes and an unnumbered "Submit" row
//   review    - the last page of a multi-question form: "Review your answers" with each answer, then 1. Submit answers / 2. Cancel
//   plan      - a numbered menu asking "Would you like to proceed" / "Ready to code" (plan mode approval)
//   permission- any other numbered menu with an Esc-to-cancel footer ("Do you want to ...?")

const RULE = /^\s*[─━═╌╍┄┈\-]{6,}\s*$/;
const OPT = /^(\s*)(?:[❯›>]\s*)?([1-9])\.\s+(\S.*?)\s*$/;
const CURSOR = /^\s*[❯›>]\s/;
const FOOTER = /(Enter to (?:select|confirm)|Esc to cancel)/i;
const TABBAR = /^\s*(?:←\s+)?[☐☒]\s+\S/;
const BOX = /^\[([ ✔xX✓])\]\s+(.*)$/;
const MORE = /^\s*[↑↓]\s*\d+\s+more\s+lines?\b/i;      // Claude Code cuts a tall dialog to the screen and says so ("↑ 2 more lines"): a marker, never text of the dialog
const MENU_END = /^\s*(?:shift\+tab\b|ctrl[+-]g\b|[↑↓]\s*\d+\s+more\s+lines?\b)/i;      // the plan menu's hint ("shift+tab to approve with this feedback"), its cut marker and its footer ("ctrl+g to edit in Vim · plan.md"): the menu is over, whatever is below them
const PLAN_TITLE = /^\s*(?:Exit plan mode\?|Ready to code\?|Would you like to proceed)|\bwould you like to proceed\?\s*$/i;      // a title line, or a long dialog's question that ends in it ("Claude has written up a plan and is ready to execute. Would you like to proceed?")
const PLAN_TEXT = /would you like to proceed|ready to code|keep planning|exit plan mode|manually approve edits|tell claude what to change|bypass permissions/i;

const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
const QUOTE = /^\s*[│┃▌▍▎▏|]\s?/;      // the bar some renderers draw down the left of a quoted question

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
  // the question runs until the first option: a long one wraps onto more lines, and each may carry the quote bar
  let first = q + 1; while (first < footer && !(OPT.exec(L[first]) && +OPT.exec(L[first])[2] === 1)) first++;
  const question = clean(L.slice(q, first).map((l) => l.replace(QUOTE, "")).filter((l) => l.trim() && !RULE.test(l)).join(" ")).slice(0, 600);
  const options = []; let submitRow = false, cursor = null, cur = null;
  for (let i = first; i < footer; i++) {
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
    const first = OPT.exec(L[i]);      // Claude Code 2.1.330 (plan mode too) has no "Ready to submit your answers?" line: the menu follows the answers straight away
    if (first && first[2] === "1" && answers.length && /^submit/i.test(clean(first[3]))) { ask = i - 1; break; }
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

/** "Ready to code?" / "Exit plan mode?" / "Would you like to proceed" on a line above the menu, with no other menu between (the plan body above it may hold a numbered list of its own). */
function planTitleAbove(L, start) {
  for (let i = start - 1; i >= Math.max(0, start - 80); i--) {
    if (PLAN_TITLE.test(L[i])) return true;
    if (FOOTER.test(L[i])) return false;
  }
  return false;
}

/** The newest numbered menu above the footer: a permission or a plan-approval dialog. Wrapped labels are joined. */
function menuDialog(L, footer) {
  let start = -1;
  for (let i = footer - 1; i >= 0; i--) { const m = OPT.exec(L[i]); if (m && m[2] === "1") { start = i; break; } }
  if (start < 0) return null;
  const options = []; let cursor = null;
  for (let i = start; i < footer; i++) {
    const line = L[i]; if (!line.trim()) continue;
    if (options.length && MENU_END.test(line)) break;
    const m = OPT.exec(line);
    if (m && +m[2] === options.length + 1) { options.push({ n: options.length + 1, label: clean(m[3]), description: "" }); if (CURSOR.test(line)) cursor = options.length; }
    else if (options.length && !RULE.test(line)) options[options.length - 1].label = clean(options[options.length - 1].label + " " + line);
  }
  let question = "", q = -1; for (let i = start - 1; i >= 0; i--) { const l = L[i].replace(/[│┃|]/g, "").trim(); if (l && !RULE.test(l) && !MORE.test(l)) { question = l.slice(0, 300); q = i; break; } }
  // OpenAI Codex asks "Would you like to run the following command?" and then shows the command (and a reason) between the question and the options: keep all of it, question first.
  if (q >= 0 && !/\?$/.test(question)) {
    for (let i = q - 1; i >= Math.max(0, q - 14); i--) {
      const l = L[i].replace(/[│┃|]/g, "").trim();
      if (/^(?:Would you like to|Do you want to approve)\b.*\?$/i.test(l)) { question = [l, ...L.slice(i + 1, q + 1).map((x) => x.replace(/[│┃|]/g, "").trim()).filter((x) => x && !RULE.test(x))].join(" · ").slice(0, 300); break; }
    }
  }
  if (options.length < 2) return null;
  // A menu that buttons cannot stand for: ten or more answers (only 1-9 are keys; the rest were read as more text of the ninth) or rows with tick boxes.
  const unsafe = options.length > 9 || options.some((o) => BOX.test(o.label) || /^type something/i.test(o.label)) || L.slice(start, footer).some((l) => /^\s*(?:[❯›>]\s*)?\d{2}\.\s/.test(l));
  const plan = PLAN_TEXT.test(question + " " + options.map((o) => o.label).join(" ")) || planTitleAbove(L, start);
  return { kind: plan ? "plan" : "permission", question, options, cursor, ...(unsafe ? { unsafe: true } : {}) };
}

/**
 * A permission menu with no footer line. Claude Code's WebFetch prompt is one ("Do you want to allow Claude to fetch this content?" then Yes / Yes, and don't ask
 * again for <domain> / No ... (esc), captured from 2.1.329), so the footer cannot be required. Because that makes a numbered list in Claude's own text a candidate, it must be
 * unmistakable: a question line ending in "?" directly above, a "1. Yes" option, a "No" option, and the selection cursor on one of the options. The menu ends at its
 * first blank line, so a status line under it is never glued onto the last label.
 */
function bareMenu(L) {
  for (let i = L.length - 1; i >= 0; i--) {
    const m = OPT.exec(L[i]); if (!m || m[2] !== "1" || !/^Yes\b/i.test(m[3])) continue;
    let q = i - 1; while (q >= 0 && !L[q].trim()) q--;
    if (q < 0 || !/\?\s*$/.test(L[q].replace(/[│┃|]/g, ""))) return null;
    let end = i + 1; while (end < L.length && L[end].trim()) end++;
    const d = menuDialog(L.slice(0, end), end);
    if (!d || d.kind !== "permission" || d.cursor == null || !d.options.some((o) => /^No\b/i.test(o.label))) return null;
    return d;
  }
  return null;
}

/**
 * A plan-approval menu whose title has scrolled out of a cut dialog: it is only taken for one when its own labels are Claude Code's plan choices
 * ("manually approve edits" and "Tell Claude what to change"), so a numbered list in Claude's text is never taken for a menu. The menu ends at its hint, its cut marker or its footer.
 */
function planByLabels(L) {
  const d = menuDialog(L, L.length);
  if (!d || d.kind !== "plan") return null;
  const all = d.options.map((o) => o.label).join(" ");
  return /manually approve edits/i.test(all) && /tell claude what to change/i.test(all) ? d : null;
}

const PLAN_RULE = /^\s*╌{3,}\s*$/;      // the dotted rules Claude Code draws around the plan text
const PLAN_HEAD_MAX = 400;
const PLAN_FOOTER = /ctrl\+g\s+to\s+edit\s+in\s+.*?·\s*(\S.*?)\s*$/i;
/**
 * What the screen itself says about WHICH plan this is, so a plan file can be proven to belong to this chat (v2/screen-needs.js): planHead is the plan text between the
 * first ╌╌╌ rule after "Here is Claude's plan:" and the next rule or the menu (no '#', Claude Code draws headings plain); planFile is the file name in the footer
 * ("ctrl+g to edit in Vim · ~/.claude/plans/<name>.md"). Either is left out when the screen does not show it whole: the plan's top scrolled out, a '↑ N more lines' marker above
 * the first plan line, a footer name that was cut ('…') or is not a .md file. The menu parse (question, options, cursor) is not changed.
 */
function planEvidence(L, d) {
  let here = -1; for (let i = L.length - 1; i >= 0; i--) if (/here is claude'?s plan\s*:?\s*$/i.test(L[i].replace(/[│┃|]/g, ""))) { here = i; break; }
  if (here >= 0) {
    const open = L.findIndex((l, i) => i > here && PLAN_RULE.test(l));
    if (open >= 0 && !L.slice(0, open + 1).some((l) => MORE.test(l))) {
      const lines = [];
      for (let i = open + 1; i < L.length; i++) {
        const line = L[i]; if (RULE.test(line) || PLAN_TITLE.test(line) || FOOTER.test(line) || MENU_END.test(line)) break;
        const t = line.replace(/[│┃|]/g, "").trim(); if (t) lines.push(t);
      }
      const head = lines.join("\n").slice(0, PLAN_HEAD_MAX).trim(); if (head) d.planHead = head;
    }
  }
  for (let i = L.length - 1; i >= 0; i--) {
    const m = PLAN_FOOTER.exec(L[i]); if (!m) continue;
    const name = m[1].split(/[\\/]/).pop().trim();
    if (name && !name.includes("…") && /\.md$/i.test(name)) d.planFile = name;
    break;
  }
  return d;
}

/** rows of the screen -> { kind, ... } | null. Copilot CLI draws its dialogs inside a box ("│ ❯ 1. Yes │"): when the rows as they are show nothing, the box edges are stripped and it is read again. */
function parseScreen(rows) {
  const r = parseRows(rows); if (r) return r;
  const unboxed = (rows || []).map((l) => String(l == null ? "" : l).replace(/^\s*[│┃]\s?/, "").replace(/\s*[│┃]\s*$/, ""));
  return unboxed.some((l, i) => l !== String((rows || [])[i] == null ? "" : (rows || [])[i])) ? parseRows(unboxed) : null;
}
function parseRows(rows) {
  const L = (rows || []).map((l) => String(l == null ? "" : l).replace(/\s+$/, ""));
  const d = readRows(L);
  return d && d.kind === "plan" ? planEvidence(L, d) : d;
}
function readRows(L) {
  const review = reviewDialog(L); if (review) return review;
  let footer = -1; for (let i = L.length - 1; i >= 0; i--) if (FOOTER.test(L[i])) { footer = i; break; }
  if (footer < 0) {
    // the plan-approval dialog has no footer line: found by its title, so a numbered list in Claude's own text is never taken for a menu
    let t = -1; for (let i = L.length - 1; i >= 0; i--) if (PLAN_TITLE.test(L[i])) { t = i; break; }
    if (t < 0) return bareMenu(L) || planByLabels(L);
    const rest = L.slice(t); return menuDialog(rest, rest.length);
  }
  return questionDialog(L, footer) || menuDialog(L, footer);
}

// ---- Is the menu a live prompt, and whose? While a permission dialog is up, Claude Code (and Copilot) take their input box away: a box below the text means the
// numbered list above it is only text.
const SOLID = /^\s*[─━]{6,}\s*$/;
const INPUT = /^[❯>](?:\s|$)/;
const inputBox = (L) => L.some((l, i) => i > 0 && INPUT.test(l) && !OPT.test(l) && SOLID.test(L[i - 1]) && L.slice(i + 1, i + 12).some((x) => SOLID.test(x)));
const rowsText = (rows) => (rows || []).map((l) => String(l == null ? "" : l).replace(/\s+$/, ""));
const squash = (s) => String(s || "").replace(/[\s│┃|╌╭╮╰╯─━]+/g, "");

/** The permission dialog the person can answer right now, or null: a numbered menu with the cursor on it and no input box on the screen. */
function livePermission(rows, d = parseScreen(rows)) {
  return d && d.kind === "permission" && d.cursor != null && !inputBox(rowsText(rows)) ? d : null;
}
/** Proof that a dialog which was up is over (not merely unread): no menu, and the input box or the working line is back. */
function movedOn(rows) {
  const L = rowsText(rows);
  return !parseScreen(L) && (inputBox(L) || L.slice(-6).some((l) => /esc to interrupt/i.test(l)));
}
/** What the dialog says above its answers (the tool, the command, the question), with spaces and box lines dropped so another width reads the same. */
function promptText(rows) {
  const L = rowsText(rows);
  let at = -1; for (let i = L.length - 1; i >= 0; i--) { const m = OPT.exec(L[i].replace(/^\s*[│┃]/, "")); if (m && m[2] === "1") { at = i; break; } }
  if (at < 0) return "";
  let top = 0; for (let i = at - 1; i >= top; i--) if (SOLID.test(L[i])) { top = i + 1; break; }
  return squash(L.slice(top, at).join("\n"));
}
/** Claude Code's input box is on the screen with nothing typed in it (the dim hint of an empty box counts as nothing): a message can go in as it is. */
function inputEmpty(rows) {
  const L = rowsText(rows);
  return !parseScreen(L) && L.some((l, i) => i > 0 && SOLID.test(L[i - 1]) && SOLID.test(L[i + 1] || "") && /^[❯>](?:\s*$|\s+Try ")/.test(l));
}
/** The dialog's own words above its question (the tool, the command), without its rules and blank lines: what the card shows when it has nothing better. */
function promptLines(rows) {
  const L = rowsText(rows);
  let at = -1; for (let i = L.length - 1; i >= 0; i--) { const m = OPT.exec(L[i].replace(/^\s*[│┃]/, "")); if (m && m[2] === "1") { at = i; break; } }
  let top = -1; for (let i = at - 1; i >= 0; i--) if (SOLID.test(L[i])) { top = i; break; }
  if (top < 0) return "";      // no rule above: where the dialog starts is not known
  const lines = L.slice(top + 1, at).map((l) => l.replace(/^\s*[│┃]\s?|\s*[│┃]\s*$/g, "").trim()).filter((l) => l && !/^[╌╭╮╰╯─━\s]+$/.test(l));
  return lines.slice(0, -1).join("\n").slice(0, 2000);      // the last line is the question itself
}
/** Whether the dialog on these rows is about this held request. Only the dialog itself counts (the chat above it may name the same command), and all that identifies the
 *  request must be in it: the command's first lines, or the file and its first changed line, or the address, or the tool. In doubt: no. */
function aboutRequest(req, rows) {
  const text = promptText(rows), i = (req && req.input) || {};
  const str = (v) => (typeof v === "string" ? v : "");
  const lines = (s, n) => String(s).split("\n").map((l) => squash(l).slice(0, 200)).filter(Boolean).slice(0, n);
  const mcp = /^mcp__.+?__(.+)$/.exec(str(req && req.tool)), file = str(i.file_path) || str(i.path) || str(i.notebook_path), url = str(i.url);
  const changed = str(i.content) || str(i.new_string) || str(i.old_string);
  const wanted = str(i.command) ? lines(i.command, 6) : file ? [...lines(file.split(/[\\/]/).pop(), 1), ...lines(changed, 1).map((l) => l.slice(0, 24))]
    : url ? lines(url.replace(/^\w+:\/\//, "").split("/")[0], 1) : lines(mcp ? mcp[1] : str(req && req.label), 1).map((l) => l.slice(0, 24));
  return wanted.every((w) => text.includes(w));
}

module.exports = { parseScreen, tabsOf, livePermission, movedOn, inputEmpty, promptText, promptLines, aboutRequest, squash };
