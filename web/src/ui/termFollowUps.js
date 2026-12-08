// The queued follow-ups of a terminal chat (ui/termView.js): messages typed while Claude works are sent one at a time, in order,
// once the terminal is idle (lib/termQueue.js has the rules). Only the open chat sends. Draws the "Queued (N)" box above the composer.
import { h, clear } from "../lib/dom.js";
import { queueHint } from "../lib/termQueue.js";

/** v: the chat view's shared state and actions (viewContext in termView.js). queueHost: the box above the composer. */
export function createFollowUps(v, { queueHost }) {
  function pump() {
    const id = v.id(), s = v.summary(); if (!id || !s) return;
    v.queue.noteStatus(id, s.status);
    const it = v.queue.next(id, { status: s.status });
    if (!it || !v.queue.begin(id, it.qid)) return;
    deliver(id, it, false);
  }
  // Put one queued message into the terminal. force: "Send now": the server presses Escape once if Claude is working, waits for it to stop, then sends (opSend in v2/terminal-bridge.js).
  function deliver(id, it, force) {
    (async () => {
      const r = await v.ws.call({ type: "v2_term_send", id, text: it.text, images: it.images, ...(it.files && it.files.length ? { files: it.files } : {}), ...(force ? { force: true } : {}) }, force ? 20000 : undefined);       // a forced send waits for Claude to stop first
      if (r && r.type === "v2_term_ack" && r.ok !== false) v.queue.done(id, it.qid);
      else if (r && r.type === "v2_term_error" && r.code === "busy") { v.queue.defer(id, it.qid); if (force && id === v.id()) v.flash("err", v.errText(r)); }       // a restart / a question has the terminal: keep it, try again shortly
      else { const why = r && r.timeout ? "the server did not answer; check the transcript before sending it again" : v.errText(r); v.queue.fail(id, it.qid, why); if (id === v.id()) v.flash("err", "A queued message was not sent: " + why); }
      if (id === v.id()) v.redraw();
    })();
  }
  // "Send now" on a queued message: interrupt Claude if it is working and put this message in, ahead of the rest.
  function sendNow(qid) {
    const id = v.id(), s = v.summary(); if (!id || !s) return;
    if (s.status === "needs_you") return v.flash("err", v.who(s) + " is waiting for your answer above. Answer it first.");
    if (s.status === "stopped") return v.flash("err", "This terminal is stopped. Resume it first.");
    const it = v.queue.sendNow(id, qid);
    if (!it) return v.flash("err", "That cannot be sent right now: another message is on its way.");
    if (!v.queue.begin(id, it.qid)) return;
    drawQueue(); deliver(id, it, s.status === "running");
  }
  // The 1 s pump runs only while the open chat has queued messages that can go: drawQueue starts it, and it stops itself once the queue is empty, paused (Stop)
  // or held by a failed message (Retry). Resume and Retry redraw, which starts it again. An idle window has no timer waking it.
  let timer = 0;
  const canGo = () => { const id = v.id(); return !!id && v.queue.size(id) > 0 && !v.queue.isPaused(id) && !v.queue.list(id).some((i) => i.error); };
  const arm = () => { if (!timer && canGo()) timer = setInterval(() => { if (!canGo()) { clearInterval(timer); timer = 0; return; } pump(); drawQueue(); }, 1000); };
  function drawQueue() {
    arm();
    const items = v.id() ? v.queue.list(v.id()) : [], s = v.summary(), paused = v.id() ? v.queue.isPaused(v.id()) : false, err = (items.find((i) => i.error) || {}).error || "";
    const hint = queueHint({ status: s && s.status, paused, error: err });
    const canNow = !!s && (s.status === "running" || s.status === "idle" || s.status === "failed") && !items.some((i) => i.sending);     // Send now: not over an open question or a stopped terminal
    if (!v.changed("queue", [v.id(), items.map((i) => [i.qid, i.sending, i.error]), paused, hint, canNow])) return;
    clear(queueHost); queueHost.hidden = !items.length; if (!items.length) return;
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
  return { pump, draw: drawQueue };
}
