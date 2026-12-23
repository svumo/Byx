// The Workflows screens' pure parts: routes, the cost words, the account picker and the gate of the sidebar entry.
const test = require("node:test");
const assert = require("node:assert");
const gate = require("./helpers/private-gate.js");

test("the page (ui/flows.js) shows nothing of a private feature, in every gate case", async () => {
  const { createFlowsPage } = await import("../web/src/ui/flows.js");
  for (const [name, ctx] of Object.entries(gate.CTX)) {
    const r = await gate.render(() => createFlowsPage({ bus: { on() {} }, nav() {} }).el, ctx);
    await gate.assertNoTrace(r, "flows page, " + name, ctx);
  }
});

test("routes, the words for cost and state, one press moves every AI step, and the gate is this computer's own", async () => {
  const V = await import("../web/src/lib/flowsView.js"), G = await import("../web/src/lib/group.js"), F = await import("../web/src/lib/features.js"), S = await import("../web/src/lib/settingsNav.js");
  assert.deepEqual(G.parseRoute("#/flows"), { dest: "flows", id: null, draft: false, project: "", sub: "" });
  const run = G.parseRoute("#/flows/run/r-abc");
  assert.deepEqual([run.sub, run.id, G.routeHash(run)], ["run", "r-abc", "#/flows/run/r-abc"]);
  assert.equal(G.parseRoute("#/settings/flows").sub, "flows");
  assert.ok(S.sectionsFor("server").includes("flows") && S.sectionsFor("desktop").includes("flows"));
  assert.equal(V.costText({ unpriced: true, spentUsd: 0, spentTokens: 1500, limitTokens: 2000000, limitUsd: 5 }), "cost unknown: 1,500 tokens of 2,000,000");
  assert.equal(V.costText({ unpriced: false, spentUsd: 1.234, limitUsd: 5 }), "About $1.23 of $5.00");
  const moved = V.moveToAccount({ steps: [{ kind: "ai", account: "claude" }, { kind: "approval" }, { kind: "ai", account: "" }] }, "key:k-1");
  assert.deepEqual(moved.steps.map((s) => s.account), ["key:k-1", undefined, "key:k-1"]);
  assert.deepEqual(V.accountChoices({ keys: [], accounts: [{ id: "a", label: "A", allowed: false }] }).map((c) => c.disabled), [true]);
  assert.equal(F.localFlowsOn({}), false); assert.equal(F.localFlowsOn({ flowsOn: true }), true);
  assert.equal(F.featureOn("workflows", { features: [], mode: "server", linked: false, switchOn: true, flowsOn: true }), false, "a private engine's capability is untouched");
});
