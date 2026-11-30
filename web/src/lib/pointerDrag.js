// Drag and drop by pointer events (mouse and pen), for moving things around inside the console: projects, sections and Machines rows in the sidebar,
// the details panel's tabs between its panes, chat tabs and windows in the split view.
// Why not the browser's own drag and drop (draggable, dragstart, drop)? It is not the same everywhere: a drag that starts on a <button> (a project's name,
// a panel tab) never begins in Firefox and in some WebKit builds, the desktop app's webview can take drags for itself, and a redraw that replaces the
// dragged row can end the drag. Pointer events behave the same in every browser and webview, and a test can drive them.
// Touch is left out on purpose: a finger on a list scrolls it. Touch has its own ways (Reorder, Move to, the tab menu).
//
// A source: dragSource(el, opts). A target: dropZone(el, group, info). While a drag is on, the zone under the pointer (or its nearest zone ancestor) of the
// source's group is asked opts.accept(info, payload, at) on every move; on release opts.drop(info, payload, at) runs for an accepted zone. at = { after,
// target, clientX, clientY, el }: after is true in the lower (or right, axis "x") half of the zone. Esc, a cancelled pointer or a lost window cancels.

const zones = new WeakMap();                     // zone element -> { group, info }
let cur = null;                                  // the drag in progress (one at a time)
const THRESHOLD = 5;                             // px the pointer must move before a press becomes a drag (a click stays a click)
const EDGE = 28, STEP = 12;                      // autoscroll: how near the scroller's edge, and how far per tick

/** Is a drag on (optionally: of this scope, e.g. "sidebar")? A view that redraws on a timer waits while it is, so the rows under the pointer stay put. */
export const dragging = (scope) => !!cur && cur.on && (!scope || cur.o.scope === scope);

/** Make el a drop target of group, standing for info (what the source's accept and drop get). Returns el. */
export function dropZone(el, group, info) { zones.set(el, { group, info }); el.setAttribute("data-dnd-zone", group); return el; }

const parentOf = (n) => (n && n.parentNode && n.parentNode.nodeType === 1 ? n.parentNode : null);
function zoneAt(n, group) {
  for (let x = n; x; x = parentOf(x)) { const z = zones.get(x); if (z && z.group === group) return { el: x, ...z }; }
  return null;
}
const doc = () => globalThis.document;
const on = (t, f, o) => doc().addEventListener(t, f, o), off = (t, f, o) => doc().removeEventListener(t, f, o);

/**
 * Make el something that can be dragged. opts:
 *   group: which zones it can drop on; scope: a name for dragging(scope); payload: what is moved (or a function giving it);
 *   label(): the short text of the chip that follows the pointer; from(e): false when this press should not start a drag; not: a selector of controls
 *   inside el that never start one (a press on them stays theirs);
 *   accept(info, payload, at): whether this zone takes it (default: any zone but its own payload); drop(info, payload, at); leave(info): the pointer left a zone;
 *   start(payload), end(dropped): around the drag; axis: "y" (default) or "x" for which half is "after"; scroller(): the element to scroll near its edges.
 * Returns el.
 */
export function dragSource(el, opts) {
  el.setAttribute("draggable", "false");                         // no native drag: a link or an image inside would start one and cancel ours
  el.setAttribute("data-dnd", opts.group);
  el.addEventListener("dragstart", (e) => e.preventDefault());
  el.addEventListener("pointerdown", (e) => {
    if (e.__dnd || (e.button != null && e.button !== 0) || e.pointerType === "touch" || e.ctrlKey || e.metaKey) return;      // __dnd: a source inside this one took the press
    if (opts.from && !opts.from(e)) return;
    if (opts.not) for (let x = e.target; x && x !== el; x = parentOf(x)) if (x.matches && x.matches(opts.not)) return;      // a press on a control inside (+, the (i)) stays that control's
    if (cur) cancel();                           // a new press: whatever an earlier one left (its release never came) is over
    e.__dnd = true;
    cur = { o: opts, el, payload: typeof opts.payload === "function" ? opts.payload() : opts.payload, x0: e.clientX || 0, y0: e.clientY || 0, id: e.pointerId, on: false, zone: null, ok: false, at: null, ghost: null, timer: 0, sx: 0, sy: 0 };
    on("pointermove", move, true); on("pointerup", up, true); on("pointercancel", cancel, true); on("keydown", key, true);
    if (typeof globalThis.addEventListener === "function") globalThis.addEventListener("blur", cancel);
  });
  return el;
}

function activate() {
  const c = cur; c.on = true;
  c.el.classList.add("dnd-src");
  const root = doc().documentElement; if (root && root.classList) root.classList.add("dnd-on");
  try { const s = globalThis.getSelection && globalThis.getSelection(); if (s && s.removeAllRanges) s.removeAllRanges(); } catch { /* ignore */ }
  const text = c.o.label ? String(c.o.label() || "") : "";
  if (text && doc().body) { c.ghost = doc().createElement("div"); c.ghost.className = "dnd-ghost"; c.ghost.setAttribute("aria-hidden", "true"); c.ghost.textContent = text; doc().body.append(c.ghost); }
  if (c.o.start) c.o.start(c.payload);
}

function hitAt(e) {
  const d = doc();
  if (typeof d.elementFromPoint === "function" && typeof e.clientX === "number") { const n = d.elementFromPoint(e.clientX, e.clientY); if (n) return n; }
  return e.target || null;                       // no layout (the tests' small DOM): the event's own target
}

function unmark(c) { if (c.zone) { c.zone.el.classList.remove("dnd-over", "dnd-over--after", "dnd-over--before"); if (c.o.leave) c.o.leave(c.zone.info); } c.zone = null; c.ok = false; c.at = null; }

function move(e) {
  const c = cur; if (!c || (c.id != null && e.pointerId != null && e.pointerId !== c.id)) return;
  if (e.buttons === 0) return cancel();          // the button came up outside the window: the release never reached us
  track(c, e);
}
function track(c, e) {
  const x = e.clientX || 0, y = e.clientY || 0;
  if (!c.on) { if (Math.abs(x - c.x0) + Math.abs(y - c.y0) < THRESHOLD) return; activate(); }
  if (e.preventDefault) e.preventDefault();
  if (c.ghost) c.ghost.style.transform = "translate(" + Math.round(x + 14) + "px," + Math.round(y + 10) + "px)";
  scrollNear(c, x, y);
  const target = hitAt(e), z = target ? zoneAt(target, c.o.group) : null;
  if (!z || !c.zone || z.el !== c.zone.el) unmark(c);
  if (!z) return;
  const r = z.el.getBoundingClientRect ? z.el.getBoundingClientRect() : { top: 0, left: 0, width: 0, height: 0 };
  const after = c.o.axis === "x" ? x > r.left + r.width / 2 : y > r.top + r.height / 2;
  const at = { after, target, clientX: x, clientY: y, el: z.el };
  const ok = c.o.accept ? !!c.o.accept(z.info, c.payload, at) : z.info !== c.payload;
  c.zone = z; c.ok = ok; c.at = at;
  z.el.classList.toggle("dnd-over", ok); z.el.classList.toggle("dnd-over--after", ok && after); z.el.classList.toggle("dnd-over--before", ok && !after);
}

// Near the top or bottom edge of the scroller, keep scrolling while the pointer stays there (a long project list).
function scrollNear(c, x, y) {
  const s = c.o.scroller ? c.o.scroller() : null;
  clearInterval(c.timer); c.timer = 0;
  if (!s || !s.getBoundingClientRect) return;
  const r = s.getBoundingClientRect(), dy = y < r.top + EDGE ? -STEP : y > r.bottom - EDGE ? STEP : 0;
  if (!dy || x < r.left || x > r.right) return;
  c.timer = setInterval(() => { if (cur !== c) return clearInterval(c.timer); s.scrollTop += dy; }, 30);
}

function finish() {
  const c = cur; if (!c) return null;
  cur = null; clearInterval(c.timer);
  off("pointermove", move, true); off("pointerup", up, true); off("pointercancel", cancel, true); off("keydown", key, true);
  if (typeof globalThis.removeEventListener === "function") globalThis.removeEventListener("blur", cancel);
  if (!c.on) return c;
  unmarkQuiet(c); c.el.classList.remove("dnd-src");
  const root = doc().documentElement; if (root && root.classList) root.classList.remove("dnd-on");
  if (c.ghost) c.ghost.remove();
  // the release after a real drag must not also click what it started on (a project's fold button, a tab)
  const d = doc(), eat = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
  d.addEventListener("click", eat, true); setTimeout(() => d.removeEventListener("click", eat, true), 0);
  return c;
}
function unmarkQuiet(c) { if (c.zone) c.zone.el.classList.remove("dnd-over", "dnd-over--after", "dnd-over--before"); }

function up(e) {
  const c0 = cur; if (!c0 || (c0.id != null && e.pointerId != null && e.pointerId !== c0.id)) return;
  if (c0.on) track(c0, e);                       // the release point decides, not the last move
  const c = finish(); if (!c || !c.on) return;
  const hit = c.ok && c.zone ? c.zone : null;
  if (hit && c.o.drop) c.o.drop(hit.info, c.payload, c.at);
  if (c.o.leave && c.zone) c.o.leave(c.zone.info);
  if (c.o.end) c.o.end(!!hit);
}
function cancel() { const c = finish(); if (c && c.on) { if (c.o.leave && c.zone) c.o.leave(c.zone.info); if (c.o.end) c.o.end(false); } }
function key(e) { if (e.key === "Escape" && cur) { if (cur.on && e.preventDefault) e.preventDefault(); cancel(); } }
