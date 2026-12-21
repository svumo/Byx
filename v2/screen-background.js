"use strict";
// The background work Claude Code's footer line says it has, read off the screen: "⏵⏵ auto mode on · 2 background tasks · ↓ to manage".
//   backgroundOfRows(rows) -> { total, agents, jobs, monitors } | null     (null: no footer on the screen, so nothing is known)
// The footer is only a check on the transcript's ledger (src/terminals/transcript/claude.ts createLedger), never a source of work: createGuard says when the ledger
// should be cleared (a /tasks kill may write no end line), after the footer has shown no background words on several reads in a row. It can only clear, never add.
// Pure; test/v2-screenbackground.test.js. The words are from the footers in test/fixtures/v2-term/screens/ and claude-background-footer.txt.
const { modeOfRows } = require("./screen-mode");

const GLYPH = /^\s*(?:\u23F8|\u23F5\u23F5?|>>)\s/, OLD_DEFAULT = /^\s*\? for shortcuts/;
const WORD = /\b(\d{1,4})\s+(background tasks?|local agents?|agents?|sub-?agents?|shells?|background jobs?|monitors?|workflows?)\b/gi;

function backgroundOfRows(rows) {
  if (!Array.isArray(rows) || modeOfRows(rows) === null) return null;
  let line = "";
  for (let i = rows.length - 1; i >= 0; i--) { const l = String(rows[i] || ""); if (GLYPH.test(l) || OLD_DEFAULT.test(l)) { line = l; break; } }
  const out = { total: 0, agents: 0, jobs: 0, monitors: 0 };
  for (const m of line.matchAll(WORD)) {
    const n = Number(m[1]), w = m[2].toLowerCase();
    out.total += n;
    if (/agent/.test(w)) out.agents += n; else if (/shell|job/.test(w)) out.jobs += n; else if (/monitor/.test(w)) out.monitors += n;
  }
  return out;
}

const READS = 3, GAP_MS = 1000;
/**
 * The clear-only guard: read(rows, now) -> true when the ledger should be cleared now. A read counts when the footer is on the screen and shows no background words, and at least
 * gapMs after the one before (a screen read twice in a row within a moment is one look); a read of a footer with background words, or of no footer, starts the count again.
 */
function createGuard({ reads = READS, gapMs = GAP_MS } = {}) {
  let n = 0, last = -Infinity;
  return {
    read(rows, now) {
      const b = backgroundOfRows(rows);
      if (!b || b.total > 0) { n = 0; last = -Infinity; return false; }
      if (now - last < gapMs) return false;
      last = now; n++;
      if (n >= reads) { n = 0; last = -Infinity; return true; }
      return false;
    },
    reset() { n = 0; last = -Infinity; },
  };
}

module.exports = { backgroundOfRows, createGuard, READS, GAP_MS };
