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
// ---- the account's usage windows (one meter row each: "5h 42% · resets 14:00")
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const hhmm = (d) => String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
/** When a window resets, short and in local time: "14:00" within a day, "Tue 14:00" within a week, "3 Dec" after that; "" when not known. */
export function resetText(ms, now = Date.now()) {
  if (!ms || !Number.isFinite(+ms)) return "";
  const d = new Date(+ms), left = +ms - now;
  if (left < 24 * 3600e3) return hhmm(d);
  if (left < 7 * 24 * 3600e3) return DAYS[d.getDay()] + " " + hhmm(d);
  return d.getDate() + " " + MONTHS[d.getMonth()];
}
/** A window's length as a short label: 300 min -> "5h", 10080 -> "Weekly", 1440 -> "1d", 90 -> "90m"; not known -> the fallback. */
export function windowLabel(minutes, fallback = "Limit") {
  const m = Math.round(+minutes || 0);
  if (!m) return fallback;
  if (m === 10080) return "Weekly";
  if (m % 1440 === 0) return m / 1440 + "d";
  if (m % 60 === 0) return m / 60 + "h";
  return m + "m";
}
/**
 * One meter row: { label, pct, text, title }. text is "42% · resets 14:00"; a window whose reset time has already passed says so instead of a clock, because the number
 * is from before it reset (a Codex chat's numbers are from its last reply, which can be hours old).
 */
export function limitRow(label, pct, resetAt, { now = Date.now(), title = "" } = {}) {
  const p = Math.max(0, Math.min(100, Math.round(+pct || 0)));
  const passed = resetAt && +resetAt <= now, when = passed ? "" : resetText(resetAt, now);
  return { label, pct: p, text: p + "%" + (passed ? " · has reset since" : when ? " · resets " + when : ""), title };
}
/** A Codex chat's rate-limit windows from its own transcript (stats.limits, src/terminals/transcript/codex.ts): shortest window first. */
export function codexLimits(limits, now = Date.now()) {
  if (!Array.isArray(limits)) return [];
  return limits.filter((l) => l && Number.isFinite(+l.pct)).sort((a, b) => (+a.minutes || Infinity) - (+b.minutes || Infinity))
    .map((l) => limitRow(windowLabel(l.minutes, l.key === "secondary" ? "Long" : "Short"), l.pct, l.resetAt, { now, title: "Codex rate limit, as OpenAI reported it with this chat's last reply" + (l.at ? " (as of " + hhmm(new Date(+l.at)) + ")" : "") }));
}

const shortModel = (m) => String(m || "").replace(/^claude-/, "").replace(/-(\d)-(\d)$/, " $1.$2").replace(/-/g, " ") || "unknown";

/**
 * stats: doc.stats of the open chat (or null before it has loaded). id: the chat the stats belong to. now: the clock, for the reset times (tests pass it).
 * -> { state: "loading" | "ready", context, limits, tokens, rows, cost, models, notes }
 * limits: the account's usage windows as meter rows ([{ label, pct, text, title }]). The public build polls no account (spec 4), so only what the chat's own transcript carries
 * is here: a Codex chat's rate limits. Everything else has none.
 */
export function usageView(stats, { id = "", statsFor = "", now = Date.now() } = {}) {
  if (!stats || (id && statsFor && statsFor !== id)) return { state: "loading", context: null, limits: [], tokens: null, rows: [], cost: null, models: [], notes: [] };
  const out = { state: "ready", context: null, limits: codexLimits(stats.limits, now), tokens: null, rows: [], cost: null, models: [], notes: [] };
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
  }
  if (stats.partial) out.notes.push("Only the newest part of a very large session was read, so these totals are low.");
  return out;
}
