// Sizes of the sidebar and the details panel: clamping and drag maths. Pure, so it is tested without a browser (test/v2-layout.test.js).
// The limits are the same as the server's validator (v2/settings.js SIDEBAR_WIDTHS): a saved width is never refused.
// The sidebar's drag handle sits on its RIGHT edge (drag right = wider); the panel's on its LEFT edge (drag left = wider).
export const LIMITS = { sidebar: { min: 200, max: 420, def: 248 }, panel: { min: 280, max: 1200, def: 320 } };      // the details panel's default is 320 (spec 6.3, R10)
const STEP = 16, BIG = 64;

export function clampWidth(kind, v) {
  const L = LIMITS[kind];
  if (typeof v !== "number" || !Number.isFinite(v)) return L.def;
  return Math.min(L.max, Math.max(L.min, Math.round(v)));
}
/** startW is the width when the drag began, dx how far the pointer has moved since (px, + is right). */
export const dragWidth = (kind, startW, dx) => clampWidth(kind, startW + (kind === "sidebar" ? dx : -dx));
/** Dragging the sidebar's edge well past its smallest width and letting go folds it away (the toggle button brings it back). */
export const HIDE_PAST = 70;
export const dragHides = (kind, startW, dx) => kind === "sidebar" && startW + dx < LIMITS.sidebar.min - HIDE_PAST;
/** Arrow keys on a focused handle: the way the handle moves is the way it goes. Home resets. null = not a resize key. */
export function keyWidth(kind, w, key, shift) {
  if (key === "Home") return LIMITS[kind].def;
  if (key !== "ArrowLeft" && key !== "ArrowRight") return null;
  const dx = (key === "ArrowRight" ? 1 : -1) * (shift ? BIG : STEP);
  return dragWidth(kind, w, dx);
}
/** The sidebar setting as the shell uses it. */
export function readLayout(s) {
  const o = s && typeof s === "object" ? s : {};
  return { width: clampWidth("sidebar", o.width), panelWidth: clampWidth("panel", o.panelWidth), hidden: o.hidden === true };
}

/**
 * The destinations list (Fleet, Library ...) can be tucked away by dragging the handle under it up, and pulled back down. Heights are px of the list's own box; null = all of it showing.
 * `min` keeps the first row on screen (with a peek of the next), so the handle always has something to pull back; `full` is the height of the whole list, whatever it holds.
 */
export function navHeight(saved, min, full) {
  if (typeof saved !== "number" || !Number.isFinite(saved) || saved >= full) return null;
  return Math.max(min, Math.round(saved));
}
/** A drag of `dy` px from `startH`: the new height, null once it is all the way open again. */
export const dragNav = (startH, dy, min, full) => navHeight(Math.min(full, Math.max(min, Math.round(startH + dy))), min, full);

/** The sidebar's movable sections, in their default order. The server's validator (v2/settings.js SECTION_IDS) accepts exactly these. */
export const SECTIONS = ["servers", "recent", "spaces", "projects", "earlier", "archive"];
/** Sections added after people had saved an order: a saved order without one gets it beside this neighbour (Chats by recent sits above Projects, Spaces
 *  just under Chats). In the order they were added: Spaces needs Chats in place. */
const NEWER = { recent: { before: "projects" }, spaces: { after: "recent" } };
/** A saved order made whole: unknown and repeated ids dropped, any missing section added back in the default order (a newer one beside its neighbour). */
export function sectionOrder(saved) {
  const keep = Array.isArray(saved) ? saved.filter((k, i) => SECTIONS.includes(k) && saved.indexOf(k) === i) : [];
  const out = [...keep, ...SECTIONS.filter((k) => !keep.includes(k) && !(k in NEWER))];
  for (const [k, { before, after }] of Object.entries(NEWER)) if (!out.includes(k)) { const at = out.indexOf(before || after); out.splice(at < 0 ? out.length : at + (after ? 1 : 0), 0, k); }
  return out;
}
/** One step up (-1) or down (+1) among the sections that are showing (`visible`); a hidden section in between is stepped over. Same order back when it cannot move. */
export function moveSection(order, visible, key, delta) {
  const seen = order.filter((k) => visible.includes(k)), i = seen.indexOf(key), j = i + delta;
  if (i < 0 || j < 0 || j >= seen.length) return order.slice();
  const out = order.filter((k) => k !== key), at = out.indexOf(seen[j]);
  out.splice(delta > 0 ? at + 1 : at, 0, key); return out;
}
/** Drag and drop: `key` dropped on `target` goes after it when dragged down, before it when dragged up. */
export function dropSection(order, key, target) {
  const i = order.indexOf(key), j = order.indexOf(target);
  if (i < 0 || j < 0 || i === j) return order.slice();
  const out = order.filter((k) => k !== key), at = out.indexOf(target);
  out.splice(i < j ? at + 1 : at, 0, key); return out;
}
