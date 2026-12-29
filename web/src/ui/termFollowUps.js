// The queued follow-ups of a terminal chat (ui/termView.js): messages typed while Claude works are sent one at a time, in order,
// once the terminal is idle, also while another chat is on screen (lib/outbox.js sends, lib/termQueue.js has the rules). Draws the "Queued (N)" box above the composer.
import { h, clear } from "../lib/dom.js";
import { queueHint, isCommand } from "../lib/termQueue.js";
import { directChat } from "../lib/outbox.js";

/** v: what it uses of the chat view's state and actions (made in termView.js): id, who, summary, rawStatus, changed, flash, redraw, outbox, queue, agentOpen. queueHost: the box above the composer (only this module shows and hides it). */
export function createFollowUps(v, { queueHost }) {
  // "Send now" on a queued message: interrupt Claude if it is working and put this message in, ahead of the rest.
  function sendNow(qid) {
    const id = v.id(), s = v.summary(); if (!id || !s) return;
    if (s.status === "needs_you") return v.flash("err", v.who(s) + " is waiting for your answer above. Answer it first.");
    if (s.status === "stopped") return v.flash("err", "This terminal is stopped. Resume it first.");
    const it = v.queue.sendNow(id, qid);
    if (!it) return v.flash("err", "That cannot be sent right now: another message is on its way.");
    if (!v.queue.begin(id, it.qid)) return;
    drawQueue(); v.outbox().deliver(id, it, s.status === "running");
  }
  function drawQueue() {
    v.outbox().arm();
    const items = v.id() ? v.queue.list(v.id()) : [], s = v.summary(), paused = v.id() ? v.queue.isPaused(v.id()) : false, err = (items.find((i) => i.error) || {}).error || "";
    // The outbox goes by the terminal's own status. The view drops a permission card the transcript has gone past, but while the server still says the chat waits
    // for an answer it takes no message: the hint then says so instead of "sent when Claude finishes".
    const waits = !!s && s.status !== "needs_you" && !!v.rawStatus && v.rawStatus() === "needs_you";
    const hint = queueHint({ status: s && s.status, paused, error: err, waits, note: (items[0] || {}).note || "", direct: directChat(s) && !isCommand((items[0] || {}).text) });      // (a command waits for the turn's end, also in a direct chat)
    const canNow = !!s && (s.status === "running" || s.status === "idle" || s.status === "failed") && !items.some((i) => i.sending) && !(waits && !paused && !err);     // Send now: not over an open question (also while the hint says the message waits for one) or a stopped terminal
    const away = !!v.agentOpen && v.agentOpen();      // a sub-agent is open: no "Send now" from that view
    if (!v.changed("queue", [v.id(), items.map((i) => [i.qid, i.sending, i.error]), paused, hint, canNow, away])) return;
    clear(queueHost); queueHost.hidden = away || !items.length; if (!items.length) return;
    const id = v.id();
    queueHost.append(h("div", { class: "tqueue queued", role: "group", "aria-label": "Queued messages" },
      h("div", { class: "tqueue-h qh" }, h("b", null, "Queued (" + items.length + ")"), h("span", { class: "tqueue-t" }, hint), h("span", { class: "grow" }),
        err ? h("button", { class: "btn btn--sm", type: "button", onClick: () => { v.queue.resume(id); v.redraw(); } }, "Retry") : null,
        h("button", { class: "btn btn--ghost btn--sm tqueue-clr", type: "button", title: "Remove every queued message", onClick: () => { v.queue.clear(id); v.redraw(); } }, "Clear all")),
      ...items.map((it) => h("div", { class: "tqueue-i" + (it.error ? " err" : "") },
        h("span", { class: "tqueue-x" }, (it.images && it.images.length ? "[" + it.images.length + " image" + (it.images.length > 1 ? "s" : "") + "] " : "") + (it.files && it.files.length ? "[" + it.files.length + " file" + (it.files.length > 1 ? "s" : "") + "] " : "") + it.text),
        h("button", { class: "btn btn--ghost btn--sm tqueue-n", type: "button", disabled: !canNow || it.sending, title: s && s.status === "running" ? "Stop " + v.who(s) + "'s current turn and send this now" : "Send this now", onClick: () => sendNow(it.qid) }, "Send now"),
        h("button", { class: "btn btn--ghost btn--sm tqueue-c", type: "button", disabled: it.sending, "aria-label": "Cancel this queued message", title: it.sending ? "Already being sent" : "Cancel this queued message", onClick: () => { v.queue.cancel(id, it.qid); v.redraw(); } }, it.sending ? "Sending…" : "Cancel")))));
  }
  return { draw: drawQueue };
}
