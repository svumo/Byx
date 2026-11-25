#!/usr/bin/env node
"use strict";
// A stand-in for the claude CLI in the load test (scripts/load-test.js points BYX_CLAUDE_BIN here). It is NOT claude: it draws a TUI-ish screen the way Claude Code's Ink
// renderer does (colours, box lines, a spinner and footer redrawn in place by moving the cursor up and clearing), at a set rate, and writes the hook events Byx's
// --settings overlay would (SessionStart with a transcript_path, then UserPromptSubmit / Stop around each busy spell) and transcript lines, so the whole path is exercised:
// the PTY (or tmux) stream, the headless screen, the events tail, the transcript tail and the bridge.
// Each content line carries a marker "@@<seq>:<epoch ms>@@" so a client can time agent output to client frame.
// The settings come from load.json in the folder it runs in (Byx hands an agent a cleaned environment, so they cannot come through a variable):
//   { fps: screen redraws a second while busy, lines: content lines a second while busy, busyMs, idleMs, transcript: the folder for its transcript file }
const fs = require("fs"), path = require("path");
const a = process.argv.slice(2), at = (k) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : null; };
const m = /([^"\\]+\.events\.jsonl)/.exec(at("--settings") || ""), events = m ? m[1] : null, sid = at("--session-id") || at("--resume") || "00000000-0000-4000-8000-000000000000";
let cfg = {}; try { cfg = JSON.parse(fs.readFileSync(path.join(process.cwd(), "load.json"), "utf8")); } catch { /* defaults */ }
const fps = Math.max(1, cfg.fps || 10), lines = Math.max(0, cfg.lines != null ? cfg.lines : 20), busyMs = cfg.busyMs || 20000, idleMs = cfg.idleMs || 10000;
const trDir = cfg.transcript || process.cwd(), trFile = path.join(trDir, sid + ".jsonl");
const ev = (name, x = {}) => { if (events) try { fs.appendFileSync(events, JSON.stringify({ t: Date.now(), hook_event_name: name, session_id: sid, transcript_path: trFile, cwd: process.cwd(), permission_mode: "default", ...x }) + "\n"); } catch { /* gone */ } };
const tr = (o) => { try { fs.appendFileSync(trFile, JSON.stringify({ sessionId: sid, timestamp: new Date().toISOString(), cwd: process.cwd(), ...o }) + "\n"); } catch { /* gone */ } };
for (const s of ["SIGHUP", "SIGTERM", "SIGINT"]) process.on(s, () => process.exit(0));
const out = (s) => { try { process.stdout.write(s); } catch { process.exit(0); } };

const E = "\x1b[", C = (n, s) => E + "38;5;" + n + "m" + s + E + "0m", W = 100;
const SPIN = ["\u00b7", "\u2722", "\u2733", "\u2736", "\u273b", "\u273d"], TOOLS = ["Read", "Edit", "Bash", "Grep", "Glob", "Write"], FILES = ["src/terminals/index.ts", "server.js", "v2/terminal-bridge.js", "web/src/ui/termView.js", "test/load.test.js"];
const box = (s) => C(244, "\u256d" + "\u2500".repeat(W - 2) + "\u256e") + "\r\n" + C(244, "\u2502") + " " + s.padEnd(W - 4) + " " + C(244, "\u2502") + "\r\n" + C(244, "\u2570" + "\u2500".repeat(W - 2) + "\u256f") + "\r\n";
const FOOT = 5;      // the lines of the bottom block (spinner, box of 3, mode line) that each frame redraws in place
let seq = 0, frame = 0, busy = false, turnStart = 0, turn = 0, msgN = 0, typed = "";
function footer() {
  const spin = busy ? C(174, SPIN[frame % SPIN.length] + " Thinking\u2026 ") + C(246, "(" + Math.round((Date.now() - turnStart) / 1000) + "s \u00b7 \u2191 " + (frame * 37 % 9000) + " tokens \u00b7 esc to interrupt)") : "";
  return E + "2K" + spin + "\r\n" + box("> " + typed) + E + "2K" + C(246, "  ? for shortcuts") + "\r\n";
}
function content() {
  const k = seq % 6, x = TOOLS[seq % TOOLS.length] + "(" + FILES[seq % FILES.length] + ")", mark = "@@" + ++seq + ":" + Date.now() + "@@";
  if (k === 0) return C(114, "\u23fa ") + E + "1m" + x + E + "0m " + mark + "\r\n";
  if (k === 1) return C(246, "  \u23bf  Read " + (40 + seq % 300) + " lines") + " " + mark + "\r\n";
  if (k === 2) return C(150, "+ ") + "      const x = await thing(" + seq + "); // " + mark + "\r\n";
  if (k === 3) return C(203, "- ") + "      const x = thing(" + seq + ");    // " + mark + "\r\n";
  return "  The change keeps the old behaviour and adds a check for the empty case. " + mark + "\r\n";
}
out(E + "2J" + E + "H" + C(174, "\u273b") + " Welcome to the load agent " + process.pid + "\r\n\r\n" + C(246, "  cwd: " + process.cwd()) + "\r\n\r\n" + footer());
ev("SessionStart", { source: at("--resume") ? "resume" : "startup" });
let owed = 0, lastFrame = Date.now();
function draw() {
  const now = Date.now(); frame++;
  let body = ""; if (busy && lines > 0) { owed += lines * (now - lastFrame) / 1000; while (owed >= 1) { body += content(); owed--; } }
  lastFrame = now;
  out(E + FOOT + "A" + E + "J" + body + footer());      // up over the old footer, clear to the end, new lines, the footer again
  if (busy && body && ++msgN % 5 === 0) tr({ type: "assistant", uuid: "u" + seq, message: { id: "msg_" + turn + "_" + msgN, role: "assistant", model: "fake", content: [{ type: "text", text: "Working on step " + msgN + " of turn " + turn + "." }], usage: { input_tokens: 10, output_tokens: 40, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0 } } });
}
function begin(prompt) { busy = true; turn++; turnStart = Date.now(); ev("UserPromptSubmit", { prompt }); tr({ type: "user", uuid: "p" + turn, message: { role: "user", content: prompt } }); setTimeout(end, busyMs * (0.75 + Math.random() / 2)); }
function end() { if (!busy) return; busy = false; ev("Stop", { last_assistant_message: "Done with turn " + turn + "." }); tr({ type: "assistant", uuid: "s" + turn, message: { id: "msg_end_" + turn, role: "assistant", model: "fake", content: [{ type: "text", text: "Done with turn " + turn + "." }], usage: { input_tokens: 5, output_tokens: 10 } } }); setTimeout(() => begin("next step " + (turn + 1)), idleMs * (0.75 + Math.random() / 2)); }
setInterval(() => { if (busy) draw(); }, Math.round(1000 / fps));
setTimeout(() => begin("first step"), Math.random() * idleMs);      // the terminals start their first turn at different moments
process.stdin.on("data", (d) => { for (const ch of String(d)) { if (ch === "\r" || ch === "\n") { const p = typed; typed = ""; if (!busy) begin(p); } else typed += ch; } if (!busy) draw(); });
