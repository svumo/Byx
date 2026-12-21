// The multiplexer: several chats open at once, in windows. Pure state and layout rules (unit-tested in node); ui/mux.js draws it.
// A window holds one or more chats as tabs (like browser tabs): one is showing, the others wait behind their tab. A chat is in one window only.
// State: { ids: [the chat showing in each window, in window order], groups: [{ u: window key, chats: [its chats, tab order], active }] (parallel to ids),
//          focus: the chat of the window the route points at, tree: the layout (see layoutOf), tabs: { chat id: panel tab } }.
// Saved per browser (localStorage). Two or more windows (or one window with two or more chats) = the split view; fewer = the normal single chat.
import { isTermId } from "./termData.js";
import { isRemoteId } from "./machines.js";
import { statusOf, relTime, baseName } from "./group.js";
import { chatProject, projName, projColor } from "./projColor.js";
import { accountColor } from "./accounts.js";

// A chat a window can hold: a terminal on this computer, or a chat on a Linked Server (lib/machines.js remoteId; only kept while Server switching is on: app.js prunes the rest).
const isChatId = (id) => isTermId(id) || isRemoteId(id) || !!panelOf(id);

// ---- Panel windows (owner feedback 2026-11-29): a panel tab (Context, Browser, Terminals, Files, Process) dragged out of a split window's tab row opens as a window
// of its own, the way a details panel tab opens as its own pane in one chat. Such a window holds a panel ref "<chat id>:<tab>" in place of a chat: it moves, merges,
// closes and saves like any chat tab (every rule below takes it), shows only that panel of its chat, and goes when its chat goes or the chat hides that tab (prune).
// Only a terminal chat on this computer has panels (a Linked Server's chat shows its Chat tab only).
const PANEL_RE = /^(t\d{1,8}):(context|web|terminals|files|process)$/;
/** The ref of chat `id`'s panel `tab` as a window holds it, or "" when that chat has no such panel. */
export const panelRef = (id, tab) => (PANEL_RE.test(id + ":" + tab) ? id + ":" + tab : "");
/** A panel ref -> { id: its chat, tab }; anything else -> null. A window saved on the old Process tab shows the Overview, whose end it now is. */
export function panelOf(ref) { const x = typeof ref === "string" ? PANEL_RE.exec(ref) : null; return x ? { id: x[1], tab: x[2] === "process" ? "context" : x[2] } : null; }
/** The chat a window entry stands for: a panel ref's chat, else the id itself (what the page's route names). */
export const chatOf = (id) => { const p = panelOf(id); return p ? p.id : id; };

export const MUX_MAX = 4;          // windows
export const TAB_MAX = 8;          // chats in one window
/** The tabs of one window: the chat itself, then what the side panel offers (each one a full tab here, not a cramped panel). */
export const WIN_TABS = [["chat", "Chat"], ["context", "Overview"], ["web", "Browser"], ["terminals", "Chats"], ["files", "Files"]];      // the old Process tab is the end of the Overview
const TAB_IDS = WIN_TABS.map((t) => t[0]);

export const emptyMux = () => ({ ids: [], groups: [], focus: "", tree: null, tabs: {}, preview: "" });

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
export const endSplit = (m) => ({ ...m, ids: [], groups: [], focus: "", tree: null, tabs: {} });

/** The saved text -> a valid state (unknown ids, duplicates and extra windows or tabs are dropped; an older save of just ids still reads). */
export function readMux(raw) {
  let v = {}; try { v = JSON.parse(raw); } catch { /* nothing saved */ }
  if (!v || typeof v !== "object") v = {};
  const seen = new Set(), groups = [];
  const take = (chats, active, u) => {
    const cs = []; for (const x of Array.isArray(chats) ? chats : []) if (typeof x === "string" && isChatId(x) && !seen.has(x) && cs.length < TAB_MAX) { seen.add(x); cs.push(x); }
    if (!cs.length) return null;
    return { u: freshU(groups, typeof u === "string" && u ? u.slice(0, 40) : cs[0]), chats: cs, active: cs.includes(active) ? active : cs[0] };
  };
  if (Array.isArray(v.groups)) { for (const g of v.groups) { if (groups.length >= MUX_MAX) break; const x = g && typeof g === "object" ? take(g.chats, g.active, g.u) : null; if (x) groups.push(x); } }
  else for (const id of Array.isArray(v.ids) ? v.ids : []) { if (groups.length >= MUX_MAX) break; const x = take([id], id); if (x) groups.push(x); }
  const ids = groups.map((g) => g.active), open = groups.flatMap((g) => g.chats);
  const tabs = {}; if (v.tabs && typeof v.tabs === "object") for (const id of open) if (TAB_IDS.includes(v.tabs[id])) tabs[id] = v.tabs[id];
  const tree = v.tree != null && groups.length ? clean(v.tree, new Set(groups.map((g) => g.u)), new Set()) : null;
  const preview = typeof v.preview === "string" && (open.includes(v.preview) || (!open.length && isChatId(v.preview))) ? v.preview : "";
  return { ids, groups, focus: ids.includes(v.focus) ? v.focus : ids[0] || "", tree, tabs, preview };
}
const savedOf = (m) => ({ ids: m.ids, groups: groupsOf(m).map((g) => ({ u: g.u, chats: g.chats, active: g.active })), focus: m.focus, tree: m.tree ? layoutOf(m) : null, tabs: m.tabs, preview: m.preview || "" });
export const saveMux = (m) => JSON.stringify(savedOf(m));
// What several browsers of one login share (lib/tabsSync.js): the saved state without the window sizes, which stay per browser.
const unsized = (n) => (n && typeof n === "object" && Array.isArray(n.k) ? { d: n.d, k: n.k.map(unsized) } : n);
export const shareMux = (m) => { const v = savedOf(m); return JSON.stringify({ ...v, tree: unsized(v.tree) }); };
/** The shared text from another browser -> a state; if its windows are laid out the way ours already are, our own sizes are kept. */
export function adoptShared(local, raw) {
  const next = readMux(raw);
  return local && local.tree && next.tree && JSON.stringify(unsized(layoutOf(local))) === JSON.stringify(unsized(layoutOf(next))) ? { ...next, tree: local.tree } : next;
}

/** The split view is showing: two or more windows, or one window with two or more chats behind tabs. */
export function isMulti(m) { if (!m) return false; const gs = groupsOf(m); return gs.length >= 2 || (gs.length === 1 && gs[0].chats.length >= 2); }
export const tabOf = (m, id) => { const p = panelOf(id); if (p) return p.tab; return m.tabs && TAB_IDS.includes(m.tabs[id]) ? m.tabs[id] : "chat"; };      // a panel window always shows its panel
export const setTab = (m, id, tab) => (!allIds(m).includes(id) || panelOf(id) || !TAB_IDS.includes(tab) || tabOf(m, id) === tab ? m : { ...m, tabs: { ...m.tabs, [id]: tab } });

/**
 * Open `id` in a window of its own beside what is open. `current` is the chat the page shows now (it becomes the first window when nothing is split yet).
 * Already open (in any window, showing or behind a tab): only that tab comes forward and takes focus. All windows taken: the chat becomes a tab of the focused window.
 */
export function open(m, id, current = "") {
  if (!isChatId(id)) return m;
  if (!isMulti(m) && id === current) return m;
  const gs = isMulti(m) ? copyG(groupsOf(m)) : isChatId(current) && current !== id ? [grp(current)] : [];
  const have = findGroup(gs, id);
  if (have >= 0) { gs[have].active = id; return build(m, gs, { focus: id }); }
  if (gs.length >= MUX_MAX) return addTab(m, id, m.focus);
  gs.push(grp(id, freshU(gs, id)));
  return build(m, gs, { focus: id });
}

/** Put `id` behind a new tab of the window that holds `toId` (the focused window by default) and show it. An open chat just comes forward. A full window gives up its showing chat. */
export function addTab(m, id, toId = m.focus) {
  if (!isChatId(id) || !isMulti(m)) return m;
  const gs = copyG(groupsOf(m)), have = findGroup(gs, id);
  if (have >= 0) { if (gs[have].active === id && m.focus === id) return m; gs[have].active = id; return build(m, gs, { focus: id }); }
  const gi = findGroup(gs, toId); if (gi < 0) return m;
  const g = gs[gi];
  if (g.chats.length >= TAB_MAX) g.chats[g.chats.indexOf(g.active)] = id; else g.chats.push(id);
  g.active = id;
  return build(m, gs, { focus: id });
}

/**
 * The tab "+" popover's Open (spec 6.4): `id` as another tab of the window holding `into` (the focused one by default). From one chat on screen (no split yet,
 * `current` is that chat) it makes one window holding both, `id` showing. An open chat just comes forward.
 */
export function openTab(m, id, current = "", into = "") {
  if (!isChatId(id)) return m;
  if (isMulti(m)) return addTab(m, id, into || m.focus);
  if (!isChatId(current) || current === id) return m;
  return build({ ...m, tree: null, tabs: {} }, [{ u: current, chats: [current, id], active: id }], { focus: id });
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

/**
 * Chats whose terminal no longer exists are closed, and so are their panel windows. hiddenOf(chat id): the panel tabs that chat hides (lib/panelTabs.js); a panel
 * window of a hidden tab closes too. -> { mux, last } like close().
 */
export function prune(m, live, hiddenOf = () => []) {
  const gone = (id) => { const p = panelOf(id); return p ? !live.includes(p.id) || hiddenOf(p.id).includes(p.tab) : !live.includes(id); };
  let cur = m, last = "";
  for (const id of allIds(m)) if (gone(id) && allIds(cur).includes(id)) { const r = closeTab(cur, id); cur = r.mux; last = r.last; if (!isMulti(cur)) break; }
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

/**
 * Drag a chat tab onto a window's tab strip: `id` leaves its window and becomes a tab of the window that holds `toId`, placed before the chat `beforeId`
 * (null = last), and shows. The same window reorders it. A window left with no tabs goes away. A full target window refuses (the state is returned as it was).
 */
export function moveTab(m, id, toId, beforeId = null) {
  const gs = copyG(groupsOf(m)), from = findGroup(gs, id), to = findGroup(gs, toId);
  if (from < 0 || to < 0 || id === beforeId) return m;
  if (from !== to && gs[to].chats.length >= TAB_MAX) return m;
  const src = gs[from], at = src.chats.indexOf(id);
  src.chats.splice(at, 1);
  if (src.active === id && src.chats.length) src.active = src.chats[Math.min(at, src.chats.length - 1)];
  const dst = gs[to], bi = beforeId == null ? -1 : dst.chats.indexOf(beforeId);
  dst.chats.splice(bi < 0 ? dst.chats.length : bi, 0, id); dst.active = id;
  const next = build(m, gs, { focus: id });
  return saveMux(next) === saveMux(m) ? m : next;
}

/** Drag a chat tab onto a window's left/right (or top/bottom) half: it leaves its window and opens in a window of its own, before or after the window that holds `nearId`. All windows taken: refused. */
export function splitTab(m, id, nearId, after) {
  const gs = copyG(groupsOf(m)), from = findGroup(gs, id), near = findGroup(gs, nearId);
  if (from < 0 || near < 0) return m;
  if (gs[from].chats.length < 2) return from === near ? m : move(m, id, dropBefore(gs.map((g) => g.active), gs[near].active, after));      // a lone tab: the window itself moves
  if (gs.length >= MUX_MAX) return m;
  const src = gs[from], at = src.chats.indexOf(id);
  src.chats.splice(at, 1);
  if (src.active === id) src.active = src.chats[Math.min(at, src.chats.length - 1)];
  const g = grp(id, freshU(gs, id)), ni = gs.indexOf(gs[near]);
  gs.splice(after ? ni + 1 : ni, 0, g);
  return build(m, gs, { focus: id });
}

/** Drag a window (its grip) onto another window's tab strip: every tab of the one holding `id` joins the one holding `toId`, its showing chat in front. Over the tab limit: refused. */
export function mergeWindow(m, id, toId) {
  const gs = copyG(groupsOf(m)), from = findGroup(gs, id), to = findGroup(gs, toId);
  if (from < 0 || to < 0 || from === to || gs[from].chats.length + gs[to].chats.length > TAB_MAX) return m;
  gs[to].chats.push(...gs[from].chats); gs[to].active = gs[from].active;
  return build(m, gs.filter((_, i) => i !== from), { focus: gs[from].active });
}

/** The page's route now points at `routeId`. An open chat (showing or behind a tab): it comes forward and takes focus. Another chat while split: it opens as a new tab of the focused window. */
export function follow(m, routeId, asPreview = false) {
  if (!isMulti(m) || !isChatId(routeId) || panelOf(routeId)) return m;
  if (panelOf(m.focus) && chatOf(m.focus) === routeId) return m;      // a panel window took focus: the route names its chat, which stays where it is
  const gs = groupsOf(m), open = findGroup(gs, routeId) >= 0;
  // a preview (one click on a chat in the sidebar): it takes the place of the tab still in preview, so clicking down a list does not pile up tabs
  if (asPreview && !open && m.preview && m.preview !== routeId && findGroup(gs, m.preview) >= 0) {
    const g2 = copyG(gs), gi = findGroup(g2, m.preview), g = g2[gi];
    g.chats[g.chats.indexOf(m.preview)] = routeId; g.active = routeId;
    const tabs = { ...m.tabs }; delete tabs[m.preview];
    return build({ ...m, tabs }, g2, { focus: routeId, preview: routeId });
  }
  const next = addTab(m, routeId, m.focus);
  return asPreview && !open ? { ...next, preview: routeId } : next;
}

// ---- Preview (spec: owner's 2026-12 UI pass): one click on a chat opens it in preview, shown with an italic title; the next one click replaces it.
// A double click, typing in it, or Keep makes it a kept chat. Works in one chat (preview = the chat on screen) and in the split (the tab in preview).
/** The chat in preview, if it is still on screen in the split or is the one chat showing (`current`). */
export const previewOf = (m, current = "") => { const p = m && m.preview; if (!p) return ""; return isMulti(m) ? (allIds(m).includes(p) ? p : "") : p === current ? p : ""; };
/** Keep `id`: it is no longer in preview. */
export const keep = (m, id) => (m && m.preview && (!id || m.preview === id) ? { ...m, preview: "" } : m);
/** The one chat on screen changed (no split): it is in preview when one click opened it, else nothing is. */
export const soloPreview = (m, id, asPreview) => { const p = asPreview ? id : ""; return (m.preview || "") === p ? m : { ...m, preview: p }; };

// ---- The layout: a tree the person shapes by dragging (no fixed modes). A leaf is a window key (groups[].u); a node is
// { d: "r" (side by side) | "c" (stacked), k: [children], s: [their sizes, any positive numbers, used as flex weights] }.
const isNode = (n) => !!n && typeof n === "object" && (n.d === "r" || n.d === "c") && Array.isArray(n.k);
const sum = (a) => a.reduce((x, y) => x + y, 0);
/** A tree with only the windows in `want` (each once): empty nodes go, a node with one child becomes that child, a node inside one of its own direction is flattened. null = nothing left. */
function clean(n, want, seen, depth = 0) {
  if (typeof n === "string") { if (!want.has(n) || seen.has(n)) return null; seen.add(n); return n; }
  if (!isNode(n) || depth > 8) return null;
  const ss = Array.isArray(n.s) && n.s.length === n.k.length ? n.s : null, k = [], s = [];
  n.k.forEach((c, i) => {
    const x = clean(c, want, seen, depth + 1); if (x == null) return;
    const sz = ss && Number.isFinite(ss[i]) && ss[i] > 0 ? ss[i] : 1;
    if (isNode(x) && x.d === n.d) { const t = sum(x.s); x.k.forEach((cc, j) => { k.push(cc); s.push(sz * x.s[j] / t); }); }
    else { k.push(x); s.push(sz); }
  });
  if (!k.length) return null;
  if (k.length === 1) return k[0];
  const t = sum(s); return { d: n.d, k, s: s.map((x) => Math.round((x * k.length / t) * 1000) / 1000) };      // sizes kept around 1 each
}
/**
 * The smallest a node of the layout can be, in px: a window is WIN_MIN (split.css .mwin min-width and min-height), a row adds its children's widths and the
 * 6 px lines between them (and takes the tallest child), a stack the other way round. ui/mux.js gives each row and stack this size as its minimum: their size
 * is held apart from what is inside them (split.css, contain), so without it a row too narrow for its windows would cut them off instead of letting the split scroll.
 */
export const WIN_MIN = { w: 280, h: 220 }, LINE_PX = 6;
export function minSize(n) {
  if (typeof n === "string") return { ...WIN_MIN };
  if (!isNode(n) || !n.k.length) return { w: 0, h: 0 };
  const ks = n.k.map(minSize), lines = LINE_PX * (ks.length - 1), add = (k) => sum(ks.map((x) => x[k])) + lines, most = (k) => Math.max(...ks.map((x) => x[k]));
  return n.d === "r" ? { w: add("w"), h: most("h") } : { w: most("w"), h: add("h") };
}
/** The window keys in a tree, in reading order. */
export const leaves = (n) => (typeof n === "string" ? [n] : isNode(n) ? n.k.flatMap(leaves) : []);
/** A first layout for n windows: up to three side by side, four as two by two. */
export function defaultTree(us) {
  if (us.length === 1) return us[0];
  if (us.length === 4) return { d: "c", k: [{ d: "r", k: [us[0], us[1]], s: [1, 1] }, { d: "r", k: [us[2], us[3]], s: [1, 1] }], s: [1, 1] };
  return { d: "r", k: us.slice(), s: us.map(() => 1) };
}
/** The layout to draw: the saved tree cleaned against the open windows; a window it does not have yet goes on the right. null = no windows. */
export function layoutOf(m) {
  const us = groupsOf(m).map((g) => g.u); if (!us.length) return null;
  let t = m.tree != null ? clean(m.tree, new Set(us), new Set()) : null;
  if (t == null) return defaultTree(us);
  for (const u of us) {
    if (leaves(t).includes(u)) continue;
    t = isNode(t) && t.d === "r" ? { ...t, k: [...t.k, u], s: [...t.s, sum(t.s) / t.s.length] } : { d: "r", k: [t, u], s: [1, 1] };
  }
  return t;
}
/**
 * Put window `u` on one side ("l", "r", "t", "b") of window `target`: it leaves its old place, and the target's space is shared with it
 * (a row for l/r, a stack for t/b; next to the target when its parent already runs that way).
 */
export function placeBeside(tree, u, target, side) {
  if (u === target || !leaves(tree).includes(target)) return tree;
  const rest = clean(tree, new Set(leaves(tree).filter((x) => x !== u)), new Set());
  if (rest == null) return u;
  const d = side === "l" || side === "r" ? "r" : "c", before = side === "l" || side === "t";
  const ins = (n) => {
    if (n === target) return { d, k: before ? [u, n] : [n, u], s: [1, 1] };
    if (!isNode(n)) return n;
    const i = n.k.indexOf(target);
    if (i >= 0 && n.d === d) { const k = n.k.slice(), s = n.s.slice(), half = s[i] / 2; k.splice(before ? i : i + 1, 0, u); s.splice(i, 1, half, half); return { ...n, k, s }; }
    return { ...n, k: n.k.map(ins) };
  };
  const out = ins(rest);
  return clean(out, new Set(leaves(out)), new Set());
}
/** New sizes for the node at `path` (child indexes from the root), as a divider was dragged. */
export function resize(tree, path, s) {
  if (!path.length) return isNode(tree) && s.length === tree.k.length ? { ...tree, s: s.slice() } : tree;
  if (!isNode(tree)) return tree;
  const [i, ...more] = path; return { ...tree, k: tree.k.map((c, j) => (j === i ? resize(c, more, s) : c)) };
}
const uOf = (m, id) => { const g = groupsOf(m).find((x) => x.chats.includes(id)); return g ? g.u : ""; };
/** Drag a window (its grip) onto a side of another window. */
export function moveWin(m, id, toId, side) {
  const a = uOf(m, id), b = uOf(m, toId);
  if (!a || !b || a === b) return m;
  const tree = placeBeside(layoutOf(m), a, b, side);
  return JSON.stringify(tree) === JSON.stringify(layoutOf(m)) ? m : { ...m, tree, focus: groupsOf(m).find((g) => g.u === a).active };
}
/** A chat dragged in from the sidebar onto a side of the window holding `toId`: open already, it moves there like a dragged tab; else it opens in a window of its own there (all windows taken: a tab of that window). */
export function openAt(m, id, toId, side) {
  if (!isChatId(id) || !uOf(m, toId)) return m;
  if (uOf(m, id)) return splitTabAt(m, id, toId, side);
  const gs = copyG(groupsOf(m));
  if (gs.length >= MUX_MAX) return addTab(m, id, toId);
  const g = grp(id, freshU(gs, id)); gs.push(g);
  const r = build(m, gs, { focus: id });
  return { ...r, tree: placeBeside(layoutOf(r), g.u, uOf(r, toId), side) };
}
/**
 * A panel tab dragged out of a window's tab row (or picked in its "Move this tab to" menu): chat `id`'s panel `tab` opens as a window of its own on `side` of the
 * window holding `toId` (side "": a tab of that window, before the chat `before`). The same rules as a chat dropped there (openAt, addTab, moveTab): open
 * already, it moves; all windows taken, it becomes a tab of that window. hidden: the tabs this chat hides (a hidden tab never opens). A window of that chat that
 * was showing the tab goes back to Chat (the tab now has its own window). Refused: the same state.
 */
export function openPanel(m, id, tab, toId, side = "", { hidden = [], before = null } = {}) {
  const ref = panelRef(id, tab);
  if (!ref || hidden.includes(tab) || !isMulti(m) || !uOf(m, toId) || ref === toId) return m;
  const r = side ? openAt(m, ref, toId, side) : uOf(m, ref) ? moveTab(m, ref, toId, before) : addTab(m, ref, toId);
  if (r === m) return m;
  if (r.tabs && r.tabs[id] === tab) { const tabs = { ...r.tabs }; delete tabs[id]; return { ...r, tabs }; }
  return r;
}

/** Drag a chat tab onto a side of a window: it opens in a window of its own there (a lone tab moves its whole window). All windows taken: refused. */
export function splitTabAt(m, id, nearId, side) {
  const gs = groupsOf(m), from = gs.find((g) => g.chats.includes(id));
  if (!from) return m;
  if (from.chats.length < 2) return moveWin(m, id, nearId, side);
  const r = splitTab(m, id, nearId, side === "r" || side === "b");
  if (r === m) return m;
  const nu = uOf(r, id), tu = uOf(r, nearId);
  return { ...r, tree: placeBeside(layoutOf(r), nu, tu, side) };
}

// ---- what a window and the tab "+" popover show (spec 6.4, concept #split)

/** The popover's Recent list: at most this many chats (build choice: 6, as the concept). */
export const POP_RECENT = 6;
const POP_RANK = { needs: 0, running: 1 };
/**
 * The chats the tab "+" popover offers under Recent: every chat row (lib/termData.js termRows, plus Linked Server rows) not open in a window yet,
 * needs-you first, then working, then the rest, newest first in each; at most `max`. -> [{ id, s, title, status, when }].
 */
export function popRecent(rows, taken = [], { max = POP_RECENT, now = Date.now() } = {}) {
  const at = (s) => s.lastAt || s.started || 0, rank = (st) => (st in POP_RANK ? POP_RANK[st] : 2);
  return (rows || []).filter((s) => s && s.id && !taken.includes(s.id)).map((s) => ({ s, st: statusOf(s) }))
    .sort((a, b) => rank(a.st) - rank(b.st) || at(b.s) - at(a.s)).slice(0, Math.max(0, max))
    .map(({ s, st }) => ({ id: s.id, s, title: s.name || "Chat", status: st, when: st === "needs" ? "needs you" : st === "running" ? "working" : at(s) ? relTime(at(s), now) : "" }));
}

/**
 * The end of a window's panel tab row (concept .mmeta): the chat's project tag and its account chip. s: the terminal summary (v2terms) or chat row.
 * -> { project: { name, color } | null, account: { id, color } | null }. A chat outside every project shows its folder's name.
 */
export function winMeta(s) {
  if (!s) return { project: null, account: null };
  const cp = chatProject(s), name = cp ? cp.name : projName(s.cwd || "") || baseName(s.cwd || "");
  const acc = s.account || s.acc || "";
  return { project: name ? { name, color: projColor(cp ? cp.key : s.cwd || "") } : null, account: acc ? { id: acc, color: accountColor(acc) } : null };
}

/** Where a dropped window goes: `over` is the window under the pointer, `after` is true in its right half. -> the id to put it before (null = last). */
export function dropBefore(ids, over, after) {
  const at = ids.indexOf(over); if (at < 0) return null;
  return after ? ids[at + 1] ?? null : over;
}
