// The one rule of Workflows: an API key or a public provider, never a plan login. Through the real server, with a stand-in claude that records each start.
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const { flowServer, ai, allText, KEY } = require("./helpers/flows");
const RULE = require("../v2/flows/accounts-rule");

test("a plan login, Codex, Copilot, an unknown id and a provider on this computer are refused at start, and nothing is started", async (t) => {
  const s = await flowServer(t);
  const saved = await s.post("/api/v2/custom-providers", { op: "save", provider: { id: "local", label: "Local", baseUrl: "http://127.0.0.1:9/v1", key: "local-key-123456", models: { sonnet: "m" } } });
  assert.equal(saved.json.ok, true, saved.body);      // normal chats may still use it
  for (const [account, why] of [["alpha", /Workflows need an API key/], ["cx", /Workflows need an API key/], ["cop", /Workflows need an API key/], ["nobody", /No account called nobody/], ["local", /this computer or your own network/]]) {
    const def = await s.def([ai(account)]);
    const r = await s.flows({ op: "start", defId: def.id });
    assert.equal(r.status, 400, account + ": " + r.body); assert.match(r.json.error, why, account);
  }
  assert.deepEqual(s.starts(), []);
  assert.deepEqual((await s.state()).runs, []);
});

test("an account changed while the run waits: the next step is refused and no process starts", async (t) => {
  const s = await flowServer(t), key = await s.key();
  const def = await s.def([ai("key:" + key), { kind: "approval" }, ai("key:" + key)]);
  const id = (await s.flows({ op: "start", defId: def.id })).json.run.id;
  const run = await s.until(id, (r) => r.state === "waiting");
  // the run keeps its own copy of the steps: change step three in its record, as an edit of the run would
  const fs = require("fs"), file = path.join(s.data, "flows", "runs", id + ".json"), rec = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(run.wait.kind, "approval");
  rec.steps[2].account = "alpha"; fs.writeFileSync(file, JSON.stringify(rec));
  await s.flows({ op: "approve", id, ask: run.wait.ask });
  const end = await s.until(id, (r) => r.state !== "running");
  assert.equal(end.state, "stopped"); assert.match(end.error, /Workflows need an API key/);
  assert.equal(s.starts().length, 1);
});

test("on a workflow key the same run finishes, and the key is in no answer, record or log", async (t) => {
  const s = await flowServer(t), key = await s.key();
  const def = await s.def([ai("key:" + key, "ECHO_KEY"), { kind: "approval" }, ai("key:" + key)]);
  const id = (await s.flows({ op: "start", defId: def.id })).json.run.id;
  const held = await s.until(id, (r) => r.state === "waiting");
  await s.flows({ op: "approve", id, ask: held.wait.ask });
  const end = await s.until(id, (r) => r.state === "done" || r.state === "failed");
  assert.equal(end.state, "done", end.error);
  const starts = s.starts(); assert.equal(starts.length, 2);
  assert.ok(!starts[0].env.some((n) => ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_SUBPROCESS_ENV_SCRUB"].includes(n)), "the key is not in the environment, and no scrub is asked for");
  assert.ok(starts[0].env.includes("CLAUDE_CODE_API_KEY_HELPER_TTL_MS") && !starts[0].env.includes("CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST"));      // that one makes claude ignore the helper
  assert.ok(!JSON.stringify(starts.map((x) => x.args)).includes(KEY), "the key is not on a command line");
  assert.ok(!JSON.stringify([await s.state(), end]).includes(KEY), "not in an answer");
  assert.ok(!allText(path.join(s.data, "flows")).includes(KEY), "not in a record");
  assert.ok(!allText(path.join(s.data)).replace(require("fs").readFileSync(path.join(s.data, "flow-keys.json"), "utf8"), "").includes(KEY), "not in any other file of the data folder");
  assert.ok(!s.output().includes(KEY), "not in the server's output");
});

test("nothing turns the rule off: the loopback opt-in for chats is not read, a private name is refused, a plan token is refused", async () => {
  const keys = { has: () => false };
  const row = (baseUrl, key = "abcdefgh12345") => ({ get: () => ({ id: "p", label: "P", kind: "api", terminal: { baseUrl, getKey: () => key } }) });
  const env = process.env.BYX_PROVIDER_ALLOW_LOCALHOST; process.env.BYX_PROVIDER_ALLOW_LOCALHOST = "1";
  try {
    for (const url of ["http://127.0.0.1:1/x", "https://localhost/x", "https://192.168.1.4/x", "https://10.0.0.1/", "https://[::1]/"]) assert.equal((await RULE.check("p", { keys, accounts: row(url) })).ok, false, url);
    assert.equal((await RULE.check("p", { keys, accounts: row("https://api.example.com/"), lookup: async () => [{ address: "10.1.2.3", family: 4 }] })).ok, false);
    assert.equal((await RULE.check("p", { keys, accounts: row("https://api.example.com/"), lookup: async () => [{ address: "93.184.216.34", family: 4 }] })).ok, true);
    assert.equal((await RULE.check("p", { keys, accounts: row("https://api.example.com/", ["sk", "ant", "oat01"].join("-") + "-abcdefgh"), lookup: async () => [{ address: "93.184.216.34", family: 4 }] })).ok, false);
  } finally { if (env === undefined) delete process.env.BYX_PROVIDER_ALLOW_LOCALHOST; else process.env.BYX_PROVIDER_ALLOW_LOCALHOST = env; }
});
