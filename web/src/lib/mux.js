// The multiplexer: several chats open at once, in windows. Pure state and layout rules (unit-tested in node); ui/mux.js draws it.
// A window holds one or more chats as tabs (like browser tabs): one is showing, the others wait behind their tab. A chat is in one window only.
// State: { ids: [the chat showing in each window, in window order], groups: [{ u: window key, chats: [its chats, tab order], active }] (parallel to ids),
//          focus: the chat of the window the route points at, mode: "auto" | "cols" | "rows", tabs: { chat id: panel tab } }.
// Saved per browser (localStorage). Two or more windows (or one window with two or more chats) = the split view; fewer = the normal single chat.
import { isTermId } from "./termData.js";

export const MUX_MAX = 4;          // windows
export const TAB_MAX = 8;          // chats in one window
export const MUX_MODES = ["auto", "cols", "rows"];
export const MUX_MODE_LABEL = { auto: "Auto grid", cols: "Side by side", rows: "Stacked" };
/** The tabs of one window: the chat itself, then what the side panel offers (each one a full tab here, not a cramped panel). */
export const WIN_TABS = [["chat", "Chat"], ["context", "Context"], ["web", "Browser"], ["terminals", "Terminals"], ["files", "Files"], ["process", "Process"]];
const TAB_IDS = WIN_TABS.map((t) => t[0]);

export const emptyMux = () => ({ ids: [], groups: [], focus: "", mode: "auto", tabs: {} });

const grp = (id, u) => ({ u: u || id, chats: [id], active: id });
/** The windows of a state. A state that only has ids (an older save, a hand-made one) gets one chat per window. */
export function groupsOf(m) {
  const g = m && m.groups;
  if (Array.isArray(g) && g.length === m.ids.length && g.every((x, i) => x && x.active === m.ids[i] && Array.isArray(x.chats) && x.chats.includes(x.active))) return g;
  return (m && m.ids ? m.ids : []).map((id) => grp(id));
}
/** Every chat that is open in some window, showing or waiting behind a tab. */
export const allIds = (m) => groupsOf(m).flatMap((g) => g.chats);
const findGroup = (gs, id) => gs.findIndex((g) => g.chats.includes(id));
const copyG = (gs) => gs.map((g) => ({ ...g, chats: g.chats.slice() }));
const freshU = (gs, id) => { let u = id; while (gs.some((g) => g.u === u)) u += "+"; return u; };
/** The state with these windows: ids follow the groups, focus stays on a showing chat, panel tabs are kept only for open chats. */
function build(m, groups, over = {}) {
  groups = groups.filter((g) => g.chats.length);
  const ids = groups.map((g) => g.active), focus = over.focus !== undefined ? over.focus : m.focus, open = groups.flatMap((g) => g.chats);
  const tabs = Object.fromEntries(Object.entries(over.tabs || m.tabs || {}).filter(([k]) => open.includes(k)));
  return { ...m, ...over, groups, ids, focus: ids.includes(focus) ? focus : ids[0] || "", tabs };
}
export const endSplit = (m) => ({ ...m, ids: [], groups: [], focus: "", tabs: {} });

/** The saved text -> a valid state (unknown ids, duplicates and extra windows or tabs are dropped; an older save of just ids still reads). */
export function readMux(raw) {
  let v = {}; try { v = JSON.parse(raw); } catch { /* nothing saved */ }
  if (!v || typeof v !== "object") v = {};
  const seen = new Set(), groups = [];
  const take = (chats, active, u) => {
    const cs = []; for (const x of Array.isArray(chats) ? chats : []) if (typeof x === "string" && isTermId(x) && !seen.has(x) && cs.length < TAB_MAX) { seen.add(x); cs.push(x); }
    if (!cs.length) return null;
    return { u: freshU(groups, typeof u === "string" && u ? u.slice(0, 40) : cs[0]), chats: cs, active: cs.includes(active) ? active : cs[0] };
  };
  if (Array.isArray(v.groups)) { for (const g of v.groups) { if (groups.length >= MUX_MAX) break; const x = g && typeof g === "object" ? take(g.chats, g.active, g.u) : null; if (x) groups.push(x); } }
  else for (const id of Array.isArray(v.ids) ? v.ids : []) { if (groups.length >= MUX_MAX) break; const x = take([id], id); if (x) groups.push(x); }
  const ids = groups.map((g) => g.active), open = groups.flatMap((g) => g.chats);
  const tabs = {}; if (v.tabs && typeof v.tabs === "object") for (const id of open) if (TAB_IDS.includes(v.tabs[id])) tabs[id] = v.tabs[id];
  return { ids, groups, focus: ids.includes(v.focus) ? v.focus : ids[0] || "", mode: MUX_MODES.includes(v.mode) ? v.mode : "auto", tabs };
}
export const saveMux = (m) => JSON.stringify({ ids: m.ids, groups: groupsOf(m).map((g) => ({ u: g.u, chats: g.chats, active: g.active })), focus: m.focus, mode: m.mode, tabs: m.tabs });

/** The split view is showing: two or more windows, or one window with two or more chats behind tabs. */
export function isMulti(m) { if (!m) return false; const gs = groupsOf(m); return gs.length >= 2 || (gs.length === 1 && gs[0].chats.length >= 2); }
export const tabOf = (m, id) => (m.tabs && TAB_IDS.includes(m.tabs[id]) ? m.tabs[id] : "chat");
export const setTab = (m, id, tab) => (!allIds(m).includes(id) || !TAB_IDS.includes(tab) || tabOf(m, id) === tab ? m : { ...m, tabs: { ...m.tabs, [id]: tab } });

/**
 * Open `id` in a window of its own beside what is open. `current` is the chat the page shows now (it becomes the first window when nothing is split yet).
 * Already open (in any window, showing or behind a tab): only that tab comes forward and takes focus. All windows taken: the chat becomes a tab of the focused window.
 */
export function open(m, id, current = "") {
  if (!isTermId(id)) return m;
  if (!isMulti(m) && id === current) return m;
  const gs = isMulti(m) ? copyG(groupsOf(m)) : isTermId(current) && current !== id ? [grp(current)] : [];
  const have = findGroup(gs, id);
  if (have >= 0) { gs[have].active = id; return build(m, gs, { focus: id }); }
  if (gs.length >= MUX_MAX) return addTab(m, id, m.focus);
  gs.push(grp(id, freshU(gs, id)));
  return build(m, gs, { focus: id });
}

/** Put `id` behind a new tab of the window that holds `toId` (the focused window by default) and show it. An open chat just comes forward. A full window gives up its showing chat. */
export function addTab(m, id, toId = m.focus) {
  if (!isTermId(id) || !isMulti(m)) return m;
  const gs = copyG(groupsOf(m)), have = findGroup(gs, id);
  if (have >= 0) { if (gs[have].active === id && m.focus === id) return m; gs[have].active = id; return build(m, gs, { focus: id }); }
  const gi = findGroup(gs, toId); if (gi < 0) return m;
  const g = gs[gi];
  if (g.chats.length >= TAB_MAX) g.chats[g.chats.indexOf(g.active)] = id; else g.chats.push(id);
  g.active = id;
  return build(m, gs, { focus: id });
}

/** Bring an open chat's tab forward in its window. */
export function activate(m, id) {
  const gs = copyG(groupsOf(m)), gi = findGroup(gs, id);
  if (gi < 0 || (gs[gi].active === id && m.focus === id)) return m;
  gs[gi].active = id; return build(m, gs, { focus: id });
}

/** Close a whole window (every tab in it). Fewer than two windows left (and no window with two chats) ends the split view (ids = [], the survivor is returned as `last`). */
export function close(m, id) {
  const gs = groupsOf(m), gi = findGroup(gs, id);
  if (gi < 0) return { mux: m, last: "" };
  const rest = gs.filter((_, i) => i !== gi);
  if (!(rest.length >= 2 || (rest.length === 1 && rest[0].chats.length >= 2))) return { mux: endSplit(m), last: rest[0] ? rest[0].active : "" };
  const focus = gs[gi].chats.includes(m.focus) ? rest[Math.min(gi, rest.length - 1)].active : m.focus;
  return { mux: build(m, rest, { focus }), last: focus };
}

/** Close one tab. The last tab of a window closes the window. A neighbour tab comes forward when the showing one is closed. */
export function closeTab(m, id) {
  const gs = copyG(groupsOf(m)), gi = findGroup(gs, id);
  if (gi < 0) return { mux: m, last: "" };
  const g = gs[gi];
  if (g.chats.length < 2) return close(m, id);
  const at = g.chats.indexOf(id); g.chats.splice(at, 1);
  if (g.active === id) g.active = g.chats[Math.min(at, g.chats.length - 1)];
  const next = build(m, gs, { focus: m.focus === id ? g.active : m.focus });
  if (!isMulti(next)) return { mux: endSplit(next), last: next.focus };
  return { mux: next, last: next.focus };
}

/** Chats whose terminal no longer exists are closed. -> { mux, last } like close(). */
export function prune(m, live) {
  let cur = m, last = "";
  for (const id of allIds(m)) if (!live.includes(id) && allIds(cur).includes(id)) { const r = closeTab(cur, id); cur = r.mux; last = r.last; if (!isMulti(cur)) break; }
  return { mux: cur, last };
}

/** Drag and drop: move the window that holds `id` so it sits directly before the window that holds `beforeId` (null = last). */
export function move(m, id, beforeId) {
  const gs = groupsOf(m), from = findGroup(gs, id);
  if (id === beforeId || from < 0) return m;
  const target = beforeId == null ? -1 : findGroup(gs, beforeId);
  if (target === from) return m;
  const moved = gs[from], rest = gs.filter((_, i) => i !== from), at = beforeId == null || target < 0 ? rest.length : rest.indexOf(gs[target]);
  rest.splice(at, 0, moved);
  return rest.map((g) => g.u).join() === gs.map((g) => g.u).join() ? m : build(m, rest);
}

/** The page's route now points at `routeId`. An open chat (showing or behind a tab): it comes forward and takes focus. Another chat while split: it opens as a new tab of the focused window. */
export function follow(m, routeId) {
  if (!isMulti(m) || !isTermId(routeId)) return m;
  return addTab(m, routeId, m.focus);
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
