// Right-hand panel of a terminal chat (340px, collapsible): real facts about the terminal and what is attached to the chat.
import { h, clear } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { createTabContent } from "./tabContent.js";
import { readSplit, panesOf, moveTab, layoutOf, zonesOf, slotOf, dragRatio, keyRatio, clampPx, MIN_PANE, RATIO, SLOTS, SLOT_LABEL, SIDE_BY_SIDE_MIN } from "../lib/panelSplit.js";
import { menu } from "../components.js";

const TABS = [["context", "Context"], ["files", "Files"], ["web", "Browser"], ["process", "Process"], ["terminals", "Terminals"]];      // "Browser" is the live in-app browser

const ids = TABS.map((t) => t[0]), KEY = "byx.v2.panelSplit";          // saved per browser: which pane each tab sits in and where the dividers are
const stored = () => { try { return localStorage.getItem(KEY) || ""; } catch { return ""; } };

/** opts.web: { send, on }: the socket and message bus the Web tab talks to the live browser through. */
export function createPanel({ openAttach, useFile, web: webIO } = {}) {
  let last = null, split = readSplit(stored(), ids);
  const tc = createTabContent({ openAttach, useFile, web: webIO, onChange: () => redraw() }), web = tc.web, renderTab = tc.renderTab;
  const el = h("aside", { class: "panel", "aria-label": "Session details" });

  // ---- the grid: four panes (top left, top right, bottom left, bottom right), each with its own tabs. A tab is dragged between them, or moved from the button's menu (touch and keyboard).
  const pane = (slot) => {
    const tabs = h("div", { class: "panel-tabs", role: "tablist" }), body = h("div", { class: "panel-body" });
    const mv = h("button", { type: "button", class: "iconbtn pane-mv", "aria-haspopup": "menu", onClick: () => moveMenu(slot, mv) }, icon("layout", 14));
    const el = h("section", { class: "pane pane--" + slot, "aria-label": "Details, " + SLOT_LABEL[slot] }, h("div", { class: "pane-h" }, tabs, mv), body);
    return { slot, tabs, body, mv, el, active: "" };
  };
  const P = { tl: pane("tl"), tr: pane("tr"), bl: pane("bl"), br: pane("br") };
  const sep = (cls, orient, label) => h("div", { class: cls, role: "separator", "aria-orientation": orient, tabindex: "0", "aria-label": label, title: "Drag to resize, double click to reset", "aria-valuemin": "20", "aria-valuemax": "80" });
  const hdiv = sep("pane-div", "horizontal", "Resize the top and bottom rows"), vdT = sep("pane-vdiv", "vertical", "Resize the two panes in the top row"), vdB = sep("pane-vdiv", "vertical", "Resize the two panes in the bottom row");
  const rowT = h("div", { class: "prow prow--top" }, P.tl.el, vdT, P.tr.el), rowB = h("div", { class: "prow prow--bottom" }, P.bl.el, vdB, P.br.el);
  let dragging = false, pending = false, dragId = "";
  const zones = {};
  for (const s of SLOTS) {
    const z = zones[s] = h("div", { class: "pane-drop", hidden: true }, h("span", null));
    z.addEventListener("dragover", (e) => { if (!dragId) return; e.preventDefault(); e.dataTransfer.dropEffect = "move"; z.classList.add("on"); });
    z.addEventListener("dragleave", () => z.classList.remove("on"));
    z.addEventListener("drop", (e) => { e.preventDefault(); const id = dragId; endDrag(); if (id) place(id, s); });
  }
  el.append(rowT, hdiv, rowB, ...SLOTS.map((s) => zones[s]));

  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(split)); } catch { /* the split is only a convenience */ } };
  const place = (id, to) => {
    const next = moveTab(split, id, to, ids); if (next === split) return;
    split = next; P[to].active = id; save(); redraw();
    // two panes side by side need room: a narrow panel is widened (app.js listens)
    const row = layoutOf(split, ids).rows.find((r) => r.cells.includes(to)), w = el.getBoundingClientRect().width;
    if (row && row.cells.length === 2 && w && w < SIDE_BY_SIDE_MIN) document.dispatchEvent(new CustomEvent("byx:panel-min", { detail: { width: SIDE_BY_SIDE_MIN } }));
  };
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  function moveMenu(slot, anchor) {
    const id = P[slot].active; if (!id) return;
    const now = panesOf(split, ids);
    menu(anchor, [{ title: "Move this tab to" }, ...SLOTS.filter((s) => s !== slot).map((s) => ({ label: cap(SLOT_LABEL[s]), value: s, hint: now[s].length ? "joins its tabs" : "new pane" }))], (it) => place(id, it.value));
  }
  function endDrag() {
    dragging = false; dragId = ""; el.classList.remove("panel--dragging"); for (const s of SLOTS) { zones[s].classList.remove("on"); zones[s].hidden = true; }
    if (pending) { pending = false; redraw(); }
  }
  addEventListener("dragend", () => { if (dragging) endDrag(); }, true); addEventListener("drop", () => { if (dragging) setTimeout(() => dragging && endDrag(), 0); }, true);
  function startDrag(id, e) {
    dragId = id; try { e.dataTransfer.setData("application/x-byx-tab", id); e.dataTransfer.effectAllowed = "move"; } catch { /* ignore */ }
    setTimeout(() => {                                // after the browser has taken its drag image, so the overlay cannot cancel the drag
      if (!dragId) return;
      dragging = true; el.classList.add("panel--dragging");
      const zs = zonesOf(split, ids), now = panesOf(split, ids), cur = slotOf(split, dragId);
      for (const s of SLOTS) {
        const z = zones[s], r = zs[s];
        z.style.cssText = "left:calc(" + r.left + "% + 4px);top:calc(" + r.top + "% + 4px);width:calc(" + r.width + "% - 8px);height:calc(" + r.height + "% - 8px)";      // inset 4px so neighbouring zones do not touch
        z.firstChild.textContent = s === cur ? "Keep it here" : now[s].length ? "Add it to the " + SLOT_LABEL[s] + " tabs" : "Split: show it in the " + SLOT_LABEL[s];
        z.hidden = false;
      }
    }, 0);
  }
  // Each divider: a drag on the window while it lasts (not only through pointer capture), so it follows the pointer over the chat, an iframe or anything else.
  function wireDivider(div, vertical, rectOf, get, set) {
    const put = (r) => { const b = rectOf(); set(vertical ? clampPx(r, b.width, MIN_PANE.w) : clampPx(r, b.height, MIN_PANE.h)); };      // never a sliver
    const onMove = (e) => { const b = rectOf(); put(vertical ? dragRatio(e.clientX, b.left, b.width) : dragRatio(e.clientY, b.top, b.height)); };
    const end = (e) => {
      if (!div.classList.contains("rz--drag")) return;
      div.classList.remove("rz--drag"); el.classList.remove("panel--sizing", "panel--sizing-x"); removeEventListener("pointermove", onMove); removeEventListener("pointerup", end); removeEventListener("pointercancel", end);
      try { div.releasePointerCapture(e.pointerId); } catch { /* ignore */ } save();
    };
    div.addEventListener("pointerdown", (e) => {
      if (e.button != null && e.button !== 0) return;
      e.preventDefault(); try { div.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      div.classList.add("rz--drag"); el.classList.add("panel--sizing"); if (vertical) el.classList.add("panel--sizing-x");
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
    const { rows, p } = layoutOf(split, ids), two = rows.length === 2, colT = p.tl.length && p.tr.length, colB = p.bl.length && p.br.length;
    rowT.style.flex = two ? split.ratio + " 1 0" : "1 1 0"; rowB.style.flex = two ? 1 - split.ratio + " 1 0" : "1 1 0";
    P.tl.el.style.flex = colT ? split.cols.top + " 1 0" : "1 1 0"; P.tr.el.style.flex = colT ? 1 - split.cols.top + " 1 0" : "1 1 0";
    P.bl.el.style.flex = colB ? split.cols.bottom + " 1 0" : "1 1 0"; P.br.el.style.flex = colB ? 1 - split.cols.bottom + " 1 0" : "1 1 0";
    hdiv.setAttribute("aria-valuenow", String(Math.round(split.ratio * 100))); vdT.setAttribute("aria-valuenow", String(Math.round(split.cols.top * 100))); vdB.setAttribute("aria-valuenow", String(Math.round(split.cols.bottom * 100)));
  }

  function drawPane(p, st, session, td) {
    const list = panesOf(split, ids)[p.slot], tabsOf = TABS.filter(([id]) => list.includes(id));
    if (!list.includes(p.active)) p.active = list[0] || "";
    // The Web tab keeps its element, address field and focus across redraws (the store changes every second): only its state is refreshed.
    const keepWeb = !!web && !!session && p.active === "web" && p.body.firstChild === web.el && p.body.childNodes.length === 1;
    clear(p.tabs); if (!keepWeb) clear(p.body);
    const live = web && session ? web.liveFor(session.id) : { open: false };
    for (const [id, label] of tabsOf) {
      const b = h("button", { type: "button", role: "tab", draggable: "true", class: "ptab" + (p.active === id ? " on" : "") + (id === "web" && live.open ? " ptab--live" + (live.busy ? " ptab--busy" : "") : ""), "aria-selected": String(p.active === id), title: "Drag to another part of the panel to split it", onClick: () => { p.active = id; redraw(); } }, label);
      b.addEventListener("dragstart", (e) => startDrag(id, e)); p.tabs.append(b);
    }
    p.mv.hidden = !list.length; p.mv.title = "Move this tab to another part of the panel"; p.mv.setAttribute("aria-label", "Move this tab to another part of the panel");
    if (keepWeb) web.show(session.id, st.conn); else if (p.active) renderTab(p.active, p.body, st, session, td);
  }
  // session: a terminal chat as termAsSession() makes it. td: { siblings } from termPanel.js terminalPanelData().
  function draw(st, session, td) {
    last = { st, session, td };
    if (dragging) { pending = true; return; }         // the tab being dragged must stay in the page until it is dropped
    const { rows, p } = layoutOf(split, ids), two = rows.length === 2;
    for (const s of SLOTS) P[s].el.hidden = !p[s].length;
    rowT.hidden = !p.tl.length && !p.tr.length; rowB.hidden = !p.bl.length && !p.br.length; hdiv.hidden = !two;
    vdT.hidden = !(p.tl.length && p.tr.length); vdB.hidden = !(p.bl.length && p.br.length);
    el.classList.toggle("panel--split", two || rows[0].cells.length > 1);
    const corner = rows[0].cells[rows[0].cells.length - 1];      // the top-right-most pane: on a phone the close button sits over its tab row
    for (const s of SLOTS) P[s].el.classList.toggle("pane--corner", s === corner);
    for (const s of SLOTS) { if (p[s].length) drawPane(P[s], st, session, td); else { clear(P[s].tabs); clear(P[s].body); } }
    applyRatios();
    if (web && !(session && SLOTS.some((s) => p[s].length && P[s].active === "web"))) web.hide();      // another tab is showing: stop the picture stream
  }
  function redraw() { if (last) draw(last.st, last.session, last.td); }
  return { el, draw, redraw };
}
