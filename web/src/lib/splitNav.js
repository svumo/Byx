// Split navigation: every step that changes which chats are open (the split view's state, lib/mux.js) and, with it, the chat the page is on.
// The rules of the state are lib/mux.js's; this is the one place that applies a new state:
//   setMux(next)   the windows change and the page stays: kept in this browser's storage (the whole state, sizes too) and put in the app state. onShared() is
//                  told only when the part every browser of the login shares changed (lib/mux.js shareMux; lib/tabsSync.js sends it).
//   go(hash, next) the page moves to a chat and the windows change in one step: the route is set with them, so nothing draws a half-changed state while the
//                  hash event is on its way.
// On top of those two: the split view's callbacks (cb, for ui/mux.js), the phone tabs' (phone, for ui/phoneTabs.js) and the opens used by the sidebar, the "+"
// popover and the toasts. A step that leaves the state as it was (a refused drop) does nothing: no route, no save, nothing sent.
// state: { get, set } of the app state (mux, route, switching, v2terms). storage: this browser's (localStorage). location: its hash is set to move the page.
// hidden(id): the panel tabs that chat hides (they never open as a window).
import { parseRoute } from "./group.js";
import { agentMemory, agentQuery } from "./agents.js";
import { isTermId } from "./termData.js";
import { isRemoteId } from "./machines.js";
import { entryOf, closeOnPhone } from "./phoneTabs.js";
import { readMux, saveMux, shareMux, isMulti, chatOf, tabOf, setTab, endSplit, open, addTab, openTab, activate, close, closeTab, moveWin, openAt, moveTab, splitTabAt, mergeWindow, openPanel, keep } from "./mux.js";

export const MUX_KEY = "byx.v2.mux", LAST_KEY = "byx.v2.last";
const read = (storage, k) => { try { return storage.getItem(k) ?? ""; } catch { return ""; } };

/** The split view as this browser saved it (the app state starts from it). */
export const savedMux = (storage) => readMux(read(storage, MUX_KEY));
/** The page address of a chat; a panel window (lib/mux.js panelRef) routes to its chat. */
export const hashOf = (id) => "#/sessions/" + encodeURIComponent(chatOf(id)) + agentQuery(agentMemory.get(chatOf(id)));      // a window that showed a sub-agent shows it again

/** The same without it: a toast, Back to chat and a chat opened from elsewhere go to the main chat, where its question is. */
export const chatHash = (id) => "#/sessions/" + encodeURIComponent(chatOf(id));

export function createSplitNav({ state, storage, location, onShared = () => {}, hidden = () => [] }) {
  const mux = () => state.get().mux;
  const setMux = (next, extra) => { if (next === mux() && !extra) return; const before = shareMux(mux()), now = shareMux(next); try { storage.setItem(MUX_KEY, saveMux(next)); } catch { /* ignore */ } state.set({ mux: next, ...(extra || {}) }); if (now !== before) onShared(); };
  const go = (hash, next) => { location.hash = hash; setMux(next, { route: parseRoute(hash) }); };
  // a move that changed the windows takes the page to the chat that has the focus now (or to `to`); an unchanged state is a refused drop: nothing happens
  const moved = (next, to) => { if (next !== mux()) go(hashOf(to || next.focus), next); };
  // a closed window or tab: with one chat left the split has ended and the page goes to that chat (r.last), else only the windows change
  const closed = (r) => { if (r.last) go(hashOf(r.last), r.mux); else setMux(r.mux); };
  /** The chat the page is on: a chat of this computer, or (Server switching on) one on a Linked Server. "" on any other page. */
  const curChat = () => { const st = state.get(), r = st.route; return r.dest === "sessions" && (isTermId(r.id) || (st.switching && isRemoteId(r.id))) ? r.id : ""; };

  const cb = {
    onFocus: (id) => { const m = mux(); if (isMulti(m) && m.focus !== id) go(hashOf(id), { ...m, focus: id }); },
    onClose: (id) => closed(close(mux(), id)),
    onWinMove: (id, toId, side) => moved(moveWin(mux(), id, toId, side)),
    onLayout: (tree) => setMux({ ...mux(), tree }),
    // a panel tab dragged out of a window's tab row, or moved from its menu: that panel in a window of its own (lib/mux.js openPanel; the chat's hidden tabs never open)
    onPanel: (id, tab, toId, side, before) => moved(openPanel(mux(), id, tab, toId, side, { hidden: hidden(id), before })),
    onChatDrop: (id, toId, side) => moved(side ? openAt(mux(), id, toId, side) : addTab(mux(), id, toId), id),
    // dragged tabs and windows: the moved chat takes focus, so the route follows it
    onTabMove: (id, toId, before) => moved(moveTab(mux(), id, toId, before)),
    onTabSplit: (id, nearId, side) => moved(splitTabAt(mux(), id, nearId, side)),
    onMerge: (id, toId) => moved(mergeWindow(mux(), id, toId)),
    onTab: (id, tab) => setMux(setTab(mux(), id, tab)),
    onTabSelect: (id) => moved(activate(mux(), id), id),
    onTabClose: (id) => closed(closeTab(mux(), id)),
    onExit: () => { const m = mux(); go(hashOf(m.focus || m.ids[0]), endSplit(m)); },
  };
  return {
    hashOf, setMux, go, curChat, cb,
    /** The phone tabs (lib/phoneTabs.js): a tab picks its chat, the X closes it with its panel windows. */
    phone: {
      onSelect: (id) => { const m = mux(); go(hashOf(id), activate(m, entryOf(m, id))); },
      onClose: (id) => closed(closeOnPhone(mux(), id)),
    },
    /** Open beside. into: the chat of a window that takes the new chat as another of its tabs; without it the chat opens in a window of its own (a full view makes it a tab of the focused window). */
    openBeside(id, into) { const m = mux(); go(chatHash(id), into ? addTab(m, id, into) : open(m, id, curChat())); },
    /** Open: the chat as another tab of that window (from one chat on screen: one window holding both, lib/mux.js openTab). */
    openHere(id, into) { go(chatHash(id), openTab(mux(), id, curChat(), into)); },
    /** Open beside from a toast: beside the chat on screen, else beside the last chat you had open (else it just opens). */
    besideLast(id) { const last = read(storage, LAST_KEY), cur = curChat() || (isTermId(last) && state.get().v2terms.some((t) => t.id === last) ? last : ""); if (!cur) location.hash = chatHash(id); else go(chatHash(id), open(mux(), id, cur)); },
    /** A sub-agent's address (#/sessions/<chat>?agent=<id>): its chat comes in front, on its Chat tab, also when it stood behind another tab or its window showed another panel. */
    openAgent(hash) { const r = parseRoute(hash), m = mux(); if (!isMulti(m) || !r.agent) location.hash = hash; else go(hash, setTab(addTab(m, r.id, m.focus), r.id, "chat")); },
    /** Keep the chat in preview (double click, typing in it, or Keep in its menu). */
    keepChat(id) { const m = mux(), next = keep(m, id); if (next !== m) setMux(next); },
    /** A panel tab of a chat was just hidden: a split window that was showing it shows Chat from now on (and stays there when the tab comes back). */
    tabHidden(id, tab) { const m = mux(); if (hidden(id).includes(tab) && tabOf(m, id) === tab) setMux(setTab(m, id, "chat")); },
  };
}
