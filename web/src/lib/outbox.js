// The outbox of queued follow-ups (rules: lib/termQueue.js). One for this engine's chats and one per Linked Server, shared by every view of them (the full-size chat and the
// split view's windows), so a queued message goes out when its chat's turn is over whether or not that chat is on screen. It lives in the page: it sends while Byx is
// open, and is gone after a reload.
import { createFollowQueue } from "./termQueue.js";

const plain = (/** @type {any} */ r) => (r && r.error) || "the server did not answer";

/** What the notice says when a Server's queued messages went with it. n: how many; linked: Server switching is still on (so the Server itself was unlinked). */
export const outboxGoneText = (/** @type {number} */ n, /** @type {boolean} */ linked) => (n === 1 ? "It was" : "They were") + " dropped: " + (linked ? "this Server is no longer linked." : "Server switching was turned off.");

/**
 * The outboxes of the Linked Servers, one each, made when first asked for. make(id): a new outbox for that Server.
 * @param {(id: string) => ReturnType<typeof createOutbox>} make
 */
export function createOutboxes(make) {
  /** @type {Map<string, ReturnType<typeof createOutbox>>} */ const map = new Map();
  return {
    for(/** @type {string} */ id) { let b = map.get(id); if (!b) map.set(id, b = make(id)); return b; },
    all: () => [...map.values()],
    /** Servers that keep(id) no longer names (unlinked, or Server switching is off) lose their outbox. Returns [{ id, dropped }]: how many queued messages went with each. */
    keepOnly(/** @type {(id: string) => boolean} */ keep) {
      const gone = [];
      for (const [id, b] of [...map]) if (!keep(id)) { map.delete(id); gone.push({ id, dropped: b.drop() }); }
      return gone;
    },
  };
}

/**
 * call(message, ms): the socket's request (lib/socket.js call). terms(): that engine's terminals ({ id, status }), or null while they are not known (not connected).
 * onFail(id, why): a message that was not sent while no view showed its chat (a view that shows it says so itself).
 * errText(r): the words for a refused send. Extension point (no caller in this repo passes one): a build whose server answers with its own error shapes gives its reader here.
 * @param {{ call: (m: any, ms?: number) => Promise<any>, terms: () => any[] | null, errText?: (r: any) => string, onFail?: (id: string, why: string) => void, now?: () => number, setTimer?: (fn: () => void, ms: number) => any, clearTimer?: (t: any) => void }} o
 */
export function createOutbox({ call, terms, errText = plain, onFail = () => {}, now = Date.now, setTimer = (fn, ms) => setInterval(fn, ms), clearTimer = (t) => clearInterval(t) }) {
  const queue = createFollowQueue({ now });
  /** @type {Set<(id: string, e: { type: string, why?: string }) => boolean | void>} */ const views = new Set();
  // Extension point: a build with features of its own that take a terminal for a while (no caller in this repo) registers hold(fn) to keep queued messages out meanwhile.
  /** @type {Set<(id: string) => boolean>} */ const holds = new Set();
  /** @type {Set<(id: string) => string | null | undefined | void>} */ const shown = new Set();
  /** @type {any} */ let timer = 0;
  // id -> createdAt of the chat its queued messages were typed for. A Server gives a closed chat's id to the next new chat, so the id alone does not say it is the same chat.
  /** @type {Map<string, number>} */ const born = new Map();
  const stamp = (/** @type {any[] | null} */ list) => { if (list) for (const id of queue.ids()) if (!born.has(id)) { const s = list.find((t) => t.id === id); if (s && s.createdAt) born.set(id, s.createdAt); } };
  const held = (/** @type {string} */ id) => [...holds].some((f) => { try { return !!f(id); } catch { return false; } });
  // The status the pump goes by: the one a view that has the chat open says (it drops a permission card the transcript has gone past, lib/termData.js withoutStaleNeeds, so
  // the chat it draws as idle is idle here too), else the terminal's own.
  const statusOf = (/** @type {string} */ id, /** @type {any} */ s) => { for (const f of shown) { try { const v = f(id); if (v && typeof v === "string") return v; } catch { /* that view cannot say */ } } return s.status; };
  // Tell the views; true when one of them shows this chat.
  const tell = (/** @type {string} */ id, /** @type {{ type: string, why?: string }} */ e) => { let seen = false; for (const f of views) if (f(id, e) === true) seen = true; return seen; };

  /** Put one queued message (begin() was called for it) into its terminal. force: "Send now": the server presses Escape once if the tool is working, waits for it to stop, then sends (opSend in v2/terminal-bridge.js). */
  async function deliver(/** @type {string} */ id, /** @type {any} */ it, force = false) {
    const m = { type: "v2_term_send", id, text: it.text, images: it.images, ...(it.files && it.files.length ? { files: it.files } : {}), ...(force ? { force: true } : {}) };
    let r = null; try { r = await call(m, force ? 20000 : undefined); } catch { /* no answer: said below */ }       // a forced send waits for the turn to stop first
    if (r && r.type === "v2_term_ack" && r.ok !== false) { queue.done(id, it.qid); tell(id, { type: "sent" }); }
    else if (r && r.type === "v2_term_error" && r.code === "busy") { queue.defer(id, it.qid); tell(id, { type: "busy", why: force ? errText(r) : "" }); }       // a restart / a question has the terminal: keep it, try again shortly
    else {
      const why = r && r.timeout ? "the server did not answer; check the transcript before sending it again" : errText(r);
      queue.fail(id, it.qid, why); if (!tell(id, { type: "failed", why })) onFail(id, why);
    }
    arm();
  }

  // The 1 s pump runs only while some chat has queued messages that can go, and stops itself once every queue is empty, paused (Stop) or held by a failed message (Retry).
  const going = () => queue.ids().filter((id) => queue.size(id) > 0 && !queue.isPaused(id) && !queue.list(id).some((i) => i.error));
  function pump() {
    const list = terms();
    if (list) {
      const by = new Map(list.map((t) => [t.id, t]));
      for (const id of queue.ids()) {      // a chat that was closed, or whose id is another chat's now: its messages are not sent, and the person is told
        const s = by.get(id), was = born.get(id);
        if (s && !(was && s.createdAt && s.createdAt !== was)) continue;
        const n = queue.clear(id); born.delete(id);
        if (n) { tell(id, { type: "dropped" }); onFail(id, "its chat was closed before " + (n === 1 ? "the message" : "its " + n + " messages") + " could be sent"); }
      }
      queue.prune([...by.keys()]); stamp(list);
      for (const id of [...born.keys()]) if (!queue.size(id)) born.delete(id);
      for (const id of going()) {
        const s = by.get(id); if (!s) continue;
        const status = statusOf(id, s);
        queue.noteStatus(id, status);
        const it = queue.next(id, { status, held: held(id) });
        if (it && queue.begin(id, it.qid)) { tell(id, { type: "sending" }); deliver(id, it); }
      }
    }
    if (timer && !going().length) { clearTimer(timer); timer = 0; }
  }
  /** Start the pump if anything can go (after an add, a resume or a retry). */
  function arm() { if (queue.ids().some((id) => !born.has(id))) stamp(terms()); if (!timer && going().length) timer = setTimer(pump, 1000); }

  return {
    queue, deliver, pump, arm,
    /** fn(id, event) for each change; it returns true when it shows that chat. */
    watch(/** @type {(id: string, e: { type: string, why?: string }) => boolean | void} */ fn) { views.add(fn); },
    /** fn(id): the status of that chat as a view that has it open draws it, or nothing when it does not have it. */
    status(/** @type {(id: string) => string | null | undefined | void} */ fn) { shown.add(fn); },
    /** The engine is gone (its Server was unlinked): every queued message is dropped and the pump stops. Returns how many were dropped. */
    drop() { let n = 0; for (const id of queue.ids()) n += queue.clear(id); born.clear(); if (timer) { clearTimer(timer); timer = 0; } return n; },
    /** fn(id) -> true while something else has that terminal: nothing queued goes in meanwhile. Extension point (see holds above): kept for builds that add such a feature. */
    hold(/** @type {(id: string) => boolean} */ fn) { holds.add(fn); },
  };
}
