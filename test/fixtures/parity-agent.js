#!/usr/bin/env node
"use strict";
// A stand-in for the claude CLI in the parity suite (test/parity/), the same program on Windows, Linux and macOS. It is NOT claude. BYX_CLAUDE_BIN points at it
// (on Windows through a .cmd wrapper, since node-pty starts a .cmd through cmd.exe and cannot start a .js: see test/parity/helpers.js).
// It writes the hook events Byx's --settings overlay would (SessionStart with a transcript_path, UserPromptSubmit and Stop around each line), transcript lines, and
// it starts one child process, so a test can check that Stop leaves nothing behind. Its pids go to <cwd>/.parity/<session id>.pids as { agent, kid }.
// What it does with a line typed into it (raw mode: it echoes what it is sent, as a TUI would, so Byx sees a paste arrive):
//   perm     asks for permission to run "npm test" through Byx's own PermissionRequest hook (the command in the --settings overlay), prints the decision
//   busy     starts a turn that only ends on Escape (an interrupt)
//   anything else: "you said: <line>", one turn
// A line typed while a turn is busy waits, as in Claude Code's own queue: a "queue-operation" enqueue line.
const fs = require("fs"), path = require("path"), cp = require("child_process");
// `claude auth status` (the server asks per account, no terminal): no answer, exit 1, so the sign-in state stays unknown. Running on here left the agent and its child
// behind for good when the test server was killed first.
if (process.argv[2] === "auth") process.exit(1);
const a = process.argv.slice(2), at = (k) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : null; };
const settings = at("--settings") || "";
// (the overlay is JSON with quoted paths; cmd.exe on Windows may have touched the quotes, so the paths are found by their endings rather than parsed)
const pick = (re) => { const m = re.exec(settings); return m ? m[1] : null; };
const events = pick(/([^"\\]+\.events\.jsonl)/), permScript = pick(/([^"\\]+terminal-perm-hook\.js)/), permDir = pick(/([^"\\]+\.perm)(?=[\\"]|$)/);
const sid = at("--session-id") || at("--resume") || "00000000-0000-4000-8000-000000000000";
const own = path.join(process.cwd(), ".parity"); try { fs.mkdirSync(own, { recursive: true }); } catch { /* there */ }
const trFile = path.join(own, sid + ".jsonl");
const ev = (name, x = {}) => { if (events) try { fs.appendFileSync(events, JSON.stringify({ t: Date.now(), hook_event_name: name, session_id: sid, transcript_path: trFile, cwd: process.cwd(), permission_mode: at("--permission-mode") || "default", ...x }) + "\n"); } catch { /* gone */ } };
let n = 0;
const tr = (o) => { try { fs.appendFileSync(trFile, JSON.stringify({ sessionId: sid, uuid: "u" + process.pid + "-" + ++n, timestamp: new Date().toISOString(), cwd: process.cwd(), ...o }) + "\n"); } catch { /* gone */ } };
const say = (text) => tr({ type: "assistant", message: { id: "msg_" + process.pid + "_" + n, role: "assistant", model: "fake-parity", content: [{ type: "text", text }], usage: { input_tokens: 1, output_tokens: 1 } } });
const out = (s) => { if (s.startsWith("\r\n")) s = "\r\n\x1b[J" + s.slice(2); try { process.stdout.write(s); } catch { process.exit(0); } };

const kid = cp.spawn(process.execPath, ["-e", "setInterval(() => {}, 1 << 30)", "parity-kid"], { stdio: "ignore" });
try { fs.writeFileSync(path.join(own, sid + ".pids"), JSON.stringify({ agent: process.pid, kid: kid.pid })); } catch { /* gone */ }
const bye = () => { try { kid.kill("SIGKILL"); } catch { /* gone */ } process.exit(0); };
for (const s of ["SIGHUP", "SIGTERM", "SIGINT"]) process.on(s, bye);
process.on("exit", () => { try { kid.kill("SIGKILL"); } catch { /* gone */ } });

let busy = false, hook = null;
// an input box as Claude Code draws it, between two rules, with the cursor in it (Byx types only into a box it can see)
const RULE = "\u2500".repeat(40), prompt = () => out("\r\n" + RULE + "\r\n> \r\n" + RULE + "\x1b[1A\r\x1b[2C");
function turnEnd(text) { busy = false; say(text); ev("Stop", { last_assistant_message: text }); out("\r\n" + text); prompt(); }
function askPermission() {
  if (!permScript || !permDir) return turnEnd("permission: no hook");
  const req = { session_id: sid, hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: "npm test", description: "Run the tests" },
    permission_suggestions: [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "npm test" }], behavior: "allow", destination: "session" }] };
  out("\r\nDo you want to run npm test? (asking Byx)");
  hook = cp.spawn(process.execPath, [permScript, permDir], { stdio: ["pipe", "pipe", "ignore"] });
  let got = ""; hook.stdout.on("data", (d) => { got += d; });
  hook.on("close", () => { hook = null; let d = null; try { d = JSON.parse(got).hookSpecificOutput.decision; } catch { /* nothing printed */ } turnEnd("permission: " + (d ? d.behavior + (d.updatedPermissions ? " (session)" : "") : "none")); });
  hook.stdin.end(JSON.stringify(req));
}
function line(text) {
  const t = text.trim(); if (!t) { prompt(); return; }
  busy = true; ev("UserPromptSubmit", { prompt: t }); tr({ type: "user", message: { role: "user", content: t } });
  if (t === "perm") return askPermission();
  if (t === "busy") { out("\r\nworking until interrupted"); prompt(); return; }
  turnEnd("you said: " + t);
}

out("parity agent " + process.pid + " ready");
prompt();
ev("SessionStart", { source: at("--resume") ? "resume" : "startup" });
if (process.stdin.isTTY) { try { process.stdin.setRawMode(true); } catch { /* not a tty */ } }
else process.stdin.on("end", bye);      // started through a pipe: its parent is gone
let typed = "";
process.stdin.on("data", (d) => {
  let s = String(d).replace(/\x1b\[20[01]~/g, "");      // bracketed paste markers
  if (s === "\x1b") { if (busy && !hook) turnEnd("interrupted"); return; }
  s = s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
  for (const ch of s) {
    if (ch === "\r" || ch === "\n") { const l = typed; typed = ""; if (!busy) line(l); else if (l.trim()) { tr({ type: "queue-operation", operation: "enqueue", content: l.trim() }); prompt(); } }
    else if (ch === "\x03") bye();
    else if (ch >= " ") { typed += ch; out(ch); }
  }
});
setInterval(() => {}, 1 << 30);
