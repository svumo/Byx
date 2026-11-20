// What the Accounts screen says about the accounts that are not a Claude subscription (GitHub Copilot, Z.ai glm): pure text helpers over the rows
// GET /api/v2/providers returns (v2/provider-usage.js), so they are tested without a browser (test/v2-provider-view.test.js).
const fmt = (n) => (typeof n === "number" && Number.isFinite(n) ? Math.round(n).toLocaleString("en-US") : "");
const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : "");

/** "22,496 of 50,000 left" / "Unlimited" / "". */
export function creditsText(c) {
  if (!c) return "";
  if (c.unlimited) return "Unlimited";
  return c.entitlement ? fmt(c.remaining) + " of " + fmt(c.entitlement) + " left" : "";
}
/** The Copilot card's facts: { login, plan, credits: { pct, reset, text }|null, error }. The login is the GitHub account's name (GitHub gives no email for it). */
export function copilotFacts(row) {
  if (!row) return { login: "", plan: "", credits: null, error: "" };
  if (!row.ok) return { login: "", plan: "", credits: null, error: row.error || "no data" };
  const c = row.credits;
  return { login: row.login ? "@" + row.login : "", plan: cap(row.plan), credits: c && !c.unlimited && c.usedPct != null ? { pct: c.usedPct, reset: c.resetAt, text: creditsText(c) } : null, unlimited: !!(c && c.unlimited), error: "" };
}
/** The glm card's facts: an API key has no email and does not expire, so the login is the word "API key". limits: [{ label, pct, reset }]; tools: "2 of 100 this month". */
export function glmFacts(row) {
  if (!row) return { login: "API key", plan: "", limits: [], tools: "", error: "" };
  if (!row.ok) return { login: "API key", plan: "", limits: [], tools: "", error: row.error || "no data" };
  const t = row.tools;
  return {
    login: "API key", plan: row.plan || "", error: "",
    limits: (row.limits || []).filter((l) => l.pct != null).map((l) => ({ label: l.label, pct: l.pct, reset: l.resetAt })),
    tools: t && t.total ? fmt(t.used || 0) + " of " + fmt(t.total) + " this month" : "",
  };
}
