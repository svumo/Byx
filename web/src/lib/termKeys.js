// Keys the raw terminal sends itself instead of leaving them to xterm.js. DOM-free so node can test it.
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

/**
 * A handler for xterm's attachCustomKeyEventHandler. A mapped key is sent once on keydown (send(seq)) and kept from xterm.js on every event type
 * (keydown, keypress, keyup), so xterm.js does not send its own CR as well. Returns false for a mapped key, true for every other key.
 */
export function keyHandler(send) {
  return (e) => {
    const seq = keySeq(e);
    if (seq == null) return true;
    if (e.type === "keydown") { if (e.preventDefault) e.preventDefault(); send(seq); }
    return false;
  };
}
