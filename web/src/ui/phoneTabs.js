// Phone chat tabs (below 600 px): the open chats as one sideways row between the connection bars and the chat. The tabs are lib/phoneTabs.js (the split view's saved state);
// the active one has the close X, a trailing + opens another chat (app.js besideMenu). The row is hidden by CSS from 600 px up and by update() when fewer than two chats are open.
import { h, clear } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { chatDot } from "../lib/projColor.js";
import { chatRow } from "../lib/chatRow.js";
import { tabsOf } from "../lib/phoneTabs.js";

/** createPhoneTabs({ onSelect(id), onClose(id), onAdd(anchor) }) -> { el, update(st, routeId) } */
export function createPhoneTabs({ onSelect, onClose, onAdd }) {
  const el = h("div", { class: "ptabs", hidden: true }), list = h("div", { class: "ptabs-list", role: "tablist", "aria-label": "Open chats" });      // the + is a button of the row, not a tab: it sits beside the tablist
  let sig = "";
  /** st: the app state (v2terms, machines, mux); routeId: the chat the page shows. Fewer than two open chats: the row hides. */
  function update(st, routeId) {
    const tabs = tabsOf(st && st.mux, routeId);
    if (tabs.length < 2) { hide(); return; }
    el.hidden = false;
    const rows = tabs.map((t) => ({ ...t, ...chatRow(st, t.id) }));
    const next = rows.map((r) => [r.id, r.active ? 1 : 0, r.title, r.dot, r.pc, r.word].join("|")).join("\n");
    if (next === sig) return;      // nothing changed: no rebuild (a rebuild between a press and a release would lose the tap)
    sig = next; clear(el); clear(list); el.append(list);
    for (const r of rows) {
      const tab = h("button", { class: "ptab" + (r.active ? " on" : ""), type: "button", role: "tab", "aria-selected": String(r.active), "data-id": r.id, title: r.word ? r.title + " · " + r.word : r.title, onClick: () => onSelect(r.id) },
        chatDot(r.dot, r.who || r.s || r.cwd), h("span", { class: "ptab-t" }, r.title), r.word ? h("span", { class: "ptab-w" }, r.word) : null);      // r.word: "Running · 1 monitor" while background work runs
      tab.style.setProperty("--tc", r.pc);      // the tab's outline is its project's colour, as a window's chat tab
      list.append(tab);
      if (r.active) list.append(h("button", { class: "ptab-x", type: "button", "aria-label": "Close " + r.title, title: "Close this chat", onClick: () => onClose(r.id) }, icon("x", 14)));
    }
    el.append(h("button", { class: "ptab-add", type: "button", "aria-label": "Open another chat", title: "Open another chat", onClick: (e) => onAdd(e.currentTarget) }, icon("plus", 16)));
    const on = el.querySelector(".ptab.on");
    if (on && on.scrollIntoView) on.scrollIntoView({ inline: "nearest", block: "nearest" });
  }
  /** Hide the row and forget what it drew: when it shows again it is built and scrolled to the active tab again. */
  function hide() { el.hidden = true; sig = ""; }
  return { el, update, hide };
}
