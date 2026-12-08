// Touch scrolling for the raw terminal. Claude Code draws on the alternate screen with mouse tracking on, so xterm.js has no scrollback of its own:
// Claude scrolls its history when it is sent mouse-wheel events. A mouse wheel already does that; a finger swipe does not, so it is turned into the same events here.
// DOM-free so node can test it.

/** SGR mouse wheel report (what xterm.js sends for a wheel notch when the app asked for mouse tracking). up = older history. col/row are 1-based cells. */
export const wheelSeq = (up, col = 1, row = 1) => "\x1b[<" + (up ? 64 : 65) + ";" + Math.max(1, col | 0) + ";" + Math.max(1, row | 0) + "M";

/**
 * A swipe as a stream of line steps. start(y) on touchstart, move(y) on touchmove: returns whole lines to scroll
 * (positive = towards older history, i.e. the finger moved down), keeping the fraction for the next move.
 */
export function createSwipe(lineHeight) {
  let last = null, carry = 0;
  const lh = Math.max(4, +lineHeight || 16);
  return {
    start(y) { last = y; carry = 0; },
    move(y) {
      if (last == null) return 0;
      carry += (y - last) / lh; last = y;
      const n = carry < 0 ? Math.ceil(carry) : Math.floor(carry); carry -= n; return n;
    },
    end() { last = null; carry = 0; },
  };
}
