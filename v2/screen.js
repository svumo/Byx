// The screen of a Claude Code terminal, as text. Claude's TUI repaints only the cells that changed (a ticked box, a moved cursor), so the raw bytes cannot be read
// back with regexes: they are fed to a real terminal emulator (@xterm/headless) and the visible rows are read from that. One per running terminal (terminals.js).
const MASK = require("../server/credential-mask");
let Headless; try { Headless = require("@xterm/headless").Terminal; } catch { Headless = null; }

// Library > Credentials: a redraw can put a loaded value together on the screen after its two halves went by separately in the stream, so the rows are masked here, where
// every reader gets them. A line the emulator wrapped is masked as one and cut back into its rows at their old lengths (a label longer than the value runs over on the
// last of them).
function maskRows(rows, lines) {
  for (let i = 0, j; i < rows.length; i = j) {
    for (j = i + 1; j < rows.length && lines[j] && lines[j].isWrapped;) j++;
    const parts = rows.slice(i, j);
    for (let k = 0; k < parts.length - 1; k++) parts[k] = lines[i + k].translateToString(false);      // a space at the wrap is part of the text
    const joined = parts.join(""), masked = MASK.maskTerminal(joined, { pad: true });
    if (masked === joined) continue;
    if (parts.length === 1) { rows[i] = masked.trimEnd(); continue; }
    for (let k = 0, at = 0; k < parts.length; at += parts[k++].length) rows[i + k] = k < parts.length - 1 ? masked.slice(at, at + parts[k].length) : masked.slice(at);
  }
}

/** createScreen(cols, rows) -> { write(data), resize(cols, rows), lines(), dispose() } | null when the emulator is not installed. Never throws.
 *  lines() is read on every tick by several readers (the dialog reader, the mode footer, the permission card) but the screen only changes when output was parsed or it was
 *  resized: until then it returns the same frozen array, so a reader can tell "unchanged" by identity (rows === last) and skip its parse. */
function createScreen(cols = 120, rows = 36) {
  if (!Headless) return null;
  let term; try { term = new Headless({ cols, rows, scrollback: 0, allowProposedApi: true }); } catch { return null; }
  let dead = false, cache = null;
  const changed = () => { cache = null; };
  return {
    write(data) { if (!dead) try { term.write(data, changed); } catch { /* a bad sequence must not stop the terminal */ } },      // (the emulator parses later: changed() runs once it has)
    resize(c, r) { cache = null; if (!dead) try { term.resize(Math.max(2, c | 0), Math.max(2, r | 0)); } catch { /* ignore */ } },
    /** the visible rows, trailing spaces removed (the screen's own blank rows stay as "") */
    lines() {
      if (dead) return [];
      if (cache) return cache;
      const b = term.buffer.active, out = [], got = [];
      for (let i = 0; i < term.rows; i++) { const l = b.getLine(b.viewportY + i); got.push(l); out.push(l ? l.translateToString(true) : ""); }
      if (MASK.active()) maskRows(out, got);
      return (cache = Object.freeze(out));
    },
    dispose() { if (!dead) { dead = true; try { term.dispose(); } catch { /* ignore */ } } },
  };
}

module.exports = { createScreen, available: () => !!Headless };
