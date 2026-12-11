// The sidebar's toggles (ui/sidebar.js): "Live only" in the Projects header, and the section heads (spec 5.6.1) that fold each section away:
// Machines, Chats, Projects, Earlier chats and Archived. A folded head shows its count in a bubble. Both choices are kept in this browser.
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { readFolds, saveFolds } from "../lib/sidebarPrefs.js";

export const CLOSED_KEY = "byx.v2.sidebar.closed";             // which sections are folded (lib/sidebarPrefs.js readFolds: a map of the person's choices)
export const LIVE_ONLY_KEY = "byx.v2.sidebar.liveOnly";        // "Live only": only chats that are live
export const CHATS_ONE_LIST_KEY = "byx.v2.sidebar.chatsOneList";   // "One list" in Chats: one list across This computer and the Linked Servers ("1" on; anything else is off)
const OLD_EARLIER_KEY = "byx.v2.earlierOpen";                  // Earlier chats' own flag before every section folded the same way: read once as its default

/** q: the search text now (a search shows the matches whatever is folded). redraw: draw the sidebar again. */
export function createSidebarToggles({ q, redraw }) {
  let liveOnly = false;
  try { liveOnly = localStorage.getItem(LIVE_ONLY_KEY) === "1"; } catch { /* no storage: show all */ }
  const setLiveOnly = (on) => { liveOnly = on; try { localStorage.setItem(LIVE_ONLY_KEY, on ? "1" : "0"); } catch { /* ignore */ } redraw(); };
  let oneList = false;
  try { oneList = localStorage.getItem(CHATS_ONE_LIST_KEY) === "1"; } catch { /* no storage: the groups */ }
  const setOneList = (on) => { oneList = on; try { localStorage.setItem(CHATS_ONE_LIST_KEY, on ? "1" : "0"); } catch { /* ignore */ } redraw(); };
  let closed = readFolds(null); try { closed = readFolds(localStorage.getItem(CLOSED_KEY), localStorage.getItem(OLD_EARLIER_KEY)); } catch { /* no storage: the defaults */ }
  const keep = () => { try { localStorage.setItem(CLOSED_KEY, saveFolds(closed)); } catch { /* ignore */ } };
  const toggleSec = (id) => { if (closed.has(id)) closed.delete(id); else closed.add(id); keep(); redraw(); };
  const open = (id) => !closed.has(id) || !!q();
  /** Unfold a section (the + of Projects, a new folder in Machines). */
  const unfold = (id) => { if (closed.delete(id)) keep(); };
  // A section head's label: a button with a chevron (aria-expanded); folded, it shows the count in a bubble. Searching shows the matches whatever is folded.
  const secToggle = (id, label, count = null) => h("button", { class: "sec-toggle", type: "button", "aria-expanded": String(open(id)), title: (closed.has(id) ? "Show " : "Hide ") + label, onClick: () => toggleSec(id) },
    icon("chevron", 12), h("span", { class: "sec-title" }, label), !open(id) && count != null ? h("span", { class: "shc", "aria-label": count + " in " + label }, String(count)) : null);
  return { liveOnly: () => liveOnly, setLiveOnly, oneList: () => oneList, setOneList, closed, open, unfold, secToggle };
}
