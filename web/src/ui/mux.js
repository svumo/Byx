// The multiplexer view: several chats open at once, in windows (state and rules: lib/mux.js). Every window is a full chat (its own createTermView)
// under a slim bar. The bar has a strip of chat tabs (the chats attached to this window: click one to show it, X to close it, + to attach another) and a second row
// of panel tabs: Chat, then Context, Browser, Terminals, Files and Process as full tabs of that window (the same screens the right-hand panel shows, ui/tabContent.js).
// The layout is a tree the person shapes by dragging (lib/mux.js layoutOf): drop a tab or a window (dragged by the empty space of its tab bar) on any side of a window to put it there (beside it or
// stacked above or below), and drag the lines between windows to size them. Windows are pooled: closing one keeps its pieces for the next.
import { h, clear } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { sidebarToggle, ptag, acct, menu } from "../components.js";
import { createTermView } from "./termView.js";
import { chatDot } from "../lib/projColor.js";
import { createTabContent } from "./tabContent.js";
import { terminalPanelData } from "../lib/termPanel.js";
import { atPath } from "../lib/filesView.js";
import { WIN_TABS, MUX_MAX, tabOf, groupsOf, layoutOf, resize, winMeta, panelRef, panelOf, chatOf, minSize } from "../lib/mux.js";
import { chatRow } from "../lib/chatRow.js";
import { dragChat } from "../lib/dragChat.js";
import { dragSource, dropZone } from "../lib/pointerDrag.js";
import { isRemoteId } from "../lib/machines.js";
import { createRemoteChat, locTag } from "./remoteChat.js";
import { hiddenFor, visibleTabs, shownTab } from "../lib/panelTabs.js";
import { openPanelTabsMenu, wireRowMenu, moveItems } from "./panelTabsMenu.js";
import { perFrame, layoutDrag } from "../lib/frame.js";

/**
 * deps: the same ones createTermView takes (session: this computer's engine session, getState, nav, refreshTerms), plus openAttach and web ({ send, on }) for the tabs.
 * cb: { onAgent(hash), onFocus(id), onClose(id), onWinMove(id, toId, side), onTab(id, tab), onExit(), onTabSelect(id), onTabClose(id), onTabAdd(anchor, id),
 *       onTabMove(id, toId, beforeId), onTabSplit(id, nearId, side), onMerge(id, toId), onLayout(tree), onChatDrop(id, toId, side | "" for the tab row),
 *       onPanel(id, tab, toId, side | "" for the tab row, beforeId) }.   side: "l" | "r" | "t" | "b"
 * A panel tab (Context, Browser, Terminals, Files, Process) of the panel tab row drags too: onto a side of any window it opens in a window of its own there (a
 * panel window, lib/mux.js panelRef), onto a tab strip it joins that window as a tab; the row's menu has the same as "Move this tab to" for the keyboard and touch.
 * A panel window shows only that panel of its chat, under a chat tab named for it, and drags, merges and closes like any chat tab.
 * Dragging: a chat tab onto a tab strip moves it there (or reorders it); onto a side of a window it splits off into a window of its own on that side.
 * The empty space of the tab bar moves the whole window (all its tabs): onto a side of another window to move it there, onto another window's tab strip to merge the two.
 * Windows are keyed by their group key (lib/mux.js groups[].u), not by chat: a window keeps its pieces when it shows another of its chats.
 * A chat on a Linked Server (Server switching, lib/machines.js) shows in its window as ui/remoteChat.js (its Chat tab: the chat view pointed at that Server, with its own
 * Chat | Terminal switch; sessionOf(machine id) is lib/machines.js session); retry(machine id) is its Retry now.
 * tabPrefs: which panel tabs each chat shows (lib/panelTabs.js; app.js: { get(), toggle(id, tab, show), reset(id), openSettings() }). A right click or long press on
 * the panel tab row, or its "⋯" button, opens ui/panelTabsMenu.js. A hidden tab that was showing gives way to Chat.
 */
export function createMux({ session, getState, nav, refreshTerms, openAttach, web, cb, retry = () => {}, pairAgain = null, tabPrefs = null, sessionOf = null, actions = null, refreshAttach = undefined, onTogglePanel = null, panelOpen = () => false, outbox = null, outboxFor = null, setLearning = null }) {
  const hiddenOf = (id) => (tabPrefs ? hiddenFor(tabPrefs.get(), id) : []);
  const statsById = new Map();                  // each window's chat has its own context/cost numbers (the single chat's store.termStats holds one chat's)
  const scoped = (wid) => {
    const id = chatOf(wid), st = getState(), s = statsById.get(id);      // a panel window draws its chat's state
    const route = { ...st.route, dest: "sessions", id };
    if (id !== st.route.id) { delete route.agent; route.unfocused = true; }      // the other windows keep their own sub-agent (lib/agents.js agentMemory)
    if (id !== st.route.id) route.tab = "";      // a ?tab=term link is for the chat it names, not for every window of the split
    return { ...st, route, termStats: s ? { id, stats: s } : null };
  };
  const wins = new Map(), pool = [], all = [];       // group key -> window; windows not in use; every window ever made (notes are told to all of them)
  const winOf = (id) => { for (const w of wins.values()) if (w.id === id) return w; return null; };      // the window that is showing this chat
  let mux = null, drag = null, treeSig = "", sized = [];

  function makeWin() {
    const w = { id: "", u: "", tab: "chat", lastTab: "", strip: "" };
    w.view = createTermView({ session, getState: () => scoped(w.id), nav, refreshTerms, compact: true, outbox, setLearning, setStats: (id, stats) => { statsById.set(id, stats); } });
    // Files' "use in chat": the chat's own window (a panel window has no composer: the window showing its chat takes it, if there is one)
    const useFile = (rel) => { const to = panelOf(w.id) ? winOf(chatOf(w.id)) : w; if (!to) return; to.view.insert(atPath(rel)); cb.onTab(to.id, "chat"); };
    w.tc = createTabContent({ openAttach, useFile, web, actions, refreshAttach, onAgent: cb.onAgent, onChange: () => { if (mux && w.tab === "web") drawTab(w); } });
    w.gap = h("span", { class: "grow mwin-gap", title: "Drag to move this window and all its tabs" });
    w.tabList = h("div", { class: "mwin-tl", role: "tablist", "aria-label": "What this window shows" });
    w.meta = h("span", { class: "mmeta" }); w.metaSig = "";      // the chat's project tag and account chip, at the end of the panel tab row (concept .mmeta)
    // the row's menu: which tabs this chat shows, then "Move this tab to" a window of its own on a side of this one (the drag's keyboard and touch way).
    // The tab it moves: the one right clicked or long pressed, else the one showing.
    const tabsMenu = (anchor, at, which) => {
      if (!w.id || isRemoteId(w.id) || panelOf(w.id)) return;
      const tab = which || w.tab, moves = moveItems(tab && tab !== "chat" ? moveRows(w, tab) : []), go = (it) => cb.onPanel(w.id, tab, w.id, it.value, null);
      if (tabPrefs) openPanelTabsMenu(anchor, tabPrefs, w.id, { at, withChat: true, after: moves, onOther: go });
      else if (moves.length) menu(anchor, moves, go, at ? { at } : {});
    };
    const tmLabel = tabPrefs ? "Show or hide tabs in this chat, or move the tab that shows" : "Move the tab that shows to a window of its own";
    w.tmore = h("button", { class: "iconbtn mwin-tmore", type: "button", "aria-haspopup": "menu", title: tmLabel, "aria-label": tmLabel, onClick: (e) => tabsMenu(e.currentTarget) }, icon("dots", 16));
    w.tabsEl = h("div", { class: "mwin-tabs" }, w.tabList, w.tmore, w.meta);
    let pressed = "";      // the panel tab a right click or long press started on: the menu moves that one
    for (const t of ["contextmenu", "touchstart"]) w.tabsEl.addEventListener(t, (e) => { const b = e.target && e.target.closest ? e.target.closest(".mtab") : null; pressed = b ? b.dataset.tab || "" : ""; }, { capture: true, passive: true });
    wireRowMenu(w.tabsEl, (at) => tabsMenu(w.tabsEl, at, pressed));      // the row's own menu in place of the WebView's (Back, Refresh, Print)
    // arrows, Home and End move between the panel tabs (spec 3): the next one shows and takes focus
    w.tabsEl.addEventListener("keydown", (e) => {
      const keys = { ArrowRight: 1, ArrowLeft: -1, Home: "first", End: "last" }; if (!(e.key in keys) || !e.target.closest || !e.target.closest(".mtab")) return;
      e.preventDefault();
      const ids = visibleTabs(WIN_TABS, hiddenOf(w.id)).map((t) => t[0]), at = ids.indexOf(w.tab), k = keys[e.key];
      const next = k === "first" ? ids[0] : k === "last" ? ids[ids.length - 1] : ids[(at + k + ids.length) % ids.length];
      w.focusTab = next; cb.onTab(w.id, next);
    });
    w.close = h("button", { class: "iconbtn mwin-x", type: "button", title: "Close this window", "aria-label": "Close this window", onClick: () => cb.onClose(w.id) }, icon("x", 16));
    w.ctabs = h("div", { class: "mwin-ctabs", role: "tablist", "aria-label": "Chats in this window" });
    w.plus = h("button", { class: "iconbtn ctab-add", type: "button", title: "Add a chat as a tab in this window", "aria-label": "Add a chat as a tab in this window", onClick: (e) => cb.onTabAdd(e.currentTarget, w.id) }, icon("plus", 15));
    w.bar = h("div", { class: "mwin-bar" }, w.ctabs, w.plus, w.gap, w.close, w.tabsEl);      // tabs from the left edge, + right after the last one, like a browser
    w.remote = createRemoteChat({ getState: () => scoped(w.id), compact: true, retry, pairAgain, sessionOf, nav, outboxFor, setLearning });      // connected: the same chat view as a chat here, pointed at that Server
    w.remote.el.hidden = true;
    w.chatHost = h("div", { class: "mwin-chat" }, w.view.el, w.remote.el);
    w.tabHost = h("div", { class: "mwin-tab panel-body", hidden: true });
    w.body = h("div", { class: "mwin-body" }, w.chatHost, w.tabHost);
    w.el = h("section", { class: "mwin", "aria-label": "Chat window" }, w.bar, w.body);
    // a window the pointer or keyboard enters is the focused one: the page's route (sidebar highlight, the title) follows it
    w.el.addEventListener("pointerdown", () => cb.onFocus(w.id), true);
    w.el.addEventListener("focusin", () => cb.onFocus(w.id));
    // dragging (mouse, lib/pointerDrag.js): the empty part of the tab bar moves the whole window, a chat tab moves one chat (drawStrip makes each tab a
    // source). See dropAt for where a drop goes. A press that starts on a tab, a group card, + or close never moves the window (fromEmpty).
    dropZone(w.el, "mux", w);
    const fromEmpty = (e) => e.target === w.gap || e.target === w.ctabs;
    for (const x of [w.gap, w.ctabs]) dragSource(x, pdrag(() => ({ kind: "win", id: w.id }), () => "Window: " + ((w.ctabs.querySelector(".ctab.on .ctab-t") || {}).textContent || "chat"), fromEmpty));
    // a chat row dragged out of the sidebar is the browser's own drag (ui/sidebarRows.js): it lands here
    w.el.addEventListener("dragover", (e) => {
      if (!drag && dragChat()) { drag = { kind: "chat", id: dragChat() }; el.classList.add("mux--dragging", "mux--drag-tab"); }      // a chat row from the sidebar
      const d = dropAt(w, e); if (!d) return;
      e.preventDefault(); e.dataTransfer.dropEffect = "move"; mark(w, d);
    });
    w.el.addEventListener("dragleave", (e) => { if (!w.el.contains(e.relatedTarget)) { unmark(w); if (drag && drag.kind === "chat" && !el.contains(e.relatedTarget)) endDrag(); } });
    w.el.addEventListener("drop", (e) => {
      const d = dropAt(w, e), dr = drag; e.preventDefault(); endDrag(); if (!d || !dr) return;
      dropped(w, d, dr);
    });
    all.push(w);
    return w;
  }
  // the side of the window the pointer is nearest to (as a share of its width and height, so a tall window still offers left and right)
  const sideOf = (w, e) => { const r = w.el.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height; const d = { l: x, r: 1 - x, t: y, b: 1 - y }; return Object.keys(d).reduce((a, b) => (d[b] < d[a] ? b : a)); };
  const groupOf = (id) => (mux ? groupsOf(mux).find((g) => g.chats.includes(id)) : null);
  const SIDE_LABEL = { l: "A window on the left", r: "A window on the right", t: "A window above", b: "A window below" };
  // "Move this tab to" in a window's tab row menu: a window of its own on each side of this window (the drop a drag onto that side makes)
  function moveRows(w, tab) {
    const ref = panelRef(w.id, tab), open = !!groupOf(ref), full = !!mux && groupsOf(mux).length >= MUX_MAX;
    return ["l", "r", "t", "b"].map((s) => ({ label: SIDE_LABEL[s], value: s, hint: open ? "moves its window" : full ? "a tab here (" + MUX_MAX + " windows open)" : "new window" }));
  }
  // A tab or a window moved with the mouse. The same rules as a chat row's drop (dropAt, the cb calls); the windows are the zones.
  function pdrag(payload, label, from) {
    return { group: "mux", scope: "mux", payload, label, from,
      start: (d) => { drag = d; el.classList.add("mux--dragging", "mux--drag-" + d.kind); },      // the pictures inside a window must not catch the pointer (split.css)
      accept: (w, _d, at) => { const d = dropAt(w, at); if (d) mark(w, d); else unmark(w); return !!d; },
      leave: (w) => unmark(w),
      drop: (w, dr, at) => { const d = dropAt(w, at); endDrag(); if (d) dropped(w, d, dr); },
      end: () => { if (drag) endDrag(); } };
  }
  function dropped(w, d, dr) {
    if (dr.kind === "chat") { cb.onChatDrop(dr.id, w.id, d.kind === "strip" ? "" : d.side); return; }
    if (dr.kind === "panel") { cb.onPanel(dr.chat, dr.tab, w.id, d.kind === "strip" ? "" : d.side, d.kind === "strip" ? d.before : null); return; }
    if (d.kind === "strip") { if (dr.kind === "tab") cb.onTabMove(dr.id, w.id, d.before); else cb.onMerge(dr.id, w.id); }
    else if (dr.kind === "tab") cb.onTabSplit(dr.id, w.id, d.side);
    else cb.onWinMove(dr.id, w.id, d.side);
  }
  /**
   * Where a drop on window w would go, or null (nowhere): { kind: "strip", before: chat id | null } over the tab strip, { kind: "side", side } over the rest.
   * A tab over its own strip reorders; over its own window's body it splits off only when the window has another tab. A window never drops on itself.
   */
  function dropAt(w, e) {
    if (!drag || !mux) return null;
    const loose = drag.kind === "chat" || drag.kind === "panel";      // a chat row from the sidebar, or a panel tab: they go wherever they are dropped
    if (loose && groupOf(drag.id) === w.group && w.group.chats.length < 2) return null;      // already alone in this window: nothing to do
    const own = !loose && groupOf(drag.id) === w.group, onStrip = !!(e.target && e.target.closest && e.target.closest(".mwin-bar"));
    if (onStrip) {
      if (drag.kind === "win" && own) return null;
      const tab = e.target.closest(".ctab"); let before = null;
      if (tab) { const r = tab.getBoundingClientRect(), id = tab.dataset.id; before = e.clientX > r.left + r.width / 2 ? (w.group.chats[w.group.chats.indexOf(id) + 1] ?? null) : id; }
      return { kind: "strip", before, tab: tab ? tab.dataset.id : "", left: tab ? e.clientX <= tab.getBoundingClientRect().left + tab.getBoundingClientRect().width / 2 : false };
    }
    if (own && (drag.kind === "win" || w.group.chats.length < 2)) return null;
    return { kind: "side", side: sideOf(w, e) };
  }
  function unmark(w) {
    w.el.classList.remove("mwin--drop-l", "mwin--drop-r", "mwin--drop-t", "mwin--drop-b", "mwin--over-strip");
    for (const t of w.ctabs.querySelectorAll(".ctab--drop-l, .ctab--drop-r")) t.classList.remove("ctab--drop-l", "ctab--drop-r");
  }
  function mark(w, d) {
    unmark(w);
    if (d.kind === "strip") {
      w.el.classList.add("mwin--over-strip");
      const t = d.tab ? w.ctabs.querySelector('.ctab[data-id="' + CSS.escape(d.tab) + '"]') : w.ctabs.lastElementChild;
      if (t && drag.kind !== "win") t.classList.add(d.tab && d.left ? "ctab--drop-l" : "ctab--drop-r");
    } else w.el.classList.add("mwin--drop-" + d.side);
  }
  function endDrag() { drag = null; el.classList.remove("mux--dragging", "mux--drag-tab", "mux--drag-win", "mux--drag-panel"); for (const w of all) unmark(w); }

  // The page header (concept #split): "Split view" and the hint line, then "+ Attach a chat" (the same popover as a window's +, for the focused window) and Exit split
  const countEl = h("span", { class: "sub mux-bar-n" });
  const attachBtn = h("button", { class: "btn mux-attach", type: "button", title: "Open another chat in the focused window, or beside it", "aria-haspopup": "dialog",
    onClick: (e) => { if (mux) cb.onTabAdd(e.currentTarget, mux.focus); } }, icon("plus", 14), "Attach a chat");
  // the details panel (app.js draws it at the right of the split, for the focused window's chat): the single chat's toggle, pressed while it shows
  const panelBtn = onTogglePanel ? h("button", { class: "iconbtn mux-panel", type: "button", "aria-pressed": "false", "aria-keyshortcuts": "Control+Alt+B", onClick: () => onTogglePanel() }, icon("panel", 19)) : null;
  const drawPanelBtn = () => {
    if (!panelBtn) return;
    const on = !!panelOpen(), label = (on ? "Hide" : "Show") + " details for the focused window";
    panelBtn.classList.toggle("on", on); panelBtn.setAttribute("aria-pressed", String(on)); panelBtn.setAttribute("aria-label", label); panelBtn.title = label + " (Ctrl+Alt+B)";
  };
  const bar = h("div", { class: "mux-bar" }, sidebarToggle(), h("div", { class: "mux-bar-h" }, h("h2", { class: "mux-bar-t" }, "Split view"), countEl),
    h("div", { class: "mux-acts" }, attachBtn, h("button", { class: "btn mux-exit", type: "button", title: "Back to one chat (the focused one)", onClick: () => cb.onExit() }, "Exit split"), panelBtn));
  const grid = h("div", { class: "mux-grid" });
  const el = h("section", { class: "mux", "aria-label": "Split view of chats" }, bar, grid);

  // The layout tree as nested rows and stacks, with a line between neighbours that sizes them. Rebuilt only when its shape changes (a moved window's
  // pictures reload); a resize only changes the flex weights.
  // Each row and stack, and each window, is sized by the layout alone, never by what it holds (split.css: contain). Without that, Chrome laid every window's
  // whole transcript out again, twice, for one new line in any of them (once at its full height to measure it, then at the window's height, with the
  // scroll bar coming and going between the two): owner report 2026-11-30, four windows made the browser lag badly (180 ms a line with two windows,
  // 500 ms with four, against 6 ms for one chat). A row or stack gets its smallest size (lib/mux.js minSize) as --mw / --mh, so a split too narrow for
  // its windows still scrolls instead of cutting them off.
  const shapeOf = (n) => (typeof n === "string" ? n : n.d + "(" + n.k.map(shapeOf).join(",") + ")");
  const flexOf = (s) => s + " 1 0px";
  function build(n, path) {
    if (typeof n === "string") { const w = wins.get(n); return w ? w.el : h("div"); }
    const box = h("div", { class: "msplit msplit--" + n.d }), min = minSize(n);
    box.style.setProperty("--mw", min.w + "px"); box.style.setProperty("--mh", min.h + "px");
    n.k.forEach((c, i) => {
      if (i) box.append(divider(path, i - 1, n.d));
      const ch = build(c, path.concat(i)); sized.push({ el: ch, path, i }); box.append(ch);
    });
    return box;
  }
  const nodeAt = (t, path) => path.reduce((n, i) => (n && n.k ? n.k[i] : null), t);
  function divider(path, i, d) {
    const rz = h("div", { class: "msplit-rz msplit-rz--" + d, role: "separator", "aria-orientation": d === "r" ? "vertical" : "horizontal", title: "Drag to resize" });
    rz.addEventListener("pointerdown", (e) => {
      if (!mux) return; e.preventDefault();
      const t = layoutOf(mux), n = nodeAt(t, path); if (!n) return;
      const a = rz.previousElementSibling, b = rz.nextElementSibling, ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
      const span = d === "r" ? ra.width + rb.width : ra.height + rb.height, start = d === "r" ? e.clientX : e.clientY, first = d === "r" ? ra.width : ra.height;
      const s = n.s.slice(), pair = s[i] + s[i + 1];
      rz.setPointerCapture(e.pointerId); rz.classList.add("rz--drag"); el.classList.add("mux--resizing"); layoutDrag.begin();
      // at most one write a frame (lib/frame.js); the windows' terminals refit once, when the drag ends
      const step = perFrame((p) => { const f = Math.max(.15, Math.min(.85, (first + p - start) / span)); s[i] = pair * f; s[i + 1] = pair * (1 - f); a.style.flex = flexOf(s[i]); b.style.flex = flexOf(s[i + 1]); });
      const moveTo = (ev) => step.push(d === "r" ? ev.clientX : ev.clientY);
      const up = () => { step.flush(); rz.removeEventListener("pointermove", moveTo); rz.removeEventListener("pointerup", up); rz.removeEventListener("pointercancel", up); rz.classList.remove("rz--drag"); el.classList.remove("mux--resizing"); cb.onLayout(resize(t, path, s)); layoutDrag.end(); };
      rz.addEventListener("pointermove", moveTo); rz.addEventListener("pointerup", up); rz.addEventListener("pointercancel", up);
    });
    return rz;
  }
  function drawLayout(t) {
    const sig = shapeOf(t);
    const lost = [...wins.values()].some((w) => !grid.contains(w.el));      // a window taken back from the pool under the same key
    if (sig !== treeSig || !grid.firstChild || lost) { treeSig = sig; sized = []; const root = build(t, []); root.style.flex = "1 1 0px"; grid.replaceChildren(root); }
    for (const x of sized) { const n = nodeAt(t, x.path); if (n && n.s) x.el.style.flex = flexOf(n.s[x.i]); }
  }

  function drawTab(w) {
    const id = chatOf(w.id), sc = scoped(id), td = terminalPanelData(sc, id), s = td && td.session, wv = w.tc.web;
    const keepWeb = !!wv && !!s && w.tab === "web" && w.tabHost.firstChild === wv.el && w.tabHost.childNodes.length === 1;      // the browser tab keeps its element, address field and focus across redraws
    if (!keepWeb) clear(w.tabHost);
    if (keepWeb) wv.show(id, sc.conn); else w.tc.renderTab(w.tab, w.tabHost, sc, s, td);
  }
  // The chat tabs of a window. Rebuilt only when a title, a status dot, the tab order or the showing tab changes (a rebuild between a press and a release would lose the click).
  function drawStrip(w, st, g) {
    const rows = g.chats.map((cid) => chatRow(st, cid));      // lib/chatRow.js: title, dot, project and its colour (the phone tabs use the same)
    // project groups: two or more neighbouring tabs of one project get a card in its colour in front of them; the card folds the group (the open tab stays)
    const runs = []; for (const r of rows) { const last = runs[runs.length - 1]; if (last && r.proj && last.proj === r.proj) last.rows.push(r); else runs.push({ proj: r.proj, pc: r.pc, rows: [r] }); }
    const folded = foldedGroups();
    const sig = g.active + "\n" + [...folded].filter((k) => k.startsWith(w.u + "|")).join(",") + "\n" + rows.map((r) => [r.id, r.title, r.sub, r.dot, r.pc, r.proj, r.loc ? r.loc.status : ""].join("|")).join("\n");
    if (w.strip === sig) return;
    w.strip = sig; clear(w.ctabs);
    const many = rows.length > 1;
    for (const run of runs) {
      const grouped = !!run.proj && run.rows.length > 1, key = w.u + "|" + run.proj, shut = grouped && folded.has(key);
      if (grouped) w.ctabs.append(withPc(h("button", { class: "tgrp" + (shut ? " tgrp--shut" : ""), type: "button", "aria-expanded": String(!shut),
        title: (shut ? "Show the " : "Fold the ") + run.rows.length + " " + run.proj + " tabs", onClick: (e) => { e.stopPropagation(); toggleGroup(key); drawStrip(w, getState(), w.group); } },
        h("span", { class: "tgrp-t" }, run.proj), shut ? h("span", { class: "tgrp-n" }, String(run.rows.length)) : null), run.pc));
      for (const r of run.rows) {
      const on = r.id === g.active;
      if (shut && !on) continue;
      const t = h("div", { class: "ctab" + (on ? " on" : "") + (grouped ? " ctab--grp" : ""), role: "tab", tabindex: "0", "data-id": r.id, "aria-selected": String(on), title: r.title + (r.sub ? " · " + r.sub : ""), onClick: () => cb.onTabSelect(r.id) },
        chatDot(r.dot, r.who || r.s || r.cwd), h("span", { class: "ctab-t" }, r.title), r.loc ? locTag(r.loc) : null,
        many ? h("button", { class: "ctab-x", type: "button", title: "Close this tab", "aria-label": "Close " + r.title, onClick: (e) => { e.stopPropagation(); cb.onTabClose(r.id); } }, icon("x", 12)) : null);
      t.style.setProperty("--tc", r.pc);      // the tab's outline is its project's colour
      if (grouped) withPc(t, run.pc);
      t.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target === t) { e.preventDefault(); cb.onTabSelect(r.id); } });
      dragSource(t, pdrag(() => ({ kind: "tab", id: r.id }), () => r.title, null));
      w.ctabs.append(t);
      }
    }
    const on = w.ctabs.querySelector(".ctab.on"); if (on && on.scrollIntoView) on.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  const withPc = (node, c) => { node.style.setProperty("--pc", c); return node; };      // a custom property cannot go in through the style object
  // folded project groups, per window and project ("<window key>|<project>"), kept in this browser
  const FOLD_KEY = "byx.v2.tabGroupsFolded";
  function foldedGroups() { try { const v = JSON.parse(localStorage.getItem(FOLD_KEY) || "[]"); return new Set(Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, 200) : []); } catch { return new Set(); } }
  function toggleGroup(key) { const s = foldedGroups(); if (s.has(key)) s.delete(key); else s.add(key); try { localStorage.setItem(FOLD_KEY, JSON.stringify([...s])); } catch { /* ignore */ } }
  // A panel window: only that panel of its chat, no Chat view and no panel tab row (its chat tab names the panel)
  function drawPanelWin(w, st, pr) {
    w.view.el.hidden = true; w.remote.el.hidden = true; w.tabsEl.hidden = true;
    if (w.tab !== pr.tab || w.lastTab !== w.id) { w.tab = pr.tab; w.lastTab = w.id; w.chatHost.hidden = true; w.tabHost.hidden = false; clear(w.tabHost); }
    drawMeta(w, st); drawTab(w);
    if (pr.tab !== "web" && w.tc.web) w.tc.web.hide();
  }
  function drawWin(w, st, focused) {
    const pr = panelOf(w.id);
    if (pr) { w.el.classList.toggle("mwin--focus", focused); drawStrip(w, st, w.group); drawPanelWin(w, st, pr); return; }
    const id = w.id, g = w.group, rem = isRemoteId(id), hidden = rem ? [] : hiddenOf(id), tab = rem ? "chat" : shownTab(tabOf(mux, id), hidden);      // a hidden tab gives way to Chat
    w.el.classList.toggle("mwin--focus", focused);
    drawStrip(w, st, g);
    w.view.el.hidden = rem; w.remote.el.hidden = !rem; w.tabsEl.hidden = rem;      // a Linked Server's chat: its own view, and only the Chat tab
    if (rem) { if (w.tab !== "chat" || w.lastTab !== id + "|chat") { w.tab = "chat"; w.lastTab = id + "|chat"; w.chatHost.hidden = false; w.tabHost.hidden = true; clear(w.tabHost); } w.remote.show(id); return; }
    if (w.tab !== tab || w.lastTab !== id + "|" + tab + "|" + hidden.join()) {
      w.tab = tab; w.lastTab = id + "|" + tab + "|" + hidden.join(); clear(w.tabList);
      for (const [t, label] of visibleTabs(WIN_TABS, hidden)) {
        const b = h("button", { type: "button", role: "tab", class: "mtab" + (t === tab ? " on" : ""), "data-tab": t, "aria-selected": String(t === tab), tabindex: t === tab ? "0" : "-1", onClick: () => cb.onTab(id, t) }, label);
        // a panel tab drags out into a window of its own (the details panel's tabs drag between its panes the same way, ui/panel.js); Chat is the chat itself and stays
        if (t !== "chat") { b.title = "Drag onto a side of any window to open it in a window of its own"; dragSource(b, pdrag(() => ({ kind: "panel", id: panelRef(id, t), chat: id, tab: t }), () => label, null)); }
        w.tabList.append(b);
      }
      if (w.focusTab) { const b = w.tabList.querySelector('[data-tab="' + w.focusTab + '"]'); w.focusTab = ""; if (b) b.focus(); }
      w.chatHost.hidden = tab !== "chat"; w.tabHost.hidden = tab === "chat";
      if (tab === "chat") clear(w.tabHost);
    }
    drawMeta(w, st);
    w.view.update(scoped(id));
    if (tab !== "chat") drawTab(w);
    if (tab !== "web" && w.tc.web) w.tc.web.hide();
    if (tab === "chat" && focused && w.askFocus) { w.askFocus = false; w.view.focus(); }
  }

  // the project tag and account chip of the chat a window shows (redrawn only when they change)
  function drawMeta(w, st) {
    const m = winMeta((st.v2terms || []).find((t) => t.id === chatOf(w.id))), sig = JSON.stringify(m);
    if (sig === w.metaSig) return;
    w.metaSig = sig; clear(w.meta);
    if (m.project) w.meta.append(ptag(m.project.name, m.project.color, { title: "Project" }));
    if (m.account) w.meta.append(acct(m.account.id, m.account.color));
  }

  function release(w) { wins.delete(w.u); w.view.hide(); w.remote.hide(); if (w.tc.web) w.tc.web.hide(); w.id = ""; w.u = ""; w.group = null; w.tab = "chat"; w.lastTab = ""; w.strip = ""; w.metaSig = ""; w.el.remove(); pool.push(w); }
  // The window shows another of its chats (a tab was picked): the chat view starts over for it, like a window taken from the pool.
  function retarget(w, id, focusIt) { w.view.hide(); w.remote.hide(); if (w.tc.web) w.tc.web.hide(); w.id = id; w.tab = "chat"; w.lastTab = ""; w.askFocus = focusIt; }

  return {
    el,
    update(st, m) {
      mux = m; const gs = groupsOf(m);
      for (const [u, w] of [...wins]) if (!gs.some((g) => g.u === u)) release(w);
      for (const g of gs) {
        let w = wins.get(g.u);
        if (!w) { w = pool.pop() || makeWin(); w.u = g.u; w.id = g.active; wins.set(g.u, w); w.askFocus = g.active === m.focus; }
        else if (w.id !== g.active) retarget(w, g.active, g.active === m.focus);
        w.group = g;
      }
      drawLayout(layoutOf(m));
      countEl.textContent = gs.length + (gs.length === 1 ? " window" : " windows") + " · drag a tab or a window onto any side of another to rearrange";
      for (const g of gs) drawWin(wins.get(g.u), st, g.active === m.focus);
      drawPanelBtn();
    },
    /** The details panel's "use in chat" (Files): the focused window's chat box, or the window showing that panel window's chat. */
    insertFocused(text) { const f = mux && winOf(mux.focus), to = f && panelOf(f.id) ? winOf(chatOf(f.id)) : f; if (!to || isRemoteId(to.id)) return false; to.view.insert(text); cb.onTab(to.id, "chat"); return true; },
    hide() { for (const w of [...wins.values()]) release(w); mux = null; treeSig = ""; sized = []; grid.replaceChildren(); },
    /** The conversation of the window showing this chat, in place of its Terminal. */
    toChat(id) { const w = winOf(id); if (w) (isRemoteId(id) ? w.remote : w.view).toChat(); },
    focusWindow(id) { const w = winOf(id); if (w) w.view.focus(); },
    openIds: () => [...wins.values()].map((w) => w.id),
    /** A note or flash for a chat: the window showing it, else false (the caller parks it). */
    flashFor(id, kind, text) { const w = winOf(String(id)); if (!w) return false; w.view.flashFor(id, kind, text); return true; },
    attachNote(n) { for (const w of all) w.view.attachNote(n); },
    hasContent: () => all.some((w) => w.view.composer.hasContent()),
  };
}
