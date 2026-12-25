#!/usr/bin/env node
"use strict";
// A stand-in for the claude CLI in the credential tests (BYX_CLAUDE_BIN points here): like tmux-agent.js it writes the hook events Byx's --settings overlay would
// (SessionStart at once), then looks at the variable named in the file "cred-var" next to it: it writes the SHA-256 of what it found to "cred-seen" next to it (so a test
// can prove the value arrived without the value ever being written) and, once the test writes "cred-go" next to it, prints the value itself to the terminal (so a test can
// see Byx mask it in the stream).
const fs = require("fs"), path = require("path"), crypto = require("crypto");
if (process.argv[2] === "--version") { console.log("2.0.0 (Claude Code)"); process.exit(0); }      // else the server's question would leave this one running
const a = process.argv.slice(2), at = (k) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : null; };
const m = /([^"\\]+\.events\.jsonl)/.exec(at("--settings") || ""), events = m ? m[1] : null, sid = at("--session-id") || at("--resume") || "";
const ev = (name, x = {}) => { if (events) try { fs.appendFileSync(events, JSON.stringify({ t: Date.now(), hook_event_name: name, session_id: sid, ...x }) + "\n"); } catch { /* gone */ } };
let name = "TEST_CRED"; try { name = fs.readFileSync(path.join(__dirname, "cred-var"), "utf8").trim() || name; } catch { /* default */ }
const v = process.env[name];
fs.writeFileSync(path.join(__dirname, "cred-seen"), v ? crypto.createHash("sha256").update(v).digest("hex") : "none");
for (const s of ["SIGHUP", "SIGTERM", "SIGINT"]) process.on(s, () => process.exit(0));
// the value in two writes, so the stream masker has to join it across chunks. With a file "cred-redraw" next to it, a cursor move that ends where it began (back one, on
// one) goes between them, as a redraw would.
const half = v ? Math.floor(v.length / 2) : 0;
const move = fs.existsSync(path.join(__dirname, "cred-redraw")) ? "\x1b[D\x1b[C" : "";
function print() {
  process.stdout.write("fake agent ready\r\nVALUE=" + (v ? v.slice(0, half) : "none"));
  setTimeout(() => { process.stdout.write(move + (v ? v.slice(half) : "") + "\r\n> "); ev("SessionStart", { source: at("--resume") ? "resume" : "startup" }); }, 60);
}
(function wait() { if (fs.existsSync(path.join(__dirname, "cred-go"))) print(); else setTimeout(wait, 20); })();
setInterval(() => {}, 1 << 30);
