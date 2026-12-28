// What a terminal has used so far, from its chat items (v2/term-spend.js) and how the bridge sends it.
const test = require("node:test"), assert = require("node:assert");
const fs = require("fs"), path = require("path");
const { spendOf } = require("../v2/term-spend");
const { DEFAULTS } = require("../server/prices");

const msg = (id, model, usage, extra) => ({ type: "message", role: "assistant", id, model, usage, ...(extra || {}) });

test("spendOf: tokens by kind, the API-equivalent cost, each model on its own row, the biggest first", () => {
  const items = [
    { type: "message", role: "user", id: "u1", blocks: [] },
    msg("a1", "claude-sonnet-5-5", { input: 1000, output: 500, cacheWrite: 2000, cacheRead: 10000 }),
    msg("a2", "claude-sonnet-5-5", { input: 200, output: 100, cacheWrite: 0, cacheRead: 12000 }, { sidechain: true }),
    msg("a3", "claude-opus-5-5", { input: 10, output: 20, cacheWrite: 0, cacheRead: 0 }),
  ];
  const s = spendOf(items, DEFAULTS);
  assert.equal(s.messages, 3); assert.deepEqual(s.tokens, { input: 1210, output: 620, cacheWrite: 2000, cacheRead: 22000, total: 25830 });
  assert.deepEqual(s.models.map((m) => m.model), ["claude-sonnet-5-5", "claude-opus-5-5"]); assert.equal(s.models[0].messages, 2);
  // sonnet: in 3, out 15, cache write 1.25x, cache read 0.1x (per million). 1200 in, 600 out, 2000 cw, 22000 cr
  const sonnet = (1200 * 3 + 600 * 15 + 2000 * 3 * 1.25 + 22000 * 3 * 0.1) / 1e6, opus = (10 * 5 + 20 * 25) / 1e6;
  assert.ok(Math.abs(s.models[0].usd - sonnet) < 1e-6, "sonnet " + s.models[0].usd + " vs " + sonnet); assert.ok(Math.abs(s.usd - (sonnet + opus)) < 1e-4);
  assert.equal(s.estimated, true); assert.equal(s.unpriced, 0);
});

test("spendOf: a model with no price counts in tokens but not in dollars; nothing breaks on odd input", () => {
  const s = spendOf([msg("a1", "some-other-model", { input: 100, output: 50, cacheWrite: 0, cacheRead: 0 }), msg("a2", "claude-haiku-5-5", { input: 1000000, output: 0, cacheWrite: 0, cacheRead: 0 })], DEFAULTS);
  assert.equal(s.unpriced, 150); assert.equal(s.models.find((m) => m.model === "some-other-model").usd, null); assert.equal(s.usd, 1, "one million haiku input tokens at $1");
  for (const bad of [null, undefined, "x", [], [null, {}, { type: "message", role: "assistant" }, msg("z", "claude-haiku-5-5", { input: -5, output: "x" })]]) { const r = spendOf(bad, DEFAULTS); assert.deepEqual([r.messages, r.usd, r.tokens.total], [0, 0, 0]); }
});

test("the bridge sends the spend with a snapshot and with every items update, for Claude terminals; the page keeps the newest", () => {
  const b = fs.readFileSync(path.join(__dirname, "..", "v2", "terminal-bridge.js"), "utf8");
  assert.match(b, /require\("\.\/term-spend"\)/); assert.match(b, /loadPrices\(path\.join\(dataDir, "prices\.json"\)\)/, "the same price override file the workflow ledger reads");
  assert.ok(b.includes("stats: statsOf(w)") && b.includes("{ type: \"v2_term_items\", id: w.id, upserts: items, stats: statsOf(w), ...(moved ? { queue } : {}) }"), "items updates carry fresh stats");
});

test("the Context tab's words: tokens and dollars are short and honest, an estimate says so, a missing price and a partial read are said", async () => {
  const V = await import("../web/src/lib/termSpend.js");
  assert.deepEqual([0, 950, 12340, 99999, 123456, 1234567, 12000000].map(V.fmtTokens), ["0", "950", "12.3k", "100.0k".replace(".0", ""), "123k", "1.23M", "12M"]);
  assert.deepEqual([0, 0.004, 0.01, 1.234, 99.999, 123.4, NaN].map(V.fmtUsd), ["$0.00", "<$0.01", "$0.01", "$1.23", "$100.00", "$123", "$0.00"]);
  assert.equal(V.usageView(null).state, "loading"); assert.equal(V.usageView({ window: 200000 }, { id: "t1", statsFor: "t2" }).state, "loading", "another chat's numbers are never shown");
  const items = [{ type: "message", role: "assistant", id: "a", model: "claude-sonnet-5-5", usage: { input: 1000, output: 500, cacheWrite: 0, cacheRead: 9000 } }, { type: "message", role: "assistant", id: "b", model: "claude-opus-5-5", usage: { input: 10, output: 10, cacheWrite: 0, cacheRead: 0 } }];
  const stats = { tokens: 10000, window: 200000, pct: 5, spend: spendOf(items, DEFAULTS), partial: true };
  const v = V.usageView(stats, { id: "t1", statsFor: "t1" });
  assert.equal(v.state, "ready"); assert.equal(v.context.text, "5% · 10k of 200k"); assert.match(v.cost.text, /^~\$0\.0\d$/); assert.equal(v.tokens, "10.5k");
  assert.deepEqual(v.rows.map((r) => r.label), ["Input", "Output", "Cache written", "Cache read", "Replies"]);
  assert.equal(v.models.length, 2); assert.ok(v.notes.some((n) => /API list prices/.test(n)) && v.notes.some((n) => /newest part/.test(n)), v.notes.join("|"));
  const noPrice = V.usageView({ window: 1000, tokens: 1, pct: 0, spend: spendOf([msg("a", "mystery", { input: 100, output: 0, cacheWrite: 0, cacheRead: 0 })], DEFAULTS) });
  assert.ok(noPrice.notes.some((n) => /no price/.test(n))); assert.equal(V.usageView({ window: 1000, tokens: 0, pct: 0, spend: spendOf([], DEFAULTS) }).cost.text, "~$0.00");
});

test("the account's usage windows: one short meter row each (\"5h 42% · resets 14:00\"), shortest first; public shows only what the chat's transcript carries (Codex)", async () => {
  const V = await import("../web/src/lib/termSpend.js");
  const now = new Date(2026, 10, 30, 10, 0).getTime();          // local time: the reset clock is the reader's own
  assert.equal(V.resetText(new Date(2026, 10, 30, 14, 0).getTime(), now), "14:00");
  assert.equal(V.resetText(new Date(2026, 11, 2, 9, 5).getTime(), now), "Wed 09:05");
  assert.equal(V.resetText(new Date(2026, 11, 12).getTime(), now), "12 Dec"); assert.equal(V.resetText(0, now), "");
  assert.deepEqual([300, 10080, 1440, 90, 0, null].map((m) => V.windowLabel(m)), ["5h", "Weekly", "1d", "90m", "Limit", "Limit"]);
  assert.equal(V.limitRow("5h", 41.6, new Date(2026, 10, 30, 14, 0).getTime(), { now }).text, "42% · resets 14:00");
  assert.equal(V.limitRow("5h", 80, now - 1000, { now }).text, "80% · has reset since", "a number from before its reset says so");
  assert.equal(V.limitRow("x", 150, null, { now }).text, "100%");
  const limits = [{ key: "secondary", minutes: 10080, pct: 7, resetAt: new Date(2026, 11, 3, 8, 0).getTime() }, { key: "primary", minutes: 300, pct: 42, resetAt: new Date(2026, 10, 30, 14, 0).getTime() }];
  const v = V.usageView({ tokens: 10, window: 100, pct: 10, limits }, { now });
  assert.deepEqual(v.limits.map((l) => [l.label, l.pct, l.text]), [["5h", 42, "42% · resets 14:00"], ["Weekly", 7, "7% · resets Thu 08:00"]]);
  assert.match(v.limits[0].title, /Codex rate limit/);
  assert.deepEqual(V.usageView({ tokens: 10, window: 100, pct: 10 }, { now }).limits, [], "no transcript windows: nothing (public Byx polls no account, spec 4)");
  assert.deepEqual(V.usageView(null).limits, []);
  const tc = fs.readFileSync(path.join(__dirname, "..", "web/src/ui/overview.js"), "utf8");
  assert.ok(tc.includes("limitTiles(v.limits)"), "the Overview tab draws a tile per window");
});

test("the panel and the chat view are wired: the stats ride with every items update into the store, the Context tab reads them", () => {
  const rd = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const tv = require("./helpers/web-src").viewSource("termView"), app = rd("web/src/app.js"), pn = rd("web/src/ui/panel.js") + rd("web/src/ui/tabContent.js") + rd("web/src/ui/overview.js");
  assert.ok(tv.includes("setStats(curId, doc.stats)")); assert.ok(tv.includes("stats: m.stats || doc.stats"));
  assert.ok(app.includes("store.set({ termStats: { id, stats } })") && app.includes("if (k !== lastStats)"), "an update that changed nothing does not redraw the app");
  assert.ok(pn.includes("overview.render(body, st, session, td)") && pn.includes("usageView(ts ? ts.stats : null"));
});
