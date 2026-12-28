// Settings > Crosstalk and the first run's card: GET and POST /api/v2/crosstalk over src/accounts/crosstalk.ts. A GET starts nothing and answers from memory.
// Install, update and remove are answered at once (202): they can take minutes, longer than some web views hold a request. The page reads GET until they end.
"use strict";
const { answerFixed } = require("../server/http-kit");

const OPS = { check: [], install: ["id"], update: ["id"], remove: ["id"], guard: ["id", "on"] };
const CODES = ["busy", "unknown", "older", "env", "shared_name", "not_installed", "link", "invalid", "changed", "held"];
const DONE = { install: "Installed Crosstalk", update: "Updated Crosstalk", remove: "Removed Crosstalk" };

function crosstalkRoutes({ crosstalk, record = () => {} }) {
  return (top) => {
    const api = top.with({ onError: answerFixed("could not do that with Crosstalk") });
    const reduced = (c) => c.send(200, { ok: true, device: true, access: "read", accounts: crosstalk.view().accounts.map((a) => ({ id: a.id, label: a.label, state: a.state })) });
    api.get("/api/v2/crosstalk", { readOnly: reduced }, (c) => c.send(200, { ok: true, ...crosstalk.view() }));
    api.post("/api/v2/crosstalk", async (c) => {
      const m = await c.body();
      const refuse = (error) => c.send(400, { ok: false, error });
      if (!Object.hasOwn(OPS, m.op)) return refuse("unknown request");
      if (Object.keys(m).some((k) => k !== "op" && k !== "csrf" && !OPS[m.op].includes(k))) return refuse("unknown field");
      if (OPS[m.op].includes("id") && !crosstalk.view().accounts.some((a) => a.id === m.id)) return refuse("unknown account");
      if (m.op === "guard" && typeof m.on !== "boolean") return refuse("on must be true or false");
      const audit = (what, ok) => { try { record({ kind: "account", what, who: c.login, res: ok ? "ok" : "fail" }); } catch { /* the audit tap must never break an answer */ } };
      const what = m.op === "guard" ? "Turned the Crosstalk usage guard " + (m.on ? "on" : "off") + " for account " + m.id : DONE[m.op] + " for account " + m.id;
      try {
        if (m.op === "check") return c.send(200, { ok: true, ...(await crosstalk.check()) });
        if (m.op === "guard") {
          const result = crosstalk.guard(m.id, m.on);
          audit(what, result.ok);
          return c.send(200, { ok: true, ...crosstalk.view(), result });
        }
        const { seq, done } = crosstalk.start(m.op, m.id);
        done.then((r) => { if (!r.already) audit(what, r.ok); }, () => audit(what, false));
        return c.send(202, { ok: true, ...crosstalk.view(), started: seq });
      } catch (e) {
        if (!e || !CODES.includes(e.code)) { if (m.op !== "check") audit(what, false); throw e; }
        if (e.code !== "busy") audit(what, false);
        return c.send(409, { ok: false, code: e.code, error: e.message });
      }
    });
  };
}

module.exports = { crosstalkRoutes };
