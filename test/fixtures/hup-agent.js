#!/usr/bin/env node
"use strict";
// A stand-in for the claude CLI in the direct-backend exit test (BYX_CLAUDE_BIN points here): like tmux-agent.js it writes SessionStart where Byx's --settings overlay
// says, but its marked child ignores SIGHUP and is left running when the agent goes (a background job or an MCP server that outlives the terminal closing). Only a
// signal sent to the whole PTY group ends it, which is what Byx's exit handler must do without tmux.
const fs = require("fs"), cp = require("child_process");
const a = process.argv.slice(2), at = (k) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : null; };
const m = /([^"\\]+\.events\.jsonl)/.exec(at("--settings") || ""), events = m ? m[1] : null, sid = at("--session-id") || at("--resume") || "";
let mark = "86399"; try { mark = fs.readFileSync(require("path").join(__dirname, "mark"), "utf8").trim() || mark; } catch { /* unmarked */ }
cp.spawn(process.execPath, ["-e", "process.on('SIGHUP', () => {}); setInterval(() => {}, 1 << 30);", "hup-kid", mark], { stdio: "ignore" });
process.on("SIGHUP", () => process.exit(0));      // the agent goes on a hang-up, and leaves its child
process.stdout.write("hup agent " + process.pid + " ready\r\n> ");
if (events) try { fs.appendFileSync(events, JSON.stringify({ t: Date.now(), hook_event_name: "SessionStart", session_id: sid, source: "startup" }) + "\n"); } catch { /* gone */ }
setInterval(() => {}, 1 << 30);
