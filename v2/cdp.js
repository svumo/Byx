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

/** CDP over Chrome's --remote-debugging-pipe: the browser reads commands on its fd 3 and writes on its fd 4, each message one JSON text ended by a NUL byte.
 *  No TCP port is opened, so no other program on this computer can attach to the browser (threat model T5); only the process that started it holds the pipe.
 *  `toChrome` is the child's stdio[3] (writable), `fromChrome` its stdio[4] (readable). Returns { browser, attach(targetId) -> page }: both have the same
 *  send / on / onAny / once / close / open as connect() above. The page is a flattened session (Target.attachToTarget flatten:true), so its events arrive on the same pipe
 *  tagged with its sessionId and only go to its handlers. "close" fires when the pipe ends, and for a page also when its target goes away. */
function connectPipe(toChrome, fromChrome, { timeoutMs = 15000 } = {}) {
  let id = 0, ended = false, buf = Buffer.alloc(0);
  const pending = new Map(), sessions = new Map();      // sessionId ("" = the browser) -> { handlers, any, closed }
  const failAll = (why) => { for (const [, p] of pending) { clearTimeout(p.timer); p.reject(new Error(why)); } pending.clear(); };
  const fireClose = (st) => { if (st.closed) return; st.closed = true; for (const fn of st.handlers.get("close") || []) { try { fn(); } catch { /* ignore */ } } };
  function makeApi(sessionId) {
    const st = { handlers: new Map(), any: new Set(), closed: false }; sessions.set(sessionId, st);
    const api = {
      send(method, params = {}, { sessionId: sid = sessionId, ms = timeoutMs } = {}) {
        return new Promise((res, rej) => {
          if (ended || st.closed) return rej(new Error("the browser connection is closed"));
          const n = ++id, timer = setTimeout(() => { pending.delete(n); rej(new Error("the browser did not answer " + method)); }, ms);
          pending.set(n, { resolve: res, reject: rej, timer });
          try { toChrome.write(JSON.stringify({ id: n, method, params, ...(sid ? { sessionId: sid } : {}) }) + "\0"); } catch (e) { pending.delete(n); clearTimeout(timer); rej(e); }
        });
      },
      on(event, fn) { const l = st.handlers.get(event) || []; l.push(fn); st.handlers.set(event, l); return () => st.handlers.set(event, (st.handlers.get(event) || []).filter((x) => x !== fn)); },
      onAny(fn) { st.any.add(fn); },
      once(event, ms) { return new Promise((res, rej) => { const t = setTimeout(() => { off(); rej(new Error("timed out waiting for " + event)); }, ms); const off = api.on(event, (p) => { clearTimeout(t); off(); res(p); }); }); },
      close() { if (sessionId) { st.closed = true; sessions.delete(sessionId); return; } ended = true; failAll("the browser connection closed"); try { toChrome.end(); } catch { /* gone */ } },
      get open() { return !ended && !st.closed; },
    };
    return api;
  }
  function dispatch(m) {
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id); clearTimeout(p.timer);
      if (m.error) p.reject(new Error(m.error.message || "browser error")); else p.resolve(m.result || {});
      return;
    }
    if (!m.method) return;
    if (m.method === "Target.detachedFromTarget" && m.params && sessions.has(m.params.sessionId)) { const st = sessions.get(m.params.sessionId); sessions.delete(m.params.sessionId); fireClose(st); }
    const st = sessions.get(m.sessionId || ""); if (!st || st.closed) return;
    for (const fn of st.handlers.get(m.method) || []) { try { fn(m.params || {}, m.sessionId); } catch { /* a handler must not break the stream */ } }
    for (const fn of st.any) { try { fn(m); } catch { /* same */ } }
  }
  fromChrome.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    if (buf.length > 256 << 20) { buf = Buffer.alloc(0); return; }      // a runaway message: drop it rather than grow without end
    let i; while ((i = buf.indexOf(0)) >= 0) { const raw = buf.subarray(0, i); buf = buf.subarray(i + 1); let m; try { m = JSON.parse(raw.toString("utf8")); } catch { continue; } dispatch(m); }
  });
  const onEnd = () => { if (ended && !sessions.size) return; ended = true; failAll("the browser connection closed"); for (const [, st] of sessions) fireClose(st); sessions.clear(); };
  fromChrome.on("end", onEnd); fromChrome.on("close", onEnd); fromChrome.on("error", onEnd);
  toChrome.on("error", () => { /* the read side reports the end */ });
  const browser = makeApi("");
  return {
    browser,
    async attach(targetId) { const r = await browser.send("Target.attachToTarget", { targetId, flatten: true }); if (!r.sessionId) throw new Error("the browser did not attach to the page"); return makeApi(r.sessionId); },
  };
}

module.exports = { connect, connectPipe };
