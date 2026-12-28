// What happens to a message the person sends from a chat: it goes out, it is queued (and why), it is refused (and why), it waits behind the one that is still on its way, or it
// answers the plan card. The rules that keep a message from getting lost are here, once; the chat view (ui/termView.js) says what the chat shows now and applies the outcome.
// The queue itself, and sending from it, is the neighbour's: lib/outbox.js (rules: lib/termQueue.js).
//
// The order matters:
//   - read only and a /command the chat cannot run are refused before anything else; then an open question (a plan card's feedback is its answer), then a stopped chat
//   - whether the queue was paused, the outbox it belongs to and the message's id are taken when the person sends, not when the server answers: by then the view may show another chat
//   - a message is on its way from before the call until its answer, and nothing queued goes in meanwhile (the outbox's hold). It stops being on its way before its answer is acted on
//   - every view of a chat knows what is on its way there (they share the outbox); only the view it was sent from still has it in its box
//   - a message that failed may have arrived all the same (the connection went before the answer): sent again unchanged it keeps its id, so the Engine that has it does not type it twice
//     (src/terminals/input.ts submit). Changed, started over in an emptied box, or after another message, it is a new one. So it is once the chat was stopped: the Engine may have
//     had it, but it was cut off. (The Engine forgets it then too, src/terminals/input.ts forgetTaken; an older one on a Linked Server does not.)
//   - what is decided without the server is shown before this returns, so the box is emptied in the same moment as Enter
//   - only what went leaves the box, and only once it is sent or queued: the person may have written on, and a message that failed stays where it is
import { newMid, isCommand } from "./termQueue.js";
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
 * @typedef {{ id: string, status: string, who: string, tool: string, readOnly: string, feedback: number | null, direct?: boolean }} Chat
 * direct: messages go straight into Claude Code's own queue while it works (lib/outbox.js directChat).
 * What happened. id: the chat it was sent to (another one may be on screen by now).
 *   kind     "sent" | "queued" | "behind" (queued after the one on its way) | "answered" (the plan card) | "refused" (nothing was done) | "failed" (it went out and did not get through)
 *            | "repeat" (Enter pressed twice: nothing new)
 *   gone     what leaves the box, or that chat's draft; without it everything stays. box: the text the box then holds, where it is not simply what was written behind gone.text
 *   redraw   "queue" (the queued messages changed), "chat" (more did), "" (nothing to draw)
 *   why      what to tell the person, "" for nothing; ok: it is no error
 * @typedef {{ kind: string, id: string, ok: boolean, why: string, redraw: "" | "queue" | "chat", gone?: Message, box?: string }} Outcome
 */

/** @typedef {{ from: object, text: string, images: Set<string>, files: Set<string> }} OnWay */
// outbox -> chat id -> way: the message the server has not answered yet (it answers once the tool has taken it, a second or more later), and the view's sender it came from;
// answers: the plan feedback it has not answered yet; cuts: how often the chat was stopped. One for the page: every view of an Engine's chats has that Engine's outbox.
/** @type {WeakMap<object, { way: Map<string, OnWay>, answers: Map<string, string>, cuts: Map<string, number> }>} */ const going = new WeakMap();
const goingOf = (/** @type {ReturnType<typeof import("./outbox.js").createOutbox>} */ b) => {
  const had = going.get(b); if (had) return had;
  /** @type {Map<string, OnWay>} */ const way = new Map(), g = { way, answers: new Map(), cuts: new Map() }; going.set(b, g); b.hold((id) => way.has(id)); return g;
};

/**
 * session: the Engine the chat runs on (lib/engineSession.js). outbox(): that Engine's outbox (lib/outbox.js), asked for on each message.
 * Returns sendMessage(message, chat, show). show(outcome) is called once: before sendMessage returns when nothing has to be asked, else as soon as the server has answered.
 * sendMessage.edited(id, text): the person changed the box of that chat to this text. stopped(id): that chat was stopped. forget(id): that chat was closed for good.
 * @param {{ session: import("./engineSession.js").EngineSession, outbox: () => ReturnType<typeof import("./outbox.js").createOutbox> }} o
 */
export function createSendMessage({ session, outbox }) {
  const me = {};
  // outbox -> chat id -> this view's message that failed last, still in its box: its id, what it was, and how often the chat had been stopped when it went
  /** @type {WeakMap<object, Map<string, { mid: string, text: string, what: string, cut: number }>>} */ const failed = new WeakMap();
  const failedOf = (/** @type {object} */ b) => { let m = failed.get(b); if (!m) failed.set(b, m = new Map()); return m; };

  async function sendMessage(/** @type {Message} */ { text, images, files = [] }, /** @type {Chat} */ chat, /** @type {(o: Outcome) => void} */ tell) {
    const { id, status, who } = chat, box = outbox(), { way, answers, cuts } = goingOf(box);
    const show = (/** @type {Outcome} */ o) => { tell(o); if (o.redraw) box.changed(id); };      // the other views of this chat show the same queue
    const refuse = (/** @type {string} */ why) => show({ kind: "refused", id, ok: false, why, redraw: "" });
    if (chat.readOnly) return refuse(chat.readOnly);
    // a /command the chat cannot run well: hidden ones (sign-in, exit, ...), ones that open a full-screen menu, ones that need an argument, or one with pictures (lib/slashData.js)
    const sc = checkSlash(chat.tool, text, { images: (images || []).length, files: (files || []).length });
    if (!sc.ok) return refuse(sc.why);
    const said = String(text || "").trim(), gone = { text: said, images, files };      // only what went: the person may have typed the next message by the time the server answers
    const answering = answers.get(id);
    if (answering !== undefined && answering === said) return show({ kind: "repeat", id, ok: true, why: "", redraw: "" });      // Enter pressed twice on plan feedback
    if (status === "needs_you" && chat.feedback != null) {      // plan feedback: pick the "Tell Claude what to change" line and type the text into Claude's feedback field (the server does both)
      if (!said) return refuse("Type what " + who + " should change first.");
      if (answering !== undefined) return refuse("Your answer is still on its way. Wait a moment.");      // a plan is answered once: what was written since stays in the box
      answers.set(id, said);
      let r; try { r = await session.call(answerMessage(id, chat.feedback, said), 30000); } finally { answers.delete(id); }
      return show(acked(r) ? { kind: "answered", id, ok: true, why: "", redraw: "chat", gone } : { kind: "failed", id, ok: false, why: errText(r), redraw: "" });
    }
    if (status === "needs_you") return refuse(who + " is waiting for your answer above. Answer it first.");
    if (status === "stopped") return refuse("This terminal is stopped. Resume it first.");
    const again = failedOf(box), last = again.get(id), what = JSON.stringify([said, (images || []).map((p) => p.data), files]), cut = cuts.get(id) || 0, mid = last && last.what === what && last.cut === cut ? last.mid : newMid();
    const btw = isBtw(text), queue = box.queue, paused = queue.isPaused(id) || (queue.list(id)[0] || {}).error === FIRST_FAILED;
    const keep = (/** @type {string} */ why, first = false, note = "") => {
      const q = queue.add(id, { text, images, files, first, note, mid });
      if (!q.ok) return refuse(q.error);
      again.delete(id);
      if (first && paused) queue.resume(id, FIRST_FAILED);      // it is in front of them now: what waited for it (or for the person, after Stop) goes after it, as when it is taken at once
      box.arm(); show({ kind: "queued", id, ok: true, why, redraw: "queue", gone });
    };
    // One at a time: a second message sent behind one still on its way would be typed into whatever the tool shows by then, which may be a question. The one on its way is
    // still in the box (its pictures too) until the server has answered: Enter now means only what is new.
    // One that was sent from another view of this chat is not in this box: all of this message is new.
    const first = btw ? null : way.get(id);
    if (first) {
      const mine = first.from === me, rest = mine ? afterSent(text, first.text) : null;
      const more = { text: rest === null ? text : rest, images: (images || []).filter((p) => !mine || !first.images.has(p.data)), files: files.filter((f) => !mine || !first.files.has(f)) };
      if (!more.text && !more.images.length && !more.files.length) return show({ kind: "repeat", id, ok: true, why: "", redraw: "" });
      const q = queue.add(id, mine ? more : { ...more, mid }); if (!q.ok) return refuse(q.error);
      if (!mine) again.delete(id);
      box.arm(); return show({ kind: "behind", id, ok: true, why: BEHIND, redraw: "queue", gone: more, box: rest === null ? "" : first.text });
    }
    // Claude is working (or earlier messages are still queued, which go first): keep it and send it when the turn is over.
    // A paused queue (the person pressed Stop), or one that waits for a first message that failed, does not hold a new message back: it goes out now and the pause ends.
    // /btw is a side question Claude Code answers while its turn runs (owner, 2026-11-29): it goes in now, never into the queue.
    // In a direct chat it goes into Claude Code's own queue at once; only a command, a hold and the messages already waiting here keep it back.
    const direct = !!chat.direct && !isCommand(said);
    if (!btw && ((status === "running" && !direct) || (!paused && queue.size(id)) || (direct && box.held(id)))) return keep(direct ? "Queued. It is sent as soon as " + who + " can take it, while this window is open." : "Queued. It is sent when " + who + " finishes, while this window is open.");
    const mark = !way.has(id); if (mark) queue.direct(id);
    if (mark) way.set(id, { from: me, text, images: new Set((images || []).map((p) => p.data)), files: new Set(files) });      // (a /btw may go while another is on its way)
    let r; try { r = await session.call({ type: "v2_term_send", id, mid, text, images, ...(files.length ? { files } : {}) }); } finally { if (mark) way.delete(id); }
    if (acked(r)) { again.delete(id); if (mark) queue.landed(id); if (paused) { queue.resume(id, FIRST_FAILED); box.arm(); } return show({ kind: "sent", id, ok: true, why: "", redraw: paused ? "chat" : "", gone }); }
    again.set(id, { mid, text: said, what, cut });
    // the server knows better than the page's last poll
    if (r && r.type === "v2_term_error" && r.code === "busy") return keep(r.hold ? errText(r) + " Queued: it is sent by itself after that, while this window is open." : "The terminal is busy for a moment (a restart or a question). Queued: it is sent as soon as that is over, while this window is open.", true, r.hold ? errText(r) : "");
    // What was queued behind it must not go ahead of it: it waits for Retry, or until this one has gone.
    const next = !btw && !paused ? queue.list(id)[0] : null; if (next) queue.fail(id, next.qid, FIRST_FAILED);
    show({ kind: "failed", id, ok: false, why: errText(r), redraw: next ? "queue" : "" });
  }
  sendMessage.edited = (/** @type {string} */ id, /** @type {string} */ text) => { const m = failedOf(outbox()), f = m.get(id); if (f && f.text && !String(text || "").trim()) m.delete(id); };
  sendMessage.stopped = (/** @type {string} */ id) => { const { cuts } = goingOf(outbox()); cuts.set(id, (cuts.get(id) || 0) + 1); };
  sendMessage.forget = (/** @type {string} */ id) => { failedOf(outbox()).delete(id); };
  return sendMessage;
}
