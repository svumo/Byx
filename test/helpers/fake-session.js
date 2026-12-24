"use strict";
// One stand-in engine session (web/src/lib/engineSession.js) for the tests of what takes one: the chat view (ui/termView.js), a chat on a Linked Server (ui/remoteChat.js)
// and the outbox (lib/outbox.js). test/engine-session.test.js checks that it has the methods of a real one.
//   fakeSession({ terms, accounts, modes, open, listed, send, call, extra })
// terms, accounts, modes, open and listed are values or functions (asked on every read); set(patch) changes them later. send(m) may return false (not connected);
// call(m, ms) gives the answer (default: an ack). extra: what a Linked Server's session has beyond it (id, origin, name, access, net ...).
// Returns { session, sent, calls, emit(m), set(patch), listeners() }: emit plays a message of the socket to the listeners; listeners(): how many listen now.
function fakeSession({ send = null, call = null, extra = {}, ...start } = {}) {
  const state = { terms: [], accounts: [], modes: [], open: true, listed: true, ...start }, subs = new Set(), sent = [], calls = [];
  const val = (k) => (typeof state[k] === "function" ? state[k]() : state[k]);
  const session = {
    open: () => !!val("open"), listed: () => !!val("listed"), terms: () => val("terms") || [], accounts: () => val("accounts") || [], modes: () => val("modes") || [],
    send: (m) => { sent.push(m); return send ? send(m) !== false : true; },
    call: async (m, ms) => { calls.push(m); return call ? call(m, ms) : { type: "v2_term_ack", ok: true }; },
    on: (fn) => { subs.add(fn); return () => { subs.delete(fn); }; },
    ...extra,
  };
  return { session, sent, calls, emit: (m) => { for (const f of [...subs]) f(m); }, set: (patch) => { Object.assign(state, patch); }, listeners: () => subs.size };
}
/** A net (web/src/lib/net.js) that reaches nothing: what a Linked Server's session carries as net. */
const deadNet = () => ({ remote: true, getJson: async () => null, postJson: async () => ({ ok: true }), request: async () => ({ ok: false }), upload: () => ({ done: Promise.resolve({ status: 0, json: null }), abort() {} }), openSocket: () => () => {}, mediaSrc() {}, getCsrf: () => "", setCsrf() {}, refreshCsrf: async () => "" });
module.exports = { fakeSession, deadNet };
