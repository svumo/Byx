// The multiplexer view: several chats open at once, in windows (state and rules: lib/mux.js). Every window is a full chat (its own createTermView)
// under a slim bar. The bar has a strip of chat tabs (the chats attached to this window: click one to show it, X to close it, + to attach another) and a second row
// of panel tabs: Chat, then Context, Browser, Terminals, Files and Process as full tabs of that window (the same screens the right-hand panel shows, ui/tabContent.js).
// A window is dragged by its grip to a new place in the grid. Windows are pooled: closing one keeps its pieces for the next.
import { h, clear } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { segmented, sidebarToggle } from "../components.js";
import { createTermView } from "./termView.js";
import { createTabContent } from "./tabContent.js";
import { terminalPanelData } from "../lib/termPanel.js";
import { statusInfo } from "../lib/termData.js";
import { atPath } from "../lib/filesView.js";
import { WIN_TABS, MUX_MODES, MUX_MODE_LABEL, MUX_MAX, gridFor, tabOf, dropBefore, groupsOf } from "../lib/mux.js";

/**
 * deps: the same ones createTermView takes (ws, bus, getState, nav, refreshTerms), plus openAttach and web ({ send, on }) for the tabs.
 * cb: { onFocus(id), onClose(id), onMove(id, beforeId), onTab(id, tab), onMode(mode), onAdd(anchor), onNew(id), onExit(), onTabSelect(id), onTabClose(id), onTabAdd(anchor, id) }.
 * Windows are keyed by their group key (lib/mux.js groups[].u), not by chat: a window keeps its pieces when it shows another of its chats.
 */
export function createMux({ ws, bus, getState, nav, refreshTerms, openAttach, web, cb }) {
  const statsById = new Map();                  // each window's chat has its own context/cost numbers (the single chat's store.termStats holds one chat's)
  const scoped = (id) => {
    const st = getState(), s = statsById.get(id);
    const route = { ...st.route, dest: "sessions", id };
    if (id !== st.route.id) route.tab = "";      // a ?tab=term link is for the chat it names, not for every window of the split
    return { ...st, route, termStats: s ? { id, stats: s } : null };
  };
  const wins = new Map(), pool = [], all = [];       // group key -> window; windows not in use; every window ever made (notes are told to all of them)
  const winOf = (id) => { for (const w of wins.values()) if (w.id === id) return w; return null; };      // the window that is showing this chat
  let mux = null, dragId = "", gridNow = { cols: 1, rows: 1 };

  function makeWin() {
    const w = { id: "", u: "", tab: "chat", lastTab: "", strip: "" };
    w.view = createTermView({ ws, bus, getState: () => scoped(w.id), nav, refreshTerms, compact: true, setStats: (id, stats) => { statsById.set(id, stats); } });
    w.tc = createTabContent({ openAttach, useFile: (rel) => { w.view.composer.insertText(atPath(rel)); cb.onTab(w.id, "chat"); }, web, onChange: () => { if (mux && w.tab === "web") drawTab(w); } });
    w.grip = h("span", { class: "mwin-grip", draggable: "true", role: "button", tabindex: "0", title: "Drag to move this window", "aria-label": "Move this window" }, icon("grip", 16));
    w.tabsEl = h("div", { class: "mwin-tabs", role: "tablist" });
    w.close = h("button", { class: "iconbtn mwin-x", type: "button", title: "Close this window", "aria-label": "Close this window", onClick: () => cb.onClose(w.id) }, icon("x", 16));
    w.ctabs = h("div", { class: "mwin-ctabs", role: "tablist", "aria-label": "Chats in this window" });
    w.plus = h("button", { class: "iconbtn ctab-add", type: "button", title: "Add a chat as a tab in this window", "aria-label": "Add a chat as a tab in this window", onClick: (e) => cb.onTabAdd(e.currentTarget, w.id) }, icon("plus", 15));
    w.bar = h("div", { class: "mwin-bar" }, w.grip, w.ctabs, w.plus, w.close, w.tabsEl);
    w.chatHost = h("div", { class: "mwin-chat" }, w.view.el);
    w.tabHost = h("div", { class: "mwin-tab panel-body", hidden: true });
    w.body = h("div", { class: "mwin-body" }, w.chatHost, w.tabHost);
    w.el = h("section", { class: "mwin", "aria-label": "Chat window" }, w.bar, w.body);
    // a window the pointer or keyboard enters is the focused one: the page's route (sidebar highlight, the title) follows it
    w.el.addEventListener("pointerdown", () => cb.onFocus(w.id), true);
    w.el.addEventListener("focusin", () => cb.onFocus(w.id));
    // dragging: the grip starts it; the other windows take the drop (left or right half, top or bottom half when stacked)
    w.grip.addEventListener("dragstart", (e) => {
      dragId = w.id; try { e.dataTransfer.setData("application/x-byx-win", w.id); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setDragImage(w.el, 24, 18); } catch { /* ignore */ }
      setTimeout(() => { if (dragId) el.classList.add("mux--dragging"); }, 0);      // after the drag image is taken: the pictures inside a window must not swallow the drop
    });
    w.grip.addEventListener("dragend", endDrag);
    w.el.addEventListener("dragover", (e) => {
      if (!dragId || dragId === w.id) return;
      e.preventDefault(); e.dataTransfer.dropEffect = "move";
      const after = sideOf(w, e); w.el.classList.toggle("mwin--over-before", !after); w.el.classList.toggle("mwin--over-after", after);
    });
    w.el.addEventListener("dragleave", (e) => { if (!w.el.contains(e.relatedTarget)) w.el.classList.remove("mwin--over-before", "mwin--over-after"); });
    w.el.addEventListener("drop", (e) => {
      e.preventDefault(); const id = dragId, after = sideOf(w, e); endDrag();
      if (id && id !== w.id) cb.onMove(id, dropBefore(mux.ids, w.id, after));
    });
    all.push(w);
    return w;
  }
  const sideOf = (w, e) => { const r = w.el.getBoundingClientRect(); return gridNow.cols > 1 ? e.clientX > r.left + r.width / 2 : e.clientY > r.top + r.height / 2; };
  function endDrag() { dragId = ""; el.classList.remove("mux--dragging"); for (const w of all) w.el.classList.remove("mwin--over-before", "mwin--over-after"); }

  const modes = segmented({ options: MUX_MODES.map((m) => ({ value: m, label: MUX_MODE_LABEL[m] })), value: "auto", onChange: (m) => cb.onMode(m) });
  const addBtn = h("button", { class: "btn", type: "button", onClick: (e) => cb.onAdd(e.currentTarget) }, icon("plus", 14), h("span", { class: "btn-t" }, "Add chat"));
  const countEl = h("small", null);
  const bar = h("div", { class: "mux-bar" }, sidebarToggle(), h("b", { class: "mux-bar-t" }, "Split view"), countEl, h("span", { class: "grow" }), modes, addBtn,
    h("button", { class: "btn", type: "button", title: "Back to one chat (the focused one)", onClick: () => cb.onExit() }, "Exit split"));
  const grid = h("div", { class: "mux-grid" });
  const el = h("section", { class: "mux", "aria-label": "Split view of chats" }, bar, grid);

  function drawTab(w) {
    const id = w.id, sc = scoped(id), td = terminalPanelData(sc, id), s = td && td.session, wv = w.tc.web;
    const keepWeb = !!wv && !!s && w.tab === "web" && w.tabHost.firstChild === wv.el && w.tabHost.childNodes.length === 1;      // the browser tab keeps its element, address field and focus across redraws
    if (!keepWeb) clear(w.tabHost);
    if (keepWeb) wv.show(id, sc.conn); else w.tc.renderTab(w.tab, w.tabHost, sc, s, td);
  }
  // The chat tabs of a window. Rebuilt only when a title, a status dot, the tab order or the showing tab changes (a rebuild between a press and a release would lose the click).
  function drawStrip(w, st, g) {
    const rows = g.chats.map((cid) => {
      const s = (st.v2terms || []).find((t) => t.id === cid);
      return { id: cid, title: (s && (s.title || s.name)) || "Claude terminal", sub: s ? (s.project || (s.cwd || "").split(/[\\/]/).filter(Boolean).pop() || "") : "", dot: statusInfo(s && s.status).dot };
    });
    const sig = g.active + "\n" + rows.map((r) => [r.id, r.title, r.sub, r.dot].join("|")).join("\n");
    if (w.strip === sig) return;
    w.strip = sig; clear(w.ctabs);
    const many = rows.length > 1;
    for (const r of rows) {
      const on = r.id === g.active;
      const t = h("div", { class: "ctab" + (on ? " on" : ""), role: "tab", tabindex: "0", "aria-selected": String(on), title: r.title + (r.sub ? " · " + r.sub : ""), onClick: () => cb.onTabSelect(r.id) },
        h("span", { class: "dot dot--" + r.dot }), h("span", { class: "ctab-t" }, r.title),
        many ? h("button", { class: "ctab-x", type: "button", title: "Close this tab", "aria-label": "Close " + r.title, onClick: (e) => { e.stopPropagation(); cb.onTabClose(r.id); } }, icon("x", 12)) : null);
      t.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target === t) { e.preventDefault(); cb.onTabSelect(r.id); } });
      w.ctabs.append(t);
    }
    const on = w.ctabs.querySelector(".ctab.on"); if (on && on.scrollIntoView) on.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  function drawWin(w, st, focused) {
    const id = w.id, tab = tabOf(mux, id), g = w.group;
    w.el.classList.toggle("mwin--focus", focused);
    drawStrip(w, st, g);
    if (w.tab !== tab || w.lastTab !== id + "|" + tab) {
      w.tab = tab; w.lastTab = id + "|" + tab; clear(w.tabsEl);
      for (const [t, label] of WIN_TABS) w.tabsEl.append(h("button", { type: "button", role: "tab", class: "ptab mtab" + (t === tab ? " on" : ""), "aria-selected": String(t === tab), onClick: () => cb.onTab(id, t) }, label));
      w.tabsEl.append(h("button", { type: "button", class: "mtab-new", title: "New chat in this window's project", "aria-label": "New chat in this window's project", onClick: () => cb.onNew(id) }, icon("plus", 14), "New chat"));      // apart from the tabs, at the far right
      w.chatHost.hidden = tab !== "chat"; w.tabHost.hidden = tab === "chat";
      if (tab === "chat") clear(w.tabHost);
    }
    w.view.update(scoped(id));
    if (tab !== "chat") drawTab(w);
    if (tab !== "web" && w.tc.web) w.tc.web.hide();
    if (tab === "chat" && focused && w.askFocus) { w.askFocus = false; w.view.focus(); }
  }

  function release(w) { wins.delete(w.u); w.view.hide(); if (w.tc.web) w.tc.web.hide(); w.id = ""; w.u = ""; w.group = null; w.tab = "chat"; w.lastTab = ""; w.strip = ""; w.el.remove(); pool.push(w); }
  // The window shows another of its chats (a tab was picked): the chat view starts over for it, like a window taken from the pool.
  function retarget(w, id, focusIt) { w.view.hide(); if (w.tc.web) w.tc.web.hide(); w.id = id; w.tab = "chat"; w.lastTab = ""; w.askFocus = focusIt; }

  return {
    el,
    update(st, m) {
      mux = m; const gs = groupsOf(m); gridNow = gridFor(gs.length, m.mode);
      for (const [u, w] of [...wins]) if (!gs.some((g) => g.u === u)) release(w);
      for (const g of gs) {
        let w = wins.get(g.u);
        if (!w) { w = pool.pop() || makeWin(); w.u = g.u; w.id = g.active; wins.set(g.u, w); w.askFocus = g.active === m.focus; }
        else if (w.id !== g.active) retarget(w, g.active, g.active === m.focus);
        w.group = g;
      }
      const order = gs.map((g) => wins.get(g.u).el);
      if (order.some((n, i) => grid.children[i] !== n) || grid.children.length !== order.length) grid.replaceChildren(...order);      // moved only when the order really changed (a moved picture would reload)
      grid.style.gridTemplateColumns = "repeat(" + gridNow.cols + ", minmax(320px, 1fr))"; grid.style.gridTemplateRows = "repeat(" + gridNow.rows + ", minmax(" + (gridNow.rows > 1 ? "440px" : "0px") + ", 1fr))";
      modes.setValue(m.mode); countEl.textContent = gs.length + " of " + MUX_MAX + " windows"; addBtn.disabled = false;
      for (const g of gs) drawWin(wins.get(g.u), st, g.active === m.focus);
    },
    hide() { for (const w of [...wins.values()]) release(w); mux = null; },
    focusWindow(id) { const w = winOf(id); if (w) w.view.focus(); },
    openIds: () => [...wins.values()].map((w) => w.id),
    /** A note or flash for a chat: the window showing it, else false (the caller parks it). */
    flashFor(id, kind, text) { const w = winOf(String(id)); if (!w) return false; w.view.flashFor(id, kind, text); return true; },
    attachNote(n) { for (const w of all) w.view.attachNote(n); },
    hasContent: () => all.some((w) => w.view.composer.hasContent()),
  };
}
