#!/usr/bin/env node
"use strict";
// A stand-in for the claude CLI in the tmux tests (BYX_CLAUDE_BIN points here): it writes the hook events Byx's --settings overlay would (SessionStart at once,
// UserPromptSubmit and Stop around each line typed), and starts one marked child (sleep <the number in the file "mark" next to it>; Byx hands an agent a cleaned environment, so the mark cannot come through a variable) so a test can count what is left running.
const fs = require("fs"), cp = require("child_process");
const a = process.argv.slice(2), at = (k) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : null; };
const m = /([^"\\]+\.events\.jsonl)/.exec(at("--settings") || ""), events = m ? m[1] : null, sid = at("--session-id") || at("--resume") || "";
const ev = (name, x = {}) => { if (events) try { fs.appendFileSync(events, JSON.stringify({ t: Date.now(), hook_event_name: name, session_id: sid, ...x }) + "\n"); } catch { /* gone */ } };
let mark = "86399"; try { mark = fs.readFileSync(require("path").join(__dirname, "mark"), "utf8").trim() || mark; } catch { /* unmarked */ }
const kid = cp.spawn("sleep", [mark], { stdio: "ignore" });
const bye = () => { try { kid.kill("SIGKILL"); } catch { /* gone */ } process.exit(0); };
for (const s of ["SIGHUP", "SIGTERM", "SIGINT"]) process.on(s, bye);
const RULE = "\u2500".repeat(40), box = "\r\n" + RULE + "\r\n> \r\n" + RULE + "\x1b[1A\r\x1b[2C";      // an input box as Claude Code draws it, with the cursor in it
process.stdout.write("fake agent " + process.pid + " ready" + box);
ev("SessionStart", { source: at("--resume") ? "resume" : "startup" });
let line = "";      // (the pane's terminal is in cooked mode: Enter arrives as \n)
process.stdin.on("data", (d) => {
  for (const ch of String(d)) {
    if (ch === "\r" || ch === "\n") { ev("UserPromptSubmit", { prompt: line }); process.stdout.write("\r\nyou said: " + line + box); ev("Stop"); line = ""; }
    else line += ch;
  }
});
setInterval(() => {}, 1 << 30);
