// The screen of a Claude Code terminal, as text. Claude's TUI repaints only the cells that changed (a ticked box, a moved cursor), so the raw bytes cannot be read
// back with regexes: they are fed to a real terminal emulator (@xterm/headless) and the visible rows are read from that. One per running terminal (terminals.js).
let Headless; try { Headless = require("@xterm/headless").Terminal; } catch { Headless = null; }

/** createScreen(cols, rows) -> { write(data), resize(cols, rows), lines(), dispose() } | null when the emulator is not installed. Never throws. */
function createScreen(cols = 120, rows = 36) {
  if (!Headless) return null;
  let term; try { term = new Headless({ cols, rows, scrollback: 0, allowProposedApi: true }); } catch { return null; }
  let dead = false;
  return {
    write(data) { if (!dead) try { term.write(data); } catch { /* a bad sequence must not stop the terminal */ } },
    resize(c, r) { if (!dead) try { term.resize(Math.max(2, c | 0), Math.max(2, r | 0)); } catch { /* ignore */ } },
    /** the visible rows, trailing spaces removed (the screen's own blank rows stay as "") */
    lines() {
      if (dead) return [];
      const b = term.buffer.active, out = [];
      for (let i = 0; i < term.rows; i++) { const l = b.getLine(b.viewportY + i); out.push(l ? l.translateToString(true) : ""); }
      return out;
    },
    dispose() { if (!dead) { dead = true; try { term.dispose(); } catch { /* ignore */ } } },
  };
}

module.exports = { createScreen, available: () => !!Headless };
