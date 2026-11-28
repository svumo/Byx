// The sidebar's toggles (ui/sidebar.js): "Live only" in the Projects header, and the section titles that fold SSH hosts and Projects away.
// Both choices are kept in this browser.
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";

export const CLOSED_KEY = "byx.v2.sidebar.closed";             // which sections (SSH hosts, Projects) are folded
export const LIVE_ONLY_KEY = "byx.v2.sidebar.liveOnly";        // "Live only": only chats that are live

/** q: the search text now (a search shows the matches whatever is folded). redraw: draw the sidebar again. */
export function createSidebarToggles({ q, redraw }) {
  let liveOnly = false;
  try { liveOnly = localStorage.getItem(LIVE_ONLY_KEY) === "1"; } catch { /* no storage: show all */ }
  const setLiveOnly = (on) => { liveOnly = on; try { localStorage.setItem(LIVE_ONLY_KEY, on ? "1" : "0"); } catch { /* ignore */ } redraw(); };
  let closed = new Set(); try { const v = JSON.parse(localStorage.getItem(CLOSED_KEY) || "[]"); if (Array.isArray(v)) closed = new Set(v.filter((k) => k === "servers" || k === "projects")); } catch { /* no storage: both open */ }
  const toggleSec = (id) => { if (closed.has(id)) closed.delete(id); else closed.add(id); try { localStorage.setItem(CLOSED_KEY, JSON.stringify([...closed])); } catch { /* ignore */ } redraw(); };
  // A section title that folds its rows away. Searching shows the matches whatever is folded.
  const secToggle = (id, label) => h("button", { class: "sec-toggle", type: "button", "aria-expanded": String(!closed.has(id) || !!q()), title: (closed.has(id) ? "Show " : "Hide ") + label, onClick: () => toggleSec(id) }, icon("chevron", 13), h("span", { class: "sec-title" }, label));
  return { liveOnly: () => liveOnly, setLiveOnly, closed, secToggle };
}
