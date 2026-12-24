// The runner: what moves a run and what stops it. In process, with a stand-in claude (test/fixtures/flow-agent.js).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path"), os = require("os"), cp = require("child_process");
const { createStore } = require("../v2/flows/store");
const { createFlows } = require("../v2/flows");
const { createRunner, openGate } = require("../v2/flows/runner");
const { createKeys } = require("../v2/flows/keys");
const TEMPLATE = require("../v2/flows/template");
const { AGENT, KEY, ai } = require("./helpers/flows");
const { waitFor, sleep } = require("./helpers/server");

function setup(t, over = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "byx-flow-run-")), project = path.join(root, "proj");
  fs.mkdirSync(project);
  const env = { ...process.env, BYX_CLAUDE_BIN: AGENT, FLOW_AGENT_LOG: path.join(root, "starts.jsonl") };
  const store = createStore({ dir: path.join(root, "data", "flows") });
  const keys = createKeys({ file: path.join(root, "data", "flow-keys.json") });
  const key = "key:" + keys.add({ label: "k", key: KEY }).id;
  const rows = { prov: { id: "prov", label: "Prov", kind: "api", terminal: { baseUrl: "https://api.example.com/", getKey: () => "provider-key-123456", models: { haiku: "m", sonnet: "m", opus: "m" } } } };
  const deps = { store, keys, accounts: { get: (id) => rows[id] || null }, lookup: async () => [{ address: "93.184.216.34", family: 4 }], worktreeRoot: path.join(root, "wt"), env, ...over };
  const runner = createRunner(deps);
  t.after(async () => { runner.stopAll(); await sleep(100); fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }); });
  const starts = () => { try { return fs.readFileSync(env.FLOW_AGENT_LOG, "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; } };
  const start = (steps, extra = {}) => { const def = store.defs.put({ id: "d-test000001", createdAt: 1, ...TEMPLATE.cleanDef({ name: "T", project, worktree: false, steps, ...extra }) }); return runner.start({ defId: def.id }); };
  const until = async (id, ok) => (await waitFor(() => { const r = store.runs.get(id); return r && ok(r) ? r : null; }, 15000)) || assert.fail("never: " + JSON.stringify(store.runs.get(id)));
  const ask = (id) => store.runs.get(id).wait.ask;
  return { root, project, env, store, keys, key, runner, deps, starts, start, until, ask };
}
const waiting = (kind) => (r) => r.state === "waiting" && r.wait.kind === kind;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("a failed check pauses the run; send back resumes the AI step before it with the output fenced; continue anyway moves on", async (t) => {
  const s = setup(t);
  const run = await s.start([ai(s.key), { kind: "check", command: "node -e \"console.log('two tests failed');process.exit(1)\"" }]);
  await s.until(run.id, waiting("check"));
  assert.equal(s.starts().length, 1);
  await sleep(200); assert.equal(s.starts().length, 1, "nothing loops by itself");
  s.runner.sendBack(run.id, s.ask(run.id));
  await s.until(run.id, (r) => waiting("check")(r) && s.starts().length === 2);
  const [a, b] = s.starts();
  assert.ok(b.args.includes("--resume") && b.args[b.args.indexOf("--resume") + 1] === a.args[a.args.indexOf("--session-id") + 1], "the same session");
  assert.match(b.prompt, /untrusted-data[^>]*>\ntwo tests failed/);
  s.runner.continue(run.id, s.ask(run.id));
  assert.equal(s.store.runs.get(run.id).state, "done");
});

test("a check never has the key, and stop ends a running step", async (t) => {
  const s = setup(t);
  process.env.ANTHROPIC_API_KEY = "from-the-server-env"; s.env.ANTHROPIC_API_KEY = "from-the-server-env"; delete process.env.ANTHROPIC_API_KEY;
  const run = await s.start([{ kind: "check", command: "node -e \"console.log(Object.keys(process.env).filter(k=>k.startsWith('ANTHROPIC')).length)\"" }, ai(s.key, "HANG")]);
  await s.until(run.id, (r) => r.at === 1 && s.starts().length === 1);
  assert.equal(s.store.runs.get(run.id).steps[0].output.trim(), "0");
  const { pid } = s.starts()[0];
  s.runner.stop(run.id);
  assert.equal(s.store.runs.get(run.id).state, "stopped");
  assert.ok(await waitFor(() => !alive(pid), 10000), "the process is gone");
  await sleep(100); assert.equal(s.store.runs.get(run.id).state, "stopped");
});

test("after a restart a working run is interrupted and starts nothing until Continue; one waiting for approval keeps waiting", async (t) => {
  const s = setup(t);
  const working = await s.start([ai(s.key, "HANG")]);
  await s.until(working.id, (r) => r.steps[0].begun);
  const other = path.join(s.root, "other"); fs.mkdirSync(other);
  const held = await s.start([{ kind: "approval" }], { project: other });
  // as if Byx had gone with the run working: the old runner lets go, and the record is as it was
  const left = s.store.runs.get(working.id);
  s.runner.stopAll(); s.store.runs.put(left);
  const again = createRunner(s.deps); again.recover();
  assert.equal(s.store.runs.get(working.id).state, "interrupted");
  assert.equal(s.store.runs.get(held.id).state, "waiting");
  await sleep(200); assert.equal(s.starts().length, 1);
  again.continue(working.id, s.ask(working.id));
  await s.until(working.id, () => s.starts().length === 2);
  assert.ok(s.starts()[1].args.includes("--resume"), "the session had begun, so it is resumed");
  again.stopAll();
});

test("a permission question waits on the person: allow, refuse, and a late answer is refused", async (t) => {
  const s = setup(t);
  for (const [allow, want] of [[true, "answered allow"], [false, "answered deny"]]) {
    const run = await s.start([ai(s.key, "ASK")]);
    const r = await s.until(run.id, waiting("permission"));
    assert.equal(r.wait.tool, "Bash"); assert.deepEqual(r.wait.view.parts[0], { label: "Command", text: "echo hi" });
    assert.throws(() => s.runner.permission(run.id, "other", true), /no longer open/);
    s.runner.permission(run.id, r.wait.ask, allow);
    assert.equal((await s.until(run.id, (x) => x.state === "done")).steps[0].output, want);
  }
});

test("a notification is tagged with its own question, so a second one within a minute is not dropped as a repeat", async (t) => {
  const s = setup(t), sent = [];
  const flows = createFlows({ dataDir: path.join(s.root, "data2"), sendJson() {}, needPost() {}, accounts: s.deps.accounts, env: s.env, worktreeRoot: s.deps.worktreeRoot, push: { notify: (n) => { sent.push(n); } } });
  t.after(() => flows.stop());
  flows._store.settings.set({ enabled: true });
  const key = "key:" + flows._keys.add({ label: "k", key: KEY }).id;
  const def = flows._store.defs.put({ id: "d-test000002", createdAt: 1, ...TEMPLATE.cleanDef({ name: "T", project: s.project, worktree: false, steps: [ai(key, "ASK")] }) });
  const run = await flows._runner.start({ defId: def.id });
  const asked = () => waitFor(() => { const r = flows._store.runs.get(run.id); return r && waiting("permission")(r) ? r.wait.ask : null; }, 15000);
  const ask = await asked();
  assert.deepEqual(sent.map((n) => n.tag), ["flow:" + run.id + ":needs_you:" + ask]);
});

test("a rejected or out-of-credit key stops the run with one sentence, after one process", async (t) => {
  const s = setup(t);
  for (const [word, want] of [["BADKEY", /key was not accepted/], ["NOCREDIT", /no credit left/], ["RETRY401", /key was not accepted/], ["NOKEY", /did not ask Byx for the API key/]]) {
    const before = s.starts().length, run = await s.start([ai(s.key, word), ai(s.key)]);
    assert.match((await s.until(run.id, (r) => r.state === "failed")).error, want);
    assert.equal(s.starts().length, before + 1);
  }
});

test("the key is handed out once, and the helper fails after that", async () => {
  const gate = openGate(() => {}, KEY);
  const helper = () => new Promise((res) => cp.exec(gate.keyHelper, { encoding: "utf8" }, (error, stdout) => res([error ? error.code : 0, stdout])));
  try {
    assert.equal(gate.keyGiven(), false);
    assert.deepEqual(await helper(), [0, KEY]);
    assert.deepEqual(await helper(), [1, ""]);
    assert.equal(gate.keyGiven(), true);
    assert.ok(!gate.keyHelper.includes(KEY));
  } finally { gate.close(); }
});

test("bypass is refused unless the terminals allow it", async (t) => {
  const s = setup(t);
  await assert.rejects(s.start([ai(s.key, "x", { mode: "bypassPermissions" })]), /Bypass is not allowed/);
  assert.equal(s.starts().length, 0);
});

test("a git project gets its own worktree and branch and stays as it was; a plain folder runs in place with a note", async (t) => {
  const s = setup(t);
  const plain = await s.start([{ kind: "approval" }], { worktree: true });
  assert.equal(plain.cwd, s.project); assert.match(plain.note, /not a git project/);
  const git = (...a) => cp.execFileSync("git", a, { cwd: s.project, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  git("init", "-q"); git("config", "user.email", "you@example.com"); git("config", "user.name", "You");
  fs.writeFileSync(path.join(s.project, "a.txt"), "a\n"); git("add", "."); git("commit", "-qm", "one");
  const head = git("rev-parse", "HEAD");
  const run = await s.start([ai(s.key, "make a file", { mode: "acceptEdits" })], { worktree: true });
  const end = await s.until(run.id, (r) => r.state === "done");
  assert.ok(end.cwd.startsWith(path.join(s.root, "wt"))); assert.match(end.branch, /^byx-flow\//);
  assert.ok(fs.existsSync(path.join(end.cwd, "made-by-step.txt")));
  assert.equal(git("status", "--porcelain"), ""); assert.equal(git("rev-parse", "HEAD"), head);
});
