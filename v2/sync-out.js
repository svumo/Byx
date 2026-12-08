"use strict";
// Byx Desktop's Sync settings and state for the console (spec 8; sync-desktop.js does the copying). The desktop profile only: a Server has no Sync of its own to send.
//   GET  /api/v2/sync-out                                     every Linked Server's Sync choice and state (sync-desktop.js status)
//   POST /api/v2/sync-out  { op: "set", origin, on?, images?, backfill? }   switch Sync on or off for one Server, Include images, the 30-day backfill (as Sync goes on)
//                          { op: "drop", origin }                            an unlinked or revoked Server: its choice and cursor go
//                          { op: "resume", origin }                          try again after a pause
//                          { op: "forget", id }                              "Also delete the copy on my Servers" for one Local session (a terminal id)
// State changes also go to every console as { type: "v2_sync_out", servers } (server.js). Behind the desktop gate like every v2 route (launch secret, Origin).
const { createRoutes } = require("../server/http-kit");

function createSyncOutRoutes({ out, recordOf, sendJson, needPost, readJson }) {
  const api = createRoutes({ send: sendJson, needPost, onError: (res, e) => sendJson(res, e && e.code === "bad_request" ? 400 : /bad json|too large/.test(String(e && e.message)) ? 400 : 500, { ok: false, error: String((e && e.message) || e).slice(0, 160) }) });
  api.get("/api/v2/sync-out", (req, res) => sendJson(res, 200, { ok: true, servers: out.status() }));
  api.post("/api/v2/sync-out", async (req, res) => {
    const j = await readJson(req, 4096), b = j && typeof j === "object" && !Array.isArray(j) ? j : {};
    const origin = typeof b.origin === "string" ? b.origin : "";
    const flag = (k) => (typeof b[k] === "boolean" ? b[k] : undefined);
    if (b.op === "set") { out.set(origin, { on: flag("on"), images: flag("images"), backfill: flag("backfill") }); return sendJson(res, 200, { ok: true, servers: out.status() }); }
    if (b.op === "drop") { out.drop(origin); return sendJson(res, 200, { ok: true, servers: out.status() }); }
    if (b.op === "resume") { out.resume(origin); return sendJson(res, 200, { ok: true, servers: out.status() }); }
    if (b.op === "forget") {
      const rec = recordOf(String(b.id || ""));
      if (!rec) return sendJson(res, 404, { ok: false, error: "no session record for that chat (yet)" });
      return sendJson(res, 200, { ok: true, ...out.forget(rec.cli, rec.sid), servers: out.status() });
    }
    return sendJson(res, 400, { ok: false, error: "bad op: must be set, drop, resume or forget" });
  });
  const matches = (p) => p === "/api/v2/sync-out";
  async function handleApi(req, res, url) { if (await api.handle(req, res, url)) return; return sendJson(res, 404, { ok: false, error: "not found" }); }
  return { matches, handleApi };
}

module.exports = { createSyncOutRoutes };
