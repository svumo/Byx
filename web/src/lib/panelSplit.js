// The details panel is a grid of up to four panes: top left, top right, bottom left, bottom right. A tab lives in one slot; a pane is shown only while it has a tab,
// a row with one pane spans the full width, and with no tab in the bottom row the top row fills the panel. Tabs are dragged between the slots (or moved from a menu).
// Pure, so it is tested without a browser (test/v2-panelsplit.test.js). `ids` is the full tab list in its default order; tabs not moved anywhere sit in the top left.
export const SLOTS = ["tl", "tr", "bl", "br"];
export const SLOT_LABEL = { tl: "top left", tr: "top right", bl: "bottom left", br: "bottom right" };
export const RATIO = { min: 0.2, max: 0.8, def: 0.5 };
const STEP = 0.05, BIG = 0.15;
/** The narrowest panel (px) that shows two panes side by side without squeezing them; the page widens a narrower panel to this when a tab goes to a right slot. */
export const SIDE_BY_SIDE_MIN = 560;

export function clampRatio(v) {
  if (typeof v !== "number" || !Number.isFinite(v)) return RATIO.def;
  return Math.min(RATIO.max, Math.max(RATIO.min, Math.round(v * 1000) / 1000));
}
/**
 * The saved layout made whole: only known tabs, each in one valid slot, every ratio in range. Accepts the stored JSON text or an object.
 * { place: { tabId: "tr" | "bl" | "br" } (tabs not listed are top left), ratio: top row's share of the height, cols: { top, bottom }: the left pane's share of each row }.
 * The first version of the panel saved { bottom: [ids], ratio }: those tabs are read as bottom left.
 */
export function readSplit(raw, ids) {
  let o = raw;
  if (typeof raw === "string") { try { o = JSON.parse(raw); } catch { o = null; } }
  if (!o || typeof o !== "object") o = {};
  const place = {};
  if (o.place && typeof o.place === "object") for (const id of ids) { const s = o.place[id]; if (s === "tr" || s === "bl" || s === "br") place[id] = s; }
  else if (Array.isArray(o.bottom)) for (const id of ids) if (o.bottom.includes(id)) place[id] = "bl";
  const c = o.cols && typeof o.cols === "object" ? o.cols : {};
  return { place, ratio: clampRatio(o.ratio), cols: { top: clampRatio(c.top), bottom: clampRatio(c.bottom) } };
}
export const slotOf = (split, id) => split.place[id] || "tl";
/** Which tabs show in each slot, in the default tab order. */
export function panesOf(split, ids) {
  const out = { tl: [], tr: [], bl: [], br: [] };
  for (const id of ids) out[slotOf(split, id)].push(id);
  return out;
}
/** Move tab `id` to a slot. Any tab may go anywhere (a pane left with no tab simply disappears); a move that changes nothing returns the same object. */
export function moveTab(split, id, to, ids) {
  if (!ids.includes(id) || !SLOTS.includes(to) || slotOf(split, id) === to) return split;
  const place = { ...split.place };
  if (to === "tl") delete place[id]; else place[id] = to;
  return { ...split, place };
}
/** What is on screen: the rows that have a tab, each with its panes that have a tab. */
export function layoutOf(split, ids) {
  const p = panesOf(split, ids), rows = [];
  for (const [row, cells] of [["top", ["tl", "tr"]], ["bottom", ["bl", "br"]]]) { const shown = cells.filter((s) => p[s].length); if (shown.length) rows.push({ row, cells: shown }); }
  return { rows, p };
}
/** The four drop targets while a tab is dragged, as percentages of the panel, following the layout as it is now (a row or column that is not split yet is cut in half). */
export function zonesOf(split, ids) {
  const { rows, p } = layoutOf(split, ids);
  const r = rows.length === 2 ? split.ratio : RATIO.def;
  const cT = p.tl.length && p.tr.length ? split.cols.top : RATIO.def, cB = p.bl.length && p.br.length ? split.cols.bottom : RATIO.def;
  const pc = (v) => Math.round(v * 10000) / 100;
  return {
    tl: { left: 0, top: 0, width: pc(cT), height: pc(r) }, tr: { left: pc(cT), top: 0, width: pc(1 - cT), height: pc(r) },
    bl: { left: 0, top: pc(r), width: pc(cB), height: pc(1 - r) }, br: { left: pc(cB), top: pc(r), width: pc(1 - cB), height: pc(1 - r) },
  };
}
/** The pointer is `pos` px along the axis (the container starts at `start` and is `size` long): the share the first part gets. Used for both directions. */
export const dragRatio = (pos, start, size) => size > 0 ? clampRatio((pos - start) / size) : RATIO.def;
/** Keeps both parts at least `minPx` big when the container (`size` px) has the room: a drag or key can never squeeze a pane into a sliver. */
export function clampPx(r, size, minPx) {
  if (!(size > 0) || minPx * 2 >= size) return r;
  const lo = Math.max(RATIO.min, minPx / size), hi = Math.min(RATIO.max, 1 - minPx / size);
  return lo > hi ? r : Math.min(hi, Math.max(lo, r));
}
export const MIN_PANE = { w: 200, h: 120 };
/** Arrow keys on a divider. Horizontal divider (rows): up/down; vertical divider (columns): left/right. Home resets. null = not a resize key. */
export function keyRatio(r, key, shift, vertical = false) {
  if (key === "Home") return RATIO.def;
  const less = vertical ? "ArrowLeft" : "ArrowUp", more = vertical ? "ArrowRight" : "ArrowDown";
  if (key !== less && key !== more) return null;
  return clampRatio(r + (key === more ? 1 : -1) * (shift ? BIG : STEP));
}
