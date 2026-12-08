// The /ws connection (server.js): it reconnects on its own, and when the
// socket is refused because the second-factor unlock expired it sends the page to the unlock screen instead of
// retrying forever. Messages are handed to onMessage already parsed.
// The messages are typed in src/protocol.ts (a type-only import: nothing of it is bundled).
// Every request and socket goes through lib/transport.js (the same origin and cookie on a Server; the engine's base URL, auth header and a WS ticket in Byx Desktop).
import { request, openSocket } from "./transport.js";
/** @typedef {import("../../../src/protocol.ts").WsClientMessage} WsClientMessage */
/** @typedef {import("../../../src/protocol.ts").WsServerMessage} WsServerMessage */
/** @typedef {"connecting" | "open" | "closed"} SocketState */
/** @typedef {{ ok?: boolean, error?: string, timeout?: boolean, [k: string]: unknown }} CallAnswer */
// The per-session CSRF token (server: gate.js). The server sends it as the first message on every socket and in GET /api/stepup; it goes back on every message and POST that changes anything.
let csrf = "";
export const getCsrf = () => csrf;
export const setCsrf = (/** @type {unknown} */ t) => { csrf = typeof t === "string" ? t : ""; };
/** Ask the server for the CSRF token again (an upload that was refused with 403 tries once more with it). */
export const refreshCsrf = () => freshCsrf();
async function freshCsrf() {
  try { const r = await request("/api/stepup", { cache: "no-store" }); const j = await r.json(); if (j && j.csrf) csrf = j.csrf; } catch { /* the POST will fail and say so */ }
  return csrf;
}

/** @param {{ onMessage: (m: WsServerMessage) => void, onState: (s: SocketState) => void }} o */
export function createSocket({ onMessage, onState }) {
  /** @type {WebSocket | null} */
  let ws = null;
  let closed = false, retry = 0, cancel = () => {};
  /** @param {WsClientMessage} obj @returns {boolean} */
  const send = (obj) => { if (ws && ws.readyState === 1) { ws.send(JSON.stringify(csrf ? { ...obj, csrf } : obj)); return true; } return false; };
  // Request/reply: the server echoes `rid`, so the answer resolves this promise.
  /** @type {Map<number, (m: CallAnswer) => void>} */
  const pending = new Map(); let seq = 0;
  // A call made while the socket is not open fails at once with "not connected" and is never sent later (nothing here may happen behind your back).
  /** @param {WsClientMessage} msg @param {number} [ms] @returns {Promise<CallAnswer>} */
  const call = (msg, ms = 15000) => new Promise((resolve) => {
    const rid = ++seq; pending.set(rid, resolve);
    if (!send({ ...msg, rid })) { pending.delete(rid); return resolve({ ok: false, error: "not connected" }); }
    setTimeout(() => { if (pending.delete(rid)) resolve({ ok: false, error: "the server did not answer", timeout: true }); }, ms);
  });
  /** @param {any} m */
  const settle = (m) => { if (m && m.rid && pending.has(m.rid)) { const f = /** @type {(m: CallAnswer) => void} */ (pending.get(m.rid)); pending.delete(m.rid); f(m); return true; } return false; };

  function connect() {
    if (closed) return;
    onState("connecting");
    cancel = openSocket("/ws", (s) => {
      ws = s;
      ws.onopen = () => { retry = 0; onState("open"); send({ type: "v2_sync" }); };   // v2_sync: this person's settings, queued attach notes
      ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } if (m && m.type === "csrf") { setCsrf(m.token); return; } if (settle(m)) return; onMessage(m); };
      ws.onclose = lost;
    }, lost);      // Byx Desktop: no ticket (the engine is restarting) counts as a close, and is retried the same way
  }
  function lost() {
    onState("closed");
    request("/api/stepup", { cache: "no-store" }).then((r) => r.json())
      .then((j) => { if (j && j.enabled && !j.unlocked) location.reload(); }).catch(() => {});
    setTimeout(connect, Math.min(1500 + retry++ * 500, 8000));
  }
  connect();
  return { send, call, close() { closed = true; cancel(); if (ws) ws.close(); } };
}

/** POST JSON to a v2 endpoint (the server requires the x-byx header and the CSRF token). */
/** @param {string} path @param {unknown} body @returns {Promise<any>} */
export async function postJson(path, body) {
  const go = () => request(path, { method: "POST", headers: { "content-type": "application/json", "x-byx": "1", "x-csrf-token": csrf }, body: JSON.stringify(body) });
  try {
    if (!csrf) await freshCsrf();
    let r = await go();
    if (r.status === 403) { await freshCsrf(); r = await go(); }      // the token changes with every unlock: ask again once
    return await r.json();
  } catch (/** @type {any} */ e) { return { ok: false, error: String((e && e.message) || e) }; }
}

/** @param {string} path @returns {Promise<any>} */
export async function getJson(path) {
  try { const r = await request(path, { cache: "no-store" }); return r.ok ? await r.json() : null; } catch { return null; }
}
