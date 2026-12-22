"use strict";
// What npm test runs: node --test with the arguments as given, inside one temp folder per run.
//   node scripts/run-tests.js --test-timeout=180000 "test/*.test.js"
// Everything the run puts in the temp folder goes into byxr-<this pid>-XXXXXX, removed at the end. A runner killed outright leaves its folder;
// the next run removes it. BYX_TEST_RUN_PARENT moves the parent folder (test/run-tests.test.js only).
const fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");

const NAME = /^byxr-(\d+)-[A-Za-z0-9]{6}$/;
const CHILD_PID = "child.pid";
const RM = { recursive: true, force: true, maxRetries: 5, retryDelay: 200 };
const WIN = process.platform === "win32";

// macOS: /tmp, because socket paths are limited to 104 bytes and the default temp folder there is long
const parent = process.env.BYX_TEST_RUN_PARENT || (process.platform === "darwin" ? "/tmp" : os.tmpdir());

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code !== "ESRCH"; } };

/** remove the folders of runs whose runner and child are both gone; in any doubt, leave it */
function sweep() {
  let names = [];
  try { names = fs.readdirSync(parent); } catch { return; }
  for (const name of names) {
    const m = NAME.exec(name);
    if (!m) continue;
    try {
      const dir = path.join(parent, name), st = fs.lstatSync(dir);
      if (!st.isDirectory() || (process.getuid && st.uid !== process.getuid()) || alive(Number(m[1]))) continue;
      let child = null;
      try { child = fs.readFileSync(path.join(dir, CHILD_PID), "utf8"); } catch (e) { if (e.code !== "ENOENT") continue; }
      if (child === null) { if (Date.now() - st.mtimeMs < 3600 * 1000) continue; }
      else if (!/^[1-9]\d*$/.test(child) || alive(Number(child))) continue;
      fs.rmSync(dir, RM);
    } catch { /* never stops the tests */ }
  }
}

function remove(dir) {
  try { fs.rmSync(dir, RM); }
  catch (e) {
    let left = [];
    try { left = fs.readdirSync(dir, { recursive: true }); } catch { /* unreadable */ }
    console.error("run-tests: could not remove " + dir + " (" + e.message + "). Left: " + (left.slice(0, 20).join(", ") || "unknown") + (left.length > 20 ? ", and " + (left.length - 20) + " more" : "") + ". The next run tries again.");
  }
}

sweep();
const runDir = fs.mkdtempSync(path.join(parent, "byxr-" + process.pid + "-"));
const child = cp.spawn(process.execPath, ["--test", ...process.argv.slice(2)], {
  stdio: "inherit",
  env: { ...process.env, TMPDIR: runDir, TMP: runDir, TEMP: runDir, BYX_TEST_RUN_DIR: runDir, BYX_TEST_BASE_TMP: process.env.BYX_TEST_BASE_TMP || os.tmpdir() },
});

let stopped = null, killTimer = null;
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) {
  process.on(signal, () => {
    if (stopped) return;
    stopped = signal;
    // on Windows the console sends Ctrl+C to the child too, and child.kill would end it without its own clean-up.
    // node --test stops its test files on SIGINT and SIGTERM but not on SIGHUP, so a closed terminal is passed on as SIGTERM.
    if (!WIN) child.kill(signal === "SIGHUP" ? "SIGTERM" : signal);
    killTimer = setTimeout(() => child.kill("SIGKILL"), 10000);
  });
}

function finish(code) {
  clearTimeout(killTimer);
  remove(runDir);
  process.exit(stopped ? 128 + os.constants.signals[stopped] : code);
}
child.once("error", (e) => { console.error("run-tests: could not start node --test: " + e.message); finish(1); });
child.once("exit", (code, signal) => finish(signal ? 128 + os.constants.signals[signal] : code));
if (child.pid) { try { fs.writeFileSync(path.join(runDir, CHILD_PID), String(child.pid)); } catch (e) { console.error("run-tests: " + e.message); } }
