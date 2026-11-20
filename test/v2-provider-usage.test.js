// Copilot and Z.ai (glm) account facts (v2/provider-usage.js) and the text the Accounts screen builds from them (web/src/lib/providerView.js).
// Nothing here touches the network or the real accounts: a fake fetch, a fake token, a fake account table.
const test = require("node:test"), assert = require("node:assert");
const { createProviderUsage, parseCopilot, parseGlm, limitLabel } = require("../v2/provider-usage");
let V;
test.before(async () => { V = await import("../web/src/lib/providerView.js"); });

const COPILOT = { login: "someone", copilot_plan: "business", quota_reset_date_utc: "2026-12-01T00:00:00.000Z", quota_snapshots: { premium_interactions: { unlimited: false, entitlement: 50000, remaining: 22496, percent_remaining: 44.9, credits_used: 27503 }, chat: { unlimited: true } } };
const QUOTA = { code: 200, data: { level: "lite", limits: [
  { type: "TIME_LIMIT", unit: 5, number: 1, usage: 100, currentValue: 2, remaining: 98, percentage: 2, nextResetTime: 1796176819983 },
  { type: "TOKENS_LIMIT", unit: 3, number: 5, percentage: 0 },
  { type: "TOKENS_LIMIT", unit: 6, number: 1, percentage: 19, nextResetTime: 1795312819984 }] } };
const SUBS = { data: [{ status: "EXPIRED", productName: "Old plan" }, { status: "VALID", productName: "GLM Coding Lite" }] };
const TABLE = { ROWS: [
  { id: "spare", kind: "claude" },
  { id: "glm", kind: "glm", terminal: { baseUrl: "https://api.z.ai/api/anthropic", keyEnv: ["ZAI_API_KEY_1", "ZAI_API_KEY"] } },
  { id: "copilot", kind: "copilot" }] };
const reply = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test("parseCopilot: login, plan, premium credits as a percentage used, the reset day; unlimited seats have no percentage", () => {
  assert.deepEqual(parseCopilot(COPILOT), { login: "someone", plan: "business", credits: { unlimited: false, entitlement: 50000, remaining: 22496, usedPct: 55.1, resetAt: Date.parse("2026-12-01T00:00:00.000Z") } });
  const u = parseCopilot({ login: "x", quota_snapshots: { premium_interactions: { unlimited: true, percent_remaining: 100 } } });
  assert.equal(u.credits.unlimited, true); assert.equal(u.credits.usedPct, null);
  assert.equal(parseCopilot({ login: "x" }).credits, null); assert.equal(parseCopilot(null), null); assert.equal(parseCopilot("no"), null);
});

test("parseGlm: the hour and week windows sorted by reset, the monthly tool allowance, the plan from the list (or the level when the list failed)", () => {
  const g = parseGlm(QUOTA, SUBS);
  assert.deepEqual(g.limits.map((l) => [l.label, l.pct]), [["Weekly limit", 19], ["5-hour limit", 0]]);
  assert.deepEqual(g.tools, { used: 2, total: 100, resetAt: 1796176819983 }); assert.equal(g.plan, "GLM Coding Lite");
  assert.equal(parseGlm(QUOTA, null).plan, "GLM Coding Lite", "from the level: lite"); assert.equal(parseGlm({ data: {} }, null), null); assert.equal(parseGlm(null, null), null);
  assert.equal(limitLabel({ unit: 3, number: 1 }), "1-hour limit"); assert.equal(limitLabel({ unit: 9, number: 1 }), "Limit"); assert.equal(limitLabel({ unit: 6, number: 2 }), "2-week limit");
});

test("status: each provider is asked with its own credentials at its own host, the key and token are not in the answer, and the answer is cached for a minute", async () => {
  const calls = []; let t = 1000;
  const fetchFn = async (url, o) => { calls.push([url, o.headers.Authorization]); return url.startsWith("https://api.github.com/") ? reply(COPILOT) : url.endsWith("quota/limit") ? reply(QUOTA) : reply(SUBS); };
  const p = createProviderUsage({ env: { ZAI_API_KEY: "zai-secret" }, fetchFn, token: async () => "gh-secret", now: () => t, accounts: TABLE });
  const r = await p.status();
  assert.deepEqual(Object.keys(r.accounts).sort(), ["copilot", "glm"], "the Claude account is not asked about");
  assert.equal(r.accounts.copilot.ok, true); assert.equal(r.accounts.copilot.via, "gh"); assert.equal(r.accounts.glm.login, "API key");
  assert.ok(calls.some(([u, a]) => u === "https://api.github.com/copilot_internal/user" && a === "token gh-secret"));
  assert.ok(calls.filter(([u]) => u.startsWith("https://api.z.ai/")).every(([, a]) => a === "zai-secret"), "the Z.ai key only goes to Z.ai");
  assert.ok(!JSON.stringify(r).includes("secret"), "no key or token in the answer");
  const n = calls.length; t += 30000; await p.status(); assert.equal(calls.length, n, "cached for a minute");
  t += 40000; await p.status(); assert.ok(calls.length > n, "asked again after a minute"); const m = calls.length; await p.status(true); assert.ok(calls.length > m, "force asks again");
});

test("status: a missing key or sign-in, a rejected one, an unreachable host and an unexpected answer are each one plain sentence", async () => {
  const none = await createProviderUsage({ env: {}, fetchFn: async () => reply({}), token: async () => null, accounts: TABLE }).status(true);
  assert.match(none.accounts.copilot.error, /no GitHub sign-in/); assert.match(none.accounts.glm.error, /no key set/); assert.equal(none.accounts.glm.login, "API key");
  const rejected = await createProviderUsage({ env: { ZAI_API_KEY: "k" }, fetchFn: async () => reply({}, 401), token: async () => "t", accounts: TABLE }).status(true);
  assert.match(rejected.accounts.copilot.error, /GitHub did not accept/); assert.match(rejected.accounts.glm.error, /Z\.ai did not accept/);
  const down = await createProviderUsage({ env: { ZAI_API_KEY: "k" }, fetchFn: async () => { throw new Error("ECONNREFUSED k"); }, token: async () => "t", accounts: TABLE }).status(true);
  assert.match(down.accounts.copilot.error, /could not reach GitHub/); assert.ok(!JSON.stringify(down).includes("ECONNREFUSED"), "no raw error text");
  const odd = await createProviderUsage({ env: { ZAI_API_KEY: "k" }, fetchFn: async () => reply({ unexpected: true }), token: async () => "t", accounts: TABLE }).status(true);
  assert.match(odd.accounts.glm.error, /unexpected/); assert.equal(odd.accounts.copilot.ok, true, "a Copilot answer with no quota still gives the login");
});

test("status: a glm account whose endpoint is not https is refused before any key is sent", async () => {
  const calls = [];
  const bad = { ROWS: [{ id: "glm", kind: "glm", terminal: { baseUrl: "http://api.z.ai/x", keyEnv: ["K"] } }] };
  const r = await createProviderUsage({ env: { K: "secret" }, fetchFn: async (u) => { calls.push(u); return reply({}); }, accounts: bad }).status(true);
  assert.equal(calls.length, 0); assert.match(r.accounts.glm.error, /no valid endpoint/);
});

test("providerView: credits text, the Copilot card facts (GitHub login, plan, credits meter) and the glm card facts (API key, never expires)", () => {
  assert.equal(V.creditsText({ unlimited: false, entitlement: 50000, remaining: 22496 }), "22,496 of 50,000 left"); assert.equal(V.creditsText({ unlimited: true }), "Unlimited"); assert.equal(V.creditsText(null), "");
  const c = V.copilotFacts({ ok: true, login: "someone", plan: "business", credits: { unlimited: false, entitlement: 50000, remaining: 22496, usedPct: 55.1, resetAt: 5 } });
  assert.deepEqual(c, { login: "@someone", plan: "Business", credits: { pct: 55.1, reset: 5, text: "22,496 of 50,000 left" }, unlimited: false, error: "" });
  assert.equal(V.copilotFacts({ ok: false, error: "no GitHub sign-in found" }).error, "no GitHub sign-in found"); assert.equal(V.copilotFacts(undefined).error, "");
  assert.equal(V.copilotFacts({ ok: true, login: "x", credits: { unlimited: true } }).unlimited, true);
  const g = V.glmFacts({ ok: true, plan: "GLM Coding Lite", limits: [{ label: "Weekly limit", pct: 19, resetAt: 7 }, { label: "x", pct: null }], tools: { used: 2, total: 100 } });
  assert.deepEqual(g, { login: "API key", plan: "GLM Coding Lite", error: "", limits: [{ label: "Weekly limit", pct: 19, reset: 7 }], tools: "2 of 100 this month" });
  assert.equal(V.glmFacts(undefined).login, "API key"); assert.equal(V.glmFacts({ ok: false, error: "Z.ai did not accept the sign-in" }).error, "Z.ai did not accept the sign-in");
});

test("wiring: the route exists, the Accounts section loads it at most once a minute and its Refresh forces it, a glm card never shows 'Signed out' or a reauth block", () => {
  const fs = require("fs"), path = require("path"), rd = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  assert.match(rd("v2/index.js"), /api\.get\("\/api\/v2\/providers"/);
  const a = rd("web/src/ui/accounts.js");
  assert.ok(a.includes("Date.now() - provAt < 60000") && a.includes("loadProv(true)") && a.includes("loadProv(false)"));
  assert.ok(a.includes('accountKind(r.id) === "glm") return glmCard(r)') && a.includes("Never (API key)"));
  const glm = a.slice(a.indexOf("function glmCard"), a.indexOf("// GitHub Copilot CLI"));
  assert.ok(!/reauth|Signed out/.test(glm), "an API key is never re-signed in");
});
