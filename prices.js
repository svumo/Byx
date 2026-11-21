"use strict";
// API-equivalent cost of a terminal's tokens, shown as a LOCAL estimate computed from the session transcript. A terminal runs on the user's own
// subscription login, so there is no per-token bill: this is "what the same tokens would cost at API list prices" and is always an estimate.
// The numbers are build-choice defaults (USD per million tokens), NOT a quote: override them without a code change by putting
// { "<family>": { in, out } } in <dataDir>/prices.json. Cache writes count 1.25x the input price and cache reads 0.1x, which is how the API prices them.
// A family can carry its own cache-read multiplier as `cr`. ORDER MATTERS: family() takes the first key the model name contains.
const fs = require("fs");

const DEFAULTS = {
  haiku: { in: 1, out: 5 }, sonnet: { in: 3, out: 15 }, opus: { in: 5, out: 25 }, fable: { in: 5, out: 25 },
};
const CACHE_WRITE = 1.25, CACHE_READ = 0.1;

function loadPrices(file) {
  const out = { ...DEFAULTS };
  if (!file) return out;
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    for (const [k, v] of Object.entries(j || {})) if (v && Number.isFinite(+v.in) && Number.isFinite(+v.out) && +v.in >= 0 && +v.out >= 0) out[String(k).toLowerCase()] = { in: +v.in, out: +v.out };
  } catch { /* no override file: defaults */ }
  return out;
}
// "claude-sonnet-5-5", "opus" -> family key, or null when the model is not a known family
function family(model, prices = DEFAULTS) {
  const m = String(model || "").toLowerCase();
  return Object.keys(prices).find((k) => m.includes(k)) || null;
}
function estimateUsd(usage, model, prices = DEFAULTS) {
  const f = family(model, prices); if (!f || !usage) return { usd: 0, priced: false };
  const p = prices[f], n = (x) => Math.max(0, +x || 0);
  const usd = (n(usage.input) * p.in + n(usage.output) * p.out + n(usage.cacheWrite) * p.in * CACHE_WRITE + n(usage.cacheRead) * p.in * (p.cr != null ? p.cr : CACHE_READ)) / 1e6;
  return { usd: Math.round(usd * 1e6) / 1e6, priced: true };
}
module.exports = { loadPrices, family, estimateUsd, DEFAULTS };
