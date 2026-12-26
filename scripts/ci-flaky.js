#!/usr/bin/env node
// Which tests fail on their first try in CI: adds up the records that scripts/tests/ci.js uploads (kept 90 days at most). Run it by hand on a
// maintainer's machine (it needs the gh CLI, signed in). It is not part of CI and nothing starts it.
//   node scripts/ci-flaky.js [--days <n, default 30>] [--repo <owner/name>]
// A pull request from a fork can upload anything under these names, so what is in a record is only ever shown, after checks: never used as a
// path or a command.
"use strict";
const fs = require("fs"), os = require("os"), path = require("path");
const { spawnSync } = require("child_process");

const DEFAULTS = { repo: "svumo/Byx", days: 30 };
const USAGE = "usage: node scripts/ci-flaky.js [--days <n>] [--repo <owner/name>]";
const NAME = /^first-try-[\w.-]{1,100}$/;
const MAX_BYTES = 1024 * 1024, MAX_TESTS = 500, MAX_PAGES = 50, MAX_LINKS = 5;

function parseArgs(argv) {
  const o = { ...DEFAULTS };
  for (let i = 0; i < argv.length; i += 2) {
    const a = argv[i], v = argv[i + 1];
    if (a !== "--days" && a !== "--repo") throw new Error("unknown argument " + a);
    if (v === undefined) throw new Error(a + " needs a value");
    if (a === "--repo") o.repo = v;
    else if (/^\d+$/.test(v) && Number(v) > 0) o.days = Number(v);
    else throw new Error("--days needs a whole number of days");
  }
  if (!/^\w[\w.-]*\/\w[\w.-]*$/.test(o.repo)) throw new Error("--repo must be owner/name");
  return o;
}

function ghSync(args) {
  const r = spawnSync("gh", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, timeout: 120000 });
  if (r.status !== 0) throw new Error("gh " + args.slice(0, 2).join(" ") + " failed: " + (r.error ? r.error.message : r.stderr));
  return r.stdout;
}

/** the record artifacts newer than the cut-off; the list comes newest first */
function list(o, gh, since) {
  const found = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const all = JSON.parse(gh(["api", "repos/" + o.repo + "/actions/artifacts?per_page=100&page=" + page])).artifacts || [];
    found.push(...all.filter((a) => NAME.test(a.name) && !a.expired && Date.parse(a.created_at) >= since && a.workflow_run && Number.isSafeInteger(a.workflow_run.id)));
    if (!all.length || all.every((a) => Date.parse(a.created_at) < since)) break;
  }
  return found;
}

const clean = (s) => s.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]/g, " ").slice(0, 300);
const str = (v) => typeof v === "string" && v.length > 0;

/** the record in dir, checked and cleaned; throws on anything else */
function read(dir) {
  const file = path.join(dir, "first-try.json"), stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error("not a record file");
  const r = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!r || r.version !== 1 || !str(r.os) || !Array.isArray(r.tests) || r.tests.length > MAX_TESTS) throw new Error("not a record");
  return { os: clean(r.os), tests: r.tests.map((t) => {
    if (!t || !str(t.name) || !str(t.file) || ![null, "passed", "failed", "not run"].includes(t.second)) throw new Error("not a test entry");
    return { name: clean(t.name), file: clean(t.file), second: t.second };
  }) };
}

function report(o, { gh = ghSync, log = console.log, now = Date.now } = {}) {
  const tests = new Map();
  let skipped = 0;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "byx-flaky-"));
  try {
    for (const a of list(o, gh, now() - o.days * 86400000)) {
      let record;
      try {
        if (!Number.isSafeInteger(a.id) || !(a.size_in_bytes <= MAX_BYTES)) throw new Error("too large");
        const dir = path.join(tmp, String(a.id));
        gh(["run", "download", String(a.workflow_run.id), "--repo", o.repo, "-n", a.name, "-D", dir]);
        record = read(dir);
      } catch { skipped++; continue; }
      for (const t of record.tests) {
        const key = JSON.stringify([t.file, t.name]);
        const e = tests.get(key) || { name: t.name, file: t.file, count: 0, os: new Map(), passed: 0, failed: 0, other: 0, runs: new Set() };
        tests.set(key, e);
        e.count++;
        e.os.set(record.os, (e.os.get(record.os) || 0) + 1);
        e[t.second === "passed" ? "passed" : t.second === "failed" ? "failed" : "other"]++;
        e.runs.add(a.workflow_run.id);
      }
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  if (!tests.size) log("No first-try failures in the last " + o.days + " days.");
  for (const e of [...tests.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))) {
    log(e.count + (e.count === 1 ? " time  " : " times  ") + e.name + "  (" + e.file + ")");
    log("    " + [...e.os].sort().map(([k, n]) => k + " " + n).join(", ") + "; passed on the second try " + e.passed + ", failed twice " + e.failed + ", not run again " + e.other);
    for (const id of [...e.runs].slice(0, MAX_LINKS)) log("    https://github.com/" + o.repo + "/actions/runs/" + id);
    if (e.runs.size > MAX_LINKS) log("    and " + (e.runs.size - MAX_LINKS) + " more runs");
  }
  if (skipped) log(skipped + " record" + (skipped === 1 ? "" : "s") + " skipped (unreadable, too large or not in the expected shape).");
  return 0;
}

module.exports = { parseArgs, report };
if (require.main === module) {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) { console.error("ci-flaky: " + /** @type {Error} */ (e).message + "\n" + USAGE); process.exit(3); }
  try { process.exitCode = report(o); } catch (e) { console.error("ci-flaky: " + /** @type {Error} */ (e).message); process.exitCode = 3; }
}
