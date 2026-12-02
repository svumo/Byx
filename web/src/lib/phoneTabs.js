// Phone chat tabs (below 600 px): the chats open in the split view, as one row of tabs. Pure rules on the split-view state (lib/mux.js, saved as byx.v2.mux); nothing of its own is stored.
// A phone shows the one chat the route names, so a panel window (a chat's Files, Browser ...) counts as its chat, and each chat is one tab.
import { groupsOf, chatOf, closeTab, endSplit, isMulti } from "./mux.js";

/** The tabs of the open chats: every window's chats in window order, then tab order, a panel ref as its chat, each chat once. -> [{ id, active }]; active = the chat the route names. */
export function tabsOf(m, routeId) {
  const here = chatOf(routeId || ""), seen = new Set(), out = [];
  for (const g of groupsOf(m)) for (const c of g.chats) { const id = chatOf(c); if (seen.has(id)) continue; seen.add(id); out.push({ id, active: id === here }); }
  return out;
}

/** The window entry to activate for chat `id`: the chat itself when a window holds it, else the first panel window of it (the route names the chat either way). "" when it is not open. */
export function entryOf(m, id) {
  const all = groupsOf(m).flatMap((g) => g.chats);
  return all.includes(id) ? id : all.find((c) => chatOf(c) === id) || "";
}

/**
 * Close a chat's tab: the chat and every panel window of it, so the chat cannot come back through a panel window. One chat left: the split ends (lib/mux.js endSplit) and
 * `last` names the survivor. An id that is not open: the same state object. -> { mux, last } like mux.closeTab.
 */
export function closeOnPhone(m, id) {
  const at = groupsOf(m).flatMap((g) => g.chats).filter((c) => chatOf(c) === id);
  if (!at.length) return { mux: m, last: "" };
  let cur = m, last = "";
  for (const c of at) {
    if (!groupsOf(cur).some((g) => g.chats.includes(c))) continue;
    const r = closeTab(cur, c); cur = r.mux; last = r.last;
    if (!isMulti(cur)) break;
  }
  const lastId = last ? chatOf(last) : "";
  if (isMulti(cur)) return { mux: cur, last: lastId };
  return { mux: endSplit(cur), last: lastId || (tabsOf(cur, "")[0] || { id: "" }).id };
}
