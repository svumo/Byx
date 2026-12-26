"use strict";
// What npm test runs, read from package.json so that test:fast, test:slow and test:changed cannot drift from it.
const fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");
const { pathToFileURL } = require("url");

const posix = (p) => p.split(path.sep).join("/");

// The tests that always run, whatever was picked or left out.
// GUARDS look at the whole repo: test:changed runs them after any change.
const GUARDS = ["test/stripped.test.js", "test/no-personal-data.test.js", "test/root-layout.test.js", "test/security-release-gate.test.js"];
// SECURITY start real servers, so they are slow, and test:fast runs them all the same.
const SECURITY = [
  "test/device-scope.test.js", "test/devices-http.test.js", "test/https-redirect.test.js", "test/outside-http.test.js", "test/profiles-matrix.test.js",
  "test/read-only-lists.test.js", "test/read-only-walk-files.test.js", "test/read-only-walk.test.js", "test/security-release-gate.test.js", "test/stepup-http.test.js",
  "test/sync-desktop.test.js", "test/v2-livebrowser.test.js",      // named in docs/SECURITY-FIXES.md; test/test-tiers.test.js keeps the two in step
];

/** { flags, files }: the options and the test files of the "test" script */
function suite(root) {
  const script = require(path.join(root, "package.json")).scripts.test;
  const args = [...script.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]).slice(2);      // after "node scripts/run-tests.js"
  const flags = args.filter((a) => a.startsWith("-"));
  const files = [...new Set(args.filter((a) => !a.startsWith("-")).flatMap((g) => fs.globSync(g, { cwd: root }).map(posix)))].sort();
  return { flags, files };
}

// A signal to test:fast, test:slow or test:changed goes on to the run, which stops its tests and removes its folder; we wait for it.
// On Windows the console sends Ctrl+C to the whole group itself.
let stopped = null;
const live = new Set();
function passSignalsOn() {
  if (passSignalsOn.done) return;
  passSignalsOn.done = true;
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => {
      stopped = stopped || signal;
      if (process.platform !== "win32") for (const child of live) child.kill(signal);
    });
  }
}

/**
 * Run the files through scripts/run-tests.js; times = a file to get one JSON line per test; env = its environment. Resolves the exit code: the run's, or
 * 128 + the signal's number when this process was told to stop (then nothing more is started).
 */
function run(root, flags, files, times, env = process.env) {
  passSignalsOn();
  const stopCode = () => 128 + os.constants.signals[stopped];
  if (stopped) return Promise.resolve(stopCode());
  if (!files.length) return Promise.resolve(0);
  const reporters = times
    ? ["--test-reporter=spec", "--test-reporter-destination=stdout", "--test-reporter=" + pathToFileURL(path.join(__dirname, "times.js")).href, "--test-reporter-destination=" + times]
    : [];
  return new Promise((resolve) => {
    const child = cp.spawn(process.execPath, [path.join(root, "scripts", "run-tests.js"), ...flags, ...reporters, ...files], { cwd: root, env, stdio: "inherit" });
    live.add(child);
    const end = (code) => { live.delete(child); resolve(stopped ? stopCode() : code); };
    child.once("error", (e) => { console.error("could not start the test run: " + e.message); end(1); });
    child.once("exit", (code, signal) => end(signal ? 128 + os.constants.signals[signal] : code ?? 1));
  });
}

module.exports = { suite, run, posix, GUARDS, SECURITY };
