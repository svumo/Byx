// The /ws connection (server.js): it reconnects on its own, and when the
// socket is refused because the second-factor unlock expired it sends the page to the unlock screen instead of
// retrying forever. Messages are handed to onMessage already parsed.
// The per-session CSRF token (server: gate.js). The server sends it as the first message on every socket and in GET /api/stepup; it goes back on every message and POST that changes anything.
let csrf = "";
export const getCsrf = () => csrf;
export const setCsrf = (t) => { csrf = typeof t === "string" ? t : ""; };
async function freshCsrf() {
  try { const r = await fetch("/api/stepup", { credentials: "same-origin", cache: "no-store" }); const j = await r.json(); if (j && j.csrf) csrf = j.csrf; } catch { /* the POST will fail and say so */ }
  return csrf;
}

export function createSocket({ onMessage, onState }) {
  let ws = null, closed = false, retry = 0;
  const url = () => (location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws";
  const send = (obj) => { if (ws && ws.readyState === 1) { ws.send(JSON.stringify(csrf ? { ...obj, csrf } : obj)); return true; } return false; };
  // Request/reply: the server echoes `rid`, so the answer resolves this promise.
  const pending = new Map(); let seq = 0;
  // A call made while the socket is not open fails at once with "not connected" and is never sent later (nothing here may happen behind your back).
  const call = (msg, ms = 15000) => new Promise((resolve) => {
    const rid = ++seq; pending.set(rid, resolve);
    if (!send({ ...msg, rid })) { pending.delete(rid); return resolve({ ok: false, error: "not connected" }); }
    setTimeout(() => { if (pending.delete(rid)) resolve({ ok: false, error: "the server did not answer", timeout: true }); }, ms);
  });
  const settle = (m) => { if (m && m.rid && pending.has(m.rid)) { const f = pending.get(m.rid); pending.delete(m.rid); f(m); return true; } return false; };

  function connect() {
    if (closed) return;
    onState("connecting");
    ws = new WebSocket(url());
    ws.onopen = () => { retry = 0; onState("open"); send({ type: "v2_sync" }); };   // v2_sync: this person's settings, queued attach notes
    ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } if (m && m.type === "csrf") { setCsrf(m.token); return; } if (settle(m)) return; onMessage(m); };
    ws.onclose = () => {
      onState("closed");
      fetch("/api/stepup", { credentials: "same-origin", cache: "no-store" }).then((r) => r.json())
        .then((j) => { if (j && j.enabled && !j.unlocked) location.reload(); }).catch(() => {});
      setTimeout(connect, Math.min(1500 + retry++ * 500, 8000));
    };
  }
  connect();
  return { send, call, close() { closed = true; if (ws) ws.close(); } };
}

/** POST JSON to a v2 endpoint (same-origin only; the server requires the x-byx header). */
export async function postJson(path, body) {
  const go = () => fetch(path, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", "x-byx": "1", "x-csrf-token": csrf }, body: JSON.stringify(body) });
  try {
    if (!csrf) await freshCsrf();
    let r = await go();
    if (r.status === 403) { await freshCsrf(); r = await go(); }      // the token changes with every unlock: ask again once
    return await r.json();
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}

export async function getJson(path) {
  try { const r = await fetch(path, { credentials: "same-origin", cache: "no-store" }); return r.ok ? await r.json() : null; } catch { return null; }
}
