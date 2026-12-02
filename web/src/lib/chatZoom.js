// Zoom of one chat (ui/termView.js): its Chat tab and its Terminal tab each have a level from 50% to 200% in 10% steps, kept per chat in this browser.
// Pure (no DOM), so node tests it (test/chat-zoom.test.js). Ctrl or Cmd with + - 0 and Ctrl with the mouse wheel are the keys, as in a browser or Windows Terminal.
export const MIN = 0.5, MAX = 2, STEP = 0.1;
export const ZOOM_KEY = "byx.v2.zoom";
const KEEP = 200;      // the newest 200 chats are remembered (the same cap as lib/loginsData.js)

const snap = (n) => Math.round(n * 10) / 10;
/** A level on the 10% grid inside 50%..200%; anything that is not a number counts as 100%. */
export const clampLevel = (n) => { const x = Number(n); return Number.isFinite(x) ? snap(Math.min(MAX, Math.max(MIN, x))) : 1; };
/** One step in (dir > 0) or out (dir < 0): clamped, and snapped so 1.1 + 0.1 is 1.2 and not 1.2000000000000002. */
export const step = (level, dir) => clampLevel(clampLevel(level) + (dir > 0 ? STEP : dir < 0 ? -STEP : 0));
/** The new level for an action: "in", "out" or "reset" (an unknown action changes nothing). */
export const apply = (level, action) => (action === "in" ? step(level, 1) : action === "out" ? step(level, -1) : action === "reset" ? 1 : clampLevel(level));
/** "130%" */
export const pct = (level) => Math.round(clampLevel(level) * 100) + "%";

/** "in", "out", "reset" or null for a key event. Ctrl or Cmd; Ctrl+Alt is AltGr (a character), the same rule as lib/desktopGuard.js. The numpad works by its code. */
export function zoomKey(e) {
  if (!e || !(e.ctrlKey || e.metaKey) || e.altKey) return null;
  const c = e.code, k = e.key;
  if (c === "NumpadAdd") return "in";
  if (c === "NumpadSubtract") return "out";
  if (c === "Numpad0") return "reset";
  if (k === "+" || k === "=") return "in";
  if (k === "-" || k === "_") return "out";
  if (k === "0") return "reset";
  return null;
}

/** "in" (wheel up), "out" (wheel down) or null, for Ctrl and the wheel. A trackpad pinch arrives as the same event. */
export function zoomWheel(e) {
  if (!e || !e.ctrlKey || !e.deltaY) return null;
  return e.deltaY < 0 ? "in" : "out";
}

/**
 * Wraps xterm's custom key handler: a zoom key zooms (once, on keydown) and is kept from the terminal on every event type, so the CLI gets no character for it
 * (Ctrl+- is Ctrl+_, undo, in a shell). Every other key goes to inner(e).
 */
export function zoomKeyHandler(inner, onZoom) {
  return (e) => {
    const a = zoomKey(e);
    if (!a) return inner(e);
    if (e.type === "keydown") { if (e.preventDefault) e.preventDefault(); onZoom(a); }
    return false;
  };
}

const defaultStorage = () => { try { return globalThis.localStorage || null; } catch { return null; } };

/**
 * The levels of every chat: get(id) -> { chat, term } (100% each unless set), set(id, "chat" | "term", level). Kept in storage under ZOOM_KEY as
 * [[id, chat, term], ...] oldest first (an array, so a numeric-looking id keeps its place); a level of 100% is not stored, the newest 200 chats stay.
 * Storage that is missing, blocked or full keeps the levels in memory until the page is reloaded.
 */
export function createZoomStore(storage = defaultStorage()) {
  let mem = [], failed = false;
  const clean = (v) => (Array.isArray(v) ? v.filter((r) => Array.isArray(r) && r.length >= 2 && r[0] != null).map((r) => [String(r[0]), clampLevel(r[1]), clampLevel(r[2])]) : []);
  function read() {
    if (failed || !storage) return mem;
    try { const raw = storage.getItem(ZOOM_KEY); if (raw != null) return clean(JSON.parse(raw)); } catch { /* blocked, or not JSON */ }
    return mem;
  }
  return {
    get(id) { const r = read().find((x) => x[0] === String(id)); return r ? { chat: r[1], term: r[2] } : { chat: 1, term: 1 }; },
    set(id, which, level) {
      if (which !== "chat" && which !== "term") return;
      id = String(id);
      const list = read().filter((x) => x[0] !== id), old = read().find((x) => x[0] === id) || [id, 1, 1];
      const row = [id, old[1], old[2]]; row[which === "chat" ? 1 : 2] = clampLevel(level);
      if (row[1] !== 1 || row[2] !== 1) list.push(row);
      mem = list.slice(-KEEP);
      if (!storage || failed) return;
      try { storage.setItem(ZOOM_KEY, JSON.stringify(mem)); } catch { failed = true; }      // full or off: kept for this page only
    },
  };
}
