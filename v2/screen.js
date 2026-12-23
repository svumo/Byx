// The screen of a Claude Code terminal, as text. Claude's TUI repaints only the cells that changed (a ticked box, a moved cursor), so the raw bytes cannot be read
// back with regexes: they are fed to a real terminal emulator (@xterm/headless) and the visible rows are read from that. One per running terminal (terminals.js).
const MASK = require("../server/credential-mask");
let Headless; try { Headless = require("@xterm/headless").Terminal; } catch { Headless = null; }

// Library > Credentials: a redraw can put a loaded value together on the screen after its two halves went by separately in the stream, so the rows are masked here, where
// every reader gets them. A line the emulator wrapped is masked as one and cut back into its rows at their old lengths (a label longer than the value runs over on the
// last of them).
function maskRows(rows, lines, cols) {
  for (let i = 0, j; i < rows.length; i = j) {
    for (j = i + 1; j < rows.length && lines[j] && lines[j].isWrapped;) j++;
    const parts = rows.slice(i, j);
    for (let k = 0; k < parts.length - 1; k++) parts[k] = lines[i + k].translateToString(false, 0, cols);      // a space at the wrap is part of the text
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
  let dead = false, cache = null, typed = null, waiting = 0;
  const changed = () => { cache = typed = null; waiting--; };
  const size = (c, r) => { cache = typed = null; if (!dead) try { term.resize(c, r); } catch { /* ignore */ } };
  return {
    write(data) { if (!dead) try { waiting++; term.write(data, changed); } catch { waiting--; /* a bad sequence must not stop the terminal */ } },      // (the emulator parses later: changed() runs once it has)
    /** Output that is still to be parsed was drawn for the old size, so the resize waits its turn behind it. */
    resize(c, r) {
      c = Math.max(2, c | 0); r = Math.max(2, r | 0);
      if (dead || !waiting) { size(c, r); return; }
      try { waiting++; term.write("", () => { waiting--; size(c, r); }); } catch { waiting--; size(c, r); }
    },
    /** The visible rows, trailing spaces removed (the screen's own blank rows stay as ""). Read up to the last column only: on the alternate screen the emulator keeps the
     *  cells beyond it when the terminal gets narrower, and no redraw clears them, so a whole line would end in text of the old width. */
    lines() {
      if (dead) return [];
      if (cache) return cache;
      const b = term.buffer.active, out = [], got = [];
      for (let i = 0; i < term.rows; i++) { const l = b.getLine(b.viewportY + i); got.push(l); out.push(l ? l.translateToString(true, 0, term.cols) : ""); }
      if (MASK.active()) maskRows(out, got, term.cols);
      return (cache = Object.freeze(out));
    },
    /** lines() with every dim cell blank, and the cell under the cursor when dim text follows it. Claude Code draws the hints in its empty input box that way (the suggested
     *  prompt, "Press up to edit queued messages"): dim, with the first letter under its own cursor, which is reversed and not dim. Typed text is never dim. Captured from
     *  2.1.357: test/fixtures/v2-term/input-*.raw. Not masked: only for comparing, never shown. */
    typedLines() {
      if (dead) return [];
      if (typed) return typed;
      const b = term.buffer.active, out = [];
      for (let i = 0; i < term.rows; i++) {
        const l = b.getLine(b.viewportY + i); let s = "";
        for (let x = 0; l && x < term.cols; x++) {
          const c = l.getCell(x); if (!c || !c.getWidth()) continue;      // (the second half of a wide character)
          const next = c.isInverse() && x + c.getWidth() < term.cols ? l.getCell(x + c.getWidth()) : null;
          s += c.isDim() || (next && next.isDim()) ? " ".repeat(Math.max(1, c.getChars().length)) : c.getChars() || " ";
        }
        out.push(s.trimEnd());
      }
      return (typed = Object.freeze(out));
    },
    dispose() { if (!dead) { dead = true; try { term.dispose(); } catch { /* ignore */ } } },
  };
}

module.exports = { createScreen, available: () => !!Headless };
