"use strict";
// What a step and a Check may find in their environment. Workflow keys and provider keys never reach a Check, and reach a step only as its own one key.
const net = require("../../server/netguard");

/** Remove every variable a workflow key refers to, and every variable that holds a key's value. */
function dropKeys(env, { names = [], values = [] } = {}) {
  const fold = (s) => (process.platform === "win32" ? String(s).toUpperCase() : String(s));
  const gone = new Set(names.map(fold)), held = values.filter((v) => typeof v === "string" && v.length >= 8);
  for (const [k, v] of Object.entries(env)) if (gone.has(fold(k)) || held.some((s) => String(v).includes(s))) delete env[k];
  return env;
}

/** A proxy on this computer or a private address could send the request anywhere, on any login: a step does not use one. */
function dropLocalProxy(env) {
  for (const k of Object.keys(env)) {
    if (!/^(https?|all)_proxy$/i.test(k)) continue;
    let host = ""; try { host = new URL(/:\/\//.test(env[k]) ? env[k] : "http://" + env[k]).hostname; } catch { /* not an address: dropped */ }
    if (!host || net.literalReason(host, { allowLoopback: false })) delete env[k];
  }
  return env;
}

/** An inherited folder that says where a plan login is kept: no step and no Check gets it. */
function dropLoginDirs(env) {
  for (const k of Object.keys(env)) if (/^CLAUDE_SECURESTORAGE_CONFIG_DIR$/i.test(k)) delete env[k];
  return env;
}

module.exports = { dropKeys, dropLocalProxy, dropLoginDirs };
