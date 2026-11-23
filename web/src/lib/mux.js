// The multiplexer: several chats open at once, one window each. Pure state and layout rules (unit-tested in node); ui/mux.js draws it.
// State: { ids: [terminal ids in window order], focus: the id of the window the route points at, mode: "auto" | "cols" | "rows", tabs: { id: tab } }.
// Saved per browser (localStorage). Two or more ids = the split view; fewer = the normal single chat.
import { isTermId } from "./termData.js";

export const MUX_MAX = 4;
export const MUX_MODES = ["auto", "cols", "rows"];
export const MUX_MODE_LABEL = { auto: "Auto grid", cols: "Side by side", rows: "Stacked" };
/** The tabs of one window: the chat itself, then what the side panel offers (each one a full tab here, not a cramped panel). */
export const WIN_TABS = [["chat", "Chat"], ["context", "Context"], ["web", "Browser"], ["terminals", "Terminals"], ["files", "Files"], ["process", "Process"]];
const TAB_IDS = WIN_TABS.map((t) => t[0]);

export const emptyMux = () => ({ ids: [], focus: "", mode: "auto", tabs: {} });

/** The saved text -> a valid state (unknown ids, duplicates and extra windows are dropped). */
export function readMux(raw) {
  let v = {}; try { v = JSON.parse(raw); } catch { /* nothing saved */ }
  if (!v || typeof v !== "object") v = {};
  const ids = []; for (const x of Array.isArray(v.ids) ? v.ids : []) if (typeof x === "string" && isTermId(x) && !ids.includes(x) && ids.length < MUX_MAX) ids.push(x);
  const tabs = {}; if (v.tabs && typeof v.tabs === "object") for (const id of ids) if (TAB_IDS.includes(v.tabs[id])) tabs[id] = v.tabs[id];
  return { ids, focus: ids.includes(v.focus) ? v.focus : ids[0] || "", mode: MUX_MODES.includes(v.mode) ? v.mode : "auto", tabs };
}
export const saveMux = (m) => JSON.stringify({ ids: m.ids, focus: m.focus, mode: m.mode, tabs: m.tabs });

/** Two or more windows: the split view is showing. */
export const isMulti = (m) => !!m && m.ids.length >= 2;
export const tabOf = (m, id) => (m.tabs && TAB_IDS.includes(m.tabs[id]) ? m.tabs[id] : "chat");
export const setTab = (m, id, tab) => (!m.ids.includes(id) || !TAB_IDS.includes(tab) || tabOf(m, id) === tab ? m : { ...m, tabs: { ...m.tabs, [id]: tab } });

/**
 * Open `id` beside what is open. `current` is the chat the page shows now (it becomes the first window when nothing is split yet).
 * Already open: only focus moves. All windows taken: the new chat replaces the focused window.
 */
export function open(m, id, current = "") {
  if (!isTermId(id)) return m;
  if (!isMulti(m) && id === current) return m;
  let ids = isMulti(m) ? m.ids.slice() : isTermId(current) && current !== id ? [current] : [];
  if (ids.includes(id)) return { ...m, ids, focus: id };
  if (ids.length >= MUX_MAX) { const at = Math.max(0, ids.indexOf(m.focus)); ids[at] = id; return { ...m, ids, focus: id, tabs: dropTab(m.tabs, ids) }; }
  ids.push(id);
  return { ...m, ids, focus: id };
}
const dropTab = (tabs, ids) => Object.fromEntries(Object.entries(tabs || {}).filter(([k]) => ids.includes(k)));

/** Close one window. Fewer than two left ends the split view (ids = [], the survivor is returned as `last` for the page to show). */
export function close(m, id) {
  if (!m.ids.includes(id)) return { mux: m, last: "" };
  const at = m.ids.indexOf(id), ids = m.ids.filter((x) => x !== id);
  if (ids.length < 2) return { mux: { ...m, ids: [], focus: "", tabs: {} }, last: ids[0] || "" };
  const focus = m.focus === id ? ids[Math.min(at, ids.length - 1)] : m.focus;
  return { mux: { ...m, ids, focus, tabs: dropTab(m.tabs, ids) }, last: focus };
}

/** Windows whose terminal no longer exists are closed. -> { mux, last } like close(). */
export function prune(m, live) {
  let cur = m, last = "";
  for (const id of m.ids) if (!live.includes(id) && cur.ids.includes(id)) { const r = close(cur, id); cur = r.mux; last = r.last; if (!isMulti(cur)) break; }
  return { mux: cur, last };
}

/** Drag and drop: move `id` so it sits directly before `beforeId` (null = last). */
export function move(m, id, beforeId) {
  if (id === beforeId || !m.ids.includes(id)) return m;
  const rest = m.ids.filter((x) => x !== id), at = beforeId == null ? rest.length : rest.indexOf(beforeId);
  rest.splice(at < 0 ? rest.length : at, 0, id);
  return rest.join() === m.ids.join() ? m : { ...m, ids: rest };
}

/** The page's route now points at `routeId`. An open window: focus it. Another chat while split: it takes the focused window (like picking a chat in a tmux pane). */
export function follow(m, routeId) {
  if (!isMulti(m) || !isTermId(routeId)) return m;
  if (m.ids.includes(routeId)) return m.focus === routeId ? m : { ...m, focus: routeId };
  const at = Math.max(0, m.ids.indexOf(m.focus)), ids = m.ids.slice(); ids[at] = routeId;
  return { ...m, ids, focus: routeId, tabs: dropTab(m.tabs, ids) };
}

/** Rows and columns for n windows. auto: up to three side by side, four as two by two. */
export function gridFor(n, mode = "auto") {
  n = Math.max(1, Math.min(MUX_MAX, n | 0));
  if (mode === "rows") return { cols: 1, rows: n };
  if (mode === "cols" || n <= 3) return { cols: n, rows: 1 };
  return { cols: 2, rows: 2 };
}

/** Where a dropped window goes: `over` is the window under the pointer, `after` is true in its right half. -> the id to put it before (null = last). */
export function dropBefore(ids, over, after) {
  const at = ids.indexOf(over); if (at < 0) return null;
  return after ? ids[at + 1] ?? null : over;
}
