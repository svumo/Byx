"use strict";
// Providers added from Settings > Accounts: any service that speaks Claude's own API (the Anthropic Messages protocol) can run in a Claude Code terminal,
// the same way the built-in glm account does (Claude Code is pointed at its endpoint with ANTHROPIC_BASE_URL and a key). A provider is a name, an endpoint,
// a key, and what Claude Code's model aliases (haiku / sonnet / opus) mean there. It becomes an account of kind "api" in the account table (accounts.js setExtra).
//   GET  /api/v2/custom-providers   { ok, presets, providers: [{ id, label, preset, baseUrl, modelsUrl, models, modelList, color, hasKey }] }     never a key
//   POST /api/v2/custom-providers   { op: "save", provider: {...} } | { op: "remove", id } | { op: "test", provider: {...} }                         (needPost: CSRF + write allowed)
// Keys live in <data>/custom-providers.json (owner-only file, written atomically), are only ever sent to the provider's own endpoint, and are never returned, logged or put in an
// error. Services that only speak the OpenAI protocol cannot be used directly (Claude Code cannot talk to them): point a provider at a translating proxy (LiteLLM, claude-code-router)
// on this machine instead (the "Local proxy" preset).
const fs = require("fs"), path = require("path");
const ACC = require("../accounts");

const PALETTE = ["#ff9d5c", "#4fd1c5", "#f6c453", "#b794f4", "#68d391", "#63b3ed", "#fc8181", "#f687b3"];
// Endpoints below are the services' published Anthropic-compatible URLs; they are only a starting point (every field stays editable) and "Test" is how you confirm one.
// No model names are filled in for them: names change, and "Test and load models" lists what the endpoint really offers.
const PRESETS = Object.freeze([
  { id: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com/anthropic", modelsUrl: "https://api.deepseek.com/models" },
  { id: "moonshot", label: "Moonshot (Kimi)", baseUrl: "https://api.moonshot.ai/anthropic", modelsUrl: "https://api.moonshot.ai/v1/models" },
  { id: "minimax", label: "MiniMax", baseUrl: "https://api.minimax.io/anthropic", modelsUrl: "" },
  { id: "dashscope", label: "Alibaba Qwen (DashScope, international)", baseUrl: "https://dashscope-intl.aliyuncs.com/apps/anthropic", modelsUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models" },
  { id: "openrouter", label: "OpenRouter", baseUrl: "https://openrouter.ai/api", modelsUrl: "https://openrouter.ai/api/v1/models" },
  { id: "local", label: "Local proxy or Ollama (this machine)", baseUrl: "http://127.0.0.1:4000", modelsUrl: "http://127.0.0.1:4000/v1/models", keyOptional: true },
  { id: "custom", label: "Other (any Anthropic-compatible endpoint)", baseUrl: "", modelsUrl: "" },
].map((p) => Object.freeze(p)));

const RESERVED = new Set(["spare", "work", "personal", "glm", "copilot", "default", "new", "me", "all", "everywhere"]);
const ID = /^[a-z][a-z0-9-]{1,23}$/, MODEL = /^[\w.:/@\-]{1,100}$/, KEY = /^[\x21-\x7e]{8,400}$/;
const str = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");
const bad = (m) => Object.assign(new Error(m), { code: "bad" });

/** An endpoint the server may call: https, or http only to this machine; never a link-local or metadata address, never credentials in the URL. */
function checkUrl(u, what) {
  let x; try { x = new URL(u); } catch { throw bad(what + " is not a valid address"); }
  const loop = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(x.hostname);
  if (x.protocol !== "https:" && !(x.protocol === "http:" && loop)) throw bad(what + " must start with https:// (http:// only for this machine)");
  if (x.username || x.password) throw bad(what + " must not contain a name or password");
  if (/^169\.254\./.test(x.hostname) || x.hostname === "metadata.google.internal") throw bad(what + " is not an address a provider can be at");
  return x.href.replace(/\/+$/, "");
}

/** Whatever the form sent, made into a provider row or an error with a plain sentence. `old` (the saved row, if any) supplies the key when none was sent. */
function clean(input, old, lenient = false) {      // lenient (Test): no model needed yet, the test is what lists them
  if (!input || typeof input !== "object") throw bad("nothing to save");
  const id = str(input.id, 24).toLowerCase(), label = str(input.label, 40) || id;
  if (!ID.test(id)) throw bad("the short name must be 2 to 24 letters, digits or dashes, starting with a letter");
  if (RESERVED.has(id)) throw bad(id + " is already the name of a built-in account");
  const baseUrl = checkUrl(str(input.baseUrl, 300), "the endpoint"), modelsRaw = str(input.modelsUrl, 300), modelsUrl = modelsRaw ? checkUrl(modelsRaw, "the model list address") : "";
  const preset = PRESETS.some((p) => p.id === input.preset) ? input.preset : "custom";
  const list = [...new Set((Array.isArray(input.modelList) ? input.modelList : []).map((m) => str(m, 100)).filter((m) => MODEL.test(m)))].slice(0, 300);
  const m = input.models && typeof input.models === "object" ? input.models : {}, model = (v) => { const s = str(v, 100); if (s && !MODEL.test(s)) throw bad("a model name has a character that is not allowed"); return s; };
  const sonnet = model(m.sonnet) || model(m.opus) || model(m.haiku) || list[0] || "";
  if (!sonnet && !lenient) throw bad("pick at least one model (use Test and load models, or type its name)");
  const models = { haiku: model(m.haiku) || sonnet, sonnet, opus: model(m.opus) || sonnet };
  const sent = typeof input.key === "string" ? input.key.trim() : "", keyOptional = (PRESETS.find((p) => p.id === preset) || {}).keyOptional;
  const key = sent || (old && old.key) || (keyOptional ? "local" : "");
  if (!KEY.test(key) && !(keyOptional && key === "local")) throw bad(sent ? "that key has characters or a length a key does not" : "paste the provider's API key");
  return { id, label, preset, baseUrl, modelsUrl, models, modelList: list, color: old ? old.color : null, key };
}

const publicRow = (r) => ({ id: r.id, label: r.label, preset: r.preset, baseUrl: r.baseUrl, modelsUrl: r.modelsUrl, models: r.models, modelList: r.modelList, color: r.color, hasKey: !!r.key });

/** The account-table row (accounts.js) for a saved provider: the same shape as glm, kind "api". */
const rowOf = (r, getKey) => ({ id: r.id, kind: "api", label: r.label, configDir: null, profile: null, chrome: null, color: r.color, default: false, models: r.models, modelList: r.modelList,
  terminal: { dir: ".claude-" + r.id, baseUrl: r.baseUrl, keyEnv: [], getKey: () => getKey(r.id), models: { ...r.models, fable: r.models.opus } } });

function createCustomProviders({ file, accounts = ACC, fetchFn = (typeof fetch === "function" ? fetch : null), audit = () => {}, onChange = () => {}, log = () => {} } = {}) {
  let rows = [];
  const find = (id) => rows.find((r) => r.id === id) || null;
  const apply = () => { accounts.setExtra(rows.map((r) => rowOf(r, (id) => (find(id) || {}).key || null))); try { onChange(); } catch (e) { log("custom providers: onChange failed: " + e.message); } };
  function load() {
    try {
      const j = JSON.parse(fs.readFileSync(file, "utf8")), out = [];
      for (const r of Array.isArray(j.providers) ? j.providers : []) { try { const c = clean({ ...r }, { key: r.key, color: r.color }); out.push({ ...c, color: typeof r.color === "string" && /^#[0-9a-f]{6}$/i.test(r.color) ? r.color : PALETTE[out.length % PALETTE.length] }); } catch { /* a hand-edited row that no longer passes is skipped */ } }
      rows = out;
    } catch (e) { rows = []; if (e.code !== "ENOENT") log("custom providers: could not read " + path.basename(file)); }
    apply();
  }
  function save() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + ".tmp"; fs.writeFileSync(tmp, JSON.stringify({ providers: rows }, null, 1), { mode: 0o600 }); fs.renameSync(tmp, file);
    if (process.platform !== "win32") { try { fs.chmodSync(file, 0o600); } catch { /* best effort */ } }
  }
  const list = () => rows.map(publicRow);

  function saveProvider(input, who) {
    const old = find(str(input && input.id, 24).toLowerCase()), c = clean(input, old);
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
  /** Ask the provider's model list with this key. Never throws; a key or token is not in the answer. */
  async function test(input) {
    let c; try { c = clean(input, find(str(input && input.id, 24).toLowerCase()), true); } catch (e) { return { ok: false, error: e.message }; }
    if (!fetchFn) return { ok: false, error: "this server cannot make outgoing calls" };
    const url = c.modelsUrl || c.baseUrl + "/v1/models";
    try {
      const r = await fetchFn(url, { headers: { Accept: "application/json", "User-Agent": "byx-console", Authorization: "Bearer " + c.key, "x-api-key": c.key, "anthropic-version": "2023-06-01" }, signal: AbortSignal.timeout(12000), redirect: "error" });
      if (r.status === 401 || r.status === 403) return { ok: false, error: "the provider did not accept that key" };
      if (!r.ok) return { ok: false, error: "the provider answered " + r.status + " at " + new URL(url).host + " (some providers have no model list: type the model names instead)" };
      const j = await r.json(), arr = Array.isArray(j && j.data) ? j.data : Array.isArray(j && j.models) ? j.models : Array.isArray(j) ? j : [];
      const ids = [...new Set(arr.map((x) => (typeof x === "string" ? x : x && (x.id || x.name))).filter((x) => typeof x === "string" && MODEL.test(x)))].slice(0, 300);
      return { ok: true, count: ids.length, models: ids, note: ids.length ? "" : "the key works but the provider listed no models: type the model names instead" };
    } catch (e) { return { ok: false, error: e && e.name === "TimeoutError" ? "the provider did not answer in time" : "could not reach " + new URL(url).host }; }
  }
  return { load, list, saveProvider, removeProvider, test, presets: () => PRESETS.map((p) => ({ ...p })) };
}

module.exports = { createCustomProviders, PRESETS, clean, checkUrl };
