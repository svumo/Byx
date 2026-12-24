"use strict";
// Claude API keys for Workflows only, kept in <data>/flow-keys.json (owner-only, written atomically) or as a Library > Credentials reference read at each use.
// They never enter the account table, so a normal chat cannot pick one, and no answer carries a value: only id, label and set or unset.
// This is the one file of Byx that names api.anthropic.com. The only call is Test (Anthropic's model list), and it runs only when the person presses it.
const fs = require("fs");
const { writeSecretFile } = require("../../server/secure-file");
const { maskSecret } = require("./mask");
const NET = require("../../server/netguard");
const CRED = require("../../server/credentials");
const { pinnedFetch } = require("../custom-providers");
const { newId } = require("./store");
const { isPlanToken, PLAN_TOKEN } = require("./plan-token");

const HOST = "api.anthropic.com";
const ANTHROPIC = "https://" + HOST;      // where a step on a workflow key goes
const KEY = /^[\x21-\x7e]{8,400}$/;
const bad = (m) => Object.assign(new Error(m), { code: "bad_request" });

function createKeys({ file, credentials = null, resolve = CRED.resolveOneAsync, fetchFn = pinnedFetch, lookup = undefined, env = process.env, log = () => {} }) {
  // only a missing file is an empty list: add and remove write the list back, so anything else must not be taken for "no keys"
  const stored = () => {
    try { const j = JSON.parse(fs.readFileSync(file, "utf8")); if (Array.isArray(j.keys)) return j.keys; }
    catch (e) { if (e.code === "ENOENT") return []; }
    log("flows: could not read the key file");
    throw bad("The file that holds the workflow keys could not be read, so nothing was changed.");
  };
  const rows = () => { try { return stored(); } catch { return []; } };
  const save = (list) => writeSecretFile(file, JSON.stringify({ keys: list }, null, 1));
  const view = (r) => ({ id: r.id, label: r.label, set: !!(r.key || r.credential), source: r.credential ? "credential" : "pasted", ...(r.credential ? { credential: r.credential } : {}) });

  const seen = new Map();      // key id -> the value last read from a password manager, in this process's memory only

  /** The value of one key, read now and masked from now on. -> { ok, key } or { ok: false, why } (why never holds a value). */
  async function value(id) {
    const r = rows().find((x) => x.id === id);
    if (!r) return { ok: false, why: "That workflow key is not there any more." };
    let key = r.key || "";
    if (r.credential) {
      const entry = credentials && credentials.get(r.credential);
      if (!entry) return { ok: false, why: "The credential " + r.credential + " is not in the Library." };
      const got = await resolve(entry, { env });
      if (!got.ok) return { ok: false, why: "The credential " + r.credential + " could not be read: " + got.why + "." };
      key = got.value.trim();
    }
    if (isPlanToken(key)) return { ok: false, why: PLAN_TOKEN };
    if (!KEY.test(key)) return { ok: false, why: "That value does not look like an API key." };
    maskSecret("flow-key-" + r.id, key);
    if (r.credential) seen.set(r.id, key);
    return { ok: true, key };
  }
  for (const r of rows()) if (r.key) maskSecret("flow-key-" + r.id, r.key);      // pasted keys are hidden from the start, not from their first use

  /** For the environments of steps and Checks: the variables a key is read from (every key), and the values of pasted keys and of those read already. No
   *  password manager is asked here. */
  function secrets() {
    const names = [], values = [];
    for (const r of rows()) {
      const entry = r.credential && credentials && credentials.get(r.credential);
      if (entry) { if (entry.manager === "env") names.push(entry.ref); if (entry.envVar) names.push(entry.envVar); }
      const known = r.key || seen.get(r.id); if (known) values.push(known);
    }
    return { names, values };
  }

  return {
    list: () => rows().map(view),
    has: (id) => rows().some((x) => x.id === id),
    value,
    secrets,
    add({ label, key, credential }) {
      const list = stored(); if (list.length >= 10) throw bad("that is as many keys as Byx keeps (10)");
      const row = { id: newId("k"), label: String(label || "").trim().slice(0, 40) || "API key" };
      if (credential) {
        if (!credentials || !credentials.get(String(credential))) throw bad("no credential with that name in the Library");
        row.credential = String(credential);
      } else {
        const v = String(key || "").trim();
        if (isPlanToken(v)) throw bad(PLAN_TOKEN);
        if (!KEY.test(v)) throw bad("paste an API key");
        maskSecret("flow-key-" + row.id, v);
        row.key = v;
      }
      save([...list, row]);
      return view(row);
    },
    remove(id) { const list = stored(), next = list.filter((x) => x.id !== id); if (next.length === list.length) throw bad("no such key"); save(next); },
    /** Ask Anthropic's model list with the key. It shows the key is accepted, not that there is credit left. Never throws. */
    async test(id) {
      const v = await value(id); if (!v.ok) return { ok: false, error: v.why };
      try {
        const net = await NET.inspectHost(HOST, { lookup }); if (net.reason) return { ok: false, error: "Could not reach Anthropic: " + net.reason + "." };
        const r = await fetchFn("https://" + HOST + "/v1/models", { headers: { Accept: "application/json", "User-Agent": "byx-console", "x-api-key": v.key, "anthropic-version": "2023-06-01" }, signal: AbortSignal.timeout(12000), pin: net.addresses });
        if (r.status === 401 || r.status === 403) return { ok: false, error: "Anthropic did not accept that key." };
        return r.ok ? { ok: true } : { ok: false, error: "Anthropic answered " + r.status + "." };
      } catch { return { ok: false, error: "Could not reach Anthropic." }; }
    },
  };
}

module.exports = { createKeys, ANTHROPIC };
