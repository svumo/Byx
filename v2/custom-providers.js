"use strict";
// Providers added from Settings: any service that speaks Claude's own API (the Anthropic Messages protocol) can run in a Claude Code terminal
// (Claude Code is pointed at its endpoint with ANTHROPIC_BASE_URL and a key). A provider is a name, an endpoint,
// a key, and what Claude Code's model aliases (haiku / sonnet / opus) mean there. It becomes an account of kind "api" in the account table (accounts.js setExtra).
//   GET  /api/v2/custom-providers   { ok, presets, providers: [{ id, label, preset, baseUrl, modelsUrl, models, modelList, color, hasKey }] }     never a key
//   POST /api/v2/custom-providers   { op: "save", provider: {...} } | { op: "remove", id } | { op: "test", provider: {...} }                         (needPost: CSRF + write allowed)
// Keys live in <data>/custom-providers.json (owner-only file, written atomically), are only ever sent to the provider's own endpoint, and are never returned, logged or put in an
// error. Services that only speak the OpenAI protocol cannot be used directly (Claude Code cannot talk to them). There is deliberately no preset for a proxy on this machine.
// A provider never sees another account's login: it is its own account, and a chat started on it stays on it.
const fs = require("fs"), path = require("path"), https = require("https"), http = require("http");
const { isPlanToken, PLAN_TOKEN } = require("./flows/plan-token");
const ACC = require("../server/accounts");
const { writeSecretFile } = require("../server/secure-file");
const { answerFixed, ownWords } = require("../server/http-kit");
const NET = require("../server/netguard");      // SG-10: the same forbidden-address list the live browser uses (SG-7)

const PALETTE = ["#ff9d5c", "#4fd1c5", "#f6c453", "#b794f4", "#68d391", "#63b3ed", "#fc8181", "#f687b3"];
// Endpoints below are the services' published Anthropic-compatible URLs; they are only a starting point (every field stays editable) and "Test" is how you confirm one.
// No model names are filled in for them: names change, and "Test and load models" lists what the endpoint really offers.
const PRESETS = Object.freeze([
  { id: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com/anthropic", modelsUrl: "https://api.deepseek.com/models" },
  { id: "moonshot", label: "Moonshot (Kimi)", baseUrl: "https://api.moonshot.ai/anthropic", modelsUrl: "https://api.moonshot.ai/v1/models" },
  { id: "minimax", label: "MiniMax", baseUrl: "https://api.minimax.io/anthropic", modelsUrl: "" },
  { id: "dashscope", label: "Alibaba Qwen (DashScope, international)", baseUrl: "https://dashscope-intl.aliyuncs.com/apps/anthropic", modelsUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models" },
  { id: "openrouter", label: "OpenRouter", baseUrl: "https://openrouter.ai/api", modelsUrl: "https://openrouter.ai/api/v1/models" },
  { id: "custom", label: "Other (any Anthropic-compatible endpoint)", baseUrl: "", modelsUrl: "" },
].map((p) => Object.freeze(p)));

const { PROVIDER_RESERVED: RESERVED } = require("../src/lib/reserved.ts");   // the shared names plus "default" (a new id is also checked against the account table)
const ID = /^[a-z][a-z0-9-]{1,23}$/, MODEL = /^[\w.:/@\-]{1,100}$/, KEY = /^[\x21-\x7e]{8,400}$/;
const str = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");
const bad = (m) => Object.assign(new Error(m), { code: "bad" });

// Loopback is off unless the person opts in on the host (BYX_PROVIDER_ALLOW_LOCALHOST=1, for a proxy on this machine); every other private range stays forbidden.
const allowLoopback = () => process.env.BYX_PROVIDER_ALLOW_LOCALHOST === "1";

/** An endpoint the server may call: https (http only to this machine, and only with the opt-in), no credentials in the URL, and a host that is not a private, loopback, link-local,
 *  tailnet or "this network" address in any spelling (netguard.js). The name is looked up as well when the provider is saved or tested (vetEndpoints). */
function checkUrl(u, what) {
  let x; try { x = new URL(u); } catch { throw bad(what + " is not a valid address"); }
  if (x.protocol !== "https:" && x.protocol !== "http:") throw bad(what + " must start with https://");
  if (x.username || x.password) throw bad(what + " must not contain a name or password");
  const loop = NET.literalReason(x.hostname, { allowLoopback: false }) !== "" && NET.literalReason(x.hostname, { allowLoopback: true }) === "";      // a host that is allowed only because of the opt-in
  if (x.protocol !== "https:" && !(allowLoopback() && loop)) throw bad(what + " must start with https:// (http:// only for this machine, when it is switched on)");
  const why = NET.literalReason(x.hostname, { allowLoopback: allowLoopback() });
  if (why) throw bad(what + " is not an address a provider can be at (" + why + ")");
  return x.href.replace(/\/+$/, "");
}

/** Whatever the form sent, made into a provider row or an error with a plain sentence. `old` (the saved row, if any) supplies the key when none was sent. */
function clean(input, old, lenient = false, accounts = ACC) {      // lenient (Test): no model needed yet, the test is what lists them
  if (!input || typeof input !== "object") throw bad("nothing to save");
  const id = str(input.id, 24).toLowerCase(), label = str(input.label, 40) || id;
  if (!ID.test(id)) throw bad("the short name must be 2 to 24 letters, digits or dashes, starting with a letter");
  if (RESERVED.has(id) || (!old && accounts.isTaken(id))) throw bad(id + " is already the name of another account");
  const baseUrl = checkUrl(str(input.baseUrl, 300), "the endpoint"), modelsRaw = str(input.modelsUrl, 300), modelsUrl = modelsRaw ? checkUrl(modelsRaw, "the model list address") : "";
  const preset = PRESETS.some((p) => p.id === input.preset) ? input.preset : "custom";
  const list = [...new Set((Array.isArray(input.modelList) ? input.modelList : []).map((m) => str(m, 100)).filter((m) => MODEL.test(m)))].slice(0, 300);
  const m = input.models && typeof input.models === "object" ? input.models : {}, model = (v) => { const s = str(v, 100); if (s && !MODEL.test(s)) throw bad("a model name has a character that is not allowed"); return s; };
  const sonnet = model(m.sonnet) || model(m.opus) || model(m.haiku) || list[0] || "";
  if (!sonnet && !lenient) throw bad("pick at least one model (use Test and load models, or type its name)");
  const models = { haiku: model(m.haiku) || sonnet, sonnet, opus: model(m.opus) || sonnet };
  const sent = typeof input.key === "string" ? input.key.trim() : "";
  // The saved key goes only to the host it was typed for (threat model T6): moving the endpoint or the model list to another host needs the key typed again.
  // (A row read back from the file has no old URLs to compare, so this only applies to an edit.)
  if (!sent && old && old.key && old.baseUrl) {
    const hostOf = (u) => { try { return new URL(u).host.toLowerCase(); } catch { return ""; } };
    const was = new Set([hostOf(old.baseUrl), old.modelsUrl ? hostOf(old.modelsUrl) : ""].filter(Boolean));
    if ([baseUrl, modelsUrl].filter(Boolean).some((u) => !was.has(hostOf(u)))) throw bad("the address changed to another host: paste the key again, so a saved key is only ever sent where you typed it");
  }
  const key = sent || (old && old.key) || "";
  if (isPlanToken(key)) throw bad(PLAN_TOKEN);
  if (!KEY.test(key)) throw bad(sent ? "that key has characters or a length a key does not" : "paste the provider's API key");
  return { id, label, preset, baseUrl, modelsUrl, models, modelList: list, color: old ? old.color : null, key };
}

const publicRow = (r) => ({ id: r.id, label: r.label, preset: r.preset, baseUrl: r.baseUrl, modelsUrl: r.modelsUrl, models: r.models, modelList: r.modelList, color: r.color, hasKey: !!r.key, keyState: r.key ? "set" : "unset", ...(r.notUsable ? { notUsable: r.notUsable } : {}) });      // never the key itself

/** The account-table row (accounts.js setExtra) for a saved provider: kind "api". Its Claude config folder is its own, under ~/.byx/providers. */
const rowOf = (r, getKey) => ({ id: r.id, kind: "api", label: r.label, color: r.color, default: false, models: r.models, modelList: r.modelList,
  terminal: { dir: path.join(".byx", "providers", r.id), baseUrl: r.baseUrl, ...(r.notUsable ? { notUsable: r.notUsable } : {}), getKey: () => getKey(r.id), models: { ...r.models, fable: r.models.opus } } });

/** A GET that connects ONLY to `pin` (addresses netguard already approved), so DNS cannot answer one thing to the check and another to the call (rebinding, threat model T6).
 *  Same shape as fetch for what test() reads: { status, ok, json() }. No redirects (a 3xx is an error, like redirect: "error"). TLS still checks the certificate for the real host name. */
function pinnedFetch(url, init = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url), pin = (init.pin || []).filter(Boolean); if (!pin.length) return reject(new Error("no vetted address"));
    const lookup = (host, opts, cb) => { const a = pin[0], family = a.includes(":") ? 6 : 4; if (opts && opts.all) cb(null, [{ address: a, family }]); else cb(null, a, family); };
    const lib = u.protocol === "https:" ? https : http;
    const req = lib.request(u, { method: "GET", headers: init.headers || {}, lookup, signal: init.signal, timeout: 12000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400) { res.resume(); return reject(new Error("redirect refused")); }
      let body = "", size = 0;
      res.setEncoding("utf8");
      res.on("data", (d) => { size += d.length; if (size > 4 << 20) { req.destroy(new Error("too big")); return; } body += d; });
      res.on("end", () => resolve({ status: res.statusCode, ok: res.statusCode >= 200 && res.statusCode < 300, json: async () => JSON.parse(body) }));
    });
    req.on("timeout", () => req.destroy(Object.assign(new Error("timeout"), { name: "TimeoutError" })));
    req.on("error", (e) => reject(init.signal && init.signal.aborted ? Object.assign(new Error("timeout"), { name: "TimeoutError" }) : e));
    req.end();
  });
}

function createCustomProviders({ file, accounts = ACC, fetchFn = pinnedFetch, lookup = undefined, audit = () => {}, onChange = () => {}, log = () => {} } = {}) {
  let rows = [];
  const find = (id) => rows.find((r) => r.id === id) || null;
  const apply = () => { accounts.setExtra(rows.map((r) => rowOf(r, (id) => { const row = find(id); return row && !row.notUsable ? row.key || null : null; }))); try { onChange(); } catch (e) { log("custom providers: onChange failed: " + e.message); } };
  function load() {
    try {
      const j = JSON.parse(fs.readFileSync(file, "utf8")), out = [];
      for (const r of Array.isArray(j.providers) ? j.providers : []) { try {
        // a saved plan token is not used, but its row stays, marked, so it does not vanish without a word (and is not dropped at the next save)
        const plan = isPlanToken(r.key), c = clean(plan ? { ...r, key: "not-used-placeholder" } : { ...r }, { key: plan ? "not-used-placeholder" : r.key, color: r.color }, false, accounts);
        if (plan) { c.key = r.key; c.notUsable = PLAN_TOKEN; log("custom providers: " + c.id + " holds a Claude plan token and is not usable"); }
        out.push({ ...c, color: typeof r.color === "string" && /^#[0-9a-f]{6}$/i.test(r.color) ? r.color : PALETTE[out.length % PALETTE.length] }); } catch { /* a hand-edited row that no longer passes is skipped */ } }
      rows = out;
    } catch (e) { rows = []; if (e.code !== "ENOENT") log("custom providers: could not read " + path.basename(file)); }
    apply();
  }
  function save() {
    writeSecretFile(file, JSON.stringify({ providers: rows }, null, 1));      // the API keys: owner-only before they are written (secure-file.js), fails closed
  }
  const list = () => rows.map(publicRow);
  /** DNS check of the endpoint and the model-list address: every address the name gives must be public. Returns "" or a plain sentence. Never includes the key. */
  async function vetEndpoints(input, pins = null) {
    for (const [field, what] of [["baseUrl", "the endpoint"], ["modelsUrl", "the model list address"]]) {
      const raw = str(input && input[field], 300); if (!raw) continue;
      let host; try { host = new URL(raw).hostname; } catch { return what + " is not a valid address"; }
      const r = await NET.inspectHost(host, { allowLoopback: allowLoopback(), lookup });
      if (r.reason) return what + " is not an address a provider can be at (" + r.reason + ")";
      if (pins) pins[field] = r.addresses;      // what the call may connect to (pinnedFetch)
    }
    return "";
  }

  function saveProvider(input, who) {
    const old = find(str(input && input.id, 24).toLowerCase()), c = clean(input, old, false, accounts);
    if (!old && rows.length >= 12) throw bad("that is as many providers as this page keeps (12)");
    const used = new Set(rows.map((r) => r.color)), color = c.color || PALETTE.find((p) => !used.has(p)) || PALETTE[rows.length % PALETTE.length];
    const next = { ...c, color };
    rows = old ? rows.map((r) => (r.id === old.id ? next : r)) : [...rows, next];
    save(); apply(); audit({ kind: "provider", what: (old ? "Changed" : "Added") + " the " + next.label + " provider (" + next.id + ", " + new URL(next.baseUrl).host + ")", who, res: "ok" });
    return publicRow(next);
  }
  function removeProvider(id, who) {
    const old = find(str(id, 24).toLowerCase()); if (!old) throw Object.assign(new Error("no such provider"), { code: "missing" });
    rows = rows.filter((r) => r.id !== old.id); save(); apply(); audit({ kind: "provider", what: "Removed the " + old.label + " provider (" + old.id + ")", who, res: "ok" });
    return { id: old.id };
  }
  /** saveProvider after the DNS check (the route uses this one). */
  async function saveProviderChecked(input, who) {
    if (input && typeof input === "object") { const e = await vetEndpoints(input); if (e) throw bad(e); }
    return saveProvider(input, who);
  }
  /** Ask the provider's model list with this key. Never throws; a key or token is not in the answer. */
  async function test(input) {
    let c; try { c = clean(input, find(str(input && input.id, 24).toLowerCase()), true, accounts); } catch (e) { return { ok: false, error: e.message }; }
    if (!fetchFn) return { ok: false, error: "this server cannot make outgoing calls" };
    const url = c.modelsUrl || c.baseUrl + "/v1/models";
    const pins = {};
    { const e = await vetEndpoints({ baseUrl: c.baseUrl, modelsUrl: c.modelsUrl }, pins); if (e) return { ok: false, error: e }; }      // the key is not sent anywhere a private address could answer
    try {
      const r = await fetchFn(url, { headers: { Accept: "application/json", "User-Agent": "byx-console", Authorization: "Bearer " + c.key, "x-api-key": c.key, "anthropic-version": "2023-06-01" }, signal: AbortSignal.timeout(12000), redirect: "error", pin: c.modelsUrl ? pins.modelsUrl : pins.baseUrl });
      if (r.status === 401 || r.status === 403) return { ok: false, error: "the provider did not accept that key" };
      if (!r.ok) return { ok: false, error: "the provider answered " + r.status + " at " + new URL(url).host + " (some providers have no model list: type the model names instead)" };
      const j = await r.json(), arr = Array.isArray(j && j.data) ? j.data : Array.isArray(j && j.models) ? j.models : Array.isArray(j) ? j : [];
      const ids = [...new Set(arr.map((x) => (typeof x === "string" ? x : x && (x.id || x.name))).filter((x) => typeof x === "string" && MODEL.test(x)))].slice(0, 300);
      return { ok: true, count: ids.length, models: ids, note: ids.length ? "" : "the key works but the provider listed no models: type the model names instead" };
    } catch (e) { return { ok: false, error: e && e.name === "TimeoutError" ? "the provider did not answer in time" : "could not reach " + new URL(url).host }; }
  }
  return { load, list, saveProvider, saveProviderChecked, vetEndpoints, removeProvider, test, presets: () => PRESETS.map((p) => ({ ...p })) };
}

/** GET, POST /api/v2/custom-providers over a createCustomProviders() object: the list never has a key in it; every change is audited. */
const customProviderRoutes = (customProviders) => (top) => {
  const api = top.with({ onError: answerFixed("could not read the providers") });
  // A Read only device: the names, the models and whether a key is saved, not the addresses (empty, for a console that reads them).
  const readOnly = (c) => c.send(200, { ok: true, device: true, access: "read", presets: customProviders.presets(), providers: customProviders.list().map((p) => ({ ...p, baseUrl: "", modelsUrl: "" })) });
  api.get("/api/v2/custom-providers", { readOnly }, (c) => c.send(200, { ok: true, presets: customProviders.presets(), providers: customProviders.list() }));
  api.post("/api/v2/custom-providers", async (c) => {
    const m = await c.body(16384) || {}, who = c.login;
    try {
      if (m.op === "save") return c.send(200, { ok: true, provider: await customProviders.saveProviderChecked(m.provider, who), providers: customProviders.list() });
      if (m.op === "remove") return c.send(200, { ok: true, ...customProviders.removeProvider(m.id, who), providers: customProviders.list() });
      if (m.op === "test") return c.send(200, await customProviders.test(m.provider));
      return c.send(400, { ok: false, error: "bad op: must be save, remove or test" });
    } catch (e) { return c.send(e && e.code === "missing" ? 404 : 400, { ok: false, error: ownWords(e, ["bad", "missing"], "could not save that provider") }); }
  });
};

module.exports = { createCustomProviders, PRESETS, clean, checkUrl, pinnedFetch, customProviderRoutes };
