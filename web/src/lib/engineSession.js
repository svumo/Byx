// The engine session: one Engine as the page reads it while it is connected, whichever Engine it is. A chat view (ui/termView.js), an outbox of queued follow-ups
// (lib/outbox.js) and the pickers take a session and cannot tell this computer's Engine from a Linked Server's.
//   createEngineSession(o)   the session and the rules behind it, fed by an adapter that owns the socket. The two adapters:
//                            lib/socket.js createSocket (this computer's /ws) and lib/linkedServers.js createLinkedProvider (one ticketed /ws per Linked Server)
//   sessionVia(get)          a session that asks get() for the real one on every call (a view that moves between Servers keeps one object; an outbox whose Server may be gone)
// A session: { open(), listed(), terms(), accounts(), modes(), send(message), call(message, ms), on(fn) }
//   open()       a message can be sent now
//   listed()     the Engine's v2_term_list has arrived (a Linked Server: on the socket that is open now), so an empty terms() means it has none, not that it has not answered yet
//   terms()      its terminal summaries (src/protocol.ts TermSummary), kept up to date by reduceTerms below; accounts(), modes(): what its last list offered
//   send(m)      true when the message went out; call(m, ms): the answer that echoes its rid, or { ok: false, error } ("not connected", or no answer in ms, then with timeout: true)
//   on(fn)       every message of the socket except the answers to call(); returns the way to stop
// The rules that live here, once: the list and its accounts and modes, a v2_term_state for a terminal this list does not have asks for the whole list again, and request/reply by rid.
// Where requests over HTTP and other sockets go is not the session's: that is a net (lib/net.js).
/** @typedef {{ ok?: boolean, error?: string, timeout?: boolean, [k: string]: unknown }} CallAnswer */
/**
 * @typedef {{ open(): boolean, listed(): boolean, terms(): any[], accounts(): any[], modes(): string[],
 *   send(msg: any): boolean, call(msg: any, ms?: number): Promise<any>, on(fn: (m: any) => void): () => void }} EngineSession
 * What the adapter tells the session, for each parsed message of its socket: reply(m) first where an answer to a call() must not reach anything else (true: it was one, and is
 * settled), read(m) for the list rules, tell(m) for the listeners. lost(answer): the socket went, every call still waiting gets this answer (without it they run out their time).
 * reset(): nothing of that Engine is kept (its Server was unlinked).
 * @typedef {{ reply(m: any): boolean, read(m: any): void, tell(m: any): void, lost(answer: CallAnswer): void, reset(): void }} EngineLink
 */

/** The answer to a call() that could not be sent. A call made while not connected fails at once and is never sent later (nothing here may happen behind your back). @returns {CallAnswer} */
export const notConnected = () => ({ ok: false, error: "not connected" });

/**
 * The list of terminals, fed by v2_term_list / _state / _status / _created / _snapshot. terms: the previous array of summaries. Returns a new array (or the same one when
 * the message is not about terminals). Also exported from lib/termData.js.
 * @param {any} terms @param {any} m @returns {any[]}
 */
export function reduceTerms(terms, m) {
  /** @type {any[]} */ const list = Array.isArray(terms) ? terms : [];
  if (!m || typeof m.type !== "string") return list;
  // noWork: the message leaves out the list of running work, so the chat has none now (an older list must not stay)
  const put = (/** @type {any} */ s, noWork = false) => { if (!s || !s.id) return list; const i = list.findIndex((t) => t.id === s.id); const next = list.slice(); if (i < 0) next.push(s); else { next[i] = { ...list[i], ...s }; if (noWork) delete next[i].work; } return next; };
  switch (m.type) {
    case "v2_term_list": return Array.isArray(m.terminals) ? m.terminals.slice() : list;
    case "v2_term_status": case "v2_term_snapshot": return put(m.summary && { activity: null, ...m.summary }, !!m.summary && !m.summary.work);      // a summary with no activity: none runs (the field is left out then)
    case "v2_term_created": return put(m.terminal);
    case "v2_term_state": {
      if (!m.id) return list;
      /** @type {Record<string, unknown>} */ const patch = { id: m.id, status: m.status, needs: m.needs || null, failure: m.failure || null, activity: m.activity || null };
      if (Array.isArray(m.work)) patch.work = m.work;
      if (typeof m.turns === "number") patch.turns = m.turns;      // which turn this status belongs to (lib/doneSound.js names a finish by it)
      if (m.name) patch.name = m.name;
      if (m.project !== undefined) patch.project = m.project;
      return put(patch, !Array.isArray(m.work));
    }
    default: return list;
  }
}

/**
 * The page's copy of a session's list (app.js keeps it in its store, where the sidebar, Fleet and New chat read it). Returns patchFor(m, st): called for each v2_term_*
 * message the session has read, with the store's state; it gives the fields to set ({ v2terms }, and after a v2_term_list also termsLoaded, termAccounts, termModes and
 * termMax), or null when nothing the page draws changed: a message that left the list alone, or a list that says what the store already has.
 * @param {EngineSession} session
 * @returns {(m: any, st: any) => Record<string, unknown> | null}
 */
export function storeCopy(session) {
  let seen = session.terms();
  return (m, st) => {
    const next = session.terms(), moved = next !== seen; seen = next;
    const list = m.type === "v2_term_list" ? { termsLoaded: true, termAccounts: session.accounts(), termModes: session.modes(), termMax: (m.capacity && m.capacity.max) || 0 } : null;
    const same = !!list && st.termsLoaded && JSON.stringify([st.v2terms, st.termAccounts, st.termModes, st.termMax]) === JSON.stringify([next, list.termAccounts, list.termModes, list.termMax]);
    return (moved || list) && !same ? { v2terms: next, ...list } : null;      // the 20 s list poll answering what the store already has does not redraw the whole app
  };
}

/** @param {Set<(m: any) => void>} subs @param {any} m */
function tellAll(subs, m) {
  for (const fn of [...subs]) { try { fn(m); } catch (e) { console.error(e); } }      // one view must not stop the others
}

/**
 * post(message): put one message on the socket, with whatever the socket adds (its CSRF token); false when it cannot go now. open(): the socket can send now.
 * rid(n): the request id of the nth call (the Engine echoes it). noAnswer(): the words for a call nobody answered in time.
 * @param {{ post: (msg: any) => boolean, open: () => boolean, rid?: (n: number) => string | number, noAnswer?: () => string,
 *   setTimer?: (fn: () => void, ms: number) => any, clearTimer?: (t: any) => void }} o
 * @returns {{ session: EngineSession, link: EngineLink }}
 */
export function createEngineSession({ post, open, rid = (n) => n, noAnswer = () => "the server did not answer", setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (t) => clearTimeout(t) }) {
  /** @type {any[]} */ let terms = [];
  /** @type {any[]} */ let accounts = [];
  /** @type {string[]} */ let modes = [];
  let listed = false, seq = 0;
  /** @type {Map<string, (m: CallAnswer) => void>} */ const calls = new Map();
  /** @type {Set<(m: any) => void>} */ const subs = new Set();
  const send = (/** @type {any} */ msg) => { try { return !!post(msg); } catch { return false; } };
  // Request/reply: the Engine echoes rid, so the answer resolves this promise.
  const call = (/** @type {any} */ msg, ms = 15000) => new Promise((/** @type {(a: CallAnswer) => void} */ resolve) => {
    const id = rid(++seq), key = String(id);
    const t = setTimer(() => { if (calls.delete(key)) resolve({ ok: false, error: noAnswer(), timeout: true }); }, ms);
    calls.set(key, (a) => { clearTimer(t); resolve(a); });
    if (!send({ ...msg, rid: id })) { calls.delete(key); clearTimer(t); resolve(notConnected()); }
  });
  return {
    session: {
      open: () => !!open(), listed: () => listed, terms: () => terms, accounts: () => accounts, modes: () => modes, send, call,
      on(fn) { subs.add(fn); return () => { subs.delete(fn); }; },
    },
    link: {
      reply(m) {
        if (!m || typeof m !== "object" || m.rid === undefined || m.rid === null) return false;
        const f = calls.get(String(m.rid)); if (!f) return false;
        calls.delete(String(m.rid)); f(m); return true;
      },
      read(m) {
        if (!m || typeof m !== "object" || typeof m.type !== "string" || !m.type.startsWith("v2_term_")) return;
        const prev = terms; terms = reduceTerms(prev, m);
        if (m.type === "v2_term_list") { accounts = Array.isArray(m.accounts) ? m.accounts : []; modes = Array.isArray(m.modes) ? m.modes : []; listed = true; }
        if (m.type === "v2_term_state" && !prev.some((t) => t.id === m.id)) send({ type: "v2_term_list" });      // a terminal this list has not heard of: ask for the whole list
      },
      tell(m) { if (m && typeof m === "object") tellAll(subs, m); },
      lost(answer) { for (const f of [...calls.values()]) f(answer); calls.clear(); },
      reset() { terms = []; accounts = []; modes = []; listed = false; },
    },
  };
}

/**
 * A session that forwards every call to get() (null: refused like a dropped connection, and nothing is listed). Its listeners stay its own: follow() moves them to the
 * session get() names now, so call it whenever that changed.
 * @param {() => EngineSession | null} get @returns {{ session: EngineSession, follow(): void }}
 */
export function sessionVia(get) {
  /** @type {Set<(m: any) => void>} */ const subs = new Set();
  /** @type {EngineSession | null} */ let from = null;
  /** @type {(() => void) | null} */ let off = null;
  return {
    session: {
      open: () => { const s = get(); return !!s && s.open(); },
      listed: () => { const s = get(); return !!s && s.listed(); },
      terms: () => { const s = get(); return s ? s.terms() : []; },
      accounts: () => { const s = get(); return s ? s.accounts() : []; },
      modes: () => { const s = get(); return s ? s.modes() : []; },
      send: (m) => { const s = get(); return !!s && s.send(m); },
      call: (m, ms) => { const s = get(); return s ? s.call(m, ms) : Promise.resolve(notConnected()); },
      on(fn) { subs.add(fn); return () => { subs.delete(fn); }; },
    },
    follow() {
      const s = get() || null; if (s === from) return;
      if (off) off();
      from = s; off = s ? s.on((m) => tellAll(subs, m)) : null;
    },
  };
}
