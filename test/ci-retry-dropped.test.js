"use strict";
// macOS on GitHub's runners: a job that gets no machine is cancelled with no step run ("dropped"). scripts/ci-retry-dropped.js re-runs those, and only
// those, from a maintainer's machine; test.yml keeps macOS off pull requests. The gh CLI is a recorded fake here.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const R = require("../scripts/ci-retry-dropped");

const job = (name, conclusion, steps = 5) => ({ name, conclusion, steps: Array.from({ length: steps }, (_, i) => ({ number: i + 1 })) });
const run = (conclusion, jobs, attempt = 1, status = "completed") => ({ status, conclusion, attempt, jobs, url: "https://github.com/svumo/Byx/actions/runs/7" });
const DROPPED = () => run("failure", [job("test (ubuntu-latest)", "success"), job("test (macos-latest)", "cancelled", 0)]);
const GREEN = (attempt = 1) => run("success", [job("test (ubuntu-latest)", "success"), job("test (macos-latest)", "success")], attempt);

test("a dropped job is one cancelled before any step ran; a job cancelled part way or failed is not", () => {
  assert.equal(R.isDropped(job("m", "cancelled", 0)), true);
  assert.equal(R.isDropped({ name: "m", conclusion: "cancelled" }), true, "no steps list at all");
  assert.equal(R.isDropped(job("m", "cancelled", 3)), false);
  assert.equal(R.isDropped(job("m", "failure", 0)), false);
  assert.equal(R.isDropped(job("m", "success", 9)), false);
});

test("classify: running, pass, dropped only, and real as soon as one job ran and did not pass", () => {
  assert.equal(R.classify(run(null, [], 1, "in_progress")).state, "running");
  assert.equal(R.classify(run(null, [], 1, "queued")).state, "running");
  assert.equal(R.classify(GREEN()).state, "pass");
  assert.deepEqual(R.classify(DROPPED()), { state: "dropped", dropped: ["test (macos-latest)"], real: [] });
  // jobs that were skipped because the dropped one never finished do not count
  assert.equal(R.classify(run("failure", [job("build (macos)", "cancelled", 0), job("after", "skipped", 0), job("publish", "success")])).state, "dropped");
  const mixed = R.classify(run("failure", [job("test (macos-latest)", "cancelled", 0), job("test (windows-latest 3/4)", "failure", 17)]));
  assert.equal(mixed.state, "real");
  assert.deepEqual(mixed.real, ["test (windows-latest 3/4) (failure)"]);
  assert.equal(R.classify(run("cancelled", [job("test (macos-latest)", "cancelled", 4)])).state, "real", "cancelled while it ran: somebody stopped it");
  assert.equal(R.classify(run("failure", [job("test (ubuntu-latest)", "timed_out", 9)])).state, "real");
  assert.equal(R.classify(run("startup_failure", [])).state, "real", "not green and no job to blame is not ours to re-run");
});

test("decide: re-run only while dropped and under the limit", () => {
  assert.equal(R.decide(run(null, [], 1, "queued"), 0, 6).action, "poll");
  assert.deepEqual([R.decide(GREEN(), 0, 6).result, R.decide(GREEN(), 0, 6).code], ["PASS", 0]);
  assert.equal(R.decide(DROPPED(), 0, 6).action, "rerun");
  assert.equal(R.decide(DROPPED(), 5, 6).action, "rerun");
  assert.deepEqual([R.decide(DROPPED(), 6, 6).result, R.decide(DROPPED(), 6, 6).code], ["STILL_DROPPED", 2]);
  const real = R.decide(run("failure", [job("test (ubuntu-latest)", "failure")]), 0, 6);
  assert.deepEqual([real.action, real.result, real.code], ["done", "REAL_FAILURE", 1]);
});

test("parseArgs: one target, the defaults (10 min, 6 re-runs), the run file by target", () => {
  assert.deepEqual(R.parseArgs(["123"]), { repo: "svumo/Byx", waitMin: 10, max: 6, pollSec: 60, run: "123", runFile: "test.yml" });
  assert.equal(R.parseArgs(["--tag", "v2.4.0"]).runFile, "release.yml");
  assert.equal(R.parseArgs(["--branch", "main"]).runFile, "test.yml");
  const o = R.parseArgs(["--branch", "main", "--wait", "2", "--max", "3", "--run-file", "release.yml", "--repo", "me/fork"]);
  assert.deepEqual([o.waitMin, o.max, o.runFile, o.repo], [2, 3, "release.yml", "me/fork"]);
  for (const bad of [[], ["1", "--tag", "v1.0.0"], ["--branch"], ["--max", "0", "1"], ["--wait", "x", "1"], ["abc"], ["--nope", "1"], ["1", "--repo", "a b"]]) assert.throws(() => R.parseArgs(bad), JSON.stringify(bad));
});

/** A fake gh: views come from the list in turn (the last one repeats); every call is recorded. */
function rig(views, { list = [{ databaseId: 7 }] } = {}) {
  const calls = [], sleeps = [], logs = []; let i = 0;
  const gh = (args) => {
    calls.push(args.join(" "));
    if (args[1] === "list") return JSON.stringify(list);
    if (args[1] === "view") return JSON.stringify(views[Math.min(i++, views.length - 1)]);
    return "";
  };
  return { calls, sleeps, logs, deps: { gh, sleep: async (ms) => { sleeps.push(ms); }, log: (l) => logs.push(l) }, reruns: () => calls.filter((c) => c.startsWith("run rerun")) };
}
const opts = (extra = []) => R.parseArgs(["7", ...extra]);

test("retry: a green run is PASS with no re-run", async () => {
  const r = rig([GREEN()]);
  const x = await R.retry(opts(), r.deps);
  assert.deepEqual([x.result, x.code], ["PASS", 0]);
  assert.deepEqual(r.reruns(), []);
  assert.match(r.logs.at(-1), /^RESULT: PASS run 7 attempt 1, 0 re-runs /);
  assert.equal(r.logs.filter((l) => l.startsWith("RESULT:")).length, 1);
});

test("retry: a dropped macOS job is re-run (failed jobs only) after the wait, and the green second attempt is PASS", async () => {
  const r = rig([DROPPED(), DROPPED(), run(null, [], 2, "in_progress"), GREEN(2)]);      // the second view: gh still shows attempt 1 just after the re-run
  const x = await R.retry(opts(), r.deps);
  assert.deepEqual([x.result, x.code], ["PASS", 0]);
  assert.deepEqual(r.reruns(), ["run rerun 7 --repo svumo/Byx --failed"]);
  assert.equal(r.sleeps[0], 10 * 60 * 1000, "waits 10 min before the re-run");
  assert.ok(r.calls.indexOf("run rerun 7 --repo svumo/Byx --failed") > 0);
  assert.match(x.line, /^RESULT: PASS run 7 attempt 2, 1 re-run /);
});

test("retry: a job that ran and failed is REAL_FAILURE and is never re-run, also beside a dropped one and after a re-run", async () => {
  const failed = run("failure", [job("test (ubuntu-latest)", "failure", 12), job("test (macos-latest)", "cancelled", 0)]);
  const a = rig([failed]);
  const x = await R.retry(opts(), a.deps);
  assert.deepEqual([x.result, x.code], ["REAL_FAILURE", 1]);
  assert.deepEqual(a.reruns(), []);
  assert.match(x.line, /REAL_FAILURE run 7 attempt 1, 0 re-runs: test \(ubuntu-latest\) \(failure\)/);
  const b = rig([DROPPED(), run("failure", [job("test (ubuntu-latest)", "success"), job("test (macos-latest)", "failure", 9)], 2)]);
  const y = await R.retry(opts(), b.deps);
  assert.equal(y.result, "REAL_FAILURE");
  assert.equal(b.reruns().length, 1);
});

test("retry: still dropped after the limit is STILL_DROPPED, with --max re-runs made and --wait between them", async () => {
  const views = []; for (let a = 1; a <= 4; a++) views.push({ ...DROPPED(), attempt: a });
  const r = rig(views);
  const x = await R.retry(opts(["--max", "3", "--wait", "2"]), r.deps);
  assert.deepEqual([x.result, x.code], ["STILL_DROPPED", 2]);
  assert.equal(r.reruns().length, 3);
  assert.equal(r.sleeps.filter((ms) => ms === 2 * 60 * 1000).length, 3);
  assert.match(x.line, /STILL_DROPPED run 7 attempt 4, 3 re-runs: test \(macos-latest\) got no runner/);
  const six = rig(Array.from({ length: 7 }, (_, a) => ({ ...DROPPED(), attempt: a + 1 })));
  assert.equal((await R.retry(opts(), six.deps)).result, "STILL_DROPPED");
  assert.equal(six.reruns().length, 6, "6 re-runs at most by default");
});

test("retry: --tag and --branch pick the newest run of the release or test file; none found is an error", async () => {
  const t = rig([GREEN()], { list: [{ databaseId: 42 }] });
  await R.retry(R.parseArgs(["--tag", "v2.4.0"]), t.deps);
  assert.equal(t.calls[0], "run list --repo svumo/Byx --workflow release.yml --branch v2.4.0 --event push --limit 1 --json databaseId");
  assert.ok(t.calls[1].startsWith("run view 42 "));
  const b = rig([GREEN()]);
  await R.retry(R.parseArgs(["--branch", "main"]), b.deps);
  assert.match(b.calls[0], /--workflow test\.yml --branch main --event push /);
  await assert.rejects(R.retry(R.parseArgs(["--branch", "gone"]), rig([], { list: [] }).deps), /no test\.yml run found for gone/);
});

test("retry: a dropped run that a newer run of the same branch replaced is SUPERSEDED and never re-run", async () => {
  const old = { ...DROPPED(), headBranch: "fix/x", event: "pull_request", workflowDatabaseId: 99 };
  const r = rig([old], { list: [{ databaseId: 8 }] });
  const x = await R.retry(opts(), r.deps);
  assert.deepEqual([x.result, x.code], ["SUPERSEDED", 4]);
  assert.deepEqual(r.reruns(), []);
  assert.ok(r.calls.includes("run list --repo svumo/Byx --workflow 99 --branch fix/x --event pull_request --limit 1 --json databaseId"));
  const same = rig([old, GREEN(2)], { list: [{ databaseId: 7 }] });
  assert.equal((await R.retry(opts(), same.deps)).result, "PASS", "the newest run is this one: re-run as before");
  assert.equal(same.reruns().length, 1);
});

test("test.yml: macOS is not in a pull request's jobs, only in a push's; a pull request's newer push cancels its older run, main is never cancelled", () => {
  const yml = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "test.yml"), "utf8").replace(/\r/g, "").replace(/^\s*#.*$/gm, "");
  assert.match(yml, /^on:\n  pull_request:\n  push:\n    branches: \[main\]$/m);
  assert.match(yml, /os: \$\{\{ fromJSON\(github\.event_name == 'pull_request' && '\["ubuntu-latest"\]' \|\| '\["ubuntu-latest", "macos-latest"\]'\) \}\}/);
  assert.equal(yml.match(/macos-latest/g).length, 1, "macOS is named in that one place");
  assert.equal(yml.match(/- \{ os: windows-latest, shard: \d, shards: 4 \}/g).length, 5, "Windows: the build entry and four shards, as before");
  assert.match(yml, /^concurrency:\n  group: test-\$\{\{ github\.event_name == 'pull_request' && format\('pr-\{0\}', github\.event\.pull_request\.number\) \|\| github\.run_id \}\}\n  cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}$/m);
});

test("the release runbook says how to use the retry script and that a red macOS run on main is looked at before a promote", () => {
  const md = fs.readFileSync(path.join(__dirname, "..", "desktop", "RELEASING.md"), "utf8");
  assert.match(md, /node scripts\/ci-retry-dropped\.js --tag v/);
  assert.match(md, /RESULT: (PASS|REAL_FAILURE|STILL_DROPPED)/);
  assert.match(md, /before (you promote|a release is promoted)/i);
});

test("retry: one failed gh read does not end the watch; five in a row do", async () => {
  const r = rig([GREEN()]); let fails = 2; const gh0 = r.deps.gh;
  r.deps.gh = (args) => { if (args[1] === "view" && fails-- > 0) throw new Error("HTTP 502"); return gh0(args); };
  assert.equal((await R.retry(opts(), r.deps)).result, "PASS");
  assert.equal(r.logs.filter((l) => /could not read run 7/.test(l)).length, 2);
  const dead = rig([GREEN()]); dead.deps.gh = (args) => { if (args[1] === "view") throw new Error("HTTP 502"); return ""; };
  await assert.rejects(R.retry(opts(), dead.deps), /HTTP 502/);
});
