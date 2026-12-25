"use strict";
// What npm test runs, read from package.json so that test:fast, test:slow and test:changed cannot drift from it.
const fs = require("fs"), path = require("path"), cp = require("child_process");
const { pathToFileURL } = require("url");

const posix = (p) => p.split(path.sep).join("/");

/** { flags, files }: the options and the test files of the "test" script */
function suite(root) {
  const script = require(path.join(root, "package.json")).scripts.test;
  const args = [...script.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]).slice(2);      // after "node scripts/run-tests.js"
  const flags = args.filter((a) => a.startsWith("-"));
  const files = [...new Set(args.filter((a) => !a.startsWith("-")).flatMap((g) => fs.globSync(g, { cwd: root }).map(posix)))].sort();
  return { flags, files };
}

/** run the files through scripts/run-tests.js; times = a file to get one JSON line per test. Returns the exit code. */
function run(root, flags, files, times) {
  if (!files.length) return 0;
  const reporters = times
    ? ["--test-reporter=spec", "--test-reporter-destination=stdout", "--test-reporter=" + pathToFileURL(path.join(__dirname, "times.js")).href, "--test-reporter-destination=" + times]
    : [];
  const r = cp.spawnSync(process.execPath, [path.join(root, "scripts", "run-tests.js"), ...flags, ...reporters, ...files], { cwd: root, stdio: "inherit" });
  return r.status ?? 1;
}

module.exports = { suite, run, posix };
