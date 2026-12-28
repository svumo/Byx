// The header of a terminal chat (ui/termView.js), spec 6.3. Desktop: the project square, the title and the project name, then the account chip
// (its menu: "Carry on in a new chat on ..."), the status pill with its running clock, Stop with its Esc hint while a turn runs, Split, and at the far
// right the details pane toggle (the left sidebar toggle's mirror). The model and mode are the composer's chips, not repeated here. The Chat | Terminal tab list sits under it (tabsBar). Context and cost are in the details panel's Overview tab.
// Three other layouts: a split window (compact: one slim row with the switch in it), a narrow window of 600 to 899 px (title, Stop, zoom, details, the switch in the
// strip under the row) and a phone under 600 px (one row: title, Stop, the switch as icons, a ... menu with zoom and details; no strip).
import { chatName } from "../lib/group.js";
import { h, clear, put } from "../lib/dom.js";
import { projColor } from "../lib/projColor.js";
import { icon } from "../lib/icons.js";
import { chip, meter, sidebarToggle, tag, acct as acctTag, menu } from "../components.js";
import { baseName, duration, accountColor } from "../lib/group.js";
import { statusInfo, runningSince } from "../lib/termData.js";
import { shownActivity, activityText, runningText, liveStatus } from "../lib/activity.js";
import { carryOnItems, carryOnMessage } from "../lib/termControls.js";
import { accountList } from "../lib/accounts.js";
import { MIN, MAX, pct } from "../lib/chatZoom.js";

/**
 * "Carry on in a new chat": a new chat on an account the person picks (the same one, or another of their own), started with a note of the last turns and
 * the newest compaction summary. Only when pressed; the old chat is not touched (server: terminal-bridge.js opCarryOn). The header's account chip opens it
 * on a desktop, the composer's account chip on a phone and in a split window (termChips.js). created / failed take the server's answer (true when it was ours).
 * v: what it uses of the chat view (made in termView.js): id, session, accounts, nav, flash.
 */
export function createCarryOn(v) {
  let carrying = null;                                               // { rid, id }: a carry-on waiting for the server
  function go(account) {
    if (carrying) return v.flash("err", "A new chat is already starting. One moment.");
    const rid = "carry-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
    carrying = { rid, id: v.id() };
    v.flash("", "Starting a new chat on " + account + "…");
    if (!v.session.send(carryOnMessage(v.id(), account, rid))) { carrying = null; v.flash("err", "Not connected to the server. Try again in a moment."); }
  }
  return {
    open(anchor, s) { menu(anchor, carryOnItems(v.accounts ? v.accounts() : accountList(), s.account), (it) => go(it.value)); },      // a chat on a Linked Server: that Server's accounts
    created(m) {
      if (!carrying || !m || m.rid !== carrying.rid) return false;
      carrying = null; const id = m.terminal && m.terminal.id;
      if (id) v.nav("#/sessions/" + encodeURIComponent(id)); else v.flash("err", "The server did not say which chat it started.");
      return true;
    },
    failed(m) {
      if (!(carrying && m && m.rid === carrying.rid)) return false;
      carrying = null; v.flash("err", m.error || "Could not start the new chat.");
      return true;
    },
  };
}

/**
 * v: what it uses of the chat view's state and actions (made in termView.js): id, key, who, summary, doc, changed, narrow, phone, call, stop, carry, zoomTab, zoomLevel, doZoom, learning, toggleLearning (null: no switch). tabsBar: the strip under the header that holds the Chat | Terminal tab list on a
 * desktop and from 600 to 899 px (hidden in a split window and under 600 px, which keep the switch in the header row). panelOpen(): whether the details panel shows (the pane toggle is pressed).
 */
export function createTermHead(v, { head, tabs, tabsBar = null, onTogglePanel, onSplit, compact, panelOpen = () => false }) {
  let since = null, runText = null, timer = 0;
  // A narrow pane (a split, or the details pane open beside it): two rows, never more. The title with the pane icon at its right, then the actions under it.
  // Measured on the header itself (not a container query on the chat: that made every transcript row lay out again with the window).
  const TWO_ROWS = 640;
  if (typeof ResizeObserver === "function") new ResizeObserver(() => { const two = head.clientWidth > 0 && head.clientWidth < TWO_ROWS; if (head.classList.contains("chd--two") !== two) head.classList.toggle("chd--two", two); }).observe(head);
  // Zoom without a keyboard: a button that opens Zoom out / Reset / Zoom in for the tab that shows, and an N% chip (tap: back to 100%) while that tab is not at 100%.
  function zoomBits() {
    const lv = v.zoomLevel(), term = v.zoomTab() === "term", what = term ? "Terminal" : "Chat";
    const btn = h("button", { class: "iconbtn chd-zoom", type: "button", "aria-haspopup": "menu", "aria-label": "Zoom the " + what + " tab", title: "Zoom the " + what + " tab (Ctrl + / Ctrl - / Ctrl 0)",
      onClick: (e) => menu(e.currentTarget, [{ title: what + " tab: " + pct(lv) },
        { label: "Zoom out", value: "out", hint: "Ctrl -", disabled: lv <= MIN }, { label: "Reset to 100%", value: "reset", hint: "Ctrl 0", disabled: lv === 1 }, { label: "Zoom in", value: "in", hint: "Ctrl +", disabled: lv >= MAX }],
        (it) => v.doZoom(it.value)) }, icon("zoom", 16));
    const chp = lv === 1 ? null : h("button", { class: "chd-zoomchip", type: "button", "aria-label": "Zoom " + pct(lv) + ", click to reset to 100%", title: "Back to 100%", onClick: () => v.doZoom("reset") }, pct(lv));
    // Learning, directly left of zoom: the chats' jobs and steps in plain sentences (lib/stepWords.js)
    const on = !!(v.learning && v.learning());
    const learn = v.toggleLearning ? h("button", { class: "btn chd-learn", type: "button", "aria-pressed": String(on), title: "Learning: say in plain sentences what each step does (all chats)", onClick: v.toggleLearning }, icon("cap", 16), "Learning") : null;
    return [learn, chp, btn];
  }
  function draw(s) {
    const acct = s.account || "", stats = v.doc().stats, det = !!panelOpen();
    since = s.status === "running" ? runningSince(v.doc().items) || since || Date.now() : null;
    if (since && !timer) timer = setInterval(tick, 1000);     // the clock ticks only while a turn runs: an idle window has no timer waking it every second
    const wide = !compact && !v.narrow.matches, phone = !compact && !!(v.phone && v.phone.matches);
    if (!v.changed("head", [v.narrow.matches, phone, s.status, activityText(shownActivity(s)), !!(v.agentOpen && v.agentOpen()), s.title, s.name, s.project, s.cwd, s.model, s.permissionMode, acct, det, v.zoomLevel(), v.zoomTab(), !!(v.learning && v.learning()), compact && stats && [stats.pct, stats.tokens, stats.partial, stats.usd]])) return;
    clear(head); runText = null;
    head.classList.toggle("chd", wide);
    head.classList.toggle("chd-phone", phone);      // the phone row (under 600 px): its Chat | Terminal switch shows icons (chat.css)
    const act = shownActivity(s), info = statusInfo(liveStatus(s));      // a sub-agent, background job or monitor still running: the pill says Running and what runs (lib/activity.js); Stop stays the main turn's
    const label = liveStatus(s) === "running" ? runningText(act) : info.label;
    const pill = h("span", { class: "pill pill--" + info.pill, "aria-live": "polite" }, h("span", { class: "dot dot--" + info.dot }), (runText = h("span", null, label)));
    const proj = s.project;
    const title = chatName(v.key()) || s.title || s.name || v.who(s) + " terminal";
    const stopBtn = s.status === "running" && !(v.agentOpen && v.agentOpen()) ? h("button", { class: "btn btn--stop", type: "button", title: "Interrupt: stops " + v.who(s) + "'s current turn (Esc)", "aria-label": "Stop", "aria-keyshortcuts": "Escape", onClick: v.stop },
      icon("stop", 14), h("span", { class: "btn-t" }, "Stop"), wide ? h("span", { class: "chd-kbd mono", "aria-hidden": "true" }, "Esc") : null) : null;
    const menuBtn = sidebarToggle();
    if (tabsBar) { clear(tabsBar); tabsBar.hidden = !!compact || phone; }      // the strip under the header: desktop and 600-899 px (spec 6.14); a split window and a phone keep the switch in the row
    if (compact) {
      // A multiplexer window: status, context and cost, Stop and the Chat/Terminal switch. Title, close and the window's tabs are the bar above.
      const usageBits = [];
      if (stats && stats.window) usageBits.push(h("span", { class: "hu hu--ctx", title: Math.round(stats.tokens / 1000) + "k of " + Math.round(stats.window / 1000) + "k tokens" + (stats.partial ? " (only the newest part of a very large session was read)" : "") }, meter(stats.pct), stats.pct + "% context"));
      if (stats && stats.usd != null) usageBits.push(h("span", { class: "hu hu--ctx mono", title: stats.aic.toFixed(2) + " AI credits this session" + (stats.estimated ? " (estimated)" : "") }, (stats.estimated ? "~$" : "$") + stats.usd.toFixed(2)));
      put(head, pill, ...usageBits, h("span", { class: "grow" }), stopBtn, ...zoomBits(), tabs);
    } else if (phone) {
      // Phone (under 600 px): one row. The title with project + status under it, Stop, the Chat | Terminal switch (icons) and a ... menu for zoom (its level when not 100%) and the details panel.
      // The switch used to be a 44 px strip under the row; it moved up so the chat starts higher. The model, mode and account are the chips under the composer.
      const lv = v.zoomLevel(), what = v.zoomTab() === "term" ? "Terminal" : "Chat";
      // no N% chip in this row (at 360-390 px with Stop it squeezed the title away): the menu's first line says the level, and Reset to 100% is in it
      const moreBtn = h("button", { class: "iconbtn chd-more" + (lv === 1 ? "" : " on"), type: "button", "aria-haspopup": "menu", "aria-label": "More: zoom" + (lv === 1 ? "" : " (" + pct(lv) + ")") + " and details", title: "Zoom and details",
        onClick: (e) => { const at = e.currentTarget; menu(at, [{ title: what + " tab: " + pct(lv) },
          { label: "Zoom out", value: "out", disabled: lv <= MIN }, { label: "Reset to 100%", value: "reset", disabled: lv === 1 }, { label: "Zoom in", value: "in", disabled: lv >= MAX },
          ...(v.toggleLearning ? [{ label: "Learning", value: "learning", check: v.learning() }] : []),
          ...(onSplit ? [{ label: "Open another chat", value: "add" }] : []),      // the second chat of the phone tabs (app.js besideMenu); the strip has its own + from two chats on
          { label: "Details and files", value: "panel" }],
          (it) => (it.value === "learning" ? v.toggleLearning() : it.value === "panel" ? onTogglePanel() : it.value === "add" ? onSplit(at, v.id()) : v.doZoom(it.value))); } }, icon("dots", 18));
      const projChip = chip({ label: proj || baseName(s.cwd) || "Home", dot: proj ? projColor(s.cwd) : "var(--tx3)", dotTitle: proj || null, title: s.cwd });
      // no + in this row (with Stop showing it squeezed the title to about 55 px at 381-420 px): "Open another chat" is in the ... menu
      put(head, menuBtn, h("div", { class: "chat-title" }, h("b", null, title), h("div", { class: "chat-sub" }, projChip, pill)), h("span", { class: "grow" }), stopBtn, tabs, moreBtn);
    } else if (v.narrow.matches) {
      // 600 to 899 px (a tablet, a narrow window): the title with project + status under it, Stop, zoom and the details button; the Chat | Terminal switch is the 44 px strip under the row (spec 6.14).
      const panelBtn = h("button", { class: "iconbtn", type: "button", "aria-label": "Details: files, context, processes", title: "Details and files", onClick: onTogglePanel }, icon("panel", 18));
      const projChip = chip({ label: proj || baseName(s.cwd) || "Home", dot: proj ? projColor(s.cwd) : "var(--tx3)", dotTitle: proj || null, title: s.cwd });
      put(head, menuBtn, h("div", { class: "chat-title" }, h("b", null, title), h("div", { class: "chat-sub" }, projChip, pill)), h("span", { class: "grow" }), stopBtn, ...zoomBits(), panelBtn, tabsBar ? null : tabs);
      if (tabsBar) put(tabsBar, tabs);
    } else {
      // Desktop (spec 6.3): who and where on the left, then what it runs on and what you act on.
      const acctBtn = acct
        ? h("button", { class: "btn ghost chd-acct", type: "button", "aria-haspopup": "menu", title: "The " + v.who(s) + " account this chat runs on. Open to carry the chat on in a new chat", onClick: (e) => v.carry && v.carry.open(e.currentTarget, s) },
          acctTag(acct, accountColor(acct)), h("span", { class: "tag-v", "aria-hidden": "true" }, "▾"))
        : tag("account unknown", { title: "The server did not say which account this terminal runs on" });
      const splitBtn = onSplit ? h("button", { class: "btn chd-split", type: "button", title: "Split: open another chat beside this one", "aria-label": "Split", onClick: (e) => onSplit(e.currentTarget, v.id()) }, icon("layout", 14), h("span", { class: "btn-t" }, "Split")) : null;
      const detBtn = h("button", { class: "iconbtn chd-panel" + (det ? " on" : ""), type: "button", "aria-expanded": String(det), "aria-label": det ? "Hide details" : "Show details",
        title: (det ? "Hide" : "Show") + " details: overview, files, browser, chats (Ctrl+Alt+B)", "aria-keyshortcuts": "Control+Alt+B", onClick: onTogglePanel }, icon("panel", 19));
      put(head, menuBtn,
        h("span", { class: "chd-sq", "aria-hidden": "true", style: { background: proj ? projColor(s.cwd) : "var(--tx3)" } }),
        h("div", { class: "chat-title" }, h("b", { title }, title), h("span", { class: "chd-sub", title: s.cwd || null }, proj || baseName(s.cwd) || "Home")),
        h("span", { class: "grow" }),
        h("div", { class: "chd-acts" }, acctBtn, pill, stopBtn, ...zoomBits(), splitBtn), detBtn);
      if (tabsBar) put(tabsBar, tabs);
    }
    tick();
  }
  function tick() {
    const s = v.summary(), running = !!s && s.status === "running", work = activityText(shownActivity(s));
    if (running) { const rs = runningSince(v.doc().items); if (rs) since = rs; }      // the transcript may arrive after the header was drawn (a phone draws it first): use its start once known
    if (timer && (!running || !since)) { clearInterval(timer); timer = 0; }
    if (!runText || (timer && document.hidden)) return;       // a hidden page is not drawn: the next tick after it shows again catches up
    const t = running ? (since ? (v.narrow.matches ? "" : "Running · ") + duration(Date.now() - since) : "Running") + (work ? " · " + work : "") : work ? runningText(shownActivity(s)) : statusInfo(s && s.status).label;
    if (runText.textContent !== t) runText.textContent = t;    // the same text again would still restyle and repaint the header
  }
  return { draw, reset() { since = null; } };
}
