"use strict";
// npm run test:ci [-- --record <file>]: npm test, and when a few test files fail, those files once more. What CI runs (.github/workflows/test.yml);
// npm test itself never tries again. The second run's exit code is the result. See docs/agents/tests.md.
const fs = require("fs"), os = require("os"), path = require("path");
const { suite, run, posix } = require("./suite");

const ROOT = path.join(__dirname, "..", "..");
const MAX_FILES = 5;

/** NODE_OPTIONS without --test-shard: a shard of a few files runs none of them, or only some, and still exits 0 */
const unsharded = (options = "") => options.replace(/(^|\s)--test-shard(=|\s+)\S+/g, "$1").trim();
const shardOf = (options = "") => (/(?:^|\s)--test-shard(?:=|\s+)(\d+\/\d+)/.exec(options) || [])[1] || "1/1";

/** what failed in the run without being named, or "": a second try of the named files alone would hide it */
function unnamed(tests, sums, failed) {
  const total = sums.find((s) => !s.file), silent = sums.find((s) => s.file && !s.ok && !failed.includes(s.file));
  if (!total) return "the run has no final count";
  if (silent) return silent.file + " failed, but no failed test in it is named";
  const named = tests.filter((t) => !t.ok && !t.todo && !t.suite).length;
  return named < total.failed ? total.failed + " tests failed, but only " + named + " are named" : "";
}

/** why the failed files are not run again, or "" (hidden: unnamed() of this run) */
function noRetry(code, failed, files, hidden = "") {
  if (code !== 1) return "the run ended with code " + code + " (a guard stop or a signal), not 1";
  if (!failed.length) return "no failed test file is named";
  const other = failed.find((f) => !files.includes(f));
  if (other !== undefined) return other + " is not a test file of the suite";
  if (hidden) return hidden;
  if (failed.length > MAX_FILES) return failed.length + " test files failed, more than " + MAX_FILES;
  return "";
}

/**
 * mask(text): text without the folders, the user name and the host name of this machine. mask.testName(text), for a test's name: only without the folders,
 * because a user name can be an ordinary word there ("runner" on GitHub's machines), and the same test must have the same name on every OS.
 */
function masker(root) {
  const real = (p) => { try { return fs.realpathSync.native(p); } catch { return p; } };
  const folders = [[root, "<repo>"], [os.tmpdir(), "<tmp>"], [os.homedir(), "<home>"]]
    .flatMap(([p, as]) => [p, real(p)].flatMap((f) => [[f, as], [posix(f), as]])).filter(([f]) => f.length > 3).sort((a, b) => b[0].length - a[0].length);
  let user = "";
  try { user = os.userInfo().username; } catch { /* no entry for this uid */ }
  const names = [[user, "<user>"], [os.hostname(), "<host>"]].filter(([n]) => n.length > 2)
    .map(([n, as]) => [new RegExp("(?<![A-Za-z0-9])" + n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?![A-Za-z0-9])", "gi"), as]);
  const testName = (text) => {
    // shares first: with its doubled backslashes collapsed, a plain \\server\share would no longer look like one. Not after a drive
    // ("C:\\" is a quoted drive path) or inside a name (a doubled separator of a quoted path).
    let s = String(text).replace(/(?<!(?<![A-Za-z])[A-Za-z]:|[\\\w.$)-])(?:\\{2,}|(?<![:/<>])\/\/)[^\\/\s'"][^\s'"]*/g, "<path>")
      .replace(/\\\\/g, "\\");      // a path quoted in an assert message has its backslashes doubled
    for (const [f, as] of folders) s = s.split(f).join(as);
    // any other absolute path: a drive, what is left of a share, or two folders or more from the top
    s = s.replace(/(?<![A-Za-z])[A-Za-z]:[\\/][^\s'"]*|\\\\[^\s'"]+|file:\/\/[^\s'"]*|(?<![\w.<>/\\-])\/(?:[^\s'"/]+\/)+[^\s'"]*/g, "<path>");
    return s;
  };
  const mask = (text) => names.reduce((s, [re, as]) => s.replace(re, as), testName(text));
  return Object.assign(mask, { testName });
}

const readLines = (file) => {
  try { return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); }
  catch { return []; }      // stopped before any test, or cut off in the middle of a line
};

// for the job summary: every character that Markdown or HTML reads becomes an entity
const cell = (text) => String(text).replace(/[\r\n]+/g, " ").replace(/[&<>|\\`*_\[\]#!~@$]/g, (c) => "&#" + c.charCodeAt(0) + ";");
const command = (text) => String(text).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");

function summary(record) {
  const where = record.os + " " + record.shard;
  const rows = record.tests.map((t) => "| " + [t.name, t.file, where, t.error, t.second || "not run again"].map(cell).join(" | ") + " |");
  return "### Tests that failed on the first try\n\n"
    + (record.retried ? "" : "No second try: " + cell(record.reason) + ".\n\n")
    + (rows.length ? "| Test | File | OS and shard | First error line | Second try |\n|---|---|---|---|---|\n" + rows.join("\n") + "\n" : "");
}

/** a write-up that cannot be written is said and does not change the result */
function write(file, how) {
  try { how(); } catch (e) { console.error("test:ci: could not write " + path.basename(file) + " (" + e.code + ")"); }
}

async function main(argv, root = ROOT, env = process.env) {
  const recordFile = argv[0] === "--record" && argv[1] ? path.resolve(argv[1]) : "";
  if (argv.length && !(recordFile && argv.length === 2)) { console.error("usage: npm run test:ci [-- --record <file>]"); return 2; }
  const { flags, files } = suite(root);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-ci-"));
  try {
    const rel = (file) => { try { return posix(path.relative(fs.realpathSync(root), fs.realpathSync(file))); } catch { return path.basename(String(file)); } };
    const once = async (n, list, runEnv) => {
      const out = path.join(dir, "times-" + n);
      const code = await run(root, flags, list, out, runEnv);
      const lines = readLines(out).map((t) => ({ ...t, file: t.summary && !t.file ? "" : rel(t.file) }));
      return { code, tests: lines.filter((t) => !t.summary), sums: lines.filter((t) => t.summary) };
    };
    const first = await once(1, files, env);
    if (first.code === 0) return 0;

    const bad = first.tests.filter((t) => !t.ok && !t.todo);
    const failed = [...new Set(bad.map((t) => t.file))].sort();
    const reason = noRetry(first.code, failed, files, unnamed(first.tests, first.sums, failed));
    let code = first.code, second = null;
    if (reason) console.log("test:ci: no second try: " + reason + ".");
    else {
      console.log("\ntest:ci: running the failed test file" + (failed.length > 1 ? "s" : "") + " once more: " + failed.join(", ") + "\n");
      second = await once(2, failed, { ...env, NODE_OPTIONS: unsharded(env.NODE_OPTIONS) });
      code = second.code;
      const missing = failed.filter((f) => !second.tests.some((t) => t.file === f));
      if (code === 0 && missing.length) { console.error("test:ci: the second run has no result for " + missing.join(", ") + ", so the run stays red."); code = 1; }
    }

    const mask = masker(root);
    const result = (t) => {
      if (!second) return null;
      const inFile = second.tests.filter((s) => s.file === t.file);
      // a suite that passed has no line of its own, and neither has a file that failed by itself (a crash while loading, its exit code, a root-level
      // after hook: named by its path, relative or absolute): judged by the whole file
      if (t.suite || rel(path.resolve(root, t.name)) === t.file) return !inFile.length ? "not run" : inFile.every((s) => s.ok || s.todo) ? "passed" : "failed";
      const again = inFile.filter((s) => s.name === t.name);
      return !again.length ? "not run" : again.every((s) => s.ok) ? "passed" : "failed";
    };
    const tests = bad.filter((t) => !t.parent).map((t) => ({
      name: mask.testName(t.name), file: t.file.startsWith("..") || path.isAbsolute(t.file) ? "<outside>/" + path.basename(t.file) : t.file,
      error: mask(t.error || ""), second: result(t),
    }));
    for (const t of tests) if (t.second === "passed") console.log("::warning::" + command("passed only on the second try: " + t.name + " (" + t.file + ")"));
    const record = {
      version: 1, os: env.RUNNER_OS || process.platform, shard: shardOf(env.NODE_OPTIONS),
      runId: env.GITHUB_RUN_ID || null, attempt: env.GITHUB_RUN_ATTEMPT || null, commit: env.GITHUB_SHA || null,
      retried: !reason, reason: reason ? mask(reason) : null, tests,
    };
    if (env.GITHUB_STEP_SUMMARY) write(env.GITHUB_STEP_SUMMARY, () => fs.appendFileSync(env.GITHUB_STEP_SUMMARY, summary(record)));
    if (recordFile) write(recordFile, () => { fs.mkdirSync(path.dirname(recordFile), { recursive: true }); fs.writeFileSync(recordFile, JSON.stringify(record, null, 2) + "\n"); });
    return code;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

if (require.main === module) main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(e); process.exitCode = 1; });
module.exports = { main, noRetry, masker, unsharded };
