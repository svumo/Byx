"use strict";
// "Allow Bypass perms" (server/bypass-switch.js), Byx Desktop only. A Server has no switch (BYX_ALLOW_BYPASS=1 there): available false, and a change is 501.
//   GET  /api/v2/bypass          { ok, on, env, available }
//   POST /api/v2/bypass  { on }  save it (409 env while BYX_ALLOW_BYPASS decides); audited. Every open window then gets a fresh v2_term_list, so the mode menus follow.
const { answerShort } = require("../server/http-kit");

function createBypass({ bypass = null, allowed = () => false, bridge = () => null, bcast = () => {} }) {
  // allowed(): what the terminals say, for a Server (no switch of its own)
  const view = () => (bypass ? { ...bypass.view(), available: true } : { on: allowed(), env: allowed(), available: false });
  const routes = (table) => {
    const api = table.with({ onError: answerShort() });
    api.get("/api/v2/bypass", { readOnly: "same" }, (c) => c.send(200, { ok: true, ...view() }));
    api.post("/api/v2/bypass", async (c) => {
      const j = await c.body(512);
      if (!bypass) return c.send(501, { ok: false, error: "This switch is only in Byx Desktop. A Server uses BYX_ALLOW_BYPASS=1." });
      if (!j || typeof j.on !== "boolean") return c.send(400, { ok: false, error: "on must be true or false" });
      const was = bypass.on(), r = bypass.set(j.on, c.login || "you");
      if (!r.ok) return c.send(r.status, { ok: false, code: r.code, error: r.error, ...view() });
      const br = bridge();
      if (br && was !== bypass.on()) br.handleWs({ type: "v2_term_list" }, { reply: bcast });      // the same message a window gets when it asks (v2/term-ws.js)
      return c.send(200, { ok: true, ...view() });
    });
  };
  return { routes };
}

module.exports = { createBypass };
