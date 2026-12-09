"use strict";
// Byx Desktop's "Allow Bypass perms" switch (Settings > Approvals and audit): off by default, saved in <data>/bypass.json ({ "allow": true }). The shell strips every BYX_*
// variable from the engine, so this switch is the app's way to what BYX_ALLOW_BYPASS=1 does on a Server. BYX_ALLOW_BYPASS, exactly "1" (the terminals' own rule), forces it on.
//   createBypassSwitch({ file, env, onEvent, log }) -> { on(), view() -> { on, env }, set(on, by) -> { ok, on } | { ok: false, code, error, status } }
// The desktop profile only (server.js). The terminals read on() at each use (src/terminals/index.ts allowBypassFn), so a change needs no restart.
const fs = require("fs");
const { writeSecretFile } = require("./secure-file");      // whole or not at all, readable by its owner only (SG-6)

function createBypassSwitch({ file, env = "", onEvent = () => {}, log = () => {} } = {}) {
  const forced = env === "1";
  let saved = false;
  try { const j = JSON.parse(fs.readFileSync(file, "utf8")); saved = !!j && j.allow === true; } catch { /* no file yet (or unreadable): off */ }
  const on = () => forced || saved;
  return {
    on, view: () => ({ on: on(), env: forced }),
    set(next, by = "you") {
      if (forced) return { ok: false, code: "env", error: "BYX_ALLOW_BYPASS is set, so it decides", status: 409 };
      const want = next === true, was = saved;
      try { writeSecretFile(file, JSON.stringify({ allow: want })); }
      catch (e) {
        log("could not save the Allow Bypass perms switch: " + String((e && (e.code || e.message)) || e).slice(0, 80));
        return { ok: false, code: "storage", error: "could not save the setting", status: 500 };
      }
      saved = want;
      if (was !== saved) { try { onEvent({ type: "terminals", action: saved ? "bypass_on" : "bypass_off", by: String(by || "you").slice(0, 80) }); } catch { /* the audit tap must never break this */ } }
      return { ok: true, on: saved };
    },
  };
}

module.exports = { createBypassSwitch };
