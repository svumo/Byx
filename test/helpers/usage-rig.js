"use strict";
// A usage service (usage.js) over a temp home, a temp Crosstalk folder and a fake Anthropic: no real login, no network.
//   const R = usageRig(t, { spare: { five: 40, seven: 10 }, work: { error: 429 }, personal: { signedOut: true } });
//   await R.svc.poll();  R.svc.get().accounts  R.clock.t += 60000  R.calls (the URLs and tokens the service asked)
// Per account: five / seven (utilization), status (HTTP status to answer, default 200), expired (access token already expired),
// refreshable (default true), signedOut (no credentials file at all).
const fs = require("fs"), os = require("os"), path = require("path");
const ACC = require("../../accounts");
const { createUsage } = require("../../usage");

const FUTURE = () => new Date(Date.now() + 3 * 3600 * 1000).toISOString();

function usageRig(t, spec = {}, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "usg-")); if (t && t.after) t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, "home"), ct = path.join(dir, "ct"); fs.mkdirSync(path.join(ct, "sessions"), { recursive: true }); fs.mkdirSync(path.join(ct, "usage"), { recursive: true });
  const clock = { t: Date.now() }, calls = [], tokens = {};
  const cfg = { ...spec };
  for (const id of Object.keys(cfg)) {
    const a = ACC.get(id); if (!a || !a.configDir || cfg[id].signedOut) continue;
    const d = path.join(home, a.configDir); fs.mkdirSync(d, { recursive: true });
    tokens[id] = "tok-" + id;
    fs.writeFileSync(path.join(d, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: tokens[id], ...(cfg[id].refreshable === false ? {} : { refreshToken: "r-" + id }), expiresAt: clock.t + (cfg[id].expired ? -1000 : 8 * 3600 * 1000), subscriptionType: "max" } }));
  }
  const fakeFetch = async (url, init = {}) => {                                  // a token "tok-<account>" or "tok-<account>-<anything>" belongs to that account
    const auth = (init.headers && init.headers.Authorization) || "", tok = auth.replace(/^Bearer /, ""), m = /^tok-([a-z]+)/.exec(tok), id = m ? m[1] : /z\.ai/.test(url) ? "glm" : null;
    calls.push({ url, id, headers: init.headers });
    const c = (id && cfg[id]) || {}, status = c.status || 200;
    if (opts.fetch) { const r = opts.fetch(url, init, id); if (r) return r; }
    const win = (u) => (u == null ? null : { utilization: u, resets_at: FUTURE() });
    return { status, ok: status >= 200 && status < 300, headers: { get: (k) => (k.toLowerCase() === "retry-after" && c.retryAfter ? String(c.retryAfter) : null) },
      json: async () => (id === "glm" ? { data: { level: "pro", limits: [{ type: "TOKENS_LIMIT", unit: 3, number: 5, percentage: c.five ?? 10, nextResetTime: Date.now() + 3600e3 }] } } : { five_hour: win(c.five), seven_day: win(c.seven) }) };
  };
  const logins = opts.login || (async () => ACC.claudeIds().map((name) => ({ name, loggedIn: !(cfg[name] && cfg[name].signedOut) && (cfg[name] ? true : false), email: null })));
  const svc = createUsage({ home, env: { ...(opts.env || {}) }, crosstalkDir: ct, fetch: fakeFetch, now: () => clock.t, login: logins, setTimer: opts.setTimer || (() => ({})), clearTimer: () => {}, ...(opts.svc || {}) });
  // A Crosstalk session record, the way Crosstalk writes it: { profile, usage: { kind, percent, resetsAt }, seenAt }
  const record = (account, usage, extra = {}) => { const sid = "00000000-0000-4000-8000-" + String(Math.floor(Math.random() * 1e12)).padStart(12, "0"); fs.writeFileSync(path.join(ct, "sessions", sid + ".json"), JSON.stringify({ id: sid, profile: ACC.profile(account), usage: { kind: "five_hour", resetsAt: FUTURE(), ...usage }, seenAt: clock.t, ...extra })); return sid; };
  const flag = (account, f) => fs.writeFileSync(path.join(ct, "usage", ACC.profile(account) + ".json"), JSON.stringify({ profile: ACC.profile(account), kind: "five_hour", resetsAt: FUTURE(), at: clock.t, ...f }));
  const row = (id) => svc.get().accounts.find((a) => a.id === id);
  return { svc, dir, home, ct, clock, calls, record, flag, row, cfg, FUTURE };
}

module.exports = { usageRig, FUTURE };
