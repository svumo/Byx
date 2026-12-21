// Phone chat tabs (below 600 px): the open chats as one sideways row between the connection bars and the chat. The tabs are lib/phoneTabs.js (the split view's saved state);
// each tab is a pill with its status dot, outlined in its project's colour when it is the one showing; the active one has the close X beside it. Pinned at the right, outside
// the scrolling row so they never scroll away: the count button (a sheet listing every open chat with its project, status and a close X) and the + (app.js besideMenu).
// The row is hidden by CSS from 600 px up and by update() when fewer than two chats are open.
import { h, clear } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { chatDot } from "../lib/projColor.js";
import { chatRow } from "../lib/chatRow.js";
import { tabsOf } from "../lib/phoneTabs.js";
import { sheet } from "../components.js";
import { runningText, activityText } from "../lib/activity.js";

const WORDS = { running: "Running", needs: "Needs you", ready: "Ready", stopped: "Stopped", failed: "Failed", idle: "Idle" };
/** The status words of a tab: "Running · 1 monitor" while background work runs (lib/activity.js), else the dot's word. */
const word = (dot, act) => (act ? runningText(act) : WORDS[dot] || "Idle");

/** createPhoneTabs({ onSelect(id), onClose(id), onAdd(anchor) }) -> { el, update(st, routeId), hide() } */
export function createPhoneTabs({ onSelect, onClose, onAdd }) {
  const el = h("div", { class: "ptabs", hidden: true }), list = h("div", { class: "ptabs-list", role: "tablist", "aria-label": "Open chats" });      // the count and the + are buttons of the row, not tabs: they sit beside the tablist
  const pin = h("div", { class: "ptabs-pin" });
  let sig = "", rows = [], open = null, sheetBody = null, lastActive = "", refocus = false;
  // The sheet is styled for a phone only (chat.css, under 600 px): a window that grows past that closes it
  const phoneMq = typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(max-width: 599px)") : null;
  if (phoneMq && phoneMq.addEventListener) phoneMq.addEventListener("change", () => { if (!phoneMq.matches && open) open.close(); });
  /** The rows of the open-chats sheet: a row picks it (and closes the sheet), its X closes that chat. Refilled in place when the open chats change while it shows. */
  function fill(body) {
    const had = body.contains(document.activeElement);
    clear(body);
    for (const r of rows) {
      const pickBtn = h("button", { class: "pts-pick", type: "button", "aria-current": r.active ? "true" : null, onClick: () => { pick(r); } },
        chatDot(r.dot, r.who || r.s || r.cwd), h("span", { class: "pts-t" }, h("b", null, r.title), h("span", { class: "pts-s" }, [r.proj, word(r.dot, r.act)].filter(Boolean).join(" \u00b7 "))));
      body.append(h("div", { class: "pts-row" + (r.active ? " on" : "") }, pickBtn,
        h("button", { class: "iconbtn pts-x", type: "button", "aria-label": "Close " + r.title, title: "Close this chat", onClick: () => { if (open) open.close(); onClose(r.id); } }, icon("x", 16))));
    }
    if (had) { const f = first(body); if (f) f.focus(); }      // the button that had the focus was replaced: keep it in the sheet
  }
  /** A pick in the sheet: another chat rebuilds the row, and the rebuild puts the focus on its tab. The showing chat rebuilds nothing: the focus goes to its tab now. */
  function pick(r) {
    if (open) open.close();
    if (r.active) { const on = list.querySelector(".ptab.on"); if (on && on.focus) on.focus(); return; }
    refocus = true; onSelect(r.id);
  }
  const first = (body) => body.querySelector(".pts-row.on .pts-pick") || body.querySelector(".pts-pick");
  /** The sheet of every open chat. */
  function all() {
    const body = (sheetBody = h("div", { class: "ptabs-sheet" }));
    fill(body);
    open = sheet({ title: "Open chats", body, cls: "sheet--ptabs", focus: () => first(body), onClose: () => { open = null; sheetBody = null; setTimeout(refocusCount, 0); } });      // focus starts on the chat that shows
  }
  /** The count button that opened the sheet may have been rebuilt while it showed: the focus then goes back to the new one, not to the page. */
  function refocusCount() {
    if (typeof document === "undefined") return;
    const a = document.activeElement;
    if (a && a !== document.body && a.isConnected !== false) return;
    const btn = pin.querySelector(".ptab-all"); if (btn && btn.focus && !el.hidden) btn.focus();
  }
  /** st: the app state (v2terms, machines, mux); routeId: the chat the page shows. Fewer than two open chats: the row hides. */
  function update(st, routeId) {
    const tabs = tabsOf(st && st.mux, routeId);
    if (tabs.length < 2) { hide(); return; }
    el.hidden = false;
    rows = tabs.map((t) => ({ ...t, ...chatRow(st, t.id) }));
    const next = rows.map((r) => [r.id, r.active ? 1 : 0, r.title, r.dot, r.pc, r.proj, activityText(r.act)].join("|")).join("\n");
    if (next === sig) return;      // nothing changed: no rebuild (a rebuild between a press and a release would lose the tap)
    if (el.contains(document.activeElement)) refocus = true;      // a rebuild under the focus (a tap on a tab, the X): it goes to the showing tab
    sig = next; clear(el); clear(list); clear(pin); el.append(list, pin);
    if (open && sheetBody) fill(sheetBody);      // the open-chats sheet shows: it lists the chats as they are now (one closed or opened elsewhere, a new title or status)
    for (const r of rows) {
      const tab = h("button", { class: "ptab" + (r.active ? " on" : ""), type: "button", role: "tab", "aria-selected": String(r.active), "data-id": r.id, title: r.title, onClick: () => onSelect(r.id) },
        chatDot(r.dot, r.who || r.s || r.cwd), h("span", { class: "ptab-t" }, r.title));
      if (r.act) tab.setAttribute("title", r.title + " \u00b7 " + runningText(r.act));      // what still runs, on a long press or a hover
      tab.style.setProperty("--tc", r.pc);      // the active pill's outline is its project's colour, as a window's chat tab
      list.append(tab);
      if (r.active) list.append(h("button", { class: "ptab-x", type: "button", "aria-label": "Close " + r.title, title: "Close this chat", onClick: () => onClose(r.id) }, icon("x", 14)));
    }
    pin.append(h("button", { class: "ptab-all", type: "button", "aria-haspopup": "dialog", "aria-label": "All open chats (" + rows.length + ")", title: "All open chats", onClick: all }, icon("grid", 15), h("span", null, String(rows.length))),
      h("button", { class: "ptab-add", type: "button", "aria-label": "Open another chat", title: "Open another chat", onClick: (e) => onAdd(e.currentTarget) }, icon("plus", 16)));
    const on = list.querySelector(".ptab.on"), activeId = on ? on.getAttribute("data-id") : "";
    // Scrolled (centred, clear of the fade at the row's right edge) only when another chat became the showing one or it is cut off: a background chat
    // changing its status rebuilds the row too, and re-centring then would move the row under a finger that is scrolling it
    if (on && on.scrollIntoView && (activeId !== lastActive || clipped(on))) on.scrollIntoView({ inline: "center", block: "nearest" });
    lastActive = activeId;
    if (refocus) { refocus = false; if (on && on.focus) on.focus(); }
  }
  /** Whether the showing tab is cut off by the row's edges or sits under the pinned count and + (rects unknown, as in node: not cut off). */
  function clipped(on) {
    if (!on.getBoundingClientRect || !list.getBoundingClientRect || !pin.getBoundingClientRect) return false;
    const a = on.getBoundingClientRect(), l = list.getBoundingClientRect(), p = pin.getBoundingClientRect();
    if (!a.width && !l.width) return false;
    return a.left < l.left || a.right > Math.min(l.right, p.width ? p.left : l.right);
  }
  /** Hide the row and forget what it drew: when it shows again it is built and scrolled to the active tab again. */
  function hide() { el.hidden = true; sig = ""; lastActive = ""; if (open) open.close(); }
  return { el, update, hide };
}
