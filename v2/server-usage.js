"use strict";
// Server usage (Settings > Server usage): how loaded this machine is. The numbers come from the sampler (src/sysstats/sampler.ts); this file only hands them out.
//   GET /api/v2/server-usage                     UsageReply (src/sysstats/types.ts): supported, caps, the latest live snapshot and both rings
//   ws {type:"v2_server_usage_sub", on:true}     this socket gets {type:"v2_server_usage", snapshot} every live tick and {type:"v2_server_usage", minute} once a minute; on:false stops it
// The subscription only reads, so it needs no CSRF token (gate.js WS_READ_ONLY, SG-3). One per socket: a second on:true changes nothing, and closing the socket ends it.
// Pushes go to that socket alone, never through bcast: a page that is not showing Server usage gets none, and while nobody watches the live sampling stops.

function createServerUsage({ stats = null, sendJson, now = Date.now } = {}) {
  const subs = new Map();          // ws (or reply when there is no socket) -> the sampler's unsubscribe
  const watched = new WeakSet();   // sockets whose close we already listen to

  // The live history is slim (the time and the CPU % are all the 5 minute chart draws): the full snapshots, with their process rows, disks and network, would make a reload heavy.
  const reply = () => {
    const h = stats ? stats.history() : { minute: [], live: [] };
    return {
      ok: true, supported: !!(stats && stats.supported), caps: stats ? stats.caps : null, now: now(),
      snapshot: stats ? stats.snapshot() : null, history: { minute: h.minute, live: h.live.map((s) => ({ t: s.t, cpu: s.cpu ? { pct: s.cpu.pct } : null })) },
    };
  };
  function routes(api) { api.get("/api/v2/server-usage", (req, res) => sendJson(res, 200, reply())); }

  const drop = (key) => { const off = subs.get(key); if (off) { subs.delete(key); try { off(); } catch { /* already gone */ } } };
  function handleWs(m, { reply: send, ws } = {}) {
    if (!m || m.type !== "v2_server_usage_sub") return false;
    if (typeof m.on !== "boolean" || typeof send !== "function") return true;      // protocol.ts refuses these before they get here
    const key = ws || send;
    if (!m.on) { drop(key); return true; }
    if (subs.has(key) || !stats || !stats.supported) return true;
    if (ws && typeof ws.on === "function" && !watched.has(ws)) { watched.add(ws); ws.on("close", () => drop(ws)); }
    subs.set(key, stats.subscribe((e) => send({ type: "v2_server_usage", ...e })));
    const last = stats.snapshot(); if (last) send({ type: "v2_server_usage", snapshot: last });      // the page has numbers at once, not only after the next tick
    return true;
  }
  return {
    routes, handleWs,
    start: () => { if (stats) stats.start(); },
    stop: () => { for (const k of [...subs.keys()]) drop(k); if (stats) stats.stop(); },
    _subs: subs,
  };
}

module.exports = { createServerUsage };
