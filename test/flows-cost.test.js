// The limit: dollars for a key or a provider with typed prices, tokens (and "cost unknown", never 0) for a provider without.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path"), os = require("os");
const { createMeter, cleanPrice } = require("../v2/flows/cost");
const { createStore } = require("../v2/flows/store");
const { createRunner } = require("../v2/flows/runner");
const { AGENT, ai } = require("./helpers/flows");
const { waitFor, sleep } = require("./helpers/server");

test("the price table: each model's own row, the long-prompt price of Haiku 5.5, and 1-hour cache writes at twice the input price", () => {
  const cost = (model, usage) => { const m = createMeter({ kind: "key" }); m.add("a", usage, model); return Math.round(m.dollars() * 1e6) / 1e6; };
  const million = { input_tokens: 1e6, output_tokens: 1e6, cache_creation_input_tokens: 1e6, cache_read_input_tokens: 1e6 };
  for (const [model, want] of [["claude-fable-5-2", 58.2], ["claude-fable-5-1", 72.75], ["claude-fable-5", 73.5], ["claude-opus-5-5", 29.2], ["claude-opus-4-8", 36.75], ["claude-opus-4-1", 110.25],
    ["claude-sonnet-5-5", 14.6], ["claude-sonnet-5", 14.7], ["claude-sonnet-4-6", 22.05], ["claude-haiku-4-5", 7.35]]) assert.equal(cost(model, million), want, model);
  assert.equal(cost("claude-haiku-5-5", { input_tokens: 100000 }), 0.01);
  assert.equal(cost("claude-haiku-5-5", { input_tokens: 1000, cache_read_input_tokens: 100000 }), 0.0055);
  assert.equal(cost("claude-opus-5-6", { cache_creation_input_tokens: 1e6, cache_creation: { ephemeral_1h_input_tokens: 1e6 } }), 8);
});

test("the meter: a message counts once, cached tokens count, no price means no dollar figure", () => {
  const m = createMeter({ kind: "provider" });
  m.add("a", { input_tokens: 5, output_tokens: 1, cache_read_input_tokens: 100 }); m.add("a", { input_tokens: 5, output_tokens: 9, cache_read_input_tokens: 100 });
  assert.equal(m.tokens(), 114); assert.equal(m.dollars(), null);
  const p = createMeter({ kind: "provider", price: cleanPrice({ input: 1, output: 2 }) });
  p.add("a", { input_tokens: 1e6, output_tokens: 1e6 });
  assert.equal(p.dollars(), 3);
  assert.equal(cleanPrice({ input: "", output: 2 }), null);
  const k = createMeter({ kind: "key" }); k.add("a", { input_tokens: 1e6, output_tokens: 0 }, "claude-sonnet-x"); k.add("b", { input_tokens: 1e6, output_tokens: 0 }, "claude-haiku-4-5"); assert.equal(k.dollars(), 4, "each message by its own model");
  const u = createMeter({ kind: "key" }); u.add("a", { input_tokens: 1e6, output_tokens: 0 }, ""); assert.equal(u.dollars(), 15, "an unknown model is priced high, and never throws");
});

for (const [title, prices, unit] of [["no typed prices: the token limit", {}, "tokens"], ["typed prices: the dollar limit", { prov: { input: 3, output: 15 } }, "usd"]]) {
  test(title + " stops the step's process and waits; Add more resumes the same session", async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "byx-flow-cost-"));
    const env = { ...process.env, BYX_CLAUDE_BIN: AGENT, FLOW_AGENT_LOG: path.join(root, "starts.jsonl") };
    const store = createStore({ dir: path.join(root, "flows") }); store.settings.set({ prices });
    const rows = { prov: { id: "prov", label: "Prov", kind: "api", terminal: { baseUrl: "https://api.example.com/", getKey: () => "provider-key-123456", models: { haiku: "m", sonnet: "m", opus: "m" } } } };
    const runner = createRunner({ store, keys: {}, accounts: { get: (id) => rows[id] || null }, lookup: async () => [{ address: "93.184.216.34", family: 4 }], env });
    t.after(async () => { runner.stopAll(); await sleep(100); fs.rmSync(root, { recursive: true, force: true }); });
    const starts = () => fs.readFileSync(env.FLOW_AGENT_LOG, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    store.defs.put({ id: "d-test000001", createdAt: 1, name: "T", project: root, worktree: false, limitUsd: 5, limitTokens: 2000000, steps: [{ id: "a", name: "A", ...ai("prov", "SPEND") }] });
    const { id } = await runner.start({ defId: "d-test000001" });
    const run = await waitFor(() => { const r = store.runs.get(id); return r.state === "waiting" ? r : null; }, 15000);
    assert.equal(run.wait.kind, "limit"); assert.equal(run.wait.unit, unit);
    if (unit === "tokens") { assert.equal(run.unpriced, true); assert.equal(run.spentUsd, 0); assert.equal(run.spentTokens, 4000000); }
    else { assert.equal(run.unpriced, false); assert.equal(run.spentUsd, 36); }
    const [first] = starts(); assert.ok(!first.args.includes("--max-budget-usd"), "claude's own figure is not used for a provider");
    assert.ok(await waitFor(() => { try { process.kill(first.pid, 0); return false; } catch { return true; } }, 10000), "stopped");
    runner.addMore(id, run.wait.ask);
    assert.ok(await waitFor(() => store.runs.get(id).state === "done", 15000), JSON.stringify(store.runs.get(id)));
    assert.equal(starts()[1].args[starts()[1].args.indexOf("--resume") + 1], first.args[first.args.indexOf("--session-id") + 1]);
  });
}
