"use strict";
// Login and usage facts for the accounts that are not a Claude subscription: GitHub Copilot and Z.ai (glm). The Claude accounts have the usage poller (usage.js).
//   GET /api/v2/providers  ->  { ok, at, accounts: { <account id>: <row> } }       (v2/index.js; cached for a minute, ?refresh=1 asks again)
// copilot row: { kind, ok, login, plan, via, credits: { unlimited, entitlement, remaining, usedPct, resetAt } }      GitHub's own account call, made with the token of the `gh` login on this
//   machine (or COPILOT_GITHUB_TOKEN / GH_TOKEN / GITHUB_TOKEN). That is GitHub's account the Copilot seat belongs to; it is the same one the copilot CLI is signed in with in the usual set-up.
// glm row: { kind, ok, login: "API key", plan, limits: [{ label, pct, resetAt }], tools: { used, total, resetAt } }       Z.ai's own quota call, made with the account's API key. Z.ai has no
//   email behind a key, so the login is just "API key" (a key does not expire).
// A key or token is only ever sent to its own provider's host and is never returned, logged or put in an error. A failure is a short sentence in `error`, never a stack trace.
const { execFile } = require("child_process");
const ACC = require("../accounts");

const TTL = 60 * 1000, TIMEOUT = 12 * 1000;
const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(+v) ? null : +v);
const pct = (v) => { const n = num(v); return n === null ? null : Math.max(0, Math.min(100, Math.round(n * 10) / 10)); };
const iso = (v) => { const t = typeof v === "string" ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : null; };

/** GitHub's /copilot_internal/user answer -> the facts the page shows. */
function parseCopilot(j) {
  if (!j || typeof j !== "object") return null;
  const q = j.quota_snapshots && j.quota_snapshots.premium_interactions;
  const credits = q ? {
    unlimited: q.unlimited === true, entitlement: num(q.entitlement), remaining: num(q.remaining),
    usedPct: q.unlimited === true ? null : pct(100 - (num(q.percent_remaining) === null ? 100 : num(q.percent_remaining))),
    resetAt: iso(j.quota_reset_date_utc) || iso(j.quota_reset_date),
  } : null;
  return { login: typeof j.login === "string" ? j.login : "", plan: typeof j.copilot_plan === "string" ? j.copilot_plan : "", credits };
}

/** One Z.ai limit -> a label the page can show. unit 3 = hours, 5 = months, 6 = weeks (as Z.ai's own usage page counts them); anything else keeps a neutral name. */
function limitLabel(l) {
  const n = num(l.number) || 1, u = num(l.unit);
  if (u === 3) return n + "-hour limit";
  if (u === 6) return n === 1 ? "Weekly limit" : n + "-week limit";
  if (u === 5) return n === 1 ? "Monthly limit" : n + "-month limit";
  return "Limit";
}
/** Z.ai's quota/limit answer (and the plan list, when it came) -> facts. TOKENS_LIMIT rows are the usage windows; TIME_LIMIT is the monthly tool-call allowance. */
function parseGlm(quota, subs) {
  const d = quota && quota.data; if (!d || !Array.isArray(d.limits)) return null;
  const limits = [], out = { limits, tools: null, plan: "" };
  for (const l of d.limits) {
    if (!l || typeof l !== "object") continue;
    if (l.type === "TOKENS_LIMIT") limits.push({ label: limitLabel(l), pct: pct(l.percentage), resetAt: num(l.nextResetTime) });
    else if (l.type === "TIME_LIMIT") out.tools = { used: num(l.currentValue), total: num(l.usage), resetAt: num(l.nextResetTime) };
  }
  limits.sort((a, b) => (a.resetAt || Infinity) - (b.resetAt || Infinity));
  const sub = subs && Array.isArray(subs.data) ? subs.data.find((s) => s && s.status === "VALID") || subs.data[0] : null;
  out.plan = sub && typeof sub.productName === "string" ? sub.productName : typeof d.level === "string" && d.level ? "GLM Coding " + d.level[0].toUpperCase() + d.level.slice(1) : "";
  return out;
}

/** The token of the `gh` login on this machine (null when gh is not installed or not signed in). */
function ghToken() {
  return new Promise((resolve) => {
    try { execFile("gh", ["auth", "token"], { timeout: 5000, windowsHide: true }, (e, out) => resolve(e ? null : String(out || "").trim() || null)); } catch { resolve(null); }
  });
}

async function getJson(fetchFn, url, headers) {
  const r = await fetchFn(url, { headers: { Accept: "application/json", "User-Agent": "byx-console", ...headers }, signal: AbortSignal.timeout(TIMEOUT), redirect: "error" });
  if (r.status === 401 || r.status === 403) { const e = new Error("rejected"); e.code = "rejected"; throw e; }
  if (!r.ok) { const e = new Error("status " + r.status); e.code = "status"; throw e; }
  return r.json();
}
const failText = (e, who) => e && e.code === "rejected" ? who + " did not accept the sign-in" : e && e.name === "TimeoutError" ? who + " did not answer in time" : "could not reach " + who;

function createProviderUsage({ env = process.env, fetchFn = (typeof fetch === "function" ? fetch : null), token = ghToken, now = Date.now, accounts = ACC } = {}) {
  let cache = null, inflight = null;

  async function copilot(row) {
    const fromEnv = ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"].map((k) => env[k]).find((v) => typeof v === "string" && v.trim());
    const tok = fromEnv ? fromEnv.trim() : await token(), via = fromEnv ? "environment" : "gh";
    if (!tok) return { kind: "copilot", ok: false, error: "no GitHub sign-in found (run gh auth login on this machine)" };
    try {
      const p = parseCopilot(await getJson(fetchFn, "https://api.github.com/copilot_internal/user", { Authorization: "token " + tok }));
      return p ? { kind: "copilot", ok: true, via, ...p } : { kind: "copilot", ok: false, error: "GitHub answered with something unexpected" };
    } catch (e) { return { kind: "copilot", ok: false, error: failText(e, "GitHub") }; }
  }

  async function glm(row) {
    const t = row.terminal || {}, key = (t.keyEnv || []).map((k) => env[k]).find((v) => typeof v === "string" && v.trim());
    if (!key) return { kind: "glm", ok: false, login: "API key", error: "no key set on this machine (" + ((t.keyEnv || [])[0] || "ZAI_API_KEY") + ")" };
    let origin; try { const u = new URL(t.baseUrl); if (u.protocol !== "https:") throw new Error("https only"); origin = u.origin; } catch { return { kind: "glm", ok: false, login: "API key", error: "the account has no valid endpoint" }; }
    const h = { Authorization: key.trim(), "Accept-Language": "en-US,en" };
    try {
      const [quota, subs] = await Promise.all([getJson(fetchFn, origin + "/api/monitor/usage/quota/limit", h), getJson(fetchFn, origin + "/api/biz/subscription/list", h).catch(() => null)]);
      const p = parseGlm(quota, subs);
      return p ? { kind: "glm", ok: true, login: "API key", ...p } : { kind: "glm", ok: false, login: "API key", error: "Z.ai answered with something unexpected" };
    } catch (e) { return { kind: "glm", ok: false, login: "API key", error: failText(e, "Z.ai") }; }
  }

  async function load() {
    const out = {}, jobs = [];
    for (const r of accounts.ROWS) {
      if (r.kind === "copilot") jobs.push(copilot(r).then((v) => { out[r.id] = v; }));
      else if (r.kind === "glm") jobs.push(glm(r).then((v) => { out[r.id] = v; }));
    }
    await Promise.all(jobs);
    return { ok: true, at: now(), accounts: out };
  }
  /** The facts for every Copilot and glm account, at most once a minute unless `force`. Never throws. */
  async function status(force = false) {
    if (!fetchFn) return { ok: false, error: "this server cannot make outgoing calls", accounts: {} };
    if (!force && cache && now() - cache.at < TTL) return cache.value;
    if (inflight) return inflight;
    inflight = load().then((v) => { cache = { at: now(), value: v }; return v; }).catch(() => ({ ok: false, error: "could not read provider usage", accounts: {} })).finally(() => { inflight = null; });
    return inflight;
  }
  return { status };
}

module.exports = { createProviderUsage, parseCopilot, parseGlm, limitLabel };
