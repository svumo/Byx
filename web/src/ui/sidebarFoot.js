// The sidebar's footer (ui/sidebar.js): who is signed in, What's new and Settings. The usage numbers, refresh and the stale / signed-out
// label are not here: they sit in the chat header, Fleet and Tasks, where they are about the thing being looked at.
import { h, clear } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { accountColor } from "../lib/group.js";

export function drawFoot(foot, st) {
  clear(foot);
  foot.append(h("div", { class: "acct" },
    h("span", { class: "dot", style: { background: accountColor(st.account) } }),
    h("div", { class: "acct-main" }, h("b", null, st.account)),
    h("a", { class: "iconbtn", href: "#/changelog", "aria-label": "What's new", title: "What's new" }, icon("bolt", 17)),
    h("a", { class: "iconbtn", href: "#/settings", "aria-label": "Settings", title: "Settings" }, icon("gear", 17))));
}
