"use strict";
// "Allow Bypass perms" (server/bypass-switch.js), Byx Desktop only. A Server has no switch (BYX_ALLOW_BYPASS=1 there): available false, and a change is 501.
//   GET  /api/v2/bypass          { ok, on, env, available }
//   POST /api/v2/bypass  { on }  save it (409 env while BYX_ALLOW_BYPASS decides); audited. Every open window then gets a fresh v2_term_list, so the mode menus follow.
const { createRoutes } = require("../server/http-kit");

function createBypass({ bypass = null, allowed = () => false, sendJson, needPost, readJson, loginOf = () => "", bridge = () => null, bcast = () => {} }) {
  // allowed(): what the terminals say, for a Server (no switch of its own)
  const view = () => (bypass ? { ...bypass.view(), available: true } : { on: allowed(), env: allowed(), available: false });
  const api = createRoutes({ send: sendJson, needPost, onError: (res, e) => sendJson(res, /bad json|too large/.test(String(e && e.message)) ? 400 : 500, { ok: false, error: String((e && e.message) || e).slice(0, 160) }) });
  api.get("/api/v2/bypass", (req, res) => sendJson(res, 200, { ok: true, ...view() }));
  api.post("/api/v2/bypass", async (req, res) => {
    const j = await readJson(req, 512);
    if (!bypass) return sendJson(res, 501, { ok: false, error: "This switch is only in Byx Desktop. A Server uses BYX_ALLOW_BYPASS=1." });
    if (!j || typeof j.on !== "boolean") return sendJson(res, 400, { ok: false, error: "on must be true or false" });
    const was = bypass.on(), r = bypass.set(j.on, loginOf(req) || "you");
    if (!r.ok) return sendJson(res, r.status, { ok: false, code: r.code, error: r.error, ...view() });
    const br = bridge();
    if (br && was !== bypass.on()) br.handleWs({ type: "v2_term_list" }, { reply: bcast });      // the same message a window gets when it asks (v2/term-ws.js)
    return sendJson(res, 200, { ok: true, ...view() });
  });
  const matches = (p) => p === "/api/v2/bypass";
  async function handleApi(req, res, url) { if (await api.handle(req, res, url)) return; return sendJson(res, 404, { ok: false, error: "not found" }); }
  return { matches, handleApi };
}

module.exports = { createBypass };
