"use strict";
// Finding this user's processes by their command line, for the tests that check nothing is left running.
//   Linux: read /proc/<pid>/cmdline (the arguments joined with spaces).
//   macOS: one `/bin/ps -axww -o pid=,uid=,command=` call (no shell; LC_ALL=C so the columns never change).
//   Elsewhere (Windows): an empty list. The tests that use it skip there.
//
//   pidsWith("sleep", mark)     // pids whose command line contains every word, never this test's own pid
const fs = require("node:fs");
const cp = require("node:child_process");

/** [{pid, uid, command}] from the text `ps -axww -o pid=,uid=,command=` prints (command keeps its spaces) */
function parsePs(text) {
  const out = [];
  for (const line of String(text).split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s(.*)$/.exec(line);
    if (m) out.push({ pid: Number(m[1]), uid: Number(m[2]), command: m[3].trim() });
  }
  return out;
}

function fromProc() {
  const out = [];
  for (const d of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(d)) continue;
    let c = "";
    try { c = fs.readFileSync("/proc/" + d + "/cmdline", "utf8").split("\0").join(" "); } catch { continue; }
    out.push({ pid: Number(d), command: c });
  }
  return out;
}

function fromPs() {
  let text = "";
  try { text = cp.execFileSync("/bin/ps", ["-axww", "-o", "pid=,uid=,command="], { encoding: "utf8", timeout: 5000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, LC_ALL: "C" }, stdio: ["ignore", "pipe", "ignore"] }); } catch { return []; }
  const uid = typeof process.getuid === "function" ? process.getuid() : -1;
  return parsePs(text).filter((r) => r.uid === uid);
}

/** this user's processes as [{pid, command}] (the platform decides how they are read) */
function processes(platform = process.platform) {
  if (platform === "linux") return fromProc();
  if (platform === "darwin") return fromPs();
  return [];
}

/** pids whose command line has every word, without this process */
function pidsWith(...words) {
  return processes().filter((r) => r.pid !== process.pid && words.every((w) => r.command.includes(w))).map((r) => r.pid);
}

module.exports = { pidsWith, processes, parsePs };
