// The /ws connection (server.js): it reconnects on its own, and when the
// socket is refused because the second-factor unlock expired it sends the page to the unlock screen instead of
// retrying forever. Messages are handed to onMessage already parsed.
export function createSocket({ onMessage, onState }) {
  let ws = null, closed = false, retry = 0;
  const url = () => (location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws";
  const send = (obj) => { if (ws && ws.readyState === 1) { ws.send(JSON.stringify(obj)); return true; } return false; };
  // Request/reply for the wf_* messages: the server echoes `rid`, so the answer resolves this promise.
  const pending = new Map(); let seq = 0;
  // A read asked before the socket is up (a page refresh opens the page first, the socket a moment later) waits for it and is sent when it opens; it does not
  // fail at once, which made a refreshed run page say "Run not found". Anything that changes something is never held back: it fails as before when not connected.
  const queued = [], HELD = /^wf_(overview|get|runs|run_get|run_usage|run_report|run_shots|mem_list|branches|for_project|projects|inbox_list|chat_runs)$/;
  const call = (msg, ms = 15000) => new Promise((resolve) => {
    const rid = ++seq; pending.set(rid, resolve); const fire = () => send({ ...msg, rid });
    if (!fire()) {
      if (!HELD.test(String(msg.type || ""))) { pending.delete(rid); return resolve({ ok: false, error: "not connected" }); }
      queued.push({ rid, fire });
    }
    setTimeout(() => { const i = queued.findIndex((q) => q.rid === rid); if (i >= 0) queued.splice(i, 1); if (pending.delete(rid)) resolve({ ok: false, error: i >= 0 ? "not connected" : "the server did not answer", timeout: true }); }, ms);
  });
  const settle = (m) => { if (m && m.rid && pending.has(m.rid)) { const f = pending.get(m.rid); pending.delete(m.rid); f(m); return true; } return false; };

  function connect() {
    if (closed) return;
    onState("connecting");
    ws = new WebSocket(url());
    ws.onopen = () => { retry = 0; onState("open"); send({ type: "v2_sync" }); while (queued.length) queued.shift().fire(); };   // v2_sync: usage for every account, this person's settings, queued attach notes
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
