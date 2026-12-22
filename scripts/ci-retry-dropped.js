#!/usr/bin/env node
// Re-runs a GitHub Actions run whose jobs were DROPPED: GitHub's macOS arm64 runners run short, and a job that gets no machine is cancelled after
// about 15 min with no step run ("The job was not acquired by Runner"). Nothing is wrong with the code then, and "Re-run failed jobs" is the cure.
// This does that by hand-off: run it on a maintainer's machine (it needs the gh CLI, signed in). It is not part of CI and nothing starts it.
//   node scripts/ci-retry-dropped.js <run id>              that run
//   node scripts/ci-retry-dropped.js --branch main         the newest test run of a branch
//   node scripts/ci-retry-dropped.js --tag v2.4.0          the newest release run of a tag
//   options: --wait <minutes before each re-run, default 10>  --max <re-runs, default 6>  --run-file <test.yml|release.yml>  --repo <owner/name>
// It re-runs the failed jobs ONLY when every job that did not pass was dropped (cancelled with no step). A job that ran and failed is a real failure
// and is never re-run. The last line it prints is the answer:
//   RESULT: PASS            the run is green                                   exit 0
//   RESULT: REAL_FAILURE    a job ran and failed (or was cancelled part way)    exit 1
//   RESULT: STILL_DROPPED   still no runner after --max re-runs                 exit 2
//   RESULT: SUPERSEDED      a newer run of the same branch exists: not re-run   exit 4
// Exit 3 with no RESULT line: the script itself could not go on (bad arguments, no run found, gh failing 5 times in a row).
"use strict";
const { spawnSync } = require("child_process");

const DEFAULTS = { repo: "svumo/Byx", waitMin: 10, max: 6, pollSec: 60 };
const USAGE = "usage: node scripts/ci-retry-dropped.js <run id> | --branch <name> | --tag <v...> [--wait <min>] [--max <n>] [--run-file <file.yml>] [--repo <owner/name>]";
const OK = ["success", "skipped", "neutral"];

function parseArgs(argv) {
  const o = { ...DEFAULTS };
  const num = (flag, v, min) => { const n = Number(v); if (!/^\d+(\.\d+)?$/.test(String(v)) || n < min) throw new Error(flag + " needs a number of at least " + min); return n; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (["--branch", "--tag", "--wait", "--max", "--run-file", "--repo", "--poll"].includes(a)) {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(a + " needs a value");
      if (a === "--wait") o.waitMin = num(a, v, 0);
      else if (a === "--max") o.max = Math.floor(num(a, v, 1));
      else if (a === "--poll") o.pollSec = num(a, v, 1);
      else if (a === "--run-file") o.runFile = v;
      else o[a.slice(2)] = v;
    } else if (a.startsWith("--")) throw new Error("unknown option " + a);
    else if (/^\d+$/.test(a) && !o.run) o.run = a;
    else throw new Error("not a run id: " + a);
  }
  if ([o.run, o.branch, o.tag].filter(Boolean).length !== 1) throw new Error("give one of: a run id, --branch, --tag");
  if (!/^[\w.-]+\/[\w.-]+$/.test(o.repo)) throw new Error("--repo must be owner/name");
  if (!o.runFile) o.runFile = o.tag ? "release.yml" : "test.yml";
  return o;
}

/** The dropped signature: cancelled before a single step ran (no runner took the job). */
const isDropped = (job) => job.conclusion === "cancelled" && (job.steps || []).length === 0;

/** What a run (gh run view --json status,conclusion,jobs) amounts to: running, pass, real (a job ran and did not pass) or dropped (every job that
 *  did not pass was dropped). */
function classify(run) {
  if (!run || run.status !== "completed") return { state: "running", dropped: [], real: [] };
  if (run.conclusion === "success") return { state: "pass", dropped: [], real: [] };
  const bad = (run.jobs || []).filter((j) => !OK.includes(j.conclusion));
  const dropped = bad.filter(isDropped).map((j) => j.name), real = bad.filter((j) => !isDropped(j)).map((j) => j.name + " (" + j.conclusion + ")");
  // not green and no job to blame (the run never started its jobs, say): not ours to re-run
  if (real.length || !dropped.length) return { state: "real", dropped, real };
  return { state: "dropped", dropped, real };
}

/** The next move. reruns: how many re-runs this script has made so far. */
function decide(run, reruns, max) {
  const c = classify(run);
  if (c.state === "running") return { action: "poll", ...c };
  if (c.state === "pass") return { action: "done", result: "PASS", code: 0, ...c };
  if (c.state === "real") return { action: "done", result: "REAL_FAILURE", code: 1, ...c };
  if (reruns >= max) return { action: "done", result: "STILL_DROPPED", code: 2, ...c };
  return { action: "rerun", ...c };
}

function ghSync(args) {
  const r = spawnSync("gh", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  if (r.error) throw new Error("gh " + args.slice(0, 2).join(" ") + ": " + r.error.message + " (is the gh CLI installed?)");
  if (r.status !== 0) throw new Error("gh " + args.slice(0, 3).join(" ") + ": exit " + r.status + " " + String(r.stderr || "").trim());
  return r.stdout || "";
}

/** The run to watch: the id given, or the newest run of that file for the branch or tag. */
function findRun(o, gh) {
  if (o.run) return o.run;
  const ref = o.tag || o.branch;
  // --event push: a fork's pull request from its own "main" also lists under --branch main, and has no macOS job
  const list = JSON.parse(gh(["run", "list", "--repo", o.repo, "--workflow", o.runFile, "--branch", ref, "--event", "push", "--limit", "1", "--json", "databaseId"]) || "[]");
  if (!list.length) throw new Error("no " + o.runFile + " run found for " + ref + " on " + o.repo);
  return String(list[0].databaseId);
}

/** A newer run of the same workflow, branch and event than this one: a pull request's new push cancelled it, and re-running it would cancel the
 *  newer run in turn (test.yml's concurrency group). */
function superseded(id, run, o, gh) {
  if (!run.workflowDatabaseId || !run.headBranch || !run.event) return false;
  const list = JSON.parse(gh(["run", "list", "--repo", o.repo, "--workflow", String(run.workflowDatabaseId), "--branch", run.headBranch, "--event", run.event, "--limit", "1", "--json", "databaseId"]) || "[]");
  return list.length > 0 && String(list[0].databaseId) !== String(id);
}

/** Watches the run and re-runs its failed jobs while they are only dropped. Returns { result, code, line }. gh, sleep and log are passed in for tests. */
async function retry(o, { gh = ghSync, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = console.log } = {}) {
  const id = findRun(o, gh);
  // a long watch outlives a network drop or a 502: one read is tried 5 times, a poll apart, before it ends the watch
  const view = async () => {
    for (let n = 1; ; n++) {
      try { return JSON.parse(gh(["run", "view", id, "--repo", o.repo, "--json", "status,conclusion,attempt,jobs,url,headBranch,event,workflowDatabaseId"])); }
      catch (e) { if (n >= 5) throw e; log("could not read run " + id + " (try " + n + " of 5): " + /** @type {Error} */ (e).message.split("\n")[0]); await sleep(o.pollSec * 1000); }
    }
  };
  let reruns = 0, staleAttempt = 0, stalePolls = 0, said = "";
  for (;;) {
    const run = await view();
    // right after a re-run gh may still show the finished attempt for a moment
    if (staleAttempt && run.attempt <= staleAttempt && run.status === "completed") {
      if (++stalePolls > 10) throw new Error("the re-run of run " + id + " never started");
      await sleep(o.pollSec * 1000); continue;
    }
    staleAttempt = 0; stalePolls = 0;
    const d = decide(run, reruns, o.max);
    if (d.action === "poll") {
      const now = "run " + id + " attempt " + run.attempt + " is " + (run.status || "unknown");
      if (now !== said) { log(now + ", waiting"); said = now; }
      await sleep(o.pollSec * 1000); continue;
    }
    if (d.action === "rerun") log("dropped (cancelled with no step run): " + d.dropped.join(", ") + ". Re-run " + (reruns + 1) + " of " + o.max + " in " + o.waitMin + " min");
    if (d.action === "done") {
      const why = d.result === "PASS" ? "" : d.result === "REAL_FAILURE" ? (d.real.length ? ": " + d.real.join(", ") : ": the run is " + run.conclusion + " with no dropped job") : ": " + d.dropped.join(", ") + " got no runner";
      const line = "RESULT: " + d.result + " run " + id + " attempt " + run.attempt + ", " + reruns + " re-run" + (reruns === 1 ? "" : "s") + why + (run.url ? " " + run.url : "");
      log(line);
      return { result: d.result, code: d.code, line };
    }
    await sleep(o.waitMin * 60 * 1000);
    if (superseded(id, run, o, gh)) {      // asked after the wait: a pull request's new push in those minutes counts
      const line = "RESULT: SUPERSEDED run " + id + " attempt " + run.attempt + ", " + reruns + " re-run" + (reruns === 1 ? "" : "s") + ": a newer run exists for " + run.headBranch + ", so this one is left alone" + (run.url ? " " + run.url : "");
      log(line);
      return { result: "SUPERSEDED", code: 4, line };
    }
    gh(["run", "rerun", id, "--repo", o.repo, "--failed"]);
    reruns++; staleAttempt = run.attempt; said = "";
    await sleep(Math.min(o.pollSec, 15) * 1000);
  }
}

module.exports = { parseArgs, isDropped, classify, decide, findRun, superseded, retry, DEFAULTS };
if (require.main === module) {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) { console.error("ci-retry-dropped: " + /** @type {Error} */ (e).message + "\n" + USAGE); process.exit(3); }
  retry(o).then((r) => { process.exitCode = r.code; }, (e) => { console.error("ci-retry-dropped: " + e.message); process.exitCode = 3; });
}
