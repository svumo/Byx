"use strict";
// The one rule for what a workflow may run on: a workflow API key, or a provider added in Settings at a public address. Everything else is refused:
// Claude logins (a Claude folder with its own key or endpoint too, as Byx cannot prove there is no plan login in it), Codex, Copilot, unknown ids,
// and any provider on this computer or a private address (a local proxy could hide a plan login). No setting or variable turns this off:
// the loopback opt-in for chats (BYX_PROVIDER_ALLOW_LOCALHOST) is deliberately not read here. Called at save (a warning), at run start and before every step.
const NET = require("../../server/netguard");
const { maskSecret } = require("./mask");
const { isPlanToken, PLAN_TOKEN } = require("./plan-token");

const NEEDS_KEY = "Workflows need an API key. Plan logins are for chats.";
const no = (why) => ({ ok: false, why });

/** What can be said without looking a name up (the picker). -> { ok, kind: "key" | "provider", ... } or { ok: false, why } */
function checkNow(ref, { keys, accounts }) {
  const id = String(ref || "");
  if (!id) return no("Pick an account for this step. " + NEEDS_KEY);
  if (id.startsWith("key:")) return keys.has(id.slice(4)) ? { ok: true, kind: "key", keyId: id.slice(4) } : no("That workflow key is not there any more.");
  const row = accounts.get(id);
  if (!row) return no("No account called " + id.slice(0, 30) + ". " + NEEDS_KEY);
  if (row.kind !== "api" || !row.terminal) return no(NEEDS_KEY);
  let url; try { url = new URL(row.terminal.baseUrl); } catch { return no("That provider has no usable address."); }
  const why = url.protocol !== "https:" ? "it is not https" : NET.literalReason(url.hostname, { allowLoopback: false });
  if (why) return no("Workflows cannot use a provider on this computer or your own network (" + why + "). Chats on it still work.");
  if (row.terminal.notUsable) return no(row.terminal.notUsable);
  const key = typeof row.terminal.getKey === "function" ? String(row.terminal.getKey() || "").trim() : "";
  if (!key) return no("The " + row.label + " provider has no key saved.");
  if (isPlanToken(key)) return no(PLAN_TOKEN);
  return { ok: true, kind: "provider", row, host: url.hostname, key };
}

/** checkNow, then the key is read (a Library credential may give a plan token, or nothing), or the provider's name is looked up again: every address it
 *  gives must be public. */
async function check(ref, deps) {
  const r = checkNow(ref, deps);
  if (!r.ok) return r;
  if (r.kind === "key") { const v = await deps.keys.value(r.keyId); return v.ok ? { ...r, key: v.key } : no(v.why); }
  const net = await NET.inspectHost(r.host, { allowLoopback: false, lookup: deps.lookup });
  if (net.reason) return no("Workflows cannot use that provider: " + net.reason + ".");
  maskSecret("flow-provider-" + r.row.id, r.key);
  return r;
}

module.exports = { check, checkNow, NEEDS_KEY };
