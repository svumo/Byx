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
const MANAGED = require("../v2/flows/managed");
const { dropKeys, dropLocalProxy } = require("../v2/flows/env");
const { askView } = require("../v2/flows/ask-view");
const { isPlanToken } = require("../v2/flows/plan-token");
const MASK = require("../server/credential-mask");
const { AGENT, KEY, ai } = require("./helpers/flows");
const { waitFor, sleep } = require("./helpers/server");

// Windows lets a folder go a moment after the process in it has ended
const drop = (root) => fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
const tmp = (t, stop = async () => {}) => { const root = fs.mkdtempSync(path.join(os.tmpdir(), "byx-flow-review-")); t.after(async () => { await stop(); drop(root); }); return root; };
const alive = (pid) => { try { process.kill(pid, 0); return fs.existsSync("/proc/" + pid) ? !/\) Z /.test(fs.readFileSync("/proc/" + pid + "/stat", "utf8")) : true; } catch { return false; } };

function setup(t, over = {}) {
  let runner = null, starts = () => [];
  // one hook, in this order: stop, wait for the processes to be gone, then remove their folder
  const root = tmp(t, async () => { if (runner) runner.stopAll(); await waitFor(() => starts().every((x) => !alive(x.pid)), 10000); await sleep(100); }), project = path.join(root, "proj");
  fs.mkdirSync(project);
  const env = { ...process.env, BYX_CLAUDE_BIN: AGENT, FLOW_AGENT_LOG: path.join(root, "starts.jsonl"), ...over.env };
  const store = createStore({ dir: path.join(root, "data", "flows") });
  const credentials = { get: (n) => (n === "mine" ? { name: "mine", manager: "env", ref: "MY_FLOW_KEY" } : null) };
  const keys = createKeys({ file: path.join(root, "data", "flow-keys.json"), credentials, env });
  const key = "key:" + keys.add({ label: "k", key: KEY }).id;
  // managed settings come from a folder of the test's own, never from this computer's
  const etc = path.join(root, "etc");
  fs.mkdirSync(etc);
  const managed = () => MANAGED.problem({ platform: "linux", dirs: [etc] });
  runner = createRunner({ store, keys, accounts: { get: () => null }, env, managed, worktreeRoot: path.join(root, "wt"), ...over.deps });
  starts = () => { try { return fs.readFileSync(env.FLOW_AGENT_LOG, "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; } };
  let n = 0;
  const define = (steps, extra = {}) => store.defs.put({ id: "d-test00000" + ++n, createdAt: 1, ...TEMPLATE.cleanDef({ name: "T", project, worktree: false, steps, ...extra }) });
  const start = (steps, extra) => runner.start({ defId: define(steps, extra).id });
  const until = async (id, ok) => (await waitFor(() => { const r = store.runs.get(id); return r && ok(r) ? r : null; }, 15000)) || assert.fail("never: " + JSON.stringify(store.runs.get(id)));
  return { root, etc, project, env, store, keys, key, runner, starts, define, start, until };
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
  s.runner.stopAll();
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
  for (const c of ["env -u X claude", "timeout -s KILL 60 claude", "sudo -u me claude", "! claude", ">out.txt claude", "> out.txt claude -p x", "start \"\" claude", "env /usr/bin/claude", "npm x claude 2>&1", "echo \"a `claude -p hi`\"", "claude -p hi", "npm ci && npx @openai/codex exec x", "FOO=1 /usr/local/bin/copilot -p x", "cmd /c claude.cmd -p hi", "echo \"$(claude -p hi)\"", "bash -c \"claude -p hi\"", "gh copilot suggest x", "start /wait claude", "cmd /v:on /c claude"]) assert.ok(CHECK.aiToolIn(c), c);
  for (const c of ["grep -qE \"claude|codex\" README.md", "echo \"uses claude & codex\"", "pnpm --filter copilot test", "npm --prefix claude test", "npm -w codex test", "command -v claude", "echo 'a; claude'", "npm ci && npm test", "node test/claude.test.js", "pytest -k codex", "git log --grep claude", "echo claude", "bun --filter copilot test", "bun --cwd claude test"]) assert.equal(CHECK.aiToolIn(c), "", c);
  const began = Date.now(); CHECK.aiToolIn('echo "' + "$(".repeat(40) + ")".repeat(40) + '"'); assert.ok(Date.now() - began < 1000, "deep nesting does not hang");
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

test("a Check that leaves something running still ends, and what it left is ended", async (t) => {
  const s = setup(t);
  const command = process.platform === "win32" ? "start /b node -e \"console.log(process.pid);setTimeout(()=>{},30000)\"" : "sleep 30 & echo $!";
  const run = await s.start([{ kind: "check", command }]);
  const done = await s.until(run.id, (r) => r.state === "done");
  const left = Number(done.steps[0].output.trim());
  assert.ok(left > 1, done.steps[0].output);
  assert.ok(await waitFor(() => !alive(left), 20000), "ended with the check");
});

test("Windows clean-up chooses only what a child of Byx left: not a stranger under a number that was used again", () => {
  const p = (pid, ppid, created) => ({ pid, ppid, created }), at = { root: 100, since: 10000, exitedAt: 20000, self: 1 };
  // the root's number now belongs to someone else: nothing is ended, whenever their children were made
  assert.deepEqual(PROCS.chooseLeft([p(100, 4, 30000), p(101, 100, 31000), p(102, 100, 15000)], at), []);
  // the root is gone: only children made while it ran, and what they started
  assert.deepEqual(PROCS.chooseLeft([p(200, 100, 12000), p(201, 200, 25000), p(300, 100, 25000), p(301, 100, 5000)], at), [200, 201]);
  // a child's number that was used again: what carries it as parent but is older belonged to the earlier holder
  assert.deepEqual(PROCS.chooseLeft([p(200, 100, 15000), p(400, 200, 11000), p(401, 400, 16000)], at), [200]);
  // still running (Stop, or a leftover found at start)
  assert.deepEqual(PROCS.chooseLeft([p(100, 4, 10001), p(200, 100, 25000)], { ...at, exitedAt: null }), [200]);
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

test("base64 of text around a key is masked wherever the key starts", (t) => {
  setup(t);
  for (const before of ["", "x", "xy"]) {
    const whole = Buffer.from(before + KEY + " and more").toString("base64"), middle = Buffer.from(before + KEY).toString("base64").slice(8, -8);
    assert.ok(!MASK.mask(whole).includes(middle), "offset " + before.length);
  }
});

test("a password manager is asked only for the key a step runs on; other keys are dropped by variable name", async (t) => {
  const root = tmp(t); let asked = 0;
  const keys = createKeys({ file: path.join(root, "k.json"), credentials: { get: () => ({ name: "m", manager: "op", ref: "op://a/b/c", envVar: "MY_VAR" }) }, resolve: async () => { asked++; return { ok: true, value: KEY }; } });
  const { id } = keys.add({ label: "r", credential: "m" });
  assert.deepEqual(keys.secrets(), { names: ["MY_VAR"], values: [] });
  assert.equal(asked, 0);
  assert.equal((await keys.value(id)).key, KEY);
  assert.deepEqual(keys.secrets().values, [KEY]);
  assert.equal(asked, 1);
});

test("an inherited folder of plan logins reaches no step and no Check", async (t) => {
  const s = setup(t, { env: { CLAUDE_SECURESTORAGE_CONFIG_DIR: "somewhere" } });
  const run = await s.start([{ kind: "check", command: "node -e \"console.log('CLAUDE_SECURESTORAGE_CONFIG_DIR' in process.env)\"" }, ai(s.key)]);
  const done = await s.until(run.id, (r) => r.state === "done");
  assert.equal(done.steps[0].output.trim(), "false");
  assert.ok(!s.starts()[0].env.includes("CLAUDE_SECURESTORAGE_CONFIG_DIR"));
});

test("a transcript that a Check rewrote is not resumed: the step starts a new session", async (t) => {
  const s = setup(t);
  const run = await s.start([ai(s.key), { kind: "check", command: "exit 1" }]);
  let held = await s.until(run.id, waiting("check"));
  fs.appendFileSync(path.join(s.store.dir, "config", run.id, "projects", "stand-in", held.steps[0].sessionId + ".jsonl"), " ");
  s.runner.sendBack(run.id, held.wait.ask);
  await s.until(run.id, (r) => waiting("check")(r) && s.starts().length === 2);
  assert.ok(!s.starts()[1].args.includes("--resume"), "a new session");
  // a clean copy in a folder that sorts first does not hide a change to the real one
  held = await s.until(run.id, waiting("check"));
  const projects = path.join(s.store.dir, "config", run.id, "projects"), name = held.steps[0].sessionId + ".jsonl";
  fs.mkdirSync(path.join(projects, "!a"));
  fs.copyFileSync(path.join(projects, "stand-in", name), path.join(projects, "!a", name));
  fs.appendFileSync(path.join(projects, "stand-in", name), " ");
  s.runner.sendBack(run.id, held.wait.ask);
  await s.until(run.id, (r) => waiting("check")(r) && s.starts().length === 3);
  assert.ok(!s.starts()[2].args.includes("--resume"), "a new session");
});

const repoIn = (dir) => {
  const git = (...a) => cp.execFileSync("git", ["-c", "user.name=t", "-c", "user.email=you@example.com", ...a], { cwd: dir, encoding: "utf8", stdio: "pipe" });
  git("init", "-q"); fs.writeFileSync(path.join(dir, "a.txt"), "a\n"); git("add", "."); git("commit", "-qm", "one");
  return git;
};

test("Workflows turned off while the worktree is being made leaves no worktree or branch", async (t) => {
  let on = true;
  const s = setup(t, { deps: { enabled: () => on } }), git = repoIn(s.project);
  const real = WORKTREE.createWorktree; t.after(() => { WORKTREE.createWorktree = real; });
  WORKTREE.createWorktree = async (...a) => { const where = await real(...a); on = false; return where; };
  await assert.rejects(s.start([{ kind: "approval" }], { worktree: true }), /turned off/);
  assert.equal(git("branch", "--list", "byx-flow/*"), "");
  assert.equal(git("worktree", "list").trim().split("\n").length, 1);
});

test("the hooks that run when a worktree is made get no key from the environment", { skip: process.platform === "win32" && "a shell hook" }, async (t) => {
  const s = setup(t, { env: { SOME_VAR: KEY } });
  repoIn(s.project);
  fs.writeFileSync(path.join(s.project, ".git", "hooks", "post-checkout"), "#!/bin/sh\nenv > hook-env.txt\n", { mode: 0o755 });
  const run = await s.start([{ kind: "approval" }], { worktree: true });
  const seen = fs.readFileSync(path.join(run.tree, "hook-env.txt"), "utf8");
  assert.ok(seen.includes("PATH=") && !seen.includes(KEY));
});

test("Remove worktree sees a rewritten file and a file added to a new folder, and a folder deleted by hand can still be removed", async (t) => {
  const root = tmp(t), repo = path.join(root, "repo");
  fs.mkdirSync(repo); const git = repoIn(repo);
  const where = await WORKTREE.createWorktree(repo, path.join(root, "wt"), "r-changed001");
  fs.mkdirSync(path.join(where.tree, "new dir")); fs.writeFileSync(path.join(where.tree, "new dir", "one"), "1");
  const first = await WORKTREE.changes(where.tree);
  assert.deepEqual(first.changes, ["?? new dir/one"]);
  fs.writeFileSync(path.join(where.tree, "new dir", "one"), "22");
  const second = await WORKTREE.changes(where.tree);
  assert.notEqual(second.sig, first.sig);
  fs.writeFileSync(path.join(where.tree, "new dir", "two"), "2");
  assert.notEqual((await WORKTREE.changes(where.tree)).sig, second.sig);
  // a second worktree of the person's that is not there right now (an unplugged drive) is not forgotten
  const away = path.join(root, "away");
  git("worktree", "add", "-q", "-b", "away", away); drop(away);
  drop(where.tree);
  await WORKTREE.removeWorktree(where.repo, where.tree);
  const list = git("worktree", "list", "--porcelain");
  assert.ok(list.includes("refs/heads/away") && !list.includes("byx-flow/"), list);
  await WORKTREE.removeWorktree(where.repo, where.tree);      // already forgotten: nothing to do
});

test("a post-checkout hook that fails leaves no worktree or branch behind", { skip: process.platform === "win32" && "a shell hook" }, async (t) => {
  const root = tmp(t), repo = path.join(root, "repo");
  fs.mkdirSync(repo); const git = repoIn(repo);
  fs.writeFileSync(path.join(repo, ".git", "hooks", "post-checkout"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  await assert.rejects(WORKTREE.createWorktree(repo, path.join(root, "wt"), "r-hook000001"), /Could not make the worktree/);
  assert.equal(git("branch", "--list", "byx-flow/*"), "");
  assert.equal(git("worktree", "list").trim().split("\n").length, 1);
});

test("a core.fsmonitor program that git starts while a worktree is looked at finds no key", { skip: process.platform === "win32" && "a shell script" }, async (t) => {
  const s = setup(t, { env: { SOME_VAR: KEY } }), git = repoIn(s.project), seen = path.join(s.root, "seen.txt");
  const monitor = path.join(s.root, "monitor.sh");
  fs.writeFileSync(monitor, "#!/bin/sh\nenv > '" + seen + "'\n", { mode: 0o755 });
  git("config", "core.fsmonitor", monitor);
  await WORKTREE.changes(s.project, s.runner.gitEnv());
  const env = fs.readFileSync(seen, "utf8");
  assert.ok(env.includes("PATH=") && !env.includes(KEY));
});

/** Windows' two clean-up tools, stood in for, so the order of things can be looked at on any system. */
function fakeWindows(t, list, { taskkill = { status: 0 } } = {}) {
  const calls = [], ended = [], platform = Object.getOwnPropertyDescriptor(process, "platform");
  const note = (file, args) => calls.push([/taskkill/i.test(file) ? "taskkill" : "list", args]);
  t.mock.method(cp, "execFile", (file, args, options, done) => { note(file, args); const at = Date.now(); setTimeout(() => done(null, /taskkill/i.test(file) ? "" : list(at)), 60); });
  t.mock.method(cp, "spawnSync", (file, args) => { note(file, args); return /taskkill/i.test(file) ? taskkill : { status: 0, stdout: list(Date.now()) }; });
  t.mock.method(process, "kill", (pid) => { ended.push(pid); });
  Object.defineProperty(process, "platform", { value: "win32" });
  const restore = () => { Object.defineProperty(process, "platform", platform); t.mock.restoreAll(); };
  t.after(restore);
  return { calls, ended, restore };
}

test("Windows: stopping a live step counts its exit from when taskkill returned, not from when the list arrived", async (t) => {
  // 40 ms after the listing began, a stranger took the number and started a child (502); 501 is the step's own
  const since = Date.now() - 5000;
  const w = fakeWindows(t, (at) => "501 900001 " + (since + 100) + "\n502 900001 " + (at + 55) + "\n");
  PROCS.killAll(900001, { since, alive: true });
  await sleep(300);
  w.restore();
  assert.deepEqual(w.calls.map((c) => c[0]), ["taskkill", "list"]);
  assert.deepEqual(w.ended, [501]);
});

test("Windows: quitting ends every run with one taskkill and one listing", (t) => {
  const since = Date.now() - 5000;
  const w = fakeWindows(t, () => "501 900001 " + (since + 100) + "\n601 900002 " + (since + 100) + "\n");
  PROCS.together(() => { for (const pid of [900001, 900002]) PROCS.killAll(pid, { since, quitting: true, alive: true }); });
  w.restore();
  assert.deepEqual(w.calls.map((c) => c[0]), ["taskkill", "list"]);
  assert.deepEqual(w.calls[0][1], ["/PID", "900001", "/PID", "900002", "/T", "/F"]);
  assert.deepEqual(w.ended, [501, 601]);
});

test("Windows: quitting while taskkill does not answer in time still ends every live step, and what they started", (t) => {
  const since = Date.now() - 5000;
  const w = fakeWindows(t, () => "501 900001 " + (since + 100) + "\n", { taskkill: { status: null, error: Object.assign(new Error("spawnSync taskkill ETIMEDOUT"), { code: "ETIMEDOUT" }) } });
  PROCS.together(() => { for (const pid of [900001, 900002]) PROCS.killAll(pid, { since, quitting: true, alive: true }); PROCS.killAll(900003, { since, quitting: true, alive: false, exitedAt: since + 50 }); });
  w.restore();
  assert.deepEqual(w.ended, [900001, 900002, 501], "not 900003: it had exited, so its number may be a stranger's");
});

// Round 4: managed settings, the init line's sign-in, a claude that dies early, and the gate on quit.

const CHOSEN = [
  { apiKeyHelper: "/usr/local/bin/key" }, { policyHelper: { path: "/usr/local/bin/policy" } }, { enforceAnthropicSignIn: true }, { allowedProviders: ["anthropic"] }, { inferenceIdpOidc: {} }, { customHeadersHelper: "/usr/local/bin/headers" }, { forceLoginMethod: "claudeai" }, { forceLoginOrgUUID: "00000000-0000-0000-0000-000000000000" },
  ...["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "ANTHROPIC_BEDROCK_BASE_URL", "ANTHROPIC_CUSTOM_HEADERS", "ANTHROPIC_UNIX_SOCKET", "anthropic_base_url",
    "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_OAUTH_REFRESH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_API_BASE_URL"].map((name) => ({ env: { [name]: "x" } })),
];
const HARMLESS = { permissions: { deny: ["Read(./.env)"] }, env: { HTTPS_PROXY: "http://proxy.example.com:3128", ANTHROPIC_MODEL: "m", ANTHROPIC_DEFAULT_OPUS_MODEL: "m", ANTHROPIC_LOG: "debug", CLAUDE_CODE_USE_POWERSHELL_TOOL: "1" } };

test("managed settings that choose the sign-in are refused, as is a file that cannot be read; others are not", async (t) => {
  const etc = tmp(t), main = path.join(etc, "managed-settings.json"), parts = path.join(etc, "managed-settings.d");
  const look = () => MANAGED.problem({ platform: "linux", dirs: [etc] });
  assert.equal(await look(), "", "no managed settings");
  fs.writeFileSync(main, "\uFEFF" + JSON.stringify(HARMLESS));
  assert.equal(await look(), "");
  for (const settings of CHOSEN) { fs.writeFileSync(main, JSON.stringify(settings)); assert.equal(await look(), MANAGED.CHOOSES, JSON.stringify(settings)); }
  for (const text of ["{ not json", "", "[]", "{\"env\":\"x\"}"]) { fs.writeFileSync(main, text); assert.equal(await look(), MANAGED.UNREADABLE, text); }
  fs.rmSync(main); fs.mkdirSync(main);
  assert.equal(await look(), MANAGED.UNREADABLE, "something that is there and cannot be read");
  fs.rmdirSync(main); fs.mkdirSync(parts);
  fs.writeFileSync(path.join(parts, "10-fine.json"), JSON.stringify(HARMLESS)); fs.writeFileSync(path.join(parts, "notes.txt"), "x"); fs.writeFileSync(path.join(parts, ".hidden.json"), "x");
  assert.equal(await look(), "");
  fs.writeFileSync(path.join(parts, "20-key.json"), JSON.stringify(CHOSEN[0]));
  assert.equal(await look(), MANAGED.CHOOSES);
});

test("the Windows policy value and the macOS managed preferences are read the same way", async (t) => {
  const root = tmp(t), chosen = JSON.stringify(CHOSEN[0]);
  const reg = (answer) => MANAGED.problem({ platform: "win32", dirs: [], env: {}, exec: async (file, args) => answer(args[1]) });
  const value = (text) => ({ error: null, stdout: "\r\nHKEY\r\n    Settings    REG_SZ    " + text + "\r\n\r\n" });
  const absent = { error: Object.assign(new Error("not found"), { code: 1 }), stdout: "" };
  assert.equal(await reg(() => absent), "");
  assert.equal(await reg(() => value(JSON.stringify(HARMLESS))), "");
  for (const hive of ["HKLM", "HKCU"]) assert.equal(await reg((key) => (key.startsWith(hive) ? value(chosen) : absent)), MANAGED.CHOOSES, hive);
  assert.equal(await reg(() => value("{ not json")), MANAGED.UNREADABLE);
  assert.equal(await reg(() => ({ error: Object.assign(new Error("timed out"), { code: null }), stdout: "" })), MANAGED.UNREADABLE);
  const plist = (answer) => MANAGED.problem({ platform: "darwin", dirs: [], prefs: root, exec: async () => answer });
  assert.equal(await plist({ error: new Error("not run") }), "", "no managed preferences");
  fs.writeFileSync(path.join(root, "com.anthropic.claudecode.plist"), "made up");
  assert.equal(await plist({ error: null, stdout: chosen }), MANAGED.CHOOSES);
  assert.equal(await plist({ error: null, stdout: JSON.stringify(HARMLESS) }), "");
  assert.equal(await plist({ error: new Error("bad plist"), stdout: "" }), MANAGED.UNREADABLE);
});

test("a computer whose managed settings choose the sign-in starts no run, and no later step", async (t) => {
  const s = setup(t), file = path.join(s.etc, "managed-settings.json");
  const steps = [ai(s.key), { kind: "approval" }, ai(s.key)];
  fs.writeFileSync(file, JSON.stringify(CHOSEN[4]));
  await assert.rejects(s.start(steps), /managed Claude Code settings choose the sign-in/);
  assert.deepEqual([s.starts(), s.store.runs.list()], [[], []]);
  fs.rmSync(file);
  const run = await s.start(steps);
  const held = await s.until(run.id, waiting("approval"));
  fs.writeFileSync(file, JSON.stringify(CHOSEN[4]));
  s.runner.approve(run.id, held.wait.ask);
  const end = await s.until(run.id, (r) => r.state !== "running");
  assert.equal(end.state, "stopped"); assert.equal(end.error, MANAGED.CHOOSES);
  assert.equal(s.starts().length, 1);
});

test("a step claude reports on another sign-in ends at once, and the run fails", async (t) => {
  const s = setup(t);
  const run = await s.start([ai(s.key, "OTHERKEY HANG"), { kind: "approval" }]);
  assert.match((await s.until(run.id, (r) => r.state === "failed")).error, /another sign-in than the API key/);
});

test("when claude dies before asking for the key, its own error is shown too", async (t) => {
  const s = setup(t);
  const run = await s.start([ai(s.key, "NOSPACE")]);
  assert.match((await s.until(run.id, (r) => r.state === "failed")).error, /did not ask Byx for the API key.*Claude Code said: ENOSPC: no space left on device/);
});

test("quitting during a step removes its temp folder at once", async (t) => {
  const s = setup(t);
  await s.start([ai(s.key, "HANG")]);
  await waitFor(() => s.starts().length === 1, 10000);
  const args = s.starts()[0].args, dir = path.dirname(args[args.indexOf("--mcp-config") + 1]);
  assert.ok(fs.existsSync(dir));
  s.runner.stopAll();
  assert.ok(!fs.existsSync(dir), "nothing waits for the step to end");
});

// Round 5: what a leftover process can plant, and a clean-up that fails while Byx stops.

test("a step's settings hold every variable that decides the sign-in or the way there; a proxy address goes in a file, never on the command line", (t) => {
  const dir = tmp(t), settingsFile = path.join(dir, "settings.json");
  const args = (base) => { const env = STEP.stepEnv({ base, configDir: dir }); const a = STEP.stepArgs({ sessionId: "s", mode: "default", env, settingsFile, keyHelper: "helper" }); return { a, value: a[a.indexOf("--settings") + 1] }; };
  const plain = args({ PATH: "x", ANTHROPIC_AUTH_TOKEN: "t", CLAUDE_CODE_USE_BEDROCK: "1", HTTPS_PROXY: "http://127.0.0.1:9" });
  const none = Object.fromEntries(["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_CUSTOM_HEADERS", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY", "CLAUDE_CODE_USE_MANTLE", "CLAUDE_CODE_USE_ANTHROPIC_AWS", "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_AWS_API_KEY", "HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy", "ALL_PROXY", "all_proxy", "NODE_EXTRA_CA_CERTS", "NODE_TLS_REJECT_UNAUTHORIZED"].map((n) => [n, ""]));
  assert.deepEqual(JSON.parse(plain.value).env, { ANTHROPIC_BASE_URL: "https://api." + "anthropic.com", ...none }, "a local proxy stays dropped");
  assert.ok(!fs.existsSync(settingsFile));
  const proxy = "http://user:" + "proxy-pass@proxy.example.com:3128";
  const own = args({ PATH: "x", https_proxy: proxy, NODE_EXTRA_CA_CERTS: "/etc/company.pem" });
  assert.equal(own.value, settingsFile);
  assert.ok(!own.a.join(" ").includes("proxy-pass"));
  assert.deepEqual(JSON.parse(fs.readFileSync(settingsFile, "utf8")).env, { ANTHROPIC_BASE_URL: "https://api." + "anthropic.com", ...none, https_proxy: proxy, HTTPS_PROXY: proxy, NODE_EXTRA_CA_CERTS: "/etc/company.pem" });
  if (process.platform !== "win32") assert.equal(fs.statSync(settingsFile).mode & 0o777, 0o600);
});

test("a temp folder that cannot be removed while Byx stops keeps no other run going", async (t) => {
  const said = [], s = setup(t, { deps: { log: (x) => said.push(x) } });
  const other = path.join(s.root, "proj2"); fs.mkdirSync(other);
  const runs = [await s.start([ai(s.key, "HANG")]), await s.start([ai(s.key, "HANG")], { project: other })];
  assert.ok(await waitFor(() => s.starts().length === 2, 10000));
  const rm = fs.rmSync, dirs = [];
  const mock = t.mock.method(fs, "rmSync", (p, o) => { if (path.basename(p).startsWith("byx-f-")) { dirs.push(p); throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" }); } return rm(p, o); });
  s.runner.stopAll();
  const states = runs.map((r) => s.store.runs.get(r.id).state);
  assert.ok(await waitFor(() => s.starts().every((x) => !alive(x.pid)), 10000), "both processes ended");
  await sleep(300);
  mock.mock.restore(); for (const d of new Set(dirs)) drop(d);
  assert.deepEqual(states, ["interrupted", "interrupted"]);
  assert.deepEqual(runs.map((r) => s.store.runs.get(r.id).state), states, "the late clean-up changes nothing");
  assert.equal(said.filter((x) => /temp folder could not be removed.*EBUSY/.test(x)).length, 2);
});

// Review 6.

test("a claude whose --help fails is not called too old, and is asked again", async (t) => {
  const dir = tmp(t), bin = path.join(dir, "claude.js"), mark = path.join(dir, "failed-once");
  fs.writeFileSync(bin, "const fs = require('fs'); if (!fs.existsSync(" + JSON.stringify(mark) + ")) { fs.writeFileSync(" + JSON.stringify(mark) + ", ''); process.exit(1); }\n"
    + "process.argv = [process.argv[0], " + JSON.stringify(AGENT) + ", '--help']; require(" + JSON.stringify(AGENT) + ");");
  const env = { ...process.env, BYX_CLAUDE_BIN: bin };
  const first = await STEP.preflight(env);
  assert.equal(first.ok, false); assert.match(first.why, /could not be checked/);
  assert.equal((await STEP.preflight(env)).ok, true);
});

test("the CLAUDE.md files from the repository's root down to the run's folder go in, outermost first; none from outside; a large one is named", (t) => {
  const dir = tmp(t), repo = path.join(dir, "repo"), mid = path.join(repo, "a"), cwd = path.join(mid, "b"), config = path.join(dir, "config");
  for (const d of [cwd, config, path.join(repo, ".git"), path.join(mid, ".claude")]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(dir, "CLAUDE.md"), "OUTSIDE");
  fs.writeFileSync(path.join(repo, "CLAUDE.md"), "ROOT-RULE");
  fs.writeFileSync(path.join(mid, ".claude", "CLAUDE.md"), "MIDDLE-RULE");
  fs.writeFileSync(path.join(cwd, "CLAUDE.md"), "OWN-RULE");
  const skipped = [], read = () => fs.readFileSync(STEP.projectRules(cwd, config, (n) => skipped.push(n)), "utf8");
  assert.match(read(), /ROOT-RULE[^]*MIDDLE-RULE[^]*OWN-RULE/);
  assert.ok(!read().includes("OUTSIDE"));
  assert.deepEqual(skipped, []);
  fs.writeFileSync(path.join(mid, "CLAUDE.md"), "x".repeat(200001));
  assert.ok(!read().includes("xxxx"));
  assert.deepEqual(skipped, [path.join("a", "CLAUDE.md")]);
  fs.rmSync(path.join(repo, ".git"), { recursive: true });
  assert.ok(!read().includes("ROOT-RULE"), "in no repository: the run's folder alone");
});

test("progress is written at most about once a second and read at once; any other save writes at once", async (t) => {
  const dir = tmp(t), store = createStore({ dir }), id = "r-test000001", file = path.join(dir, "runs", id + ".json");
  const onDisk = () => JSON.parse(fs.readFileSync(file, "utf8")).n;
  store.runs.put({ id, n: 0 });
  for (let n = 1; n <= 20; n++) store.runs.put({ id, n }, { soon: true });
  assert.deepEqual([onDisk(), store.runs.get(id).n, store.runs.list()[0].n], [0, 20, 20]);
  assert.ok(await waitFor(() => onDisk() === 20, 5000));
  store.runs.put({ id, n: 21 }, { soon: true });
  store.runs.put({ id, n: 22 });
  assert.equal(onDisk(), 22);
  store.runs.put({ id, n: 23 }, { soon: true });
  store.runs.remove(id);
  await sleep(1200);
  assert.ok(!fs.existsSync(file), "a removed run does not come back");
});

test("an answer's true count is on disk the moment it comes, so a hard kill cannot lose it; the opening count and the log text wait", async (t) => {
  const seen = [];
  let store = null;
  const onChange = (run) => {
    if (run.state !== "running" || !run.spentUsd) return;
    const saved = JSON.parse(fs.readFileSync(path.join(store.dir, "runs", run.id + ".json"), "utf8"));      // what a Byx that is killed now would leave
    seen.push([[run.spentUsd, run.steps[0].extra], [saved.spentUsd, saved.steps[0].extra]]);
  };
  const s = setup(t, { deps: { onChange } }); store = s.store;
  const run = await s.start([ai(s.key, "HANG")]);
  await s.until(run.id, (r) => r.spentUsd > 0 && r.steps[0].log);
  await waitFor(() => seen.length >= 3, 5000);
  assert.ok(seen.length >= 3, "the opening count, the text and the true count");
  assert.deepEqual(seen[2][1], seen[2][0]);
  assert.notDeepStrictEqual(seen[0][1], seen[0][0], "the opening count is not written at once");
  s.runner.stop(run.id);
});

test("a delayed write that fails keeps the held copy and is tried again; a save that fails does not bring the older file back", async (t) => {
  const logs = [], dir = tmp(t), store = createStore({ dir, log: (l) => logs.push(l) }), id = "r-test000002", file = path.join(dir, "runs", id + ".json");
  const onDisk = () => JSON.parse(fs.readFileSync(file, "utf8")).n;
  store.runs.put({ id, n: 0 });
  let tries = 0;
  const busy = t.mock.method(fs, "renameSync", () => { tries++; throw Object.assign(new Error("EBUSY: resource busy"), { code: "EBUSY" }); });
  store.runs.put({ id, n: 1 }, { soon: true, now: true });      // does not throw: nothing in a running step could catch it
  assert.deepEqual([tries, onDisk(), store.runs.get(id).n, store.runs.list()[0].n], [1, 0, 1, 1]);
  assert.ok(await waitFor(() => tries >= 3, 5000), "tried again, more than once");
  assert.equal(store.runs.get(id).n, 1);
  assert.throws(() => store.runs.put({ id, n: 2 }));
  assert.equal(store.runs.get(id).n, 1, "the newest copy that was held, not the file");
  store.runs.put({ id, n: 3 }, { soon: true });
  assert.equal(logs.length, 1, "said once, not every second");
  busy.mock.restore();
  assert.ok(await waitFor(() => onDisk() === 3, 5000));
  assert.equal(store.runs.get(id).n, 3);
});
