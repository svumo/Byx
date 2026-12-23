// /api/v2/flows through the real server: the switch, who may change things, and where a key never shows.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path");
const { flowServer, ai, KEY } = require("./helpers/flows");

test("off by default: nothing can be saved or started, and nothing is listed", async (t) => {
  const s = await flowServer(t, { on: false });
  const state = await s.state();
  assert.equal(state.enabled, false); assert.deepEqual(state.defs, []); assert.deepEqual(state.accounts, []);
  for (const op of ["start", "continue", "approve", "save"]) {
    const r = await s.flows({ op, id: "r-abcdefgh", defId: "d-abcdefgh" });
    assert.equal(r.status, 400, op); assert.match(r.json.error, /Workflows are off/, op);
  }
  assert.equal((await s.flows({ op: "nope" })).status, 400);
});

test("on: one example to start from; a change without the write headers is refused", async (t) => {
  const s = await flowServer(t);
  const state = await s.state();
  assert.equal(state.defs.length, 1);
  assert.deepEqual(state.defs[0].steps.map((x) => x.kind), ["ai", "approval", "ai", "check"]);
  const r = await s.req("POST", "/api/v2/flows", { "content-type": "application/json" }, JSON.stringify({ op: "enable", on: false }));
  assert.equal(r.status, 403);
  assert.equal((await s.state()).enabled, true);
});

test("a workflow key is never an account for chats, is not in the audit log, and a plan token is no provider key", async (t) => {
  const s = await flowServer(t), key = await s.key();
  const def = await s.def([ai("key:" + key)]);
  const id = (await s.flows({ op: "start", defId: def.id })).json.run.id;
  await s.until(id, (r) => r.state === "done");
  const accounts = (await s.req("GET", "/api/v2/accounts")).body;
  assert.ok(!accounts.includes(key) && !accounts.includes("Test key"));
  const audit = path.join(s.data, "audit.jsonl");
  const log = fs.readFileSync(audit, "utf8");
  assert.match(log, /Workflow API key added/); assert.match(log, /Workflow run started/); assert.ok(!log.includes(KEY));
  const plan = ["sk", "ant", "oat01"].join("-") + "-abcdefgh12345678";
  const r = await s.post("/api/v2/custom-providers", { op: "save", provider: { id: "planp", label: "P", baseUrl: "https://93.184.216.34/v1", key: plan, models: { sonnet: "m" } } });
  assert.equal(r.json.ok, false); assert.match(r.json.error, /plan token/);
});
