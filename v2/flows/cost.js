"use strict";
// What a step has used. While it runs: an estimate from the stream. When it ends: Claude Code's own final figures from the result line, which are totals for
// the whole session, so what the session had before is taken off. A workflow key counts dollars; a provider with prices the person typed counts dollars from
// those prices (never Claude Code's figure); a provider without counts tokens, and its cost is unknown.
// The table below is Claude Code 2.1.357's list prices in US dollars per million tokens (read from its own cost figures for a known usage). It only drives the live
// estimate of a key. A model that is not in it is priced high on purpose, so the limit is reached early rather than late.
const price = (input, output, cacheWrite = input * 1.25, cacheRead = input * 0.1) => ({ input, output, cacheWrite, cacheRead });
const UNKNOWN = price(15, 75);
const CLAUDE = [
  [/fable-5-2/i, price(8, 40, 10, 0.2)], [/fable|mythos/i, price(10, 50)],
  [/opus-5-6/i, price(4, 20, 5, 0.2)], [/opus-(5|4-[5-9])/i, price(5, 25)], [/opus/i, price(15, 75)],
  [/sonnet-5-6/i, price(2, 10, 2.5, 0.1)], [/sonnet/i, price(3, 15)],
  [/haiku-5-5/i, price(0.1, 0.5, 0.125, 0.01)], [/haiku/i, price(1, 5)],
];
const claudePrice = (model) => (CLAUDE.find(([re]) => re.test(String(model || ""))) || [null, UNKNOWN])[1];
const n = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
const KINDS = ["input_tokens", "output_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"];
const tokensOf = (u) => KINDS.reduce((a, k) => a + n(u && u[k]), 0);
const dollarsOf = (u, p) => (n(u.input_tokens) * p.input + n(u.output_tokens) * p.output + n(u.cache_creation_input_tokens) * (p.cacheWrite ?? p.input) + n(u.cache_read_input_tokens) * (p.cacheRead ?? p.input)) / 1e6;

/** Typed prices, or null when they are not both there. */
function cleanPrice(p) {
  const input = Number(p && p.input), output = Number(p && p.output);
  return p && String(p.input) !== "" && String(p.output) !== "" && input >= 0 && output >= 0 && input + output > 0 ? { input, output } : null;
}

/** One go's live meter. kind "key" | "provider". The same message arrives several times (its opening count, then the true one): the highest figure of each
 *  kind is kept. Every message is priced by its own model. */
function createMeter({ kind, price: typed = null }) {
  const byId = new Map(), rows = () => [...byId.values()];
  return {
    add(id, usage, model) {
      if (!usage) return;
      const at = id || String(byId.size), row = byId.get(at) || { usage: {}, model: "" };
      for (const k of KINDS) if (n(usage[k]) > n(row.usage[k])) row.usage[k] = usage[k];
      if (model) row.model = model;
      byId.set(at, row);
    },
    tokens: () => rows().reduce((a, r) => a + tokensOf(r.usage), 0),
    /** dollars so far, or null when they cannot be known */
    dollars() {
      if (kind !== "key" && !typed) return null;
      return rows().reduce((a, r) => a + dollarsOf(r.usage, kind === "key" ? claudePrice(r.model) : typed), 0);
    },
  };
}

/** The session's totals as a result line gives them: { usd, usage }. null when the line carries none. */
function sessionTotals(result) {
  const models = Object.values((result && result.modelUsage) || {});
  if (!models.length) return null;
  const sum = (k) => models.reduce((a, m) => a + n(m[k]), 0);
  return { usd: n(result.total_cost_usd), usage: { input_tokens: sum("inputTokens"), output_tokens: sum("outputTokens"), cache_creation_input_tokens: sum("cacheCreationInputTokens"), cache_read_input_tokens: sum("cacheReadInputTokens") } };
}

/** What this go really used: the session's totals now, less what it had at the last result (`base`) and what was already counted since (`extra`, a go that
 *  ended without a result). Never less than the live meter saw, and never less than the go's own usage in the result line. -> { usd, tokens, base } */
function settle({ kind, price: typed, meter, result, base, extra }) {
  const seen = { usd: meter.dollars() || 0, tokens: meter.tokens() };
  const now = sessionTotals(result), own = (result && result.usage) || {};
  const was = base || { usd: 0, usage: {} }, since = extra || { usd: 0, tokens: 0 };
  let usd = seen.usd, tokens = Math.max(seen.tokens, tokensOf(own));
  if (typed) usd = Math.max(usd, dollarsOf(own, typed));
  if (now) {
    const delta = Object.fromEntries(KINDS.map((k) => [k, Math.max(0, now.usage[k] - n(was.usage[k]))]));
    tokens = Math.max(tokens, tokensOf(delta) - since.tokens);
    if (kind === "key") usd = Math.max(usd, now.usd - was.usd - since.usd);
    else if (typed) usd = Math.max(usd, dollarsOf(delta, typed) - since.usd);
  }
  return { usd, tokens, base: now };
}

module.exports = { createMeter, cleanPrice, sessionTotals, settle, tokensOf, dollarsOf, claudePrice };
