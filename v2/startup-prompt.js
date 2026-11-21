"use strict";
// Claude Code can stop at a question before a chat has even started: "Do you trust the files in this folder?", an offer to try the new fullscreen
// display, a first-run notice. None of these is a tool permission or one of Claude's own question forms, so v2/dialog.js's kinds do not cover them and the
// chat just sat on "starting". This reads the screen rows of a terminal that has not started its session yet and says what it is stuck on, in words
// for the person. Byx never answers these for them: trusting a folder in particular is theirs to decide.
//
//   startupPrompt(rows, { quietMs }) -> { id, title, message, screen: [row, ...] } | null
//
// Nothing here is a guess about an ordinary start: a banner or a spinner gives null. The generic case needs an interactive footer or menu cursor AND a quiet screen.
const DIALOG = require("./dialog");

const clean = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim();
const squash = (rows) => (rows || []).map((r) => String(r == null ? "" : r)).join("\n").replace(/\s+/g, "").toLowerCase();
const INTERACTIVE = /(enter to (?:select|confirm|continue)|esc to cancel|press enter|\(y\/n\)|\[y\/n\])/i;
const QUIET_MS = 4000;         // an interactive screen that has not changed for this long is waiting for somebody

// The last few non-empty rows, cleaned and capped: shown in the chat so the person can see what is being asked without switching tabs.
function excerpt(rows, n = 8) {
  const out = [];
  for (let i = (rows || []).length - 1; i >= 0 && out.length < n; i--) {
    const l = String(rows[i] == null ? "" : rows[i]).replace(/\s+$/g, "");
    if (l.trim() && !/^[\s─━═╌╍┄┈\-│┃|]+$/.test(l)) out.unshift(l.slice(0, 160));
  }
  return out;
}

const KINDS = {
  trust: {
    title: "Claude Code is asking whether you trust this folder",
    message: "Open the Terminal tab and answer it there to carry on. Byx does not answer this one for you, because trusting a folder lets Claude read and run things in it.",
  },
  renderer: {
    title: "Claude Code is offering its new fullscreen display",
    message: "It is waiting for your choice before this chat can start. Open the Terminal tab and pick an option there to carry on.",
  },
  menu: {
    title: "Claude Code is asking you something before it starts",
    message: "Open the Terminal tab and answer it there. This chat will carry on by itself once you have.",
  },
  waiting: {
    title: "Claude Code is waiting for you in the terminal",
    message: "It stopped at a prompt before this chat could start. Open the Terminal tab and follow what it says. This chat will carry on once you have.",
  },
};

function startupPrompt(rows, { quietMs = 0 } = {}) {
  if (!Array.isArray(rows) || !rows.length) return null;
  const flat = squash(rows);
  if (!flat) return null;
  const hit = (id) => ({ id, ...KINDS[id], screen: excerpt(rows) });
  // The folder-trust dialog ("Do you trust the files in this folder?" / "Is this a project you created or one you trust?"). Spaces are cursor moves, so compared without them.
  if (/doyoutrustthe|trustthefilesin|trustthisfolder|projectyoucreatedoroneyoutrust|quicksafetycheck/.test(flat)) return hit("trust");
  // The offer to try the fullscreen renderer
  if (/full-?screen/.test(flat) && /render|display|tui|mode|try/.test(flat)) return hit("renderer");
  // Any other numbered menu with a selection cursor: Claude Code is asking, nobody has answered
  let menu = null; try { menu = DIALOG.parseScreen(rows); } catch { menu = null; }
  if (menu && menu.options && menu.options.length >= 2 && menu.cursor != null) return hit("menu");
  // Anything else that looks interactive and has stopped moving
  if (quietMs >= QUIET_MS && rows.some((r) => INTERACTIVE.test(String(r == null ? "" : r)))) return hit("waiting");
  return null;
}

module.exports = { startupPrompt, excerpt, KINDS, QUIET_MS, clean };
