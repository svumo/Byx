// The sidebar's footer (ui/sidebar.js): who is signed in, What's new and Settings. The usage numbers, refresh and the stale / signed-out
// label are not here: they sit in the chat header, Fleet and Tasks, where they are about the thing being looked at.
// While a newer Byx Desktop is waiting and nobody has looked at it (lib/updateNotice.js), the What's new bolt carries an accent ring (sidebar.css .sb-ring).
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { accountColor } from "../lib/group.js";
import { liveRequests, badgeLabel } from "../lib/linkRequests.js";

/** The words of What's new's label and tooltip: the version, while one is waiting. */
export const boltLabel = (version) => (version ? "What's new: version " + version + " is ready" : "What's new");

/** What a footer keeps between draws: the row, its parts and the bolt. The bolt is never taken off the page: a node that is added again starts its CSS animation again. */
const parts = new WeakMap();

/** The footer is drawn on every store change: its parts are updated where they are, and only the bolt's ring (st.updateRing: the version waiting, or "") changes it. */
export function drawFoot(foot, st) {
  let p = parts.get(foot);
  if (!p) {
    p = { dot: h("span", { class: "dot" }), name: h("b", null), bolt: h("a", { class: "iconbtn sb-bolt", href: "#/changelog" }, icon("bolt", 17)), set: settingsLink(st), setKey: settingsKey(st) };
    p.row = h("div", { class: "acct" }, p.dot, h("div", { class: "acct-main" }, p.name), p.bolt, p.set);
    parts.set(foot, p);
  }
  if (p.row.parentNode !== foot) { foot.replaceChildren(p.row); }
  p.dot.style.background = accountColor(st.account);
  if (p.name.textContent !== st.account) p.name.textContent = st.account;
  const label = boltLabel(st.updateRing || "");
  if (p.bolt.getAttribute("aria-label") !== label) { p.bolt.setAttribute("aria-label", label); p.bolt.title = label; }
  p.bolt.classList.toggle("sb-ring", !!st.updateRing);
  const key = settingsKey(st);
  if (key !== p.setKey) { const next = settingsLink(st); p.set.replaceWith(next); p.set = next; p.setKey = key; }
}
const settingsKey = (st) => (st.mode === "desktop" ? 0 : liveRequests(st.linkRequests).length);
/** Settings, with a badge while a Byx Desktop waits to link (the Web console; lib/linkRequests.js). It opens the approval card then. */
function settingsLink(st) {
  const n = st.mode === "desktop" ? 0 : liveRequests(st.linkRequests).length, label = badgeLabel(n);
  return h("a", { class: "iconbtn sb-set", href: n ? "#/settings/security" : "#/settings", "aria-label": n ? "Settings: " + label : "Settings", title: n ? label : "Settings" },
    icon("gear", 17), n ? h("span", { class: "sb-set-n", "aria-hidden": "true" }, String(n)) : null);
}
