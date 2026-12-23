"use strict";
// What a step has used so far. A workflow key: dollars, estimated from the stream and replaced by Claude Code's own figure when the step ends.
// A provider with prices the person typed: dollars from those prices (never Claude Code's figure). A provider without: unknown, counted in tokens.
// Prices are US dollars per million tokens, approximate: the live figure for a key is an estimate and is labelled so on the page.
const CLAUDE = [[/haiku/i, { input: 1, output: 5 }], [/sonnet/i, { input: 3, output: 15 }], [/./, { input: 5, output: 25 }]];
const claudePrice = (model) => { const p = CLAUDE.find(([re]) => re.test(String(model || "")))[1]; return { ...p, cacheWrite: p.input * 1.25, cacheRead: p.input * 0.1 }; };
const n = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
const tokensOf = (u) => n(u.input_tokens) + n(u.output_tokens) + n(u.cache_creation_input_tokens) + n(u.cache_read_input_tokens);
const dollarsOf = (u, p) => (n(u.input_tokens) * p.input + n(u.output_tokens) * p.output + n(u.cache_creation_input_tokens) * (p.cacheWrite ?? p.input) + n(u.cache_read_input_tokens) * (p.cacheRead ?? p.input)) / 1e6;

/** Typed prices, or null when they are not both there. */
function cleanPrice(p) {
  const input = Number(p && p.input), output = Number(p && p.output);
  return p && String(p.input) !== "" && String(p.output) !== "" && input >= 0 && output >= 0 && input + output > 0 ? { input, output } : null;
}

/** One step's meter. kind "key" | "provider". Usage comes once per message id (a later line of the same message replaces the earlier one). */
function createMeter({ kind, price = null }) {
  const byId = new Map(); let model = "";
  const usages = () => [...byId.values()];
  return {
    add(id, usage, m) { if (usage) byId.set(id || String(byId.size), usage); if (m) model = m; },
    tokens: () => usages().reduce((a, u) => a + tokensOf(u), 0),
    /** dollars so far, or null when they cannot be known */
    dollars() {
      const p = kind === "key" ? claudePrice(model) : price;
      return p ? usages().reduce((a, u) => a + dollarsOf(u, p), 0) : null;
    },
  };
}

module.exports = { createMeter, cleanPrice, tokensOf, dollarsOf, claudePrice };
