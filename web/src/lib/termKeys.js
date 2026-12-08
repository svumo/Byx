// Keys the raw terminal handles itself instead of leaving them to xterm.js. DOM-free so node can test it.
// Ctrl+V (and Ctrl+Shift+V) is left to the browser: xterm.js maps Ctrl+V to ^V and cancels the key, so the browser never fired its 'paste' event and nothing
// was pasted (the ^V that reached Claude Code read the clipboard of the machine running the terminal, not the device you are on). Byx now returns false for
// the key without preventDefault, the browser or WebView pastes the clipboard of the device you are on, and the existing 'paste' paths run (termRaw.js types
// '[image: <path>] ' for a picture, xterm.js sends text as a bracketed paste). Ctrl+V therefore no longer sends ^V; right-click and Edit-menu paste always worked.
// xterm.js sends a plain CR for Shift+Enter and Ctrl+Enter, the same as Enter, so in Claude Code (and the other CLIs) they submitted instead of starting a new line.
// They now send ESC CR, which is what xterm.js already sends for Alt+Enter and what Claude Code reads as a newline (checked in Claude Code 2.1 on Windows ConPTY, inbox and DLL).
// In Claude Code's choice lists (seen on its first-run theme and API key lists) ESC CR does nothing: it neither confirms nor cancels, so a choice still needs a plain Enter.

export const NEWLINE_SEQ = "\x1b\r";

/** The sequence to send for a key event in place of xterm.js's own, or null to let xterm.js handle it. Enter with Shift, Ctrl or Alt (not Meta, not while an IME is composing) is a newline.
 * keyCode 229 is an IME key: Safari fires the keydown that commits a composition with isComposing already false, so it is checked as xterm.js does. */
export function keySeq(e) {
  if (!e || e.key !== "Enter" || e.isComposing || e.keyCode === 229 || e.metaKey) return null;
  return e.shiftKey || e.ctrlKey || e.altKey ? NEWLINE_SEQ : null;
}

/** Ctrl+V or Ctrl+Shift+V, the keys a browser pastes on. Not with Alt (Ctrl+Alt is AltGr on Windows keyboards), not Meta (Cmd+V never reached xterm.js's ^V), not while an IME is composing. */
export function isPasteKey(e) {
  if (!e || (e.key !== "v" && e.key !== "V") || !e.ctrlKey || e.altKey || e.metaKey) return false;
  return !(e.isComposing || e.keyCode === 229);
}

/**
 * The 12 terminal keys over the box on the Terminal tab (spec 6.14), in reading order of their 6 x 2 grid: label (what the key shows),
 * seq (the bytes it types into the terminal) and aria (the name a screen reader says).
 */
export const TERM_KEYS = Object.freeze([
  { label: "Esc", seq: "\x1b", aria: "Escape" },
  { label: "Tab", seq: "\t", aria: "Tab" },
  { label: "⇧Tab", seq: "\x1b[Z", aria: "Shift Tab" },
  { label: "Ctrl C", seq: "\x03", aria: "Control C" },
  { label: "1", seq: "1", aria: "1" },
  { label: "2", seq: "2", aria: "2" },
  { label: "←", seq: "\x1b[D", aria: "Left arrow" },
  { label: "↑", seq: "\x1b[A", aria: "Up arrow" },
  { label: "↓", seq: "\x1b[B", aria: "Down arrow" },
  { label: "→", seq: "\x1b[C", aria: "Right arrow" },
  { label: "3", seq: "3", aria: "3" },
  { label: "⏎", seq: "\r", aria: "Enter" },
].map((k) => Object.freeze(k)));

/**
 * The event handlers of one terminal key button. A tap fires pointerdown, mousedown and click: the presses only keep the focus where it is
 * (preventDefault, so the tap neither moves the focus to the button nor raises the on-screen keyboard), and only click sends, once.
 * Enter or Space on a focused key is a click too. keep() runs after the send (the view puts the focus back on the terminal there).
 */
export function keyTap(seq, send, keep = () => {}) {
  const hold = (e) => { if (e && e.preventDefault) e.preventDefault(); };
  return { onPointerdown: hold, onMousedown: hold, onClick: () => { send(seq); keep(); } };
}

/** What the mini composer of the Terminal tab types for its text: the text, then Enter as its own write (a CR in the same write would be read as part of a paste). Empty text is just Enter. */
export function miniWrites(text) {
  const t = String(text == null ? "" : text).replace(/\r?\n/g, NEWLINE_SEQ);
  return t ? [t, "\r"] : ["\r"];
}

/**
 * A handler for xterm's attachCustomKeyEventHandler. A mapped key is sent once on keydown (send(seq)) and kept from xterm.js on every event type
 * (keydown, keypress, keyup), so xterm.js does not send its own CR as well. A paste key (isPasteKey) is kept from xterm.js the same way but is neither
 * prevented nor sent, so the browser pastes. Returns false for a mapped or paste key, true for every other key.
 */
export function keyHandler(send) {
  return (e) => {
    if (isPasteKey(e)) return false;
    const seq = keySeq(e);
    if (seq == null) return true;
    if (e.type === "keydown") { if (e.preventDefault) e.preventDefault(); send(seq); }
    return false;
  };
}
