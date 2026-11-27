// The header of a terminal chat (ui/termView.js): the title, the project, the status with its running clock, context and cost, Stop,
// the split and details-panel buttons and the Chat/Terminal switch. Three layouts: a split window (compact), a phone, a desktop.
import { h, clear, put } from "../lib/dom.js";
import { projColor } from "../lib/projColor.js";
import { icon } from "../lib/icons.js";
import { chip, meter, sidebarToggle } from "../components.js";
import { baseName, duration } from "../lib/group.js";
import { statusInfo, runningSince } from "../lib/termData.js";

/** v: the chat view's shared state and actions (viewContext in termView.js). */
export function createTermHead(v, { head, tabs, onTogglePanel, onSplit, compact }) {
  let since = null, runText = null, timer = 0;
  function draw(s) {
    const acct = s.account || "", stats = v.doc().stats;
    since = s.status === "running" ? runningSince(v.doc().items) || since || Date.now() : null;
    if (since && !timer) timer = setInterval(tick, 1000);     // the clock ticks only while a turn runs: an idle window has no timer waking it every second
    if (!v.changed("head", [v.narrow.matches, s.status, s.title, s.name, s.project, s.cwd, s.model, acct, stats && [stats.pct, stats.tokens, stats.partial, stats.usd]])) return;
    clear(head); runText = null;
    const info = statusInfo(s.status);
    const label = s.status === "running" ? "Running" : info.label;
    const pill = h("span", { class: "pill pill--" + info.pill, "aria-live": "polite" }, h("span", { class: "dot dot--" + info.dot }), (runText = h("span", null, label)));
    const proj = s.project;
    const usageBits = [];
    if (stats && stats.window) usageBits.push(h("span", { class: "hu hu--ctx", title: Math.round(stats.tokens / 1000) + "k of " + Math.round(stats.window / 1000) + "k tokens" + (stats.partial ? " (only the newest part of a very large session was read)" : "") }, meter(stats.pct), stats.pct + "% context"));
    if (stats && stats.usd != null) usageBits.push(h("span", { class: "hu hu--ctx mono", title: stats.aic.toFixed(2) + " AI credits this session" + (stats.estimated ? " (estimated)" : "") }, (stats.estimated ? "~$" : "$") + stats.usd.toFixed(2)));
    const stopBtn = s.status === "running" ? h("button", { class: "btn btn--stop", type: "button", title: "Interrupt: stops " + v.who(s) + "'s current turn", "aria-label": "Stop", onClick: () => { if (v.queue.size(v.id())) v.queue.pause(v.id()); v.call({ type: "v2_term_interrupt", id: v.id() }); } }, icon("stop", 14), h("span", { class: "btn-t" }, "Stop")) : null;   // Stop means stop: queued follow-ups wait for "Send now" (or Clear)
    const menuBtn = sidebarToggle();
    const panelBtn = h("button", { class: "iconbtn", type: "button", "aria-label": "Details: files, context, processes", title: "Details and files", onClick: onTogglePanel }, icon("panel", 18));
    const splitBtn = onSplit ? h("button", { class: "iconbtn", type: "button", "aria-label": "Open another chat beside this one", title: "Open another chat beside this one", onClick: (e) => onSplit(e.currentTarget, v.id()) }, icon("layout", 18)) : null;
    const titleEl = (kids) => h("div", { class: "chat-title" }, h("b", null, s.title || s.name || v.who(s) + " terminal"), h("div", { class: "chat-sub" }, ...kids));
    const projChip = chip({ label: proj || baseName(s.cwd) || "Home", dot: proj ? projColor(s.cwd) : "var(--tx3)", dotTitle: proj || null, title: s.cwd });
    if (compact) {
      // A multiplexer window: status, context and cost, Stop and the Chat/Terminal switch. Title, close and the window's tabs are the bar above.
      put(head, pill, ...usageBits, h("span", { class: "grow" }), stopBtn, tabs);
    } else if (v.narrow.matches) {
      // Phone: the title with project + status under it, Stop, and the Chat/Terminal switch. The model, mode and account are the chips under the composer.
      put(head, menuBtn, titleEl([projChip, pill]), h("span", { class: "grow" }), stopBtn, panelBtn, tabs);
    } else {
      // Desktop: two quiet lines on the left (title; then the project and the context meter), and on the right only what you act on: the status, Stop,
      // the details panel and the Chat/Terminal switch. The model, mode and account are the chips under the composer and the details panel.
      put(head, menuBtn, titleEl([projChip, ...usageBits]), h("span", { class: "grow" }),
        pill, stopBtn,
        splitBtn, panelBtn,
        tabs);       // the Chat/Terminal switch is the last thing in the header, flush right
    }
    tick();
  }
  function tick() {
    const s = v.summary(), running = !!s && s.status === "running";
    if (timer && (!running || !since)) { clearInterval(timer); timer = 0; }
    if (!runText || (timer && document.hidden)) return;       // a hidden page is not drawn: the next tick after it shows again catches up
    const t = running ? (since ? (v.narrow.matches ? "" : "Running · ") + duration(Date.now() - since) : "Running") : statusInfo(s && s.status).label;
    if (runText.textContent !== t) runText.textContent = t;    // the same text again would still restyle and repaint the header
  }
  return { draw, reset() { since = null; } };
}
