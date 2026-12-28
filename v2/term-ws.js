// @ts-check
"use strict";
// The bridge's side of /ws: the v2_term_* messages (v2/terminal-bridge.js hands its operations in; this file only dispatches them).
// One handler per message type, typed against src/protocol.ts (TermHandlers): a handler gets its own message and { out, reply, status }.
//   out(o)       a direct answer: the request's rid is echoed on it
//   reply(o)     the socket's own send, also what a terminal's subscribers are keyed by
//   status(id)   recompute one terminal and answer with its v2_term_status
// A request's errors are answered as v2_term_error with its op and a code from CODES ("failed" for anything else).
//   const { handleWs } = createTermWs({ W, terms, need, snapshot, summaries, ... });   handleWs(m, { reply, login, ws }) -> true when the message is a v2_term_* one

/** @typedef {import("../src/protocol.ts").WsServerMessage} WsServerMessage */
/** @typedef {import("../src/protocol.ts").TermSummary} TermSummary */
/** @typedef {import("../src/protocol.ts").TermAck} TermAck */
/** @typedef {import("../src/protocol.ts").TermCreated} TermCreated */
/** @typedef {(o: WsServerMessage) => unknown} Reply */
/** @typedef {Omit<TermAck, "type" | "id" | "rid">} AckBody */
/** @typedef {{ subs: Set<Reply>, hotUntil: number }} Watcher */
/** @typedef {{ out: (o: WsServerMessage) => void, reply: Reply, status: (id: string) => void }} HandlerCtx */
/**
 * What the bridge hands in (all of it the bridge's own, unchanged).
 * @typedef {object} TermWsDeps
 * @property {Map<string, Watcher>} W
 * @property {{ get: (id: string) => any }} terms
 * @property {(id: unknown, o?: { running?: boolean }) => { t: any, w: Watcher }} need
 * @property {(id: string, limit?: number) => { summary: TermSummary, items: import("../src/protocol.ts").TranscriptItem[], truncatedBefore: number, stats: import("../src/protocol.ts").TermStats }} snapshot
 * @property {() => TermSummary[]} summaries
 * @property {() => import("../src/protocol.ts").TermCapacity | undefined} [capacity]
 * @property {() => { name: string }[]} accountRows
 * @property {() => string[]} modeList
 * @property {(w: Watcher, t: any) => TermSummary} summaryOf
 * @property {(w: Watcher) => void} update
 * @property {() => number} now
 * @property {number} HOT_MS
 * @property {(m: any) => Promise<AckBody>} opSend
 * @property {(m: any) => AckBody} opAttachImage
 * @property {(m: any) => Promise<AckBody>} opInterrupt
 * @property {(m: any) => Promise<AckBody>} opAnswer
 * @property {(m: any) => Promise<TermCreated>} opCreate
 * @property {(m: any) => Promise<TermCreated>} continueOnce
 * @property {(m: any) => Promise<TermCreated>} carryOnce
 * @property {(m: any) => AckBody} opResume
 * @property {(m: any) => AckBody} opStop
 * @property {(m: any) => AckBody} opReturned
 * @property {(m: any) => Promise<AckBody>} opModel
 * @property {(m: any) => Promise<AckBody>} opMode
 * @property {(m: any) => AckBody} opProject
 * @property {(msg: string, code?: string) => Error} bad
 * @property {new (...a: any[]) => Error & { code: string }} BridgeError
 * @property {{ open: (id: string, agent: unknown, reply: Reply, limit?: number) => any, close: (id: string, agent: unknown, reply: Reply) => void, drop: (reply: Reply) => void }} agents
 * @property {string[]} CODES
 * @property {(s: string) => void} log
 */

/** @param {TermWsDeps} d */
function createTermWs(d) {
  const { W, terms, need, snapshot, summaries, accountRows, modeList, summaryOf, update, now, HOT_MS, opSend, opAttachImage, opInterrupt, opAnswer, opCreate, continueOnce, carryOnce, opResume, opStop, opReturned, opModel, opMode, opProject, agents, bad, BridgeError, CODES, log } = d;

  /** @type {import("../src/protocol.ts").TermHandlers<HandlerCtx>} */
  const HANDLERS = {
    v2_term_list: (m, { out }) => { out({ type: "v2_term_list", terminals: summaries(), accounts: accountRows(), modes: modeList(), ...(d.capacity && d.capacity() ? { capacity: d.capacity() } : {}) }); },
    v2_term_open: (m, { out, reply }) => {
      const { w } = need(m.id), snap = snapshot(m.id, m.limit); w.subs.add(reply);
      out({ type: "v2_term_snapshot", id: m.id, ...snap });
    },
    v2_term_close: (m, { reply }) => { const w = W.get(m.id); if (w) { w.subs.delete(reply); w.hotUntil = now() + HOT_MS; } },
    v2_term_agent_open: (m, { out, reply }) => { need(m.id); out({ type: "v2_term_agent_snapshot", id: m.id, ...agents.open(m.id, m.agent, reply, m.limit) }); },
    v2_term_agent_close: (m, { reply }) => { agents.close(m.id, m.agent, reply); },
    v2_term_send: async (m, { out }) => { const r = await opSend(m); out({ type: "v2_term_ack", id: m.id, ...r }); },
    v2_term_attach_image: (m, { out }) => { const r = opAttachImage(m); out({ type: "v2_term_ack", id: m.id, ...r }); },
    v2_term_interrupt: async (m, { out }) => { const r = await opInterrupt(m); out({ type: "v2_term_ack", id: m.id, ...r }); },
    v2_term_answer: async (m, { out }) => { const r = await opAnswer(m); out({ type: "v2_term_ack", id: m.id, ...r }); },
    v2_term_create: async (m, { out }) => { out({ ...(await opCreate(m)) }); },
    v2_term_continue: async (m, { out }) => { out({ ...(await continueOnce(m)) }); },
    v2_term_carry_on: async (m, { out }) => { out({ ...(await carryOnce(m)) }); },
    v2_term_resume: (m, { out, status }) => { const r = opResume(m); out({ type: "v2_term_ack", id: m.id, ...r }); status(m.id); },
    v2_term_returned: (m, { out }) => { out({ type: "v2_term_ack", id: m.id, ...opReturned(m) }); },
    v2_term_stop: (m, { out, status }) => { const r = opStop(m); out({ type: "v2_term_ack", id: m.id, ...r }); status(m.id); },
    v2_term_model: async (m, { out, status }) => { const r = await opModel(m); out({ type: "v2_term_ack", id: m.id, ...r }); status(m.id); },
    v2_term_mode: async (m, { out, status }) => { const r = await opMode(m); out({ type: "v2_term_ack", id: m.id, ...r }); status(m.id); },
    v2_term_project: (m, { out, status }) => { const r = opProject(m); out({ type: "v2_term_ack", id: m.id, ...r }); status(m.id); },
  };

  // ---- ws. ctx = { reply, login, ws? }; a request's rid is echoed on every direct reply.
  const sockets = new WeakSet();
  /** @param {Reply} reply */
  function dropReply(reply) { for (const w of W.values()) w.subs.delete(reply); agents.drop(reply); }
  // Synchronous answer to "is this mine?" (server.js needs it at once); the work itself is async.
  /** @param {any} m @param {{ reply: Reply, login?: string, ws?: any }} ctx */
  function handleWs(m, ctx) {
    if (!m || typeof m.type !== "string" || !m.type.startsWith("v2_term_")) return false;
    runWs(m, ctx).catch((e) => log("terminal bridge: " + String((e && e.message) || e)));
    return true;
  }
  /** @param {any} m @param {{ reply: Reply, login?: string, ws?: any }} ctx */
  async function runWs(m, ctx) {
    const { reply } = ctx, rid = m.rid !== undefined ? { rid: m.rid } : {}, out = (/** @type {WsServerMessage} */ o) => { reply({ ...o, ...rid }); };
    const op = m.type.slice(8);
    if (ctx.ws && typeof ctx.ws.on === "function" && !sockets.has(ctx.ws)) { sockets.add(ctx.ws); ctx.ws.on("close", () => dropReply(reply)); }
    const status = (/** @type {string} */ id) => { const w = W.get(id); if (w) { update(w); const t = terms.get(id); if (t) out({ type: "v2_term_status", id, summary: summaryOf(w, t) }); } };
    try {
      /** @type {((m: any, x: HandlerCtx) => void | Promise<void>) | undefined} */
      const handler = Object.hasOwn(HANDLERS, m.type) ? HANDLERS[/** @type {keyof typeof HANDLERS} */ (m.type)] : undefined;
      if (!handler) throw bad("unknown message " + m.type);
      await handler(m, { out, reply, status });
    } catch (e) {
      const code = e instanceof BridgeError && CODES.includes(e.code) ? e.code : "failed";
      out({ type: "v2_term_error", id: typeof m.id === "string" ? m.id : undefined, op, error: String((e && /** @type {any} */ (e).message) || e).slice(0, 300), code, ...(code === "busy" && /** @type {any} */ (e).hold ? { hold: true } : {}) });
    }
  }

  return { handleWs, HANDLERS };
}

module.exports = { createTermWs };
