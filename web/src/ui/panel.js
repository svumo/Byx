// Right-hand panel of a terminal chat (320px by default, resizable, collapsible; below 1100px a drawer over the chat): real facts about the terminal and what is attached to the chat.
// The redesign (DetailsTry mockup): four tabs (Overview, Files, Browser, Chats) as one full-width underlined tab list per pane; the old Process tab is the end of the Overview.
// Arrow keys, Home and End move between the tabs (roving tabindex). Tab ids stay the saved ones (context, files, web, terminals) so saved layouts and choices keep working.
// A chat can hide tabs (lib/panelTabs.js): a right click or long press on a tab row, or the pane's "⋯" button (not on a phone: the long press), opens ui/panelTabsMenu.js. Every tab hidden: a note with "Show all tabs".
import { h, clear } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { createTabContent } from "./tabContent.js";
import { readSplit, panesOf, moveTab, layoutOf, zonesOf, slotOf, dragRatio, keyRatio, clampPx, MIN_PANE, RATIO, SLOTS, SLOT_LABEL, SIDE_BY_SIDE_MIN } from "../lib/panelSplit.js";
import { menu } from "../components.js";
import { dragSource, dropZone } from "../lib/pointerDrag.js";
import { hiddenFor, showAll } from "../lib/panelTabs.js";
import { openPanelTabsMenu, wireRowMenu, moveItems } from "./panelTabsMenu.js";
import { perFrame, layoutDrag } from "../lib/frame.js";

const TABS = [["context", "Overview"], ["files", "Files"], ["web", "Browser"], ["terminals", "Chats"]];      // "Browser" is the live in-app browser

const ids = TABS.map((t) => t[0]), KEY = "byx.v2.panelSplit";          // saved per browser: which pane each tab sits in and where the dividers are
const controlsIn = (root) => [...root.querySelectorAll("button, a[href], input, select, textarea, summary, [tabindex]")];
const stored = () => { try { return localStorage.getItem(KEY) || ""; } catch { return ""; } };

/**
 * opts.web: { send, on }: the socket and message bus the Web tab talks to the live browser through.
 * opts.tabPrefs: which tabs each chat shows (app.js: { get(), set(next), toggle(id, tab, show), reset(id), openSettings() }); none = every tab.
 * opts.net: where the chat runs (lib/net.js); opts.omit: tabs this panel never shows (a chat on a Linked Server: the Browser tab is this computer's live browser).
 * opts.actions: lib/panelActions.js (Compact now, Carry on, New chat in this folder, Copy path); opts.refreshAttach: reload the attachments after a chip's remove.
 */
export function createPanel({ openAttach, useFile, web: webIO, tabPrefs = null, net = undefined, omit = [], actions = null, refreshAttach = undefined, onAgent = undefined } = {}) {
  let last = null, split = readSplit(stored(), ids), vis = ids, chatId = "";      // vis: the tabs the chat on screen shows (chatId), in the default order
  const tc = createTabContent({ openAttach, useFile, web: webIO, net, actions, refreshAttach, onAgent, onChange: () => redraw() }), web = tc.web, renderTab = tc.renderTab;
  const el = h("aside", { class: "panel", "aria-label": "Session details" });
  // The drawer's own header (shown below 1100px only, details.css): the title, and app.js puts its close button here.
  const sub = h("span", { class: "panel-dh-s" });
  const head = h("div", { class: "panel-dh" }, h("div", { class: "panel-dh-tt" }, h("b", { class: "panel-dh-t" }, "Details"), sub));
  el.append(head);
  let uid = 0; const idBase = "pnl" + Math.random().toString(36).slice(2, 7);

  // ---- the grid: four panes (top left, top right, bottom left, bottom right), each with its own tabs. A tab is dragged between them, or moved from the button's menu (touch and keyboard).
  const pane = (slot) => {
    const bodyId = idBase + "-" + slot + "-body";
    const tabs = h("div", { class: "panel-tabs", role: "tablist", "aria-label": "Details tabs" }), body = h("div", { class: "panel-body", id: bodyId, role: "tabpanel" });
    const mv = h("button", { type: "button", class: "iconbtn pane-mv", "aria-haspopup": "menu", onClick: () => moveMenu(slot, mv) }, icon(tabPrefs ? "dots" : "layout", 14));
    if (tabPrefs) wireRowMenu(tabs, (at) => moveMenu(slot, tabs, at));      // the row's own menu in place of the WebView's (Back, Refresh, Print)
    const el = h("section", { class: "pane pane--" + slot, "aria-label": "Details, " + SLOT_LABEL[slot] }, h("div", { class: "pane-h" }, tabs, mv), body);
    const p = { slot, tabs, body, bodyId, mv, el, active: "", sig: "", btns: new Map() };
    tabs.addEventListener("keydown", (e) => tabKey(p, e));
    return p;
  };
  const P = { tl: pane("tl"), tr: pane("tr"), bl: pane("bl"), br: pane("br") };
  const sep = (cls, orient, label) => h("div", { class: cls, role: "separator", "aria-orientation": orient, tabindex: "0", "aria-label": label, title: "Drag to resize, double click to reset", "aria-valuemin": "20", "aria-valuemax": "80" });
  const hdiv = sep("pane-div", "horizontal", "Resize the top and bottom rows"), vdT = sep("pane-vdiv", "vertical", "Resize the two panes in the top row"), vdB = sep("pane-vdiv", "vertical", "Resize the two panes in the bottom row");
  const rowT = h("div", { class: "prow prow--top" }, P.tl.el, vdT, P.tr.el), rowB = h("div", { class: "prow prow--bottom" }, P.bl.el, vdB, P.br.el);
  // A tab is dragged with the mouse (lib/pointerDrag.js): once it moves, four drop zones cover the panel's four places; letting go over one puts the tab there.
  let dragging = false, pending = false;
  const zones = {}, group = "ptab-" + idBase;
  for (const s of SLOTS) {
    const z = zones[s] = h("div", { class: "pane-drop", hidden: true }, h("span", null));
    dropZone(z, group, s);
  }
  // every tab hidden in this chat (lib/panelTabs.js): say so, with the way back
  const none = h("div", { class: "panel-none", hidden: true }, h("p", null, "Every tab is hidden in this chat."),
    h("button", { type: "button", class: "btn", onClick: () => { if (tabPrefs && chatId) tabPrefs.set(showAll(tabPrefs.get(), chatId)); } }, "Show all tabs"));
  el.append(rowT, hdiv, rowB, none, ...SLOTS.map((s) => zones[s]));

  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(split)); } catch { /* the split is only a convenience */ } };
  const place = (id, to) => {
    const next = moveTab(split, id, to, ids); if (next === split) return;
    split = next; P[to].active = id; save(); redraw();
    // two panes side by side need room: a narrow panel is widened (app.js listens)
    const row = layoutOf(split, vis).rows.find((r) => r.cells.includes(to)), w = el.getBoundingClientRect().width;
    if (row && row.cells.length === 2 && w && w < SIDE_BY_SIDE_MIN) document.dispatchEvent(new CustomEvent("byx:panel-min", { detail: { width: SIDE_BY_SIDE_MIN } }));
  };
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  // The pane's button and a right click on its tab row: with tab prefs, which tabs this chat shows, then moving the chosen tab to another part of the panel.
  function moveMenu(slot, anchor, at) {
    const id = P[slot].active, now = panesOf(split, vis);
    const moves = id ? moveItems(SLOTS.filter((s) => s !== slot).map((s) => ({ label: cap(SLOT_LABEL[s]), value: s, hint: now[s].length ? "joins its tabs" : "new pane" }))) : [];
    if (tabPrefs && chatId) { openPanelTabsMenu(anchor, tabPrefs, chatId, { at, after: moves, onOther: (it) => place(id, it.value) }); return; }
    if (id) menu(anchor, moves, (it) => place(id, it.value), at ? { at } : {});
  }
  function endDrag() {
    dragging = false; el.classList.remove("panel--dragging"); for (const s of SLOTS) { zones[s].classList.remove("on"); zones[s].hidden = true; }
    if (pending) { pending = false; redraw(); }
  }
  function startDrag(id) {
    dragging = true; el.classList.add("panel--dragging");
    const zs = zonesOf(split, vis), now = panesOf(split, vis), cur = slotOf(split, id);
    for (const s of SLOTS) {
      const z = zones[s], r = zs[s];
      z.style.cssText = "left:calc(" + r.left + "% + 4px);top:calc(" + r.top + "% + 4px);width:calc(" + r.width + "% - 8px);height:calc(" + r.height + "% - 8px)";      // inset 4px so neighbouring zones do not touch
      z.firstChild.textContent = s === cur ? "Keep it here" : now[s].length ? "Add it to the " + SLOT_LABEL[s] + " tabs" : "Split: show it in the " + SLOT_LABEL[s];
      z.hidden = false;
    }
  }
  const tabDrag = (id, label) => ({ group, scope: "panel", payload: id, label: () => label, axis: "x",
    start: () => startDrag(id), accept: (s, _id, at) => { for (const x of SLOTS) zones[x].classList.toggle("on", zones[x] === at.el); return true; },
    leave: (s) => zones[s].classList.remove("on"), drop: (s, tid) => { endDrag(); place(tid, s); }, end: () => { if (dragging) endDrag(); } });
  // Each divider: a drag on the window while it lasts (not only through pointer capture), so it follows the pointer over the chat, an iframe or anything else.
  function wireDivider(div, vertical, rectOf, get, set) {
    const put = (r) => { const b = rectOf(); set(vertical ? clampPx(r, b.width, MIN_PANE.w) : clampPx(r, b.height, MIN_PANE.h)); };      // never a sliver
    const step = perFrame((p) => { const b = rectOf(); put(vertical ? dragRatio(p, b.left, b.width) : dragRatio(p, b.top, b.height)); });      // read then write, once a frame
    const onMove = (e) => step.push(vertical ? e.clientX : e.clientY);
    const end = (e) => {
      if (!div.classList.contains("rz--drag")) return;
      step.flush(); layoutDrag.end();
      div.classList.remove("rz--drag"); el.classList.remove("panel--sizing", "panel--sizing-x"); removeEventListener("pointermove", onMove); removeEventListener("pointerup", end); removeEventListener("pointercancel", end);
      try { div.releasePointerCapture(e.pointerId); } catch { /* ignore */ } save();
    };
    div.addEventListener("pointerdown", (e) => {
      if (e.button != null && e.button !== 0) return;
      e.preventDefault(); try { div.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      div.classList.add("rz--drag"); el.classList.add("panel--sizing"); layoutDrag.begin(); if (vertical) el.classList.add("panel--sizing-x");
      addEventListener("pointermove", onMove); addEventListener("pointerup", end); addEventListener("pointercancel", end);
    });
    div.addEventListener("dblclick", () => { set(RATIO.def); save(); });
    div.addEventListener("keydown", (e) => { const r = keyRatio(get(), e.key, e.shiftKey, vertical); if (r == null) return; e.preventDefault(); put(r); save(); });
  }
  wireDivider(hdiv, false, () => el.getBoundingClientRect(), () => split.ratio, (r) => { split = { ...split, ratio: r }; applyRatios(); });
  wireDivider(vdT, true, () => rowT.getBoundingClientRect(), () => split.cols.top, (r) => { split = { ...split, cols: { ...split.cols, top: r } }; applyRatios(); });
  wireDivider(vdB, true, () => rowB.getBoundingClientRect(), () => split.cols.bottom, (r) => { split = { ...split, cols: { ...split.cols, bottom: r } }; applyRatios(); });

  // Sizes: the rows share the height, the two panes of a row share its width; anything not split fills its space.
  function applyRatios() {
    const { rows, p } = layoutOf(split, vis), two = rows.length === 2, colT = p.tl.length && p.tr.length, colB = p.bl.length && p.br.length;
    rowT.style.flex = two ? split.ratio + " 1 0" : "1 1 0"; rowB.style.flex = two ? 1 - split.ratio + " 1 0" : "1 1 0";
    P.tl.el.style.flex = colT ? split.cols.top + " 1 0" : "1 1 0"; P.tr.el.style.flex = colT ? 1 - split.cols.top + " 1 0" : "1 1 0";
    P.bl.el.style.flex = colB ? split.cols.bottom + " 1 0" : "1 1 0"; P.br.el.style.flex = colB ? 1 - split.cols.bottom + " 1 0" : "1 1 0";
    hdiv.setAttribute("aria-valuenow", String(Math.round(split.ratio * 100))); vdT.setAttribute("aria-valuenow", String(Math.round(split.cols.top * 100))); vdB.setAttribute("aria-valuenow", String(Math.round(split.cols.bottom * 100)));
  }

  // The tab list's keys (spec 3): Left / Right (and Up / Down) step to the next tab and show it, Home and End jump to the ends. The focus moves with the choice.
  function tabKey(p, e) {
    const list = panesOf(split, vis)[p.slot], i = list.indexOf(p.active), n = list.length, k = e.key;
    if (!n || e.altKey || e.ctrlKey || e.metaKey) return;
    const j = k === "ArrowRight" || k === "ArrowDown" ? (i + 1) % n : k === "ArrowLeft" || k === "ArrowUp" ? (i - 1 + n) % n : k === "Home" ? 0 : k === "End" ? n - 1 : -1;
    if (j < 0) return;
    e.preventDefault(); p.active = list[j]; redraw();
    const b = p.btns.get(list[j]); if (b) b.focus();
  }
  // The tab buttons are made once per set of tabs and updated in place, so a redraw (about once a second) never takes the focus away from the tab list.
  function drawTabs(p, tabsOf, live) {
    const sig = tabsOf.map((t) => t[0]).join(",");
    if (sig !== p.sig) {
      p.sig = sig; p.btns = new Map(); clear(p.tabs);
      for (const [id, label] of tabsOf) {
        const b = h("button", { type: "button", role: "tab", id: idBase + "-" + p.slot + "-" + id + "-" + (++uid), class: "ptab", "aria-controls": p.bodyId, title: "Drag to another part of the panel to split it", onClick: () => { p.active = id; redraw(); } }, label);
        dragSource(b, tabDrag(id, label)); p.tabs.append(b); p.btns.set(id, b);
      }
    }
    for (const [id, b] of p.btns) {
      const on = p.active === id;
      b.className = "ptab" + (on ? " on" : "") + (id === "web" && live.open ? " ptab--live" + (live.busy ? " ptab--busy" : "") : "");
      b.setAttribute("aria-selected", String(on)); b.tabIndex = on ? 0 : -1;
      if (on) p.body.setAttribute("aria-labelledby", b.id);
    }
  }
  function drawPane(p, st, session, td) {
    const list = panesOf(split, vis)[p.slot], tabsOf = TABS.filter(([id]) => list.includes(id));
    if (!list.includes(p.active)) p.active = list[0] || "";
    // The Web tab keeps its element, address field and focus across redraws (the store changes every second): only its state is refreshed.
    const keepWeb = !!web && !!session && p.active === "web" && p.body.firstChild === web.el && p.body.childNodes.length === 1;
    // A redraw rebuilds the tab's content: the scroll position and the focused control (by its place among the controls) are put back, so a keyboard user is not thrown out every second.
    const fa = document.activeElement, focusAt = !keepWeb && fa && p.body.contains(fa) ? controlsIn(p.body).indexOf(fa) : -1, top = p.body.scrollTop;
    if (!keepWeb) clear(p.body);
    const live = web && session ? web.liveFor(session.id) : { open: false };
    drawTabs(p, tabsOf, live);
    const mvLabel = tabPrefs ? "Move this tab, or show and hide tabs in this chat" : "Move this tab to another part of the panel";
    p.mv.hidden = !list.length; p.mv.title = mvLabel; p.mv.setAttribute("aria-label", mvLabel);
    if (keepWeb) web.show(session.id, st.conn); else if (p.active) renderTab(p.active, p.body, st, session, td);
    if (!keepWeb) { p.body.scrollTop = top; if (focusAt >= 0) { const n = controlsIn(p.body)[focusAt]; if (n) n.focus({ preventScroll: true }); } }
  }
  // session: a terminal chat as termAsSession() makes it. td: { siblings } from termPanel.js terminalPanelData().
  function draw(st, session, td) {
    last = { st, session, td };
    if (dragging) { pending = true; return; }         // the tab being dragged must stay in the page until it is dropped
    chatId = session && session.id ? String(session.id) : "";
    sub.textContent = session ? session.name || "" : "";
    const hidden = tabPrefs && chatId ? hiddenFor(tabPrefs.get(), chatId) : [];
    vis = ids.filter((id) => !hidden.includes(id) && !omit.includes(id));
    none.hidden = !!vis.length;
    if (!vis.length) {      // every tab hidden in this chat: a note in place of the panes
      for (const s of SLOTS) { P[s].el.hidden = true; clear(P[s].tabs); P[s].sig = ""; P[s].btns = new Map(); clear(P[s].body); }
      rowT.hidden = rowB.hidden = hdiv.hidden = true;
      if (web) web.hide();
      return;
    }
    const { rows, p } = layoutOf(split, vis), two = rows.length === 2;
    for (const s of SLOTS) P[s].el.hidden = !p[s].length;
    rowT.hidden = !p.tl.length && !p.tr.length; rowB.hidden = !p.bl.length && !p.br.length; hdiv.hidden = !two;
    vdT.hidden = !(p.tl.length && p.tr.length); vdB.hidden = !(p.bl.length && p.br.length);
    el.classList.toggle("panel--split", two || rows[0].cells.length > 1);
    const corner = rows[0].cells[rows[0].cells.length - 1];      // the top-right-most pane: on a phone the close button sits over its tab row
    for (const s of SLOTS) P[s].el.classList.toggle("pane--corner", s === corner);
    for (const s of SLOTS) { if (p[s].length) drawPane(P[s], st, session, td); else { clear(P[s].tabs); P[s].sig = ""; P[s].btns = new Map(); clear(P[s].body); } }
    applyRatios();
    if (web && !(session && SLOTS.some((s) => p[s].length && P[s].active === "web"))) web.hide();      // another tab is showing: stop the picture stream
  }
  function redraw() { if (last) draw(last.st, last.session, last.td); }
  /** The drawer just opened (app.js): the focus goes to the chosen tab of the first pane that shows. */
  function focusTabs() {
    for (const s of SLOTS) { const p = P[s]; if (p.el.hidden || !p.active) continue; const b = p.btns.get(p.active); if (b) { b.focus(); return true; } }
    return false;
  }
  return { el, head, draw, redraw, focusTabs };
}
