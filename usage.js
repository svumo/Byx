"use strict";
// The one usage service: how full every account is, from one cache and one poller.
//
//   source "api"       Anthropic's OAuth usage endpoint (GET /api/oauth/usage, the call Claude Code's /usage makes), with each account's own
//                      access token from <home>/<config folder>/.credentials.json. Read-only: tokens are never refreshed and no credential
//                      file is ever written (a refresh rotates the refresh token and could sign the account out). Z.ai's quota endpoint for glm.
//   source "crosstalk" the freshest Crosstalk session record (<crosstalk dir>/sessions/*.json, 12 h window) plus its stop flags
//                      (<crosstalk dir>/usage/<profile>.json). Used when the token has expired or the call failed.
//
// One poll every 60 s, a 5 minute back-off per account after a 429, a manual refresh limited to once per 15 s. An account that has an error,
// or whose numbers are older than 10 minutes, is `stale` (with the reason), even when the other accounts loaded fine, and is polled again
// after 15 s (its back-off still holds). 5h and 7d are kept apart; nothing is ever mixed under one `percent`.
//
// The stop point is one number for everything (the usage guard, checkTarget, the workflow pool, suggestSwap): DEFAULT_GUARD_PCT, moved by
// PI_TERMINAL_STOP (guardPct). Callers pass it down; none of them carries its own copy.
const fs = require("fs"), path = require("path"), os = require("os");
const ACC = require("./accounts");

const DEFAULT_GUARD_PCT = 93;
const guardPct = (env = process.env) => Math.max(1, Math.min(100, parseInt(env && env.PI_TERMINAL_STOP, 10) || DEFAULT_GUARD_PCT));

const INTERVAL_MS = 60000, BACKOFF_MS = 5 * 60000, STALE_MS = 10 * 60000, MIN_REFRESH_MS = 15000, RETRY_MS = 15000, CROSSTALK_MS = 12 * 3600 * 1000, TIMEOUT_MS = 8000;
const USAGE_URL = "https://api.anthropic.com/api/oauth/usage", GLM_URL = "https://api.z.ai/api/monitor/usage/quota/limit";

// The usage call carries an account's bearer token, so the URL may only be moved to this machine (a test hook for a fake API): anything else is ignored.
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
function safeUsageUrl(raw, log = () => {}) {
  if (!raw) return USAGE_URL;
  try { const u = new URL(String(raw)); if ((u.protocol === "http:" || u.protocol === "https:") && LOOPBACK_HOSTS.has(u.hostname)) return u.href; } catch { /* falls through to the refusal */ }
  log("usage: PI_USAGE_URL ignored (only a loopback address is accepted); using Anthropic's usage endpoint");
  return USAGE_URL;
}
const isoMs = (iso) => { const r = Date.parse(iso || ""); return Number.isFinite(r) ? r : 0; };

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const clip = (s, n = 200) => String(s == null ? "" : s).slice(0, n);
const msgOf = (e) => clip((e && e.message) || e, 160);
const ageText = (ms) => { const m = Math.max(1, Math.round(ms / 60000)); return m < 60 ? m + " min" : Math.round(m / 60) + " h"; };

// ---- the swap suggestion (moved here from v2/usage.js so the threshold is the one number)
// How full an account is for the stop point: the fuller of its two windows (a full 7d window blocks it as much as a full 5h one).
const worstPct = (a) => { const v = [a && a.pct5h, a && a.pct7d].filter((x) => typeof x === "number"); return v.length ? Math.max(...v) : null; };

// When the account a chat is on is at or over `threshold`, suggest the account of the same kind with the most headroom
// (it must itself be under the threshold, have numbers, no error and fresh numbers). -> { from, to, fromPct, toPct, reason } or null.
function suggestSwap(accounts, { current, threshold = DEFAULT_GUARD_PCT } = {}) {
  const list = Array.isArray(accounts) ? accounts : [];
  const cur = list.find((a) => a.id === current), cp = cur ? worstPct(cur) : null;
  if (!cur || cp === null || cp < threshold) return null;
  const free = (a) => { const p = worstPct(a); return p !== null && p < threshold && !a.error && !a.stale ? p : null; };
  const to = list.filter((a) => a.id !== cur.id && a.kind === cur.kind && free(a) !== null).sort((a, b) => free(a) - free(b) || a.id.localeCompare(b.id))[0];
  if (!to) return null;
  const tp = free(to);
  return { from: cur.id, to: to.id, fromPct: cp, toPct: tp, reason: cur.id + " is at " + cp + "% of its " + (cp === cur.pct5h ? "5h" : "7d") + " limit; " + to.id + " has " + (100 - tp) + "% free" };
}
// Every row carries its own suggestion (or null), so the page never repeats the rule.
const withSuggest = (rows, threshold = DEFAULT_GUARD_PCT) => rows.map((a) => ({ ...a, suggest: suggestSwap(rows, { current: a.id, threshold }) }));

/**
 * o.home          the home folder the account config folders hang off (default os.homedir())
 * o.accounts      the Claude account ids to follow (default: every Claude account in accounts.js)
 * o.glm           also follow glm when a Z.ai key is set in o.env (default true)
 * o.api           false = never call a provider (Crosstalk records only; the guard's own private copy)
 * o.env           environment (the Z.ai key, PI_TERMINAL_STOP is read by guardPct, not here)
 * o.crosstalkDir  default $CLAUDE_CROSSTALK_DIR or ~/.claude-crosstalk
 * o.login         async () => [{ name, loggedIn, email }]  (terminals.accounts: `claude auth status` per profile)
 * o.limitPct      the stop point (default DEFAULT_GUARD_PCT)
 * o.fetch, o.now, o.log, o.setTimer(fn, ms) / o.clearTimer(h)   test hooks
 */
function createUsage(o = {}) {
  const home = o.home || os.homedir(), env = o.env || process.env, now = o.now || Date.now, log = o.log || (() => {});
  const fetchFn = o.fetch || (typeof fetch === "function" ? fetch : null), limitPct = o.limitPct || DEFAULT_GUARD_PCT;
  const ids = o.accounts || ACC.claudeIds();
  const intervalMs = o.intervalMs || INTERVAL_MS, backoffMs = o.backoffMs || BACKOFF_MS, staleMs = o.staleMs || STALE_MS, minRefreshMs = o.minRefreshMs || MIN_REFRESH_MS, retryMs = o.retryMs || RETRY_MS;
  const apiOn = o.api !== false, usageUrl = safeUsageUrl(o.usageUrl || env.PI_USAGE_URL, log);      // PI_USAGE_URL: test hook only, so a spare server can talk to a fake usage API; loopback hosts only (the bearer token goes there)
  const setTimer = o.setTimer || ((fn, ms) => { const t = setTimeout(fn, ms); if (t && t.unref) t.unref(); return t; }), clearTimer = o.clearTimer || clearTimeout;
  const dir = o.crosstalkDir || env.CLAUDE_CROSSTALK_DIR || path.join(os.homedir(), ".claude-crosstalk");

  const glmKey = () => { const r = ACC.get("glm"); const k = r && r.terminal ? r.terminal.keyEnv.map((n) => env[n]).find((v) => typeof v === "string" && v.trim()) : null; return k ? k.trim() : null; };
  const followed = () => [...ids, ...(apiOn && o.glm !== false && glmKey() ? ["glm"] : [])];

  const api = new Map();                                   // account id -> what the last polls learned: { good, error, signedOut, ... }
  const entry = (id) => { let e = api.get(id); if (!e) { e = { good: null, error: null, signedOut: false, tokenExpired: false, rateLimited: false, backoffUntil: 0, rejectedToken: null, subtitle: "" }; api.set(id, e); } return e; };
  let lastPollAt = 0, lastFullAt = 0, lastRefreshAt = 0, inflight = null, inflightFull = false, refreshing = null, running = false, timer = null;
  const subs = new Set(), forcedAt = new Map();

  // ---- Crosstalk records (read at compose time, memoised for 5 s)
  const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
  const names = (sub) => { try { return fs.readdirSync(path.join(dir, sub)).filter((f) => f.endsWith(".json")); } catch { return []; } };
  let ctMemo = null;
  function ctAll(fresh) {
    const t = now();
    if (!fresh && ctMemo && t - ctMemo.at < 5000) return ctMemo;
    const future = (iso) => !iso || Date.parse(iso) > t;
    const recs = names("sessions").map((f) => readJson(path.join(dir, "sessions", f))).filter((r) => r && r.usage && Number.isFinite(r.usage.percent) && future(r.usage.resetsAt) && t - (r.seenAt || 0) < CROSSTALK_MS);
    const flagEnd = (f) => { const r = Date.parse((f && f.resetsAt) || ""); return Number.isFinite(r) ? r : (+(f && f.at) || 0) + 5 * 3600 * 1000; };
    const flags = names("usage").map((n) => { const f = readJson(path.join(dir, "usage", n)); return f && typeof f === "object" ? { ...f, profile: typeof f.profile === "string" ? f.profile : n.replace(/\.json$/, "") } : null; })   // the file name is the profile when the file does not say
      .filter((f) => f && Number.isFinite(+f.percent) && t < flagEnd(f));
    ctMemo = { at: t, recs, flags };
    return ctMemo;
  }
  const windowOf = (kind) => (!kind || /five|^5/i.test(kind) ? "five" : /^(seven_day|7d?)$/i.test(kind) ? "seven" : null);     // the per-model 7-day windows (opus, sonnet) are not the account's 7d window: ignored
  // Crosstalk's stop flags for one profile: { five, seven } of { percent, resetsAt (ms, 0 unknown), at } (only flags still in force). A flag is the account's own word that a window is full.
  function flagWindows(profile, fresh) {
    const out = { five: null, seven: null };
    if (!profile) return out;
    for (const f of ctAll(fresh).flags.filter((x) => x.profile === profile)) {
      const w = windowOf(f.kind); if (!w) continue;
      if (!out[w] || +f.percent > out[w].percent) out[w] = { percent: +f.percent, resetsAt: isoMs(f.resetsAt), at: +f.at || 0 };
    }
    return out;
  }
  // -> { five: { percent, resetsAt (ms) }, seven: {...}, at } for one Crosstalk profile (records and flags), or null when there is nothing usable
  function crosstalk(profile, fresh) {
    if (!profile) return null;
    const m = ctAll(fresh), out = { five: null, seven: null, at: 0 };
    for (const r of m.recs.filter((x) => x.profile === profile).sort((a, b) => (b.seenAt || 0) - (a.seenAt || 0))) {     // the freshest record of each window
      const w = windowOf(r.usage.kind); if (w && !out[w]) out[w] = { percent: r.usage.percent, resetsAt: isoMs(r.usage.resetsAt), at: r.seenAt || 0 };
    }
    const fl = flagWindows(profile, fresh);
    for (const w of ["five", "seven"]) {                                 // a flag wins when it is higher than the record
      const f = fl[w], cur = out[w]; if (!f) continue;
      if (!cur) out[w] = { ...f };
      else if (f.percent > cur.percent) { cur.percent = f.percent; cur.resetsAt = f.resetsAt || cur.resetsAt; cur.at = Math.max(cur.at, f.at); }
    }
    if (!out.five && !out.seven) return null;
    out.at = Math.max(out.five ? out.five.at : 0, out.seven ? out.seven.at : 0);
    return out;
  }

  // ---- provider calls
  // signedOut is only ever set by a real auth failure the caller names (no credentials, a 401, an expired refresh token): never by a timeout, a 5xx or a cached `claude auth status`.
  const failWith = (e, text, f = {}) => { e.error = text; e.signedOut = !!f.signedOut; e.tokenExpired = !!f.tokenExpired; e.rateLimited = !!f.rateLimited; };
  function readCred(id) {
    const d = ACC.configDir(id, home); if (!d) return null;
    try { return JSON.parse(fs.readFileSync(path.join(d, ".credentials.json"), "utf8")).claudeAiOauth || {}; } catch { return null; }
  }
  const getJson = (url, headers) => fetchFn(url, { headers, signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(TIMEOUT_MS) : undefined });
  async function pollClaude(id) {
    const e = entry(id), t = now();
    const c = readCred(id);
    if (!c || !c.accessToken) return failWith(e, "Signed out: no login for this account on this machine.", { signedOut: true });
    if (c.subscriptionType) e.subtitle = String(c.subscriptionType);
    // Claude Code renews this token when the account is used. We never do: refreshing rotates the refresh token and could log the account out.
    if (typeof c.expiresAt === "number" && c.expiresAt <= t) {
      e.rejectedToken = null;
      const renewable = !!c.refreshToken && !(typeof c.refreshTokenExpiresAt === "number" && c.refreshTokenExpiresAt <= t);
      return renewable ? failWith(e, "Access token expired. It renews the next time this account is used in Claude Code.", { tokenExpired: true }) : failWith(e, "Signed out: the login has expired.", { signedOut: true });
    }
    if (c.accessToken === e.rejectedToken) return failWith(e, "Signed out: Anthropic rejected this login (401).", { signedOut: true });
    if (e.backoffUntil > t) return failWith(e, "rate limited", { rateLimited: true });
    try {
      const res = await getJson(usageUrl, { Authorization: "Bearer " + c.accessToken, "anthropic-beta": "oauth-2025-04-20" });
      if (res.status === 401) { e.rejectedToken = c.accessToken; return failWith(e, "Signed out: Anthropic rejected this login (401).", { signedOut: true }); }
      if (res.status === 429) {
        const ra = res.headers && res.headers.get ? +res.headers.get("retry-after") : 0;
        e.backoffUntil = t + Math.min(30 * 60000, Math.max(backoffMs, Number.isFinite(ra) && ra > 0 ? ra * 1000 : 0));
        return failWith(e, "rate limited", { rateLimited: true });
      }
      if (!res.ok) return failWith(e, "Usage API answered HTTP " + res.status + ".");
      const body = await res.json(), meters = [];
      for (const [label, key] of [["5h", "five_hour"], ["7d", "seven_day"], ["7d opus", "seven_day_opus"], ["7d sonnet", "seven_day_sonnet"]]) {
        const w = body && body[key], p = num(w && w.utilization); if (p === null) continue;
        const r = w.resets_at ? Date.parse(w.resets_at) : NaN;
        meters.push({ label, percent: p, ...(Number.isFinite(r) ? { resetAt: r } : {}) });
      }
      if (!meters.length) return failWith(e, "The usage API returned no numbers.");
      const pick = (label) => meters.find((m) => m.label === label) || null;
      e.good = { at: now(), five: pick("5h"), seven: pick("7d"), meters };
      e.error = null; e.signedOut = false; e.tokenExpired = false; e.rateLimited = false; e.rejectedToken = null;
    } catch (err) { failWith(e, "Usage API call failed: " + msgOf(err)); }
  }
  async function pollGlm() {
    const e = entry("glm"), key = glmKey();
    if (!key) return failWith(e, "No Z.ai key is set on the server.");
    if (e.backoffUntil > now()) return failWith(e, "rate limited", { rateLimited: true });
    try {
      const res = await getJson(GLM_URL, { Authorization: key, "Accept-Language": "en-US,en", "Content-Type": "application/json" });
      if (res.status === 429) { e.backoffUntil = now() + backoffMs; return failWith(e, "rate limited", { rateLimited: true }); }
      if (!res.ok) return failWith(e, "Z.ai quota API answered HTTP " + res.status + ".");
      const body = await res.json(), d = (body && body.data) || {}, meters = [], suffix = { 3: "h", 5: "mo", 6: "wk" };
      if (d.level) e.subtitle = String(d.level);
      for (const limit of Array.isArray(d.limits) ? d.limits : []) {
        const percent = num(limit.percentage); if (percent === null) continue;
        const resetAt = num(limit.nextResetTime), unit = num(limit.unit), n = num(limit.number);
        if (limit.type === "TOKENS_LIMIT") meters.push({ label: unit !== null && n !== null && suffix[unit] ? n + suffix[unit] : "tokens", percent, ...(resetAt ? { resetAt } : {}) });
        else if (limit.type === "TIME_LIMIT") meters.push({ label: "MCP", percent, ...(resetAt ? { resetAt } : {}) });
      }
      meters.sort((a, b) => Number(a.label === "MCP") - Number(b.label === "MCP"));       // token windows first, the monthly MCP allowance last
      if (!meters.length) return failWith(e, "The Z.ai quota API returned no numbers.");
      const five = meters.find((m) => /^5\s*h/i.test(m.label)) || meters.find((m) => m.label !== "MCP") || null, seven = meters.find((m) => /^\d+\s*wk$/i.test(m.label)) || null;
      e.good = { at: now(), five, seven, meters };
      e.error = null; e.rateLimited = false;
    } catch (err) { failWith(e, "Z.ai quota call failed: " + msgOf(err)); }
  }

  // ---- one account's row, composed from what the polls learned and the Crosstalk records
  function errText(e, t) {
    if (e.rateLimited) return e.backoffUntil > t ? "Usage API rate limited (429); next try in about " + Math.max(1, Math.round((e.backoffUntil - t) / 60000)) + " min." : "Usage API rate limited (429); trying again.";
    return e.error;
  }
  function build(id, fresh) {
    const t = now(), a = ACC.get(id), e = api.get(id) || null, isClaude = !!a && a.kind === "claude";
    const ct = isClaude ? crosstalk(ACC.profile(id), fresh) : null, good = e && e.good, error = e && e.error ? errText(e, t) : null;
    let source = null, d = null;
    if (good && !error) { source = "api"; d = good; }
    else if (ct && (!good || ct.at > good.at)) { source = "crosstalk"; d = ct; }
    else if (good) { source = "api"; d = good; }
    // A window whose reset time has passed is over: its old percentage says nothing about the new one, so it counts as unknown (never as full) and the account is stale until fresh numbers arrive.
    const over = [], win = (w, label) => { if (!w) return null; const r = w.resetAt || w.resetsAt || 0; if (r && r <= t) { over.push(label); return null; } return { percent: w.percent, resetAt: r }; };
    let five = d ? win(d.five, "5h") : null, seven = d ? win(d.seven, "7d") : null;
    let meters = !d ? [] : source === "api" ? d.meters.filter((m) => !(m.resetAt && m.resetAt <= t)).map((m) => ({ ...m })) : [];
    if (source === "api" && isClaude) {                  // Crosstalk's stop flags apply on top of the API's numbers: the fuller of the two wins
      const fl = flagWindows(ACC.profile(id), fresh);
      for (const [key, label] of [["five", "5h"], ["seven", "7d"]]) {
        const f = fl[key]; if (!f || (f.resetsAt && f.resetsAt <= t)) continue;
        const cur = key === "five" ? five : seven;
        if (cur && f.percent <= cur.percent) continue;
        const w = { percent: f.percent, resetAt: f.resetsAt || (cur ? cur.resetAt : 0) };
        if (key === "five") five = w; else seven = w;
        const m = meters.find((x) => x.label === label), upd = { label, percent: w.percent, ...(w.resetAt ? { resetAt: w.resetAt } : {}) };
        if (m) Object.assign(m, upd); else meters.unshift(upd);
      }
    }
    if (source !== "api" && d) meters = [...(five ? [{ label: "5h", percent: five.percent, ...(five.resetAt ? { resetAt: five.resetAt } : {}) }] : []), ...(seven ? [{ label: "7d", percent: seven.percent, ...(seven.resetAt ? { resetAt: seven.resetAt } : {}) }] : [])];
    const p5 = five ? Math.round(five.percent) : null, p7 = seven ? Math.round(seven.percent) : null;
    const r5 = five ? five.resetAt || 0 : 0, r7 = seven ? seven.resetAt || 0 : 0;
    const at = d ? d.at : 0, reasons = [];
    if (error) reasons.push(error);
    if (at && t - at > staleMs) reasons.push("numbers last updated " + ageText(t - at) + " ago");
    if (over.length) reasons.push("The " + over.join(" and ") + " window has already reset; waiting for fresh numbers.");
    if (!d && !error) reasons.push("no usage numbers yet");
    const row = {
      id, kind: isClaude ? "claude" : id === "glm" ? "glm" : "other", name: isClaude ? "Claude · " + id : id === "glm" ? "GLM · z.ai" : id,
      percent5h: p5, percent7d: p7, resetsAt: r5 || 0, resetsAt7d: r7 || 0, pct5h: p5, pct7d: p7, resetAt: r5 || 0, resetAt7d: r7 || 0, meters,
      source, at, stale: reasons.length > 0, staleReason: reasons.join(" "), windowsReset: over, signedOut: !!(e && e.signedOut), tokenExpired: !!(e && e.tokenExpired), error,
    };
    if (e && e.subtitle) row.subtitle = e.subtitle;
    if (!r5) delete row.resetAt; if (!r7) delete row.resetAt7d;
    return row;
  }
  const rowsNow = (fresh) => followed().map((id) => build(id, fresh));

  // ---- what the pages and callers read
  function get() {
    if (!lastPollAt) return { accounts: [], at: 0, stale: true, limitPct };
    const accounts = withSuggest(rowsNow(false), limitPct);
    return { accounts, at: lastPollAt, stale: accounts.some((a) => a.stale), limitPct };
  }
  // The guard's and the move check's view: [{ name, percent, kind, resetsAt (ISO), loggedIn, email, ok, why, percent5h, percent7d, stale, source, at, error }]
  // `percent` is the fuller window (`kind` says which). Claude accounts only.
  let statusMemo = null;
  async function status(fresh) {
    if (!fresh && statusMemo && now() - statusMemo.at < 2000) return statusMemo.v;
    let login = []; try { login = (o.login ? await o.login() : []) || []; } catch { login = []; }
    const v = ids.map((name) => {
      const r = build(name, fresh), l = login.find((x) => x.name === name);
      const useSeven = r.percent7d !== null && (r.percent5h === null || r.percent7d > r.percent5h);
      const percent = useSeven ? r.percent7d : r.percent5h, kind = percent === null ? "" : useSeven ? "seven_day" : "five_hour", reset = useSeven ? r.resetsAt7d : r.resetsAt;
      const loggedIn = r.source === "api" && !r.error ? true : l ? l.loggedIn : r.signedOut ? false : null, full = percent !== null && percent >= limitPct;
      return { name, percent, kind, resetsAt: reset ? new Date(reset).toISOString() : "", loggedIn, email: (l && l.email) || null, ok: loggedIn !== false && !full, why: loggedIn === false ? "not logged in" : full ? percent + "% of its limit" : "",
        percent5h: r.percent5h, percent7d: r.percent7d, stale: r.stale, source: r.source, at: r.at, error: r.error };
    });
    statusMemo = { at: now(), v }; return v;
  }
  // The fuller window of one account for the workflow pool, from the cache: { percent, kind, until (ms the window resets, 0 unknown) } or null.
  // family ("opus" | "sonnet", optional): the step is about to run that model, so its own weekly meter ("7d opus" / "7d sonnet") counts too. An account whose
  // Opus week is nearly gone is still a good home for a Sonnet step, and the other way round. Other models (haiku, fable) have no meter of their own.
  function windowFor(name, family) {
    if (!ids.includes(name)) return null;
    const r = build(name, false), useSeven = r.percent7d !== null && (r.percent5h === null || r.percent7d > r.percent5h);
    let percent = useSeven ? r.percent7d : r.percent5h, kind = useSeven ? "seven_day" : "five_hour", until = (useSeven ? r.resetsAt7d : r.resetsAt) || 0;
    const fm = family === "opus" || family === "sonnet" ? r.meters.find((m) => m.label === "7d " + family) : null;
    if (fm && (percent === null || Math.round(fm.percent) > percent)) { percent = Math.round(fm.percent); kind = "seven_day_" + family; until = fm.resetAt || 0; }
    if (percent === null) return null;
    // at / stale / error / signedOut: how much to trust it. The guard acts only on numbers that are recent (it must never move a chat on an old figure).
    return { percent, kind, until, at: r.at, stale: r.stale, error: r.error, signedOut: r.signedOut };
  }
  // ---- polling
  const emit = (extra) => { const s = { ...get(), ...(extra || {}) }; for (const f of [...subs]) { try { f(s); } catch (e) { log("usage listener: " + msgOf(e)); } } };
  function subscribe(f) { subs.add(f); return () => subs.delete(f); }
  // Is this row worth asking about again soon? A stale row is, unless it is in a 429 back-off, or its only fault is a window that reset moments after we last
  // got numbers (asking again would just repeat the answer). A signed-out row waits for the minute poll or a forced refresh (a finished re-login sends one).
  const due = (r) => { const e = api.get(r.id); return r.stale && !r.signedOut && !(e && e.rateLimited && e.backoffUntil > now()) && !(r.windowsReset.length && !r.error && now() - r.at < retryMs); };
  // opts.onlyStale: a quick catch-up poll of the due rows only. Only a full poll moves lastFullAt.
  async function poll(opts = {}) {
    if (inflight) return inflight;
    inflightFull = !opts.onlyStale;
    inflight = (async () => {
      try {
        const only = opts.onlyStale ? new Set(rowsNow(false).filter(due).map((r) => r.id)) : null;
        const before = opts.onlyStale ? JSON.stringify(rowsNow(false)) : "";
        if (!opts.onlyStale) lastFullAt = now();
        if (apiOn) await Promise.all(followed().filter((id) => !only || only.has(id)).map((id) => (id === "glm" ? pollGlm() : pollClaude(id)).catch((e) => { try { failWith(entry(id), "Usage poll failed: " + msgOf(e)); } catch { /* keep going */ } })));
        lastPollAt = now();
        if (!opts.onlyStale || JSON.stringify(rowsNow(false)) !== before) emit();         // a quiet catch-up that changed nothing is not pushed to every screen
      } catch (e) { log("usage poll failed: " + msgOf(e)); }
      finally { inflight = null; inflightFull = false; }
    })();
    return inflight;
  }
  // The login of one account just changed (a re-auth finished): forget what was held against it so the next poll starts clean.
  function loginChanged(account) { const e = api.get(account); if (e) { e.rejectedToken = null; e.signedOut = false; } statusMemo = null; }
  // A manual refresh: a full poll at most once per 15 s; a request that comes sooner re-sends the cached state with a note.
  // opts.force skips that limit (the page sends it once when a re-auth has just finished); opts.account says whose login changed. A back-off still holds.
  function refresh(opts = {}) {
    if (refreshing) return refreshing;
    const t = now();
    // A forced refresh must name an account whose login just changed and is held to once per 5 s per account, so a page cannot use it to hammer the API.
    const acct = opts.account && ids.includes(String(opts.account)) ? String(opts.account) : null;
    if (opts.force && acct && !(forcedAt.get(acct) > t - 5000)) forcedAt.set(acct, t); else opts = { ...opts, force: false };
    if (!opts.force && lastRefreshAt && t - lastRefreshAt < minRefreshMs) {
      const wait = Math.max(1, Math.ceil((minRefreshMs - (t - lastRefreshAt)) / 1000));
      const note = "Just refreshed. Showing the numbers from " + Math.max(0, Math.round((t - (lastPollAt || t)) / 1000)) + " s ago; you can refresh again in " + wait + " s.";
      emit({ note }); return Promise.resolve({ refreshed: false, note, retryInMs: minRefreshMs - (t - lastRefreshAt) });
    }
    if (acct && opts.force) loginChanged(acct);
    refreshing = (async () => {
      try {
        if (inflight && !inflightFull) await inflight;           // a quick stale-only poll is not a refresh: let it finish, then do the full one
        lastRefreshAt = now();                                   // only a full poll counts for the limiter
        await poll();
        return { refreshed: true, note: null };
      } finally { refreshing = null; }
    })();
    return refreshing;
  }
  const retriable = () => rowsNow(false).some(due);
  function schedule() {
    if (!running) return;
    if (timer) clearTimer(timer);
    const toFull = Math.max(0, lastFullAt + intervalMs - now()), delay = retriable() ? Math.min(retryMs, toFull || retryMs) : toFull || intervalMs;
    timer = setTimer(() => { timer = null; void cycle(); }, Math.max(1, delay));
  }
  async function cycle() { await poll({ onlyStale: now() < lastFullAt + intervalMs }); schedule(); }
  function start() { if (running) return; running = true; void poll().then(schedule); }
  function stop() { running = false; if (timer) { clearTimer(timer); timer = null; } }

  return { start, stop, poll, refresh, loginChanged, get, status, windowFor, subscribe, limitPct, _api: api };
}

module.exports = { createUsage, guardPct, suggestSwap, withSuggest, worstPct, DEFAULT_GUARD_PCT, INTERVAL_MS, BACKOFF_MS, STALE_MS, MIN_REFRESH_MS, RETRY_MS };
