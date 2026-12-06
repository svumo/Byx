// Zoom of one chat (ui/termView.js): its Chat tab and its Terminal tab each have a level from 50% to 200% in 10% steps, kept per chat in this browser.
// The levels, keys and store are pure (createZoomKeys alone listens, on the document of the elements it is given), so node tests it (test/chat-zoom.test.js).
// Ctrl or Cmd with + - 0 and Ctrl with the mouse wheel are the keys, as in a browser or Windows Terminal.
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

/** "in", "out", "reset" or null for a key event. Ctrl or Cmd; Ctrl+Alt is AltGr (a character), the same rule as lib/desktopGuard.js. The numpad works by its code.
 * Ctrl+_ (Ctrl+Shift+-) is not zoom: it is undo in a shell and in readline, so it goes to the terminal. */
export function zoomKey(e) {
  if (!e || !(e.ctrlKey || e.metaKey) || e.altKey) return null;
  const c = e.code, k = e.key;
  if (c === "NumpadAdd") return "in";
  if (c === "NumpadSubtract") return "out";
  if (c === "Numpad0") return "reset";
  if (k === "+" || k === "=") return "in";
  if (k === "-") return "out";
  if (k === "0") return "reset";
  return null;
}

/** "in" (wheel up), "out" (wheel down) or null, for Ctrl and the wheel. A trackpad pinch arrives as the same event. */
export function zoomWheel(e) {
  if (!e || !e.ctrlKey || !e.deltaY) return null;
  return e.deltaY < 0 ? "in" : "out";
}

/**
 * Wraps xterm's custom key handler: a zoom key zooms (once, on keydown) and is kept from the terminal on every event type, so the CLI gets no character for it.
 * Every other key goes to inner(e).
 */
export function zoomKeyHandler(inner, onZoom) {
  return (e) => {
    const a = zoomKey(e);
    if (!a) return inner(e);
    if (e.type === "keydown") { if (e.preventDefault) e.preventDefault(); onZoom(a); }
    return false;
  };
}

/** Which chat a zoom key acts on: the one with the keyboard focus, else the one under the pointer, else none (the browser zooms the page as usual). */
export const pickZoomTarget = (focusChat, hoverChat) => focusChat || hoverChat || null;

/**
 * The zoom keys for every chat on the page: one keydown listener on the document (capture phase, so xterm.js never sends the key) however many chat views there
 * are (a split window has several), and pointerover follows the chat under the pointer. add(root, { ready(), zoom(action) }): root is a chat's element,
 * ready() says it shows a chat now, zoom() gets "in", "out" or "reset". Only the chosen chat zooms, and only then is the key kept from the page.
 */
export function createZoomKeys() {
  const chats = new Map(), listening = new WeakSet();
  let hover = null;      // the chat element the pointer is over
  const chatOf = (node) => { if (node) for (const root of chats.keys()) if (root.contains(node)) return root; return null; };
  const ready = (root) => (root && chats.get(root).ready() ? root : null);
  function listen(doc) {
    doc.addEventListener("keydown", (e) => {
      const a = zoomKey(e); if (!a) return;
      const root = pickZoomTarget(ready(chatOf(doc.activeElement)), ready(hover)); if (!root) return;
      e.preventDefault(); e.stopPropagation(); chats.get(root).zoom(a);
    }, true);
    doc.addEventListener("pointerover", (e) => { hover = chatOf(e.target); }, true);
    doc.addEventListener("pointerout", (e) => { if (!e.relatedTarget) hover = null; }, true);      // the pointer left the window
  }
  return {
    add(root, chat) {
      chats.set(root, chat);
      const doc = root.ownerDocument;
      if (!listening.has(doc)) { listening.add(doc); listen(doc); }
    },
  };
}

const defaultStorage = () => { try { return globalThis.localStorage || null; } catch { return null; } };

/**
 * The levels of every chat: get(key, createdAt) -> { chat, term } (100% each unless set), set(key, { chat?, term? }, createdAt). The key is the chat's id, or
 * "<machine>~<id>" for a chat on a Linked Server. Kept in storage under ZOOM_KEY as [[key, chat, term, createdAt], ...] oldest first (an array, so a
 * numeric-looking id keeps its place); a level of 100% is not stored, the newest 200 chats stay. Ids are reused, so a row whose createdAt differs from the one
 * asked for belongs to an earlier chat and reads as 100%. A row without a stamp, or a caller without one, is taken as the same chat.
 * Storage that is missing, blocked or full keeps the levels in memory until the page is reloaded.
 */
export function createZoomStore(storage = defaultStorage()) {
  let mem = [], failed = false;
  const stampOf = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
  const rowOf = (key, chat, term, createdAt) => (createdAt ? [key, chat, term, createdAt] : [key, chat, term]);
  const clean = (v) => (Array.isArray(v) ? v.filter((r) => Array.isArray(r) && r.length >= 2 && r[0] != null).map((r) => rowOf(String(r[0]), clampLevel(r[1]), clampLevel(r[2]), stampOf(r[3]))) : []);
  function read() {
    if (failed || !storage) return mem;
    try { const raw = storage.getItem(ZOOM_KEY); if (raw != null) return clean(JSON.parse(raw)); } catch { /* blocked, or not JSON */ }
    return mem;
  }
  /** The row of this chat in list: not the one an earlier chat left under the same key. */
  const rowFor = (list, key, createdAt) => list.find((r) => r[0] === key && !(r[3] && stampOf(createdAt) && r[3] !== createdAt));
  return {
    get(key, createdAt) { const r = rowFor(read(), String(key), createdAt); return r ? { chat: r[1], term: r[2] } : { chat: 1, term: 1 }; },
    set(key, levels, createdAt) {
      key = String(key);
      const all = read(), old = rowFor(all, key, createdAt) || [key, 1, 1];
      const pick = (which, was) => (levels && levels[which] !== undefined ? clampLevel(levels[which]) : was);
      const row = rowOf(key, pick("chat", old[1]), pick("term", old[2]), stampOf(createdAt) || old[3] || 0);
      const list = all.filter((r) => r[0] !== key);
      if (row[1] !== 1 || row[2] !== 1) list.push(row);
      mem = list.slice(-KEEP);
      if (!storage || failed) return;
      try { storage.setItem(ZOOM_KEY, JSON.stringify(mem)); } catch { failed = true; }      // full or off: kept for this page only
    },
  };
}
