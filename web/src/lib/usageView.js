// Pure helpers for showing usage honestly: how old the numbers are, where they came from, and whether to say "Stale" or "Signed out" out loud.
// The server decides what is stale (usage.js: an error, or numbers older than 10 minutes); the page only words it.

/** "just now", "2 min ago", "3 h ago", "2 d ago" for a timestamp in ms; "" when there is none. */
export function ago(ms, now = Date.now()) {
  if (!ms) return "";
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60); if (m < 60) return m + " min ago";
  const hr = Math.round(m / 60); if (hr < 24) return hr + " h ago";
  return Math.round(hr / 24) + " d ago";
}

export const SOURCE_LABEL = { api: "Anthropic usage API", crosstalk: "Crosstalk session records" };
export const sourceLabel = (src, id) => (id === "glm" && src === "api" ? "Z.ai quota API" : SOURCE_LABEL[src] || "no source");

/** "updated 2 min ago · Anthropic usage API", or "never updated" when the account has no numbers at all. */
export function updatedText(row, now = Date.now()) {
  if (!row) return "";
  if (!row.at) return "no numbers yet" + (row.source ? " · " + sourceLabel(row.source, row.id) : "");
  return "updated " + ago(row.at, now) + " · " + sourceLabel(row.source, row.id);
}

/**
 * How loudly an account's usage is to be shown: { level: "ok" | "stale" | "signedout", label, reason }.
 * A signed-out account is never "ok" and never just "stale": it needs the Re-auth button.
 */
export function usageStatus(row) {
  if (!row) return { level: "ok", label: "", reason: "" };
  if (row.signedOut) return { level: "signedout", label: "Signed out", reason: row.error || row.staleReason || "" };
  if (row.stale) return { level: "stale", label: "Stale", reason: row.staleReason || row.error || "" };
  return { level: "ok", label: "", reason: "" };
}

/** The usage_all row for an account (the server's own, with its freshness fields), or null. */
export const usageRowOf = (st, id) => ((st && st.usageAll) || []).find((a) => a && a.id === id) || null;

/** Does this usage row call for the Re-auth button? Only a real sign-out does (the service sets `signedOut` on a missing, expired or rejected login: never on a timeout or a stale number). */
export const needsReauth = (row) => !!(row && row.signedOut);

/** The ids of the accounts among `ids` (all of them when omitted) whose usage row says they are signed out. */
export const signedOutIds = (rows, ids) => (Array.isArray(rows) ? rows : []).filter((r) => r && needsReauth(r) && (!ids || ids.includes(r.id))).map((r) => r.id);
