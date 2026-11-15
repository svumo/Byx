// The /ws connection (server.js): it reconnects on its own, and when the
// socket is refused because the second-factor unlock expired it sends the page to the unlock screen instead of
// retrying forever. Messages are handed to onMessage already parsed.
export function createSocket({ onMessage, onState }) {
  let ws = null, closed = false, retry = 0;
  const url = () => (location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws";
  const send = (obj) => { if (ws && ws.readyState === 1) { ws.send(JSON.stringify(obj)); return true; } return false; };
  // Request/reply for the wf_* messages: the server echoes `rid`, so the answer resolves this promise.
  const pending = new Map(); let seq = 0;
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
    ws.onopen = () => { retry = 0; onState("open"); send({ type: "v2_sync" }); };   // v2_sync: usage for every account, this person's settings, queued attach notes
    ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } if (settle(m)) return; onMessage(m); };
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

/** POST JSON to a v2 endpoint (same-origin only; the server requires the x-pi-web header). */
export async function postJson(path, body) {
  try {
    const r = await fetch(path, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", "x-pi-web": "1" }, body: JSON.stringify(body) });
    return await r.json();
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}

export async function getJson(path) {
  try { const r = await fetch(path, { credentials: "same-origin", cache: "no-store" }); return r.ok ? await r.json() : null; } catch { return null; }
}
