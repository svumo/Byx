"use strict";
// A very small Chrome DevTools Protocol client: one websocket, numbered requests, events by name. Only what the live browser (v2/livebrowser.js) needs.
const WebSocket = require("ws");

function connect(url, { timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { perMessageDeflate: false, maxPayload: 64 << 20 });
    let id = 0, closed = false;
    const pending = new Map(), handlers = new Map(), any = new Set();
    const failAll = (why) => { for (const [, p] of pending) { clearTimeout(p.timer); p.reject(new Error(why)); } pending.clear(); };
    const api = {
      /** Sends one command and resolves with its result. `sessionId` addresses an attached target when the connection is the browser's. */
      send(method, params = {}, { sessionId, ms = timeoutMs } = {}) {
        return new Promise((res, rej) => {
          if (closed || ws.readyState !== 1) return rej(new Error("the browser connection is closed"));
          const n = ++id, timer = setTimeout(() => { pending.delete(n); rej(new Error("the browser did not answer " + method)); }, ms);
          pending.set(n, { resolve: res, reject: rej, timer });
          ws.send(JSON.stringify({ id: n, method, params, ...(sessionId ? { sessionId } : {}) }));
        });
      },
      on(event, fn) { const l = handlers.get(event) || []; l.push(fn); handlers.set(event, l); return () => handlers.set(event, (handlers.get(event) || []).filter((x) => x !== fn)); },
      onAny(fn) { any.add(fn); },
      once(event, ms) { return new Promise((res, rej) => { const t = setTimeout(() => { off(); rej(new Error("timed out waiting for " + event)); }, ms); const off = api.on(event, (p) => { clearTimeout(t); off(); res(p); }); }); },
      close() { closed = true; try { ws.close(); } catch { /* already closed */ } },
      get open() { return !closed && ws.readyState === 1; },
    };
    ws.on("message", (raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.id && pending.has(m.id)) {
        const p = pending.get(m.id); pending.delete(m.id); clearTimeout(p.timer);
        if (m.error) p.reject(new Error(m.error.message || "browser error")); else p.resolve(m.result || {});
      } else if (m.method) {
        for (const fn of handlers.get(m.method) || []) { try { fn(m.params || {}, m.sessionId); } catch { /* a handler must not break the stream */ } }
        for (const fn of any) { try { fn(m); } catch { /* same */ } }
      }
    });
    ws.on("close", () => { closed = true; failAll("the browser connection closed"); for (const fn of handlers.get("close") || []) { try { fn(); } catch { /* ignore */ } } });
    ws.on("error", (e) => { if (!closed && ws.readyState !== 1) reject(e); });
    ws.on("open", () => resolve(api));
    setTimeout(() => { if (ws.readyState !== 1) { try { ws.terminate(); } catch { /* ignore */ } reject(new Error("could not reach the browser")); } }, timeoutMs).unref();
  });
}

module.exports = { connect };
