"use strict";
// Claude Code can stop at a question before a chat has even started: "Do you trust the files in this folder?", an offer to try the new fullscreen
// display, a first-run notice, the first-run setup (text style, then sign-in). None of these is a tool permission or one of Claude's own question forms, so v2/dialog.js's kinds do not cover them and the
// chat just sat on "starting". This reads the screen rows of a terminal that has not started its session yet and says what it is stuck on, in words
// for the person. Byx never answers these for them: trusting a folder in particular is theirs to decide (the chat card's two buttons answer it only on a click).
//
//   startupPrompt(rows, { quietMs, started }) -> { id, title, message, screen: [row, ...] } | null
//   (started: the session has started, so the first-run setup and sign-in screens are not looked for: words like "Select login method" on the screen
//   then are Claude's own output, a diff or this file, and must not hide a live menu below them)
//
// Nothing here is a guess about an ordinary start: a banner or a spinner gives null. The generic case needs an interactive footer or menu cursor AND a quiet screen.
const DIALOG = require("./dialog");

const clean = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim();
const squash = (rows) => (rows || []).map((r) => String(r == null ? "" : r)).join("\n").replace(/\s+/g, "").toLowerCase();
const INTERACTIVE = /(enter to (?:select|confirm|continue)|esc to cancel|press enter|\(y\/n\)|\[y\/n\])/i;
// Claude Code's sign-in screens, compared with all whitespace removed and lower-cased: the login-method menu (its heading followed straight by its first
// numbered option, so the words alone in a sentence or in a diff do not count), and the link-and-code step after it. The ":?", "\." and "\w*" also keep this line
// from matching itself when the file is shown on a screen. Only read before the session has started (startupPrompt's started, claude.ts claudeNeedsSignIn).
// Also used by src/terminals/agents/claude.ts to mark the account as not signed in.
const LOGIN_SCREEN = /selectloginmethod:?[❯>]?1\.claude|pastecodehere\w*ifprompted|browserdidn'topen\?usetheurlbelowtosignin/;
// The first-run text-style picker: its whole heading ("Choose the text style that looks best with your terminal"), or the "To change this later, run /theme"
// line under it. The "\w+" keeps this line from matching itself on a screen, as above.
const SETUP_SCREEN = /choosethetextstylethat\w+bestwithyourterminal|tochangethislater,run\/theme/;
const QUIET_MS = 4000;        // an interactive screen that has not changed for this long is waiting for somebody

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
    message: "Pick an answer below, or answer it in the Terminal tab. Trusting a folder lets Claude read and run things in it, so Byx only answers when you click.",
  },
  // Claude Code's first-run setup on a config folder that has never been used ("Let's get started. Choose the text style ..."): an unnumbered menu
  // with no footer, so neither the menu nor the waiting rule below sees it. The sign-in screen comes right after it.
  setup: {
    title: "Claude Code needs its first-time setup",
    message: "Open the Terminal tab and pick a text style there. Claude Code then asks you to sign in; finish that in the Terminal tab too and this chat carries on.",
  },
  // Claude Code's own sign-in screens during first-run setup ("Select login method", then the sign-in link and "Paste code here").
  login: {
    title: "Claude Code needs you to sign in",
    message: "Open the Terminal tab, pick how to sign in and finish the sign-in there. This chat carries on by itself once you have.",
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

function startupPrompt(rows, { quietMs = 0, started = false } = {}) {
  if (!Array.isArray(rows) || !rows.length) return null;
  const flat = squash(rows);
  if (!flat) return null;
  const hit = (id) => ({ id, ...KINDS[id], screen: excerpt(rows) });
  // The folder-trust dialog ("Do you trust the files in this folder?" / "Is this a project you created or one you trust?"). Spaces are cursor moves, so compared without them.
  if (/doyoutrustthe|trustthefilesin|trustthisfolder|projectyoucreatedoroneyoutrust|quicksafetycheck/.test(flat)) return hit("trust");
  // First-run setup: the text-style picker, then the sign-in screen (checked first: it still shows the welcome art). Both captured from Claude Code 2.1.332 on macOS
  // (test/fixtures/v2-term/screens/firstrun-*.txt); the link-and-code step after the login menu is matched on its wording, not a capture.
  // Only before the session has started: after it, these words on the screen are Claude's output, not the setup.
  if (!started && LOGIN_SCREEN.test(flat)) return hit("login");
  if (!started && SETUP_SCREEN.test(flat)) return hit("setup");
  // The offer to try the fullscreen renderer
  if (/full-?screen/.test(flat) && /render|display|tui|mode|try/.test(flat)) return hit("renderer");
  // Any other numbered menu with a selection cursor: Claude Code is asking, nobody has answered
  let menu = null; try { menu = DIALOG.parseScreen(rows); } catch { menu = null; }
  if (menu && menu.options && menu.options.length >= 2 && menu.cursor != null) return hit("menu");
  // Anything else that looks interactive and has stopped moving
  if (quietMs >= QUIET_MS && rows.some((r) => INTERACTIVE.test(String(r == null ? "" : r)))) return hit("waiting");
  return null;
}

/** true when the rows (or the screen text) show one of Claude Code's sign-in screens */
const isLoginScreen = (rowsOrText) => LOGIN_SCREEN.test(Array.isArray(rowsOrText) ? squash(rowsOrText) : String(rowsOrText == null ? "" : rowsOrText).replace(/\s+/g, "").toLowerCase());

module.exports = { startupPrompt, isLoginScreen, excerpt, KINDS, QUIET_MS, clean };
