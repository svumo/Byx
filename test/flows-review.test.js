// Round 1 of review: each finding that does not need the real claude program (test/flows-real-claude.test.js has those).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path"), os = require("os"), cp = require("child_process");
const { createStore } = require("../v2/flows/store");
const { createRunner } = require("../v2/flows/runner");
const { createKeys } = require("../v2/flows/keys");
const TEMPLATE = require("../v2/flows/template");
const STEP = require("../v2/flows/claude-step");
const PROCS = require("../v2/flows/procs");
const WORKTREE = require("../v2/flows/worktree");
const CHECK = require("../v2/flows/check-command");
const { dropKeys, dropLocalProxy } = require("../v2/flows/env");
const { askView } = require("../v2/flows/ask-view");
const { isPlanToken } = require("../v2/flows/plan-token");
const MASK = require("../server/credential-mask");
const { AGENT, KEY, ai } = require("./helpers/flows");
const { waitFor, sleep } = require("./helpers/server");

const tmp = (t) => { const root = fs.mkdtempSync(path.join(os.tmpdir(), "byx-flow-review-")); t.after(() => fs.rmSync(root, { recursive: true, force: true })); return root; };
const alive = (pid) => { try { process.kill(pid, 0); return fs.existsSync("/proc/" + pid) ? !/\) Z /.test(fs.readFileSync("/proc/" + pid + "/stat", "utf8")) : true; } catch { return false; } };

function setup(t, over = {}) {
  const root = tmp(t), project = path.join(root, "proj");
  fs.mkdirSync(project);
  const env = { ...process.env, BYX_CLAUDE_BIN: AGENT, FLOW_AGENT_LOG: path.join(root, "starts.jsonl"), ...over.env };
  const store = createStore({ dir: path.join(root, "data", "flows") });
  const credentials = { get: (n) => (n === "mine" ? { name: "mine", manager: "env", ref: "MY_FLOW_KEY" } : null) };
  const keys = createKeys({ file: path.join(root, "data", "flow-keys.json"), credentials, env });
  const key = "key:" + keys.add({ label: "k", key: KEY }).id;
  const runner = createRunner({ store, keys, accounts: { get: () => null }, env, worktreeRoot: path.join(root, "wt"), ...over.deps });
  t.after(async () => { runner.stopAll(); await sleep(100); });
  const starts = () => { try { return fs.readFileSync(env.FLOW_AGENT_LOG, "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; } };
  let n = 0;
  const define = (steps, extra = {}) => store.defs.put({ id: "d-test00000" + ++n, createdAt: 1, ...TEMPLATE.cleanDef({ name: "T", project, worktree: false, steps, ...extra }) });
  const start = (steps, extra) => runner.start({ defId: define(steps, extra).id });
  const until = async (id, ok) => (await waitFor(() => { const r = store.runs.get(id); return r && ok(r) ? r : null; }, 15000)) || assert.fail("never: " + JSON.stringify(store.runs.get(id)));
  return { root, project, env, store, keys, key, runner, starts, define, start, until };
}
const waiting = (kind) => (r) => r.state === "waiting" && r.wait.kind === kind;

test("a second press on Approve answers nothing, and a second press on Start makes no second run", async (t) => {
  const s = setup(t);
  const run = await s.start([{ kind: "approval" }, { kind: "approval" }]);
  const first = s.store.runs.get(run.id).wait.ask;
  s.runner.approve(run.id, first);
  assert.throws(() => s.runner.approve(run.id, first), /no longer open/);
  assert.equal(s.store.runs.get(run.id).at, 1);
  s.runner.stop(run.id);
  const def = s.define([ai(s.key, "HANG")]);
  const both = await Promise.allSettled([s.runner.start({ defId: def.id }), s.runner.start({ defId: def.id })]);
  assert.deepEqual(both.map((x) => x.status).sort(), ["fulfilled", "rejected"]);
  await assert.rejects(s.runner.start({ defId: def.id }), /already working in this folder/);
});

test("a start that is under way when Workflows go off, or access is cut, starts nothing", async (t) => {
  const s = setup(t);
  const going = s.start([ai(s.key)]);
  s.runner.stopAll();
  await assert.rejects(going, /turned off/);
  await sleep(200);
  assert.deepEqual([s.starts(), s.store.runs.list()], [[], []]);
});

test("Continue after a step was cut off before claude made its session starts it again with the whole prompt", async (t) => {
  const s = setup(t);
  const run = await s.start([ai(s.key, "EARLYHANG please")]);
  await s.until(run.id, () => s.starts().length === 1 && fs.existsSync(path.join(s.project, "began-once")));
  s.runner.stopAll();
  s.runner.continue(run.id, s.store.runs.get(run.id).wait.ask);
  await s.until(run.id, (r) => r.state === "done");
  const again = s.starts()[1];
  assert.ok(!again.args.includes("--resume")); assert.match(again.prompt, /EARLYHANG please/);
});

test("a step that throws before its first answer fails the run with a sentence, never left Running", async (t) => {
  const s = setup(t);
  const real = STEP.projectRules; STEP.projectRules = () => { throw new Error("boom"); }; t.after(() => { STEP.projectRules = real; });
  const run = await s.start([ai(s.key)]);
  assert.match((await s.until(run.id, (r) => r.state === "failed")).error, /could not run: boom/);
});

test("a step refused a tool nobody refused is not called done", async (t) => {
  const s = setup(t);
  const run = await s.start([ai(s.key, "DENIED"), { kind: "approval" }]);
  const held = await s.until(run.id, waiting("denied"));
  assert.equal(held.wait.tools, "Write");
  s.runner.continue(run.id, held.wait.ask);
  await s.until(run.id, waiting("approval"));
});

test("a request too long to show in full cannot be allowed", async (t) => {
  const s = setup(t);
  const run = await s.start([ai(s.key, "LONGASK")]);
  const held = await s.until(run.id, waiting("permission"));
  assert.equal(held.wait.view.cut, true);
  assert.throws(() => s.runner.permission(run.id, held.wait.ask, true), /too long to show/);
  s.runner.permission(run.id, held.wait.ask, false);
  await s.until(run.id, (r) => r.state === "done");
  assert.deepEqual(askView("Edit", { file_path: "a.js", old_string: "1", new_string: "2" }).parts.map((p) => p.label), ["File", "Replace", "With"]);
  assert.equal(askView("WebFetch", { url: "https://example.com" }).type, "json");
});

test("a plan token or a missing value behind a Library credential is refused when the run starts", async (t) => {
  const s = setup(t);
  const ref = "key:" + s.keys.add({ label: "ref", credential: "mine" }).id;
  await assert.rejects(s.start([{ kind: "approval" }, ai(ref)]), /not set/);
  s.env.MY_FLOW_KEY = ["sk", "ant", "oat01"].join("-") + "-abcdefgh12345678";
  await assert.rejects(s.start([{ kind: "approval" }, ai(ref)]), /plan token/);
  assert.deepEqual(s.store.runs.list(), []);
});

test("plan tokens and sign-ins are refused anywhere in a value; API keys of old and new prefixes are not", () => {
  for (const kind of ["oat01", "ort01", "sid01"]) assert.ok(isPlanToken("Bearer " + ["sk", "ant", kind].join("-") + "-abc"), kind);
  for (const kind of ["api03", "usr-01", "next9"]) assert.ok(!isPlanToken(["sk", "ant", kind].join("-") + "-abc"), kind);
});

test("no step or Check finds a workflow key, the variable it is read from, or a local proxy", async (t) => {
  const s = setup(t, { env: { MY_FLOW_KEY: KEY, SOMETHING_ELSE: "x " + KEY, HTTPS_PROXY: "http://127.0.0.1:8080", HTTP_PROXY: "http://proxy.example.com:3128", GH_TOKEN: "gh-made-up" } });
  s.keys.add({ label: "ref", credential: "mine" });
  const run = await s.start([{ kind: "check", command: "node -e \"console.log(JSON.stringify(process.env))\"" }, ai(s.key)]);
  const done = await s.until(run.id, (r) => r.state === "done");
  const seen = JSON.parse(done.steps[0].output);
  for (const name of ["MY_FLOW_KEY", "SOMETHING_ELSE", "HTTPS_PROXY", "GH_TOKEN"]) assert.equal(seen[name], undefined, name);
  assert.equal(seen.HTTP_PROXY, "http://proxy.example.com:3128");
  for (const name of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "COPILOT_HOME"]) assert.deepEqual(fs.readdirSync(seen[name]), [], name + " is a folder of its own, and empty");
  for (const name of ["MY_FLOW_KEY", "SOMETHING_ELSE", "HTTPS_PROXY"]) assert.ok(!s.starts()[0].env.includes(name), name);
  assert.deepEqual(dropKeys({ A: "1", B: KEY }, { names: ["A"], values: [KEY] }), {});
  assert.deepEqual(dropLocalProxy({ all_proxy: "localhost:1", https_proxy: "http://10.0.0.1" }), {});
});

test("a Check that starts an AI tool is refused at save and at run", async (t) => {
  for (const c of ["claude -p hi", "npm ci && npx @openai/codex exec x", "FOO=1 /usr/local/bin/copilot -p x", "cmd /c claude.cmd -p hi", "echo \"$(claude -p hi)\"", "bash -c \"claude -p hi\"", "gh copilot suggest x"]) assert.ok(CHECK.aiToolIn(c), c);
  for (const c of ["npm ci && npm test", "node test/claude.test.js", "pytest -k codex", "git log --grep claude", "echo claude"]) assert.equal(CHECK.aiToolIn(c), "", c);
  assert.throws(() => TEMPLATE.cleanDef({ name: "n", steps: [{ kind: "check", command: "claude -p hi" }] }), /cannot run claude/);
  const s = setup(t);
  const def = s.define([{ kind: "approval" }, { kind: "check", command: "npm test" }]);
  s.store.defs.put({ ...def, steps: [def.steps[0], { ...def.steps[1], command: "codex exec x" }] });
  await assert.rejects(s.runner.start({ defId: def.id }), /cannot run codex/);
});

test("what a key prints as base64 or URL-encoded text is masked too", (t) => {
  setup(t);
  const b64 = Buffer.from(KEY).toString("base64");
  assert.ok(!MASK.mask("a " + b64 + " b " + encodeURIComponent(KEY)).includes(b64.slice(0, 40)));
});

test("a value that cannot be kept as typed is refused, not changed", () => {
  const def = (extra, step = {}) => () => TEMPLATE.cleanDef({ name: "n", steps: [{ ...ai("a"), ...step }], ...extra });
  assert.equal(def({}, { model: "claude-opus-5-6[1m]" })().steps[0].model, "claude-opus-5-6[1m]");
  assert.throws(def({}, { model: "a b" }), /model name/);
  assert.throws(def({ limitUsd: 2000 }), /dollar limit is between/);
  assert.throws(def({ project: "/" + "a".repeat(1200) }), /too long/);
  assert.equal(def({ limitUsd: "" })().limitUsd, 5);
});

test("a Check that leaves something running still ends, and what it left is ended", { skip: process.platform === "win32" && "POSIX process groups" }, async (t) => {
  const s = setup(t);
  const run = await s.start([{ kind: "check", command: "sleep 30 & echo $!" }]);
  const done = await s.until(run.id, (r) => r.state === "done");
  assert.ok(await waitFor(() => !alive(Number(done.steps[0].output.trim())), 5000), "ended with the check");
});

test("a process left by a Byx that was killed is ended at start, only when its number and start time both match", { skip: process.platform === "win32" && "POSIX process groups" }, async (t) => {
  const s = setup(t);
  const child = cp.spawn("sleep", ["30"], { detached: true, stdio: "ignore" }); child.unref(); t.after(() => { try { child.kill("SIGKILL"); } catch { /* gone */ } });
  const gone = () => child.exitCode !== null || child.signalCode !== null;
  const record = (at) => s.store.runs.put({ id: "r-test000001", state: "running", at: 0, steps: [{ kind: "ai", status: "running" }], proc: { pid: child.pid, since: Date.now(), at } });
  record("12345"); s.runner.recover(); await sleep(300);
  assert.ok(!gone(), "another start time: not ours to end");
  record(PROCS.startTime(child.pid)); s.runner.recover();
  assert.ok(await waitFor(gone, 5000));
  assert.equal(s.store.runs.get("r-test000001").state, "interrupted");
});

test("Remove worktree: a status that fails is an error, ignored files are named, a long list says how many more, and a subfolder stays a subfolder", async (t) => {
  const root = tmp(t), repo = path.join(root, "repo"), sub = path.join(repo, "app");
  fs.mkdirSync(sub, { recursive: true });
  const git = (...a) => cp.execFileSync("git", ["-c", "user.name=t", "-c", "user.email=you@example.com", ...a], { cwd: repo, stdio: "pipe" });
  git("init", "-q"); fs.writeFileSync(path.join(sub, "a.txt"), "a\n"); fs.writeFileSync(path.join(repo, ".gitignore"), "*.log\n"); git("add", "."); git("commit", "-qm", "one");
  const where = await WORKTREE.createWorktree(sub, path.join(root, "wt"), "r-subfolder1");
  assert.equal(where.cwd, path.join(where.tree, "app"));
  fs.writeFileSync(path.join(where.tree, "secret.log"), "x");
  const seen = await WORKTREE.changes(where.tree);
  assert.deepEqual(seen.changes, ["!! secret.log"]);
  for (let i = 0; i < 60; i++) fs.writeFileSync(path.join(where.tree, "f" + i), "x");
  const more = await WORKTREE.changes(where.tree);
  assert.deepEqual([more.changes.length, more.more], [50, 11]);
  assert.notEqual(more.sig, seen.sig);
  await assert.rejects(WORKTREE.changes(path.join(root, "nowhere")));
});

test("a saved provider that holds a plan token stays in the list, marked, and gives its key to nothing", (t) => {
  const { createCustomProviders } = require("../v2/custom-providers");
  const file = path.join(tmp(t), "custom-providers.json");
  const plan = ["sk", "ant", "oat01"].join("-") + "-abcdefgh12345678";
  fs.writeFileSync(file, JSON.stringify({ providers: [{ id: "planp", label: "P", baseUrl: "https://api.example.com/", key: plan, models: { sonnet: "m" } }] }));
  let rows = []; const logged = [];
  const providers = createCustomProviders({ file, accounts: { setExtra: (r) => { rows = r; }, isTaken: () => false, get: () => null, ids: () => [] }, log: (m) => logged.push(m) });
  providers.load();
  assert.match(providers.list()[0].notUsable, /plan token/);
  assert.equal(rows[0].terminal.getKey(), null);
  assert.match(logged.join(), /not usable/);
  assert.match(require("../v2/flows/accounts-rule").checkNow("planp", { keys: {}, accounts: { get: () => rows[0] } }).why, /plan token/);
});

test("through the server: a worktree that changed since it was looked at is not removed, and a finished run can be deleted with its folder", async (t) => {
  const { flowServer } = require("./helpers/flows");
  const s = await flowServer(t), key = await s.key();
  const git = (...a) => cp.execFileSync("git", ["-c", "user.name=t", "-c", "user.email=you@example.com", ...a], { cwd: s.project, stdio: "pipe" });
  git("init", "-q"); fs.writeFileSync(path.join(s.project, "a.txt"), "a\n"); git("add", "."); git("commit", "-qm", "one");
  const def = await s.def([ai("key:" + key)]);
  const id = (await s.flows({ op: "start", defId: def.id })).json.run.id;
  const run = await s.until(id, (r) => r.state === "done");
  assert.match((await s.flows({ op: "deleteRun", id })).json.error, /worktree first/);
  const seen = (await s.flows({ op: "worktreeChanges", id })).json;
  fs.writeFileSync(path.join(run.cwd, "late.txt"), "x");
  assert.match((await s.flows({ op: "removeWorktree", id, sig: seen.sig })).json.error, /changed since you looked/);
  const again = (await s.flows({ op: "worktreeChanges", id })).json;
  assert.equal((await s.flows({ op: "removeWorktree", id, sig: again.sig })).json.ok, true);
  assert.equal((await s.flows({ op: "deleteRun", id })).json.ok, true);
  assert.ok(!fs.existsSync(path.join(s.data, "flows", "config", id)) && !fs.existsSync(path.join(s.data, "flows", "runs", id + ".json")));
});
