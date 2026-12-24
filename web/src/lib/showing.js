// What shows now: the decisions the page's draw (app.js render) applies, as plain functions of the app state. Nothing here draws, stores or moves the page.
//   whatShows   from the route: the screen, or the one step to take first (another address, or the split view's windows changed to follow the route);
//   panelShows  the details panel beside the screen, and the slide-over it is below 1100 px;
//   titleOf     the browser tab's title, up to the app's name.
// The draw asks them in this order, with its own steps in between (the views draw before the panel is decided: a Linked Server chat's panel data comes from its view).
import { isTermId } from "./termData.js";
import { terminalPanelData } from "./termPanel.js";
import { isRemoteId, remoteIds, pendingRemoteIds, findRemote, needsCount } from "./machines.js";
import { isMulti, allIds, groupsOf, chatOf, follow, prune, soloPreview } from "./mux.js";
import { hiddenFor } from "./panelTabs.js";
import { EARLIER_ROUTE } from "./earlierChats.js";
import { SYNCED_ROUTE, syncedTitle, parseSyncedId } from "./syncedChats.js";
import { ROUTE as SERVER_PAGE } from "./serverPages.js";

const isChat = (key) => key === "term" || key === "remote";

/**
 * st: the app state. prevRouteId: the route id of the last draw that got past `replace`. last(): the chat this browser had open last. phone: under 600 px, where
 * the split view is not drawn. takePreview(id): whether this route came from one click on a sidebar row (lib/preview.js; asked once per route change, it uses the mark up).
 * One of:
 *   { replace }                      the address bar goes there (location.replace), then this is asked again;
 *   { key, last, mux, to }           the split view's windows change first (mux: the new state; to: the chat the page moves to with them), then this is asked again;
 *   { key, last, onScreen, phoneTabs }   the screen to draw (a key of app.js views). onScreen: the chats that count as viewed. phoneTabs: the phone tabs show.
 * last: the chat to remember as the last one open (null: leave it).
 */
export function whatShows(st, { prevRouteId = null, last = () => "", phone = false, takePreview = () => false } = {}) {
  const r = st.route;
  if (r.redirect) return { replace: r.redirect };      // a destination that moved (#/security is Settings › Approvals and audit): the address bar follows, then this draws again
  let key = r.dest === SERVER_PAGE ? "srv" : r.dest === "sessions" ? (r.draft ? "fresh" : "term") : r.dest === EARLIER_ROUTE ? "earlier" : r.dest === SYNCED_ROUTE ? "synced" : r.dest === "settings" ? "settings" : r.dest === "changelog" ? "changelog" : r.dest === "fleet" ? "fleet" : r.dest === "library" ? "library" : r.dest === "memory" ? "memory" : r.dest === "flows" ? "flows" : "soon";      // Server usage and Security are Settings sections (spec 6.9)
  // Sessions with no terminal chosen (or an id that is not a terminal, such as an old bookmark): open the one you had last, else the first live one, else the new-chat screen.
  if (key === "term" && st.switching && isRemoteId(r.id)) key = "remote";      // a chat on a Linked Server
  if (key === "term" && !isTermId(r.id) && st.termsLoaded) {
    const was = last(), pick = st.v2terms.find((t) => t.id === was) || st.v2terms.find((t) => t.status !== "stopped") || st.v2terms[0];
    return { replace: pick ? "#/sessions/" + encodeURIComponent(pick.id) : "#/new" };
  }
  const remember = key === "term" && isTermId(r.id) ? r.id : null;
  // Two or more chats open (the split view's state). Opening another chat from the sidebar or a link puts it in the focused window; a chat that no longer exists closes its window.
  // The windows change first, then this is asked again. From 600 px they are drawn side by side (key "mux"); a phone under 600 px shows the one chat the route names, with the chats as phone tabs.
  const routeChanged = prevRouteId !== r.id;
  const asPreview = routeChanged && isChat(key) ? takePreview(r.id) : false;      // one click on a sidebar row: open it in preview (lib/preview.js)
  if (routeChanged && isChat(key) && !isMulti(st.mux)) { const sp = soloPreview(st.mux, r.id, asPreview); if (sp !== st.mux) return { key, last: remember, mux: sp, to: "" }; }
  if (isChat(key) && isMulti(st.mux)) {
    let next = routeChanged ? follow(st.mux, r.id, asPreview) : st.mux;
    // a Linked Server chat is closed when its Server lists it no more; one from a Server not listed yet waits, but only until the provider's first push
    // (machinesLoaded): after that a Server that is not listed is gone, and so are its windows
    const pending = st.switching ? pendingRemoteIds(allIds(next), st.machines, st.machinesLoaded) : [];
    if (st.termsLoaded) { const p = prune(next, [...st.v2terms.map((t) => t.id), ...(st.switching ? remoteIds(st.machines) : []), ...pending], (id) => hiddenFor(st.panelTabs, id)); if (p.mux !== next) { next = p.mux; if (p.last) return { key, last: remember, mux: next, to: p.last }; } }
    if (next !== st.mux) return { key, last: remember, mux: next, to: "" };
    if (!phone) key = "mux";
  }
  // What is on screen counts as viewed: the one chat, or the active tab of every split window. A chat that finishes anywhere else is "ready to view".
  const onScreen = isChat(key) ? [r.id] : key === "mux" ? groupsOf(st.mux).map((g) => g.active).filter(Boolean) : [];
  return { key, last: remember, onScreen, phoneTabs: phone && isChat(key) && isMulti(st.mux) };
}

/**
 * The details panel for the screen `key` on route id `id`. remote: a Linked Server chat's own panel data (its view's panel(), null when it is not open here).
 * sheet: { open, for } the slide-over as it was (for: the chat it was opened on). narrow: below 1100 px, where the panel is a slide-over.
 * -> { data, chat, show, sheet: { open, for, on } }. data: what the panel draws (null: no panel on this screen). chat: the split view's focused chat (a panel
 * window counts as its chat; "" outside the split view). show: the panel is open beside the screen. sheet.on: the slide-over is open over it.
 */
export function panelShows(st, { key, id, remote = null, sheet = { open: false, for: null }, narrow = false }) {
  const chat = key === "mux" ? chatOf(st.mux.focus) : "";
  const data = key === "term" ? terminalPanelData(st, id) : remote ? remote.td : chat ? terminalPanelData(st, chat) : null;
  const show = !!data && (key === "mux" ? !!st.splitPanel : !!st.panel);
  let open = !!sheet.open, at = sheet.for;
  if (open && at == null) at = id;                             // opened on this chat
  if (open && (!data || at !== id)) open = false;              // another chat or another page: the slide-over closes
  if (!open) at = null;
  return { data, chat, show, sheet: { open, for: at, on: open && !!data && !!narrow } };
}

/** The browser tab's title up to the app's name, which the draw adds (the name is written where it is set as the title): "(2) My chat · ", or "" on a page with nothing to say. ready: the chats that finished and were not looked at yet (lib/seen.js count); the chats that need an answer are added here. */
export function titleOf(st, { key, id, ready = 0 }) {
  const tsum = key === "term" || key === "mux" ? st.v2terms.find((t) => t.id === id) : null;
  const rsum = key === "remote" || key === "mux" ? findRemote(st.machines, id) : null;
  const earlier = key === "earlier" ? (st.earlierChats || []).find((c) => c.id === id) : null;
  const sp = key === "synced" ? parseSyncedId(id) : null, synced = sp ? (st.synced.records || []).find((x) => x.deviceId === sp.deviceId && x.cli === sp.cli && x.sid === sp.sid) : null;
  const waiting = ready + (st.v2terms || []).filter((t) => t.status === "needs_you").length + (st.switching ? st.machines.reduce((n, m) => n + needsCount(m), 0) : 0);
  return (waiting ? "(" + waiting + ") " : "") + (earlier ? (earlier.name || "Earlier chat") + " (read-only) · " : synced ? syncedTitle(synced) + " (synced, read-only) · " : tsum ? (tsum.title || tsum.name || "Terminal") + " · " : rsum ? rsum.chat.name + " · " + rsum.machine.name + " · " : "");
}
