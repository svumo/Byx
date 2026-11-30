// The sidebar's footer (ui/sidebar.js): who is signed in, What's new and Settings. The usage numbers, refresh and the stale / signed-out
// label are not here: they sit in the chat header, Fleet and Tasks, where they are about the thing being looked at.
import { h, clear } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { accountColor } from "../lib/group.js";
import { liveRequests, badgeLabel } from "../lib/linkRequests.js";

export function drawFoot(foot, st) {
  clear(foot);
  foot.append(h("div", { class: "acct" },
    h("span", { class: "dot", style: { background: accountColor(st.account) } }),
    h("div", { class: "acct-main" }, h("b", null, st.account)),
    h("a", { class: "iconbtn", href: "#/changelog", "aria-label": "What's new", title: "What's new" }, icon("bolt", 17)),
    settingsLink(st)));
}
/** Settings, with a badge while a Byx Desktop waits to link (the Web console; lib/linkRequests.js). It opens the approval card then. */
function settingsLink(st) {
  const n = st.mode === "desktop" ? 0 : liveRequests(st.linkRequests).length, label = badgeLabel(n);
  return h("a", { class: "iconbtn sb-set", href: n ? "#/settings/security" : "#/settings", "aria-label": n ? "Settings: " + label : "Settings", title: n ? label : "Settings" },
    icon("gear", 17), n ? h("span", { class: "sb-set-n", "aria-hidden": "true" }, String(n)) : null);
}
