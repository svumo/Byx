// The Byx mark, drawn inline so it takes the colours of the console instead of a fixed picture:
//   mark()   the bare prompt-in-ring: the ring in the ink colour (--tx, white in dark, near-black in light), the chevron in the accent (--accl)
//   tile()   the app icon: a rounded square in the accent with the mark in white (--on-acc)
//   lockup() the tile and the "Byx" name, for the places that introduce the app (Settings, the welcome screen)
// The shapes are the ones in public/brand/byx-mark.svg and byx-app-icon.svg (the app icon: the bare mark, white ring and green chevron on transparent,
// the source of Byx Desktop's icons in desktop/src-tauri/icons; the favicon and installed-app icons use the same colours).
// Colours live in sidebar.css (.brand-mark, .brand-tile), not here, so a test can keep raw colours out of the scripts.
import { h, svgEl } from "./dom.js";

/** The name, for words a data module builds; whoever shows them puts them through byxText. */
export const NAME = "Byx";

const RING = "M43.57 48.11A19 19 0 1 1 43.57 15.89", CHEVRON = "M31 22L49 32L31 42";
const svg = (cls, size, inner, box = "0 0 64 64") => svgEl(cls, size, box, inner);

/** THE RULE: wherever the console shows the name "Byx" as text, it is set in Space Grotesk Bold (the .byx class), whatever sentence it sits in.
 *  Text built in script goes through this: it returns the pieces of a string (strings and <span class="byx"> for each Byx), ready for h(), append() or replaceChildren().
 *  Not styleable, so plain: the window and tab title, aria-label / title attributes, notifications and the install manifest. test/v2-brand.test.js fails on a visible
 *  "Byx" that does not go through here (or byxHtml in brand-svg.js for the pages the server renders). */
export function byxText(s) {
  return byxParts(s).map((p) => (p.byx ? h("span", { class: "byx" }, p.text) : p.text));
}
/** The pure part of byxText (no DOM): [{ text, byx }] with every whole-word Byx (any case) flagged. "Byxes" and "notByxed" are other words and stay plain. */
export function byxParts(s) {
  return String(s).split(/(\bbyx\b)/i).map((text, i) => ({ text, byx: i % 2 === 1 })).filter((p) => p.text !== "");
}

/** The bare mark, transparent. tight: crop the box to the artwork (the full box is mostly padding), so at small sizes the ring is drawn
 *  bigger and with a thicker stroke: a 2px hairline curve breaks into visible steps, a 4px one stays smooth. */
export function mark(size = 24, { tight = false } = {}) {
  const el = svg(tight ? "brand-mark brand-mark--tight" : "brand-mark", size, `<path d="${RING}"/><path class="brand-chev" d="${CHEVRON}"/>`, tight ? "8 8 48 48" : "0 0 64 64");
  return el;
}
/** The mark on an accent tile, with rounded corners (an in-console badge; the app icon file itself is the bare mark on transparent).
 *  snug: the glyph fills more of the tile (for small sizes, where the app icon's padding makes the ring look small and thin). */
export function tile(size = 40, { snug = false } = {}) {
  const s = snug ? 1.15 : 0.9;
  return svg("brand-tile", size, `<rect width="64" height="64" rx="${snug ? 16 : 14}"/><g transform="translate(32 32) scale(${s}) translate(-31.75 -32)"><path d="${RING}"/><path d="${CHEVRON}"/></g>`);
}
/** The mark with the name beside it, as in the logo canvas: the bare ring (transparent) and "Byx" in Space Grotesk Bold. size is the mark's height in px;
 *  the name is the same size in px, which puts the ring at about 1.25 times the capital height, the proportion the canvas used. badge: the mark on its accent tile instead. */
export function lockup(size = 44, { badge = false } = {}) {
  return h("span", { class: "brand-lockup", role: "img", "aria-label": "Byx", style: { gap: Math.round(size * 0.28) + "px" } }, badge ? tile(size) : mark(size, { tight: true }), h("span", { class: "brand-word", "aria-hidden": "true", style: { fontSize: size + "px" } }, "Byx"));
}
