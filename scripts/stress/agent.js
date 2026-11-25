#!/usr/bin/env node
"use strict";
// Stress-test replay driver: a stand-in for the claude CLI (BYX_CLAUDE_BIN points here) that plays back a recorded Claude Code session and does real work in its pane.
// It is not claude: no network, no account, no model. Byx starts it the way it starts claude (--session-id or --resume, --settings with Byx's hook overlay), and it:
//   - writes the hook events the overlay registers (SessionStart, UserPromptSubmit, Stop) to the events file named in --settings, so Byx's status machine sees real turns;
//   - replays the user and assistant lines of a recorded transcript (a real <session id>.jsonl) into <CLAUDE_CONFIG_DIR>/projects/<slug of cwd>/<sid>.jsonl, a few per
//     turn, with fresh ids and times, so Byx's transcript reader and the chat view do the work they do for a real session;
//   - draws a TUI-like screen for each turn (the replayed text, tool lines, and a spinner redrawn --fps times a second that carries a stamp @@<seq>:<ms>@@, so a client
//     can time output-to-frame latency);
//   - runs real commands in its folder for each turn (npm ci, npm test, npm run web:build, git ...) and streams their output into the pane.
// Its settings come from <cwd>/.git/byx-stress.json (Byx hands an agent a cleaned environment, so they cannot come through a variable):
//   { "source": "<transcript .jsonl>", "setup": [step, ...], "loop": [step, ...], "idleMs": 5000, "fps": 10, "linesPerTurn": 12, "mode": "loop" | "idle", "chunkMB": 32 }
//   a step is [cmd, ...args] (spawned without a shell), or ["@edit"] (appends a line to STRESS.md, for a git commit to follow).
// Typed lines (Enter): "/stress loop", "/stress idle", "/stress runaway" (allocates memory until something stops it), "/stress exit"; any other line is a short turn.
// A summary of each step (command, exit code, seconds) is appended to <cwd>/.git/byx-stress.log.
const fs = require("fs"), path = require("path"), cp = require("child_process"), crypto = require("crypto"), os = require("os");
const a = process.argv.slice(2), at = (k) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : null; };
const m = /([^"\\]+\.events\.jsonl)/.exec(at("--settings") || ""), events = m ? m[1] : null;
const resumed = !!at("--resume"), sid = at("--session-id") || at("--resume") || crypto.randomUUID();
const cwd = process.cwd(), gitDir = path.join(cwd, ".git");
let cfg = {}; try { cfg = JSON.parse(fs.readFileSync(path.join(gitDir, "byx-stress.json"), "utf8")); } catch { /* defaults */ }
const conf = { idleMs: 5000, fps: 10, linesPerTurn: 12, mode: "loop", setup: [], loop: [], chunkMB: 32, ...cfg };
const cfgDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
const tdir = path.join(cfgDir, "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
try { fs.mkdirSync(tdir, { recursive: true }); } catch { /* read-only: no transcript */ }
const tfile = path.join(tdir, sid + ".jsonl");
const logFile = path.join(gitDir, "byx-stress.log");
const note = (o) => { try { fs.appendFileSync(logFile, JSON.stringify({ t: Date.now(), pid: process.pid, sid: sid.slice(0, 8), ...o }) + "\n"); } catch { /* no .git */ } };
const ev = (name, x = {}) => { if (events) try { fs.appendFileSync(events, JSON.stringify({ t: Date.now(), hook_event_name: name, session_id: sid, transcript_path: tfile, cwd, ...x }) + "\n"); } catch { /* gone */ } };

// ---- the recorded session: its user and assistant lines, replayed in order and round again
let src = [];
try {
  for (const l of fs.readFileSync(conf.source, "utf8").split("\n")) {
    if (!l || l.charCodeAt(0) !== 123) continue;
    let j; try { j = JSON.parse(l); } catch { continue; }
    if ((j.type === "user" || j.type === "assistant") && j.message) src.push(j);
  }
} catch { /* no source: a plain loop */ }
if (!src.length) src = [{ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Working on it." }] } }];
let ptr = 0, lastUuid = null;
function replayLine() {
  const j = JSON.parse(JSON.stringify(src[ptr++ % src.length]));
  const uuid = crypto.randomUUID();
  Object.assign(j, { sessionId: sid, cwd, timestamp: new Date().toISOString(), uuid, parentUuid: lastUuid });
  if (j.message && j.message.id) j.message.id = "msg_" + uuid.replace(/-/g, "").slice(0, 24);
  lastUuid = uuid;
  try { fs.appendFileSync(tfile, JSON.stringify(j) + "\n"); } catch { /* no transcript */ }
  return j;
}

// ---- the screen
const W = () => Math.max(40, (process.stdout.columns || 120) - 2);
const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const say = (s) => process.stdout.write("\r\x1b[2K" + s + "\r\n");
function draw(j) {
  const c = j.message && j.message.content;
  const blocks = typeof c === "string" ? [{ type: "text", text: c }] : Array.isArray(c) ? c : [];
  for (const b of blocks) {
    if (!b) continue;
    if (b.type === "text" && b.text) {
      const lines = String(b.text).split("\n").slice(0, 16);
      lines.forEach((l, i) => say((i ? "  " : (j.type === "user" ? "\x1b[2m> \x1b[0m" : "\x1b[37m⏺\x1b[0m ")) + cut(l, W())));
    } else if (b.type === "tool_use") say("\x1b[32m⏺\x1b[0m \x1b[1m" + b.name + "\x1b[0m(" + cut(JSON.stringify(b.input || {}), W() - b.name.length - 6) + ")");
    else if (b.type === "tool_result") { const t = typeof b.content === "string" ? b.content : JSON.stringify(b.content || ""); say("  ⎿  " + cut(t.split("\n")[0] || "", W() - 6)); }
    else if (b.type === "thinking") say("\x1b[2m✻ Thinking…\x1b[0m");
  }
}
let seq = 0, spin = null, spinAt = 0;
const SP = ["·", "✢", "✳", "✶", "✻", "✽"];
function spinner(on, label) {
  if (spin) { clearInterval(spin); spin = null; }
  if (!on) { process.stdout.write("\r\x1b[2K> "); return; }
  spinAt = Date.now();
  spin = setInterval(() => {
    const s = Math.round((Date.now() - spinAt) / 1000);
    process.stdout.write("\r\x1b[2K\x1b[38;5;174m" + SP[seq % SP.length] + "\x1b[0m " + label + "… (" + s + "s · esc to interrupt) @@" + (++seq) + ":" + Date.now() + "@@");
  }, Math.max(20, Math.round(1000 / conf.fps)));
}

// ---- the work
let child = null, busy = false, mode = conf.mode, setupDone = resumed, loopAt = 0, turnTimer = null, hog = null;
function runStep(step) {
  return new Promise((resolve) => {
    if (step[0] === "@edit") { try { fs.appendFileSync(path.join(cwd, "STRESS.md"), "- " + new Date().toISOString() + " " + crypto.randomBytes(6).toString("hex") + "\n"); } catch { /* ignore */ } return resolve(0); }
    const t0 = Date.now();
    say("\x1b[32m⏺\x1b[0m \x1b[1mBash\x1b[0m(" + step.join(" ") + ")");
    child = cp.spawn(step[0], step.slice(1), { cwd, env: { ...process.env, CI: "1", FORCE_COLOR: "0" }, stdio: ["ignore", "pipe", "pipe"] });
    let carry = "";
    const out = (d) => { const s = carry + String(d); const ls = s.split("\n"); carry = ls.pop(); for (const l of ls) say("  ⎿  " + cut(l.replace(/\r/g, ""), W() - 6)); };
    child.stdout.on("data", out); child.stderr.on("data", out);
    child.on("error", (e) => { say("  ⎿  " + e.message); });
    child.on("close", (code) => { if (carry) say("  ⎿  " + carry); child = null; note({ step: step.join(" "), code, s: Math.round((Date.now() - t0) / 100) / 10 }); resolve(code == null ? -1 : code); });
  });
}
async function turn(prompt, steps) {
  if (busy) return; busy = true;
  ev("UserPromptSubmit", { prompt });
  say("\x1b[2m> \x1b[0m" + cut(prompt, W()));
  spinner(true, "Working");
  let k = 0; const per = Math.max(1, conf.linesPerTurn);
  const drip = setInterval(() => { if (k++ < per) draw(replayLine()); }, 400);
  for (const s of steps) { if (!busy) break; await runStep(s); }
  while (k < per && busy) await new Promise((r) => setTimeout(r, 100));
  clearInterval(drip); spinner(false);
  busy = false; ev("Stop");
  schedule();
}
function nextSteps() {
  if (!setupDone && conf.setup.length) { setupDone = true; return { prompt: "(replay) set up: " + conf.setup.map((s) => s.join(" ")).join(", "), steps: conf.setup }; }
  if (!conf.loop.length) return { prompt: "(replay) carry on", steps: [] };
  const s = conf.loop[loopAt++ % conf.loop.length], steps = Array.isArray(s[0]) ? s : [s];
  return { prompt: "(replay) " + steps.map((x) => x.join(" ")).join(" && "), steps };
}
function schedule() { clearTimeout(turnTimer); if (mode !== "loop") return; turnTimer = setTimeout(() => { if (mode === "loop" && !busy) { const n = nextSteps(); turn(n.prompt, n.steps); } }, conf.idleMs); }

function runaway() {
  mode = "idle"; clearTimeout(turnTimer);
  const held = []; let mb = 0;
  ev("UserPromptSubmit", { prompt: "/stress runaway" }); spinner(true, "Allocating");
  note({ runaway: "start" });
  hog = setInterval(() => {
    const b = Buffer.allocUnsafe(conf.chunkMB * 1048576); crypto.randomFillSync(b); held.push(b); mb += conf.chunkMB;     // random bytes: zram cannot squash them away
    if (mb % 256 === 0) { say("allocated " + mb + " MB"); note({ runaway: mb }); }
  }, 50);
}

// ---- the person (Byx types into the pane; it is in cooked mode, so Enter arrives as \n)
function command(line) {
  const c = line.trim();
  if (c === "/stress loop") { mode = "loop"; ev("UserPromptSubmit", { prompt: c }); say("loop on"); ev("Stop"); if (!busy) schedule(); return; }
  if (c === "/stress idle") { mode = "idle"; clearTimeout(turnTimer); if (child) try { child.kill("SIGTERM"); } catch { /* gone */ } ev("UserPromptSubmit", { prompt: c }); say("idle"); if (!busy) ev("Stop"); return; }
  if (c === "/stress runaway") return runaway();
  if (c === "/stress exit") return bye();
  if (busy) { say("(queued while busy) " + c); return; }
  turn(c, []);
}
let line = "";
process.stdin.on("data", (d) => { for (const ch of String(d)) { if (ch === "\r" || ch === "\n") { const l = line; line = ""; command(l); } else line += ch; } });
function bye() { try { if (child) child.kill("SIGKILL"); } catch { /* gone */ } if (hog) clearInterval(hog); ev("SessionEnd"); process.exit(0); }
for (const s of ["SIGHUP", "SIGTERM", "SIGINT"]) process.on(s, bye);

process.stdout.write("\x1b[38;5;174m✻\x1b[0m Byx stress replay " + process.pid + (resumed ? " (resumed)" : "") + "  " + cwd + "\r\n\r\n> ");
ev("SessionStart", { source: resumed ? "resume" : "startup" });
note({ start: resumed ? "resume" : "startup", mode });
schedule();
setInterval(() => {}, 1 << 30);
