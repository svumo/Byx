"use strict";
// This user's processes by command line, for the tests that count what is left running (tmux, the direct backend's exit). Linux reads /proc; macOS asks ps
// (/bin/ps -axww -o pid=,uid=,command=: the command is the last column and keeps its spaces). Elsewhere: none.
const fs = require("node:fs");
const cp = require("node:child_process");

const uid = typeof process.getuid === "function" ? process.getuid() : -1;

/** [{ pid, cmd }] of this user's processes (not this test process) */
function processes() {
  const out = [];
  if (process.platform === "linux") {
    for (const d of fs.readdirSync("/proc")) {
      if (!/^\d+$/.test(d)) continue;
      let c = ""; try { c = fs.readFileSync("/proc/" + d + "/cmdline", "utf8").split("\0").join(" "); } catch { continue; }
      out.push({ pid: Number(d), cmd: c });
    }
  } else if (process.platform === "darwin") {
    let text = ""; try { text = cp.execFileSync("/bin/ps", ["-axww", "-o", "pid=,uid=,command="], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", LC_ALL: "C" }, maxBuffer: 16 << 20 }); } catch { return out; }
    for (const l of text.split("\n")) {
      const m = /^\s*(\d+)\s+(\d+)\s(.*)$/.exec(l); if (!m || Number(m[2]) !== uid) continue;
      out.push({ pid: Number(m[1]), cmd: m[3] });
    }
  }
  return out.filter((p) => p.pid !== process.pid);
}
/** pids whose command line has every word */
const pidsWith = (...words) => processes().filter((p) => words.every((w) => p.cmd.includes(w))).map((p) => p.pid);

module.exports = { processes, pidsWith };
