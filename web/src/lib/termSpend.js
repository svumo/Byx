// What the Context tab says about a chat's usage and cost, from the stats the server sends with the chat (v2/term-spend.js, v2/terminal-bridge.js statsOf).
// Pure, so it is tested in node (test/v2-termspend.test.js). Numbers are the server's; this only words them.

/** 950 -> "950", 12340 -> "12.3k", 123456 -> "123k", 1234567 -> "1.23M". */
export function fmtTokens(n) {
  const v = Math.max(0, Math.round(+n || 0));
  if (v < 1000) return String(v);
  if (v < 1e6) return (v < 1e5 ? (v / 1000).toFixed(1).replace(/\.0$/, "") : String(Math.round(v / 1000))) + "k";
  return (v / 1e6).toFixed(2).replace(/0$/, "").replace(/\.0$/, "") + "M";
}
/** 0 -> "$0.00", 0.004 -> "<$0.01", 1.234 -> "$1.23", 123.4 -> "$123". */
export function fmtUsd(x) {
  const v = Math.max(0, +x || 0);
  if (v === 0) return "$0.00";
  if (v < 0.01) return "<$0.01";
  return "$" + (v >= 100 ? String(Math.round(v)) : v.toFixed(2));
}
const shortModel = (m) => String(m || "").replace(/^claude-/, "").replace(/-(\d)-(\d)$/, " $1.$2").replace(/-/g, " ") || "unknown";

/**
 * stats: doc.stats of the open chat (or null before it has loaded). acct: this account's limit row ({ pct, win }) or null. id: the chat the stats belong to.
 * -> { state: "loading" | "ready", context, tokens, rows, cost, models, notes }
 */
export function usageView(stats, acct, { id = "", statsFor = "" } = {}) {
  if (!stats || (id && statsFor && statsFor !== id)) return { state: "loading", context: null, tokens: null, rows: [], cost: null, models: [], notes: [] };
  const out = { state: "ready", context: null, tokens: null, rows: [], cost: null, models: [], notes: [] };
  if (stats.window) out.context = { pct: stats.pct || 0, text: (stats.pct || 0) + "% · " + fmtTokens(stats.tokens) + " of " + fmtTokens(stats.window) };
  const s = stats.spend;
  if (s && s.messages) {
    out.tokens = fmtTokens(s.tokens.total);
    out.rows = [["Input", s.tokens.input], ["Output", s.tokens.output], ["Cache written", s.tokens.cacheWrite], ["Cache read", s.tokens.cacheRead]].map(([k, v]) => ({ label: k, value: fmtTokens(v) }));
    out.rows.push({ label: "Replies", value: String(s.messages) });
    out.cost = { text: "~" + fmtUsd(s.usd), title: "What these tokens would cost at API list prices" };
    if (s.models.length > 1) out.models = s.models.map((m) => ({ label: shortModel(m.model), value: (m.priced ? "~" + fmtUsd(m.usd) + " · " : "") + fmtTokens(m.tokens.total) + " tokens" }));
    out.notes.push("The cost is what these tokens would cost at API list prices. A chat on a subscription is not billed per token.");
    if (s.unpriced) out.notes.push(fmtTokens(s.unpriced) + " tokens came from a model with no price and are not in the cost.");
  } else if (s && !s.messages) {
    out.tokens = "0"; out.cost = { text: "~$0.00", title: "Nothing used yet" };
  } else if (stats.usd != null) {         // a chat that reports its own cost (Copilot)
    out.cost = { text: (stats.estimated ? "~" : "") + fmtUsd(stats.usd), title: Number(stats.aic || 0).toFixed(2) + " AI credits this session" };
    out.rows.push({ label: "AI credits", value: Number(stats.aic || 0).toFixed(2) });
  }
  if (acct && Number.isFinite(+acct.pct)) out.rows.push({ label: "Account limit", value: Math.round(acct.pct) + "% · " + (acct.win === "7d" ? "7 day" : "5 hour") });
  if (stats.partial) out.notes.push("Only the newest part of a very large session was read, so these totals are low.");
  return out;
}
