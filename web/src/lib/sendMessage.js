// What happens to a message the person sends from a chat: it goes out, it is queued (and why), it is refused (and why), it waits behind the one that is still on its way, or it
// answers the plan card. The rules that keep a message from getting lost are here, once; the chat view (ui/termView.js) says what the chat shows now and applies the outcome.
// The queue itself, and sending from it, is the neighbour's: lib/outbox.js (rules: lib/termQueue.js).
//
// The order matters:
//   - read only and a /command the chat cannot run are refused before anything else; then an open question (a plan card's feedback is its answer), then a stopped chat
//   - whether the queue was paused, the outbox it belongs to and the message's id are taken when the person sends, not when the server answers: by then the view may show another chat
//   - a message is on its way from before the call until its answer, and nothing queued goes in meanwhile (the outbox's hold). It stops being on its way before its answer is acted on
//   - what is decided without the server is shown before this returns, so the box is emptied in the same moment as Enter
//   - only what went leaves the box, and only once it is sent or queued: the person may have written on, and a message that failed stays where it is
import { newMid } from "./termQueue.js";
import { checkSlash, isBtw } from "./slashData.js";
import { afterSent } from "./sentText.js";
import { answerMessage } from "./termData.js";

const BEHIND = "Queued. It is sent after the message before it, while this window is open.";
const FIRST_FAILED = "the message before it did not go through.";

/** Why the server did not do what it was asked, in words for the person. r: the answer of a session's call(). */
export const errText = (/** @type {any} */ r) => (r && (r.error || (r.type === "v2_term_error" ? "the request failed" : ""))) || "the server did not answer";
const acked = (/** @type {any} */ r) => !!r && r.type === "v2_term_ack" && r.ok !== false;

/**
 * message: as the composer gives it (ui/composer.js onSend). files: the ids of its uploaded files.
 * @typedef {{ text: string, images?: { data: string, mimeType?: string }[], files?: string[] }} Message
 * chat: what the chat on screen shows at this moment. who: its tool in words ("Claude"); tool: for its /commands (lib/slashData.js toolOfKind); readOnly: "" or why nothing can be
 * changed from here; feedback: the number of the plan card's "tell it what to change" line while the box is that feedback, else null.
 * @typedef {{ id: string, status: string, who: string, tool: string, readOnly: string, feedback: number | null }} Chat
 * What happened. id: the chat it was sent to (another one may be on screen by now).
 *   kind     "sent" | "queued" | "behind" (queued after the one on its way) | "answered" (the plan card) | "refused" (nothing was done) | "failed" (it went out and did not get through)
 *            | "repeat" (Enter pressed twice: nothing new)
 *   gone     what leaves the box, or that chat's draft; without it everything stays. box: the text the box then holds, where it is not simply what was written behind gone.text
 *   redraw   "queue" (the queued messages changed), "chat" (more did), "" (nothing to draw)
 *   why      what to tell the person, "" for nothing; ok: it is no error
 * @typedef {{ kind: string, id: string, ok: boolean, why: string, redraw: "" | "queue" | "chat", gone?: Message, box?: string }} Outcome
 */

/**
 * session: the Engine the chat runs on (lib/engineSession.js). outbox(): that Engine's outbox (lib/outbox.js), asked for on each message.
 * Returns sendMessage(message, chat, show). show(outcome) is called once: before sendMessage returns when nothing has to be asked, else as soon as the server has answered.
 * @param {{ session: import("./engineSession.js").EngineSession, outbox: () => ReturnType<typeof import("./outbox.js").createOutbox> }} o
 */
export function createSendMessage({ session, outbox }) {
  // outbox -> chat id -> the message (text, pictures, files) the server has not answered yet (it answers once the tool has taken it, a second or more later)
  /** @type {WeakMap<object, Map<string, { text: string, images: Set<string>, files: Set<string> }>>} */ const onWay = new WeakMap();
  const wayOf = (/** @type {ReturnType<typeof outbox>} */ b) => { let m = onWay.get(b); if (!m) { const way = m = new Map(); onWay.set(b, m); b.hold((id) => way.has(id)); } return m; };

  return async function sendMessage(/** @type {Message} */ { text, images, files = [] }, /** @type {Chat} */ chat, /** @type {(o: Outcome) => void} */ show) {
    const { id, status, who } = chat;
    const refuse = (/** @type {string} */ why) => show({ kind: "refused", id, ok: false, why, redraw: "" });
    if (chat.readOnly) return refuse(chat.readOnly);
    // a /command the chat cannot run well: hidden ones (sign-in, exit, ...), ones that open a full-screen menu, ones that need an argument, or one with pictures (lib/slashData.js)
    const sc = checkSlash(chat.tool, text, { images: (images || []).length, files: (files || []).length });
    if (!sc.ok) return refuse(sc.why);
    const said = String(text || "").trim(), gone = { text: said, images, files };      // only what went: the person may have typed the next message by the time the server answers
    if (status === "needs_you" && chat.feedback != null) {      // plan feedback: pick the "Tell Claude what to change" line and type the text into Claude's feedback field (the server does both)
      if (!said) return refuse("Type what " + who + " should change first.");
      const r = await session.call(answerMessage(id, chat.feedback, said), 30000);
      return show(acked(r) ? { kind: "answered", id, ok: true, why: "", redraw: "chat", gone } : { kind: "failed", id, ok: false, why: errText(r), redraw: "" });
    }
    if (status === "needs_you") return refuse(who + " is waiting for your answer above. Answer it first.");
    if (status === "stopped") return refuse("This terminal is stopped. Resume it first.");
    const mid = newMid(), btw = isBtw(text), box = outbox(), queue = box.queue, paused = queue.isPaused(id) || (queue.list(id)[0] || {}).error === FIRST_FAILED, way = wayOf(box);
    const keep = (/** @type {string} */ why, first = false, note = "") => {
      const q = queue.add(id, { text, images, files, first, note, mid });
      if (!q.ok) return refuse(q.error);
      if (first && paused) queue.resume(id, FIRST_FAILED);      // it is in front of them now: what waited for it (or for the person, after Stop) goes after it, as when it is taken at once
      box.arm(); show({ kind: "queued", id, ok: true, why, redraw: "queue", gone });
    };
    // One at a time: a second message sent behind one still on its way would be typed into whatever the tool shows by then, which may be a question. The one on its way is
    // still in the box (its pictures too) until the server has answered: Enter now means only what is new.
    const going = btw ? null : way.get(id);
    if (going) {
      const rest = afterSent(text, going.text), more = { text: rest === null ? text : rest, images: (images || []).filter((p) => !going.images.has(p.data)), files: files.filter((f) => !going.files.has(f)) };
      if (!more.text && !more.images.length && !more.files.length) return show({ kind: "repeat", id, ok: true, why: "", redraw: "" });
      const q = queue.add(id, more); if (!q.ok) return refuse(q.error);
      box.arm(); return show({ kind: "behind", id, ok: true, why: BEHIND, redraw: "queue", gone: more, box: rest === null ? "" : going.text });
    }
    // Claude is working (or earlier messages are still queued, which go first): keep it and send it when the turn is over.
    // A paused queue (the person pressed Stop), or one that waits for a first message that failed, does not hold a new message back: it goes out now and the pause ends.
    // /btw is a side question Claude Code answers while its turn runs (owner, 2026-11-29): it goes in now, never into the queue.
    if (!btw && (status === "running" || (!paused && queue.size(id)))) return keep("Queued. It is sent when " + who + " finishes, while this window is open.");
    const mark = !way.has(id); if (mark) way.set(id, { text, images: new Set((images || []).map((p) => p.data)), files: new Set(files) });      // (a /btw may go while another is on its way)
    let r; try { r = await session.call({ type: "v2_term_send", id, mid, text, images, ...(files.length ? { files } : {}) }); } finally { if (mark) way.delete(id); }
    if (acked(r)) { if (paused) { queue.resume(id, FIRST_FAILED); box.arm(); } return show({ kind: "sent", id, ok: true, why: "", redraw: paused ? "chat" : "", gone }); }
    // the server knows better than the page's last poll
    if (r && r.type === "v2_term_error" && r.code === "busy") return keep(r.hold ? errText(r) + " Queued: it is sent by itself after that, while this window is open." : "The terminal is busy for a moment (a restart or a question). Queued: it is sent as soon as that is over, while this window is open.", true, r.hold ? errText(r) : "");
    // What was queued behind it must not go ahead of it: it waits for Retry, or until this one has gone.
    const next = !btw && !paused ? queue.list(id)[0] : null; if (next) queue.fail(id, next.qid, FIRST_FAILED);
    show({ kind: "failed", id, ok: false, why: errText(r), redraw: next ? "queue" : "" });
  };
}
