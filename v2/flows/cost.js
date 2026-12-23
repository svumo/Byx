"use strict";
// What a step has used. While it runs: an estimate from the stream. When it ends: Claude Code's own final figures from the result line, which are totals for
// the whole session, so what the session had before is taken off. A workflow key counts dollars; a provider with prices the person typed counts dollars from
// those prices (never Claude Code's figure); a provider without counts tokens, and its cost is unknown.
// The table below is Anthropic's pricing page as read on 2026-12-23, in US dollars per million tokens: input, output, 5-minute cache write, cache read. A 1-hour
// cache write costs twice the input price. It only drives the live estimate of a key. A model that is not in it is priced high on purpose, so the limit is
// reached early rather than late.
const price = (input, output, cacheWrite = input * 1.25, cacheRead = input * 0.1) => ({ input, output, cacheWrite, cacheRead });
const UNKNOWN = price(15, 75);
// Haiku 5.5 has a second price for a prompt (cache reads and writes included) of more than 100,000 tokens
const HAIKU_55 = { ...price(0.1, 0.5, 0.125, 0.01), over: 100000, long: price(0.5, 2.5, 0.625, 0.05) };
const CLAUDE = [
  [/fable-5-2/i, price(8, 40, 10, 0.2)], [/fable-5-1/i, price(10, 50, 12.5, 0.25)], [/fable|mythos/i, price(10, 50, 12.5, 1)],
  [/opus-5-[56]/i, price(4, 20, 5, 0.2)], [/opus-(5|4-[5-9])/i, price(5, 25)], [/opus/i, price(15, 75)],
  [/sonnet-5-[56]/i, price(2, 10, 2.5, 0.1)], [/sonnet-5/i, price(2, 10, 2.5, 0.2)], [/sonnet/i, price(3, 15)],
  [/haiku-5-5/i, HAIKU_55], [/haiku/i, price(1, 5)],
];
const n = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
const KINDS = ["input_tokens", "output_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"];
const tokensOf = (u) => KINDS.reduce((a, k) => a + n(u && u[k]), 0);
const hourOf = (u) => n(u && u.cache_creation && u.cache_creation.ephemeral_1h_input_tokens);
/** The price of one message: by its model, and for some by the size of its prompt. */
function claudePrice(model, usage = {}) {
  const p = (CLAUDE.find(([re]) => re.test(String(model || ""))) || [null, UNKNOWN])[1];
  return p.over && n(usage.input_tokens) + n(usage.cache_creation_input_tokens) + n(usage.cache_read_input_tokens) > p.over ? p.long : p;
}
function dollarsOf(u, p) {
  const written = n(u.cache_creation_input_tokens), hour = p.cacheWrite == null ? 0 : Math.min(hourOf(u), written);      // typed prices know no cache prices
  return (n(u.input_tokens) * p.input + n(u.output_tokens) * p.output + (written - hour) * (p.cacheWrite ?? p.input) + hour * p.input * 2 + n(u.cache_read_input_tokens) * (p.cacheRead ?? p.input)) / 1e6;
}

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
      if (hourOf(usage) > hourOf(row.usage)) row.usage.cache_creation = { ephemeral_1h_input_tokens: hourOf(usage) };
      if (model) row.model = model;
      byId.set(at, row);
    },
    tokens: () => rows().reduce((a, r) => a + tokensOf(r.usage), 0),
    /** dollars so far, or null when they cannot be known */
    dollars() {
      if (kind !== "key" && !typed) return null;
      return rows().reduce((a, r) => a + dollarsOf(r.usage, kind === "key" ? claudePrice(r.model, r.usage) : typed), 0);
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
