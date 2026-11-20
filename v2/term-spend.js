"use strict";
// What a terminal has used so far: tokens by kind and an API-equivalent cost, from the chat's items (the assistant messages carry the usage Claude Code wrote
// to the session file, once per message). The whole session is counted, including everything before a compaction or a move to another account and the work
// sub-agents did. A chat on a subscription is not billed per token: the dollar figure is "what the same tokens would cost at API list prices" (workflow/prices.js),
// always an estimate, and a model with no price is counted in tokens only (`unpriced`).
const { family, estimateUsd } = require("../workflow/prices");

const KINDS = ["input", "output", "cacheWrite", "cacheRead"];
const n = (x) => (Number.isFinite(+x) && +x > 0 ? Math.round(+x) : 0);
const sum = (t) => t.input + t.output + t.cacheWrite + t.cacheRead;

/** items: a terminal's chat items. prices: workflow/prices.js (loadPrices). -> { messages, tokens: { input, output, cacheWrite, cacheRead, total }, usd, estimated, unpriced, models: [{ model, messages, tokens, usd, priced }] } */
function spendOf(items, prices) {
  const by = new Map(), total = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
  let messages = 0;
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || it.type !== "message" || it.role !== "assistant" || !it.usage) continue;
    const u = {}; for (const k of KINDS) u[k] = n(it.usage[k]);
    if (!sum(u)) continue;
    messages++;
    const model = String(it.model || "unknown").slice(0, 80);
    let m = by.get(model); if (!m) by.set(model, m = { model, messages: 0, tokens: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 } });
    m.messages++; for (const k of KINDS) { m.tokens[k] += u[k]; total[k] += u[k]; }
  }
  let usd = 0, unpriced = 0;
  const models = [...by.values()].map((m) => {
    const e = estimateUsd(m.tokens, m.model, prices);
    if (e.priced) usd += e.usd; else unpriced += sum(m.tokens);
    return { model: m.model, family: family(m.model, prices), messages: m.messages, tokens: { ...m.tokens, total: sum(m.tokens) }, usd: e.priced ? e.usd : null, priced: e.priced };
  }).sort((a, b) => b.tokens.total - a.tokens.total);
  return { messages, tokens: { ...total, total: sum(total) }, usd: Math.round(usd * 1e4) / 1e4, estimated: true, unpriced, models };
}

module.exports = { spendOf };
