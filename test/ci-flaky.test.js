"use strict";
// scripts/ci-flaky.js: the first-try failures of CI's records, added up. gh is a fake: it writes the files a download would.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const F = require("../scripts/ci-flaky");

const NOW = Date.parse("2026-06-30T00:00:00Z"), DAY = 86400000;
const art = (id, runId, extra = {}) => ({ id, name: "first-try-ubuntu-latest-1-1-" + id, size_in_bytes: 500, expired: false, created_at: new Date(NOW - DAY).toISOString(), workflow_run: { id: runId }, ...extra });
const entry = (name, second = "passed", extra = {}) => ({ name, file: "test/a.test.js", error: "boom", second, ...extra });
const rec = (tests, os = "Linux") => JSON.stringify({ version: 1, os, shard: "1/1", retried: true, tests });

function rig(artifacts, contents) {
  const calls = [], logs = [], dirs = [];
  const gh = (args) => {
    calls.push(args.join(" "));
    if (args[0] === "api") return JSON.stringify({ artifacts: /[?&]page=1$/.test(args[1]) ? artifacts : [] });
    const dir = args[args.indexOf("-D") + 1], a = artifacts.find((x) => x.name === args[args.indexOf("-n") + 1]);
    dirs.push(dir);
    if (contents[a.id] === null) throw new Error("HTTP 502");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "first-try.json"), contents[a.id]);
    return "";
  };
  return { calls, logs, dirs, deps: { gh, log: (l) => logs.push(l), now: () => NOW }, text: () => logs.join("\n") };
}

test("first-try failures per test, most frequent first, with OS counts, results and run links; the temp folder goes", () => {
  const r = rig([art(1, 11), art(2, 22), art(3, 33, { name: "other" }), art(4, 44, { created_at: new Date(NOW - 40 * DAY).toISOString() })], {
    1: rec([entry("rare", "failed"), entry("often")]),
    2: rec([entry("often", "failed")], "Windows"),
  });
  assert.equal(F.report(F.parseArgs(["--repo", "o/r"]), r.deps), 0);
  const out = r.text();
  assert.ok(out.indexOf("often") < out.indexOf("rare"), out);
  assert.match(out, /2 times {2}often {2}\(test\/a\.test\.js\)\n {4}Linux 1, Windows 1; passed on the second try 1, failed twice 1, not run again 0\n {4}https:\/\/github\.com\/o\/r\/actions\/runs\/11\n {4}https:\/\/github\.com\/o\/r\/actions\/runs\/22/);
  assert.equal(r.calls.filter((c) => c.startsWith("run download")).length, 2, "not the other name, nor the old one");
  for (const d of r.dirs) assert.ok(!fs.existsSync(d), d);
});

test("records are untrusted: bad ones are skipped and counted, control characters go", () => {
  const list = [1, 2, 3, 4, 5, 6].map((n) => art(n, n));
  list[4].size_in_bytes = 50e6;
  const r = rig(list, { 1: "not json", 2: JSON.stringify({ version: 1, os: "Linux", tests: "x" }), 3: rec([entry(7)]), 4: null, 5: rec([entry("big")]), 6: rec([entry("es\u001b[2Jc\nape")]) });
  F.report(F.parseArgs([]), r.deps);
  assert.match(r.text(), /es \[2Jc ape/);
  assert.ok(!r.text().includes("\u001b"));
  assert.match(r.text(), /5 records skipped/);
  assert.ok(!r.calls.some((c) => c.includes("-n " + list[4].name)), "a large artifact is not downloaded");
});

test("nothing found says so; bad arguments are refused", () => {
  const r = rig([], {});
  F.report(F.parseArgs(["--days", "7"]), r.deps);
  assert.match(r.text(), /No first-try failures in the last 7 days/);
  for (const bad of [["--days", "x"], ["--repo", "no"], ["--repo", "../.."], ["7"], ["--days"]]) assert.throws(() => F.parseArgs(bad), JSON.stringify(bad));
});
