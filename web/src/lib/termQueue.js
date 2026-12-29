// Queued follow-ups for terminal chats (pure, unit-tested in node). A message typed while Claude is working is kept here and sent with v2_term_send
// when the turn is over (the terminal reports "idle": the Stop hook fired). The queue lives in the page (it survives the chat view redrawing and
// switching to another chat and back, not a page reload) and is keyed by terminal id.
//
// Rules, so nothing is lost and nothing is sent twice:
//   - one message at a time, in order; an item is marked `sending` before the request goes out and removed only when the server acknowledged it
//   - a send that fails keeps the item (with its error) and blocks the ones behind it until the person retries or cancels it: no automatic retry loop
//   - after a send nothing else goes out until Claude has been seen working (the turn started) or `settleMs` has passed, because the status
//     still reads "idle" for a moment after a message was accepted. A message sent straight from the box counts too (direct, landed)
//   - nothing goes out while the terminal cannot take a message (it is working, waiting for an answer, starting or stopped; idle and failed can), while
//     the server is otherwise busy with it (`held`), or while paused
//   - Stop pauses the queue (the person just aborted: nothing queued goes out until they press Send now or Clear); sending a new message while paused
//     goes straight out and un-pauses; Clear and cancelling the last message also end the pause
//   - the queue is drained for every chat, on screen or not, while the page is open (lib/outbox.js)
export const MAX_QUEUED = 10;
/** Statuses a message can go into: the turn is over (idle) or it ended in a failure such as a rate limit (failed). Running, needs_you, starting and stopped cannot take one. */
const READY = ["idle", "failed"];
/** A slash command (not /btw) waits for the turn to end, also where other messages go straight into the tool's queue. */
export const isCommand = (text) => /^\/(?!btw(?:\s|$))[\w:.-]+(?:\s|$)/i.test(String(text || "").trim());
export const canTakeMessage = (status) => READY.includes(status);

/** A message's own id. It stays the same when the message is sent again, so the server knows it from another one with the same words. */
export const newMid = () => Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);

export function createFollowQueue({ now = Date.now, settleMs = 3000 } = {}) {
  const Q = new Map();
  const S = new Map();                                    // id -> { at, saw }: the last send, kept even when the queue is empty again (the next message must still wait)
  const q = (id) => { let x = Q.get(id); if (!x) { x = { items: [], paused: false, seq: 0 }; Q.set(id, x); } return x; };
  const drop = (id) => { const x = Q.get(id); if (x && !x.items.length) Q.delete(id); };     // an empty queue is no queue: it cannot stay paused
  return {
    /** -> { ok: true, item } or { ok: false, error }. images: the composer's [{ data, mimeType }]; files: the ids of its uploaded files (lib/fileAttach.js).
     *  note: why the server handed it back, in its words for the person.
     *  first: it was written before the ones that wait (the server handed it back), so it goes ahead of them. */
    add(id, { text = "", images = [], files = [], first = false, note = "", mid = newMid() } = {}) {
      text = String(text || "").trim(); images = Array.isArray(images) ? images : []; files = Array.isArray(files) ? files.filter((f) => typeof f === "string" && f) : [];
      if (!text && !images.length && !files.length) return { ok: false, error: "nothing to queue" };
      const x = q(id); if (x.items.length >= MAX_QUEUED) { drop(id); return { ok: false, error: "The queue is full (" + MAX_QUEUED + " messages). Cancel one first." }; }
      const item = { qid: id + "#" + ++x.seq + "-" + now().toString(36), text, images, files, at: now(), sending: false, error: "", note, mid };
      if (first) x.items.splice(x.items[0] && x.items[0].sending ? 1 : 0, 0, item); else x.items.push(item);
      return { ok: true, item };
    },
    list: (id) => (Q.has(id) ? Q.get(id).items.slice() : []),
    ids: () => [...Q.keys()],
    size: (id) => (Q.has(id) ? Q.get(id).items.length : 0),
    /** Remove one queued message (a message that is being sent right now cannot be cancelled: it is already on its way). */
    cancel(id, qid) {
      const x = Q.get(id); if (!x) return false;
      const i = x.items.findIndex((it) => it.qid === qid); if (i < 0 || x.items[i].sending) return false;
      x.items.splice(i, 1); drop(id); return true;
    },
    clear(id) { const x = Q.get(id); if (!x) return 0; const keep = x.items.filter((it) => it.sending), n = x.items.length - keep.length; x.items = keep; x.paused = false; drop(id); return n; },
    pause(id) { const x = Q.get(id); if (x && x.items.length) { x.paused = true; x.items.forEach((it) => { if (it.error) it.mid = newMid(); }); } },     // only a queue with something in it can be paused. One that failed may have gone in and was stopped now: Retry sends it as a new message (lib/sendMessage.js stopped)
    /** only: end the pause, but clear just the errors that read like this (the others still wait for the person's Retry). */
    resume(id, only = "") { const x = Q.get(id); if (x) { x.paused = false; x.items.forEach((it) => { if (!only || it.error === only) it.error = ""; }); drop(id); } },
    isPaused: (id) => !!(Q.get(id) && Q.get(id).paused),
    /** Call with every status the page learns about this terminal: seeing it work ends the post-send wait. */
    noteStatus(id, status) { const s = S.get(id); if (s && status === "running") s.saw = true; },
    /**
     * The message to send now, or null. ctx: { status, held (the server is busy with the terminal) }. The caller must call begin() before it sends.
     * An item with an error blocks the queue until resume() (the person's retry).
     */
    next(id, { status, held = false, direct = false } = {}) {
      const x = Q.get(id); if (!x || !x.items.length || x.paused || held) return null;
      if (!READY.includes(status) && !(direct && status === "running" && !isCommand(x.items[0].text))) return null;
      if (x.items.some((it) => it.sending)) return null;
      const s = S.get(id); if (s && !s.saw && now() - s.at < settleMs) return null;
      if (s && status === "running" && s.until > now()) return null;      // handed back while Claude works (direct): seeing it work does not end this wait, the turn's end does
      const it = x.items[0]; return it.error ? null : it;
    },
    /**
     * "Send now": the chosen message goes out at once whatever Claude is doing (the server interrupts first), ahead of the others, and a pause (Stop) ends. null while the
     * server holds the terminal (held), while another message is in flight, or when there is no such message. The caller must call begin() before it sends.
     */
    sendNow(id, qid, { held = false } = {}) {
      const x = Q.get(id); if (!x || held || x.items.some((i) => i.sending)) return null;
      const i = x.items.findIndex((it) => it.qid === qid); if (i < 0) return null;
      const [it] = x.items.splice(i, 1); x.items.unshift(it); x.paused = false; it.error = ""; return it;
    },
    begin(id, qid) { const x = Q.get(id), it = x && x.items.find((i) => i.qid === qid); if (!it || it.sending) return false; it.sending = true; it.error = ""; S.set(id, { at: now(), saw: false }); return true; },
    /** A message sent straight from the box goes out (direct), and the server took it (landed): what waits here goes after it as after a queued one. */
    direct(id) { S.set(id, { at: now(), saw: false }); },
    landed(id) { const s = S.get(id); if (s) s.at = now(); },
    /** The server acknowledged it: gone for good (it can never be sent again). */
    done(id, qid) { const x = Q.get(id); if (!x) return false; const i = x.items.findIndex((it) => it.qid === qid); if (i < 0) return false; x.items.splice(i, 1); drop(id); return true; },
    /** The server said "busy" (something like a restart is working on the terminal): keep the item, no error, and try again after the settle time. */
    defer(id, qid, note = "") { const x = Q.get(id), it = x && x.items.find((i) => i.qid === qid); if (!it) return false; it.sending = false; it.note = note; it.holds = (it.holds || 0) + 1; S.set(id, { at: now(), saw: false, until: now() + Math.min(60000, 5000 * 2 ** (it.holds - 1)) }); return true; },      // (longer each time: a retry uploads the message and its pictures again)
    /** The send failed: keep it, say why, and stop the queue behind it. */
    fail(id, qid, error) { const x = Q.get(id), it = x && x.items.find((i) => i.qid === qid); if (!it) return false; it.sending = false; it.error = String(error || "the message was not sent").slice(0, 200); S.delete(id); return true; },
    /** Forget the queues of terminals that no longer exist. */
    prune(liveIds) { const ok = new Set(liveIds); for (const id of [...Q.keys(), ...S.keys()]) if (!ok.has(id)) { Q.delete(id); S.delete(id); } },
  };
}

/** Why the queue is not sending now, in words for the person ("" when it is just waiting for Claude to finish). note: why the server handed the first one back. */
export function queueHint({ status, held, paused, error, waits = false, note = "", direct = false }) {
  if (paused) return "Paused because you stopped Claude.";
  if (error) return "This message was not sent: " + error;
  if (status === "stopped") return "The terminal is stopped. Resume it and the queued messages are sent.";
  if (status === "needs_you") return "Waiting for your answer above.";
  if (waits) return "Sent once the open question is answered. Check the Terminal tab.";      // the server still waits for an answer the chat shows no card for
  if (held) return "Held while the account limit is handled.";
  if (note && (canTakeMessage(status) || (direct && status === "running"))) return note + " This message is sent by itself after that.";
  if (direct && status === "running") return "Sent as soon as Claude Code can take it, while this window is open.";
  return "Sent when Claude finishes, while this window is open.";
}
