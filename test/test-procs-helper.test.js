"use strict";
// test/helpers/procs.js: the process finder the no-leftover-process tests use. Parsing is checked everywhere; the real lookup on Linux and macOS.
const test = require("node:test");
const assert = require("node:assert/strict");
const cp = require("node:child_process");
const { pidsWith, parsePs } = require("./helpers/procs");

const POSIX = process.platform === "linux" || process.platform === "darwin";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("parsePs: pid, uid and the whole command with its spaces; headers and blank lines are dropped", () => {
  const text = "  PID   UID COMMAND\n    1     0 /sbin/launchd\n  812   501 /bin/sleep 999 --mark x\n\n 9001   501 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=/a b\n";
  assert.deepEqual(parsePs(text), [
    { pid: 1, uid: 0, command: "/sbin/launchd" },
    { pid: 812, uid: 501, command: "/bin/sleep 999 --mark x" },
    { pid: 9001, uid: 501, command: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=/a b" },
  ]);
});

test("pidsWith finds a marked child of this user, never this process, and loses it once it is gone", { skip: !POSIX && "needs Linux or macOS" }, async () => {
  const mark = "byxprocs" + process.pid + "x" + Math.random().toString(36).slice(2, 7);
  const child = cp.spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)", mark], { stdio: "ignore" });
  try {
    let found = [];
    for (let i = 0; i < 100 && !found.length; i++) { found = pidsWith(mark); if (!found.length) await sleep(50); }
    assert.deepEqual(found, [child.pid]);
    assert.ok(!pidsWith(process.execPath).includes(process.pid), "this process is never listed");
  } finally {
    child.kill("SIGKILL");
    await new Promise((r) => child.once("exit", r));
  }
  assert.deepEqual(pidsWith(mark), []);
});
