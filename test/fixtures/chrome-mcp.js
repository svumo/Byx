// A stand-in for `claude --claude-in-chrome-mcp` (test/chrome-browsers.test.js): newline-delimited JSON-RPC on stdin/stdout. No real Claude Code reply is in here: the names are made up.
// What it does comes from stand-in.json in the folder it was started for (CLAUDE_CONFIG_DIR, else ~/.claude): { mode, browsers }. Every message it gets, the names of its variables,
// its folder and its pid are written to the file in FAKE_CHROME_LOG, one JSON object per line.
"use strict";
const fs = require("fs"), path = require("path");
const dir = process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME || process.env.USERPROFILE || "", ".claude");
let cfg = {}; try { cfg = JSON.parse(fs.readFileSync(path.join(dir, "stand-in.json"), "utf8")); } catch { /* none: an empty list */ }
const mode = cfg.mode || "ok";
const log = (o) => { if (process.env.FAKE_CHROME_LOG) fs.appendFileSync(process.env.FAKE_CHROME_LOG, JSON.stringify({ pid: process.pid, ...o }) + "\n"); };
// claude's own wording for "cannot get to Chrome" (its first sentence only)
const NOT_CONNECTED = { content: [{ type: "text", text: "Browser extension is not connected. Please ensure the Claude browser extension is installed and running." }] };
let calls = 0;
log({ start: true, args: process.argv.slice(2), cwd: process.cwd(), configDir: process.env.CLAUDE_CONFIG_DIR || null, envNames: Object.keys(process.env) });
if (mode === "unknown-flag") { process.stderr.write("error: unknown option '--claude-in-chrome-mcp'\n"); process.exit(1); }
const send = (o) => process.stdout.write(JSON.stringify(o) + "\n");
let buf = "";
process.stdin.on("data", (d) => {
  buf += d;
  for (let i; (i = buf.indexOf("\n")) >= 0;) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue;
    const m = JSON.parse(line); log({ got: { method: m.method, params: m.params } });
    if (mode === "hang") continue;
    if (mode === "garbage") { process.stdout.write("this is not JSON\n"); continue; }
    if (mode === "flood") { process.stdout.write("x".repeat(400 * 1024)); continue; }
    if (mode === "exit") process.exit(0);
    if (m.method === "initialize") {
      if (mode === "bad-init") send({ jsonrpc: "2.0", id: m.id, error: { code: -32600, message: "no" } });
      else send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "stand-in", version: "1.0.0" } } });
    } else if (m.method === "tools/call") {
      const list = (cfg.browsers || []).map((b, n) => ({ deviceId: "secret-device-id-" + n, inUse: true, ...b }));
      const content = [{ type: "text", text: mode === "shape" ? JSON.stringify({ devices: 3 }) : JSON.stringify(list) }];
      if (list.length > 1) content.push({ type: "text", text: list.length + " browsers are connected and none is selected for this session." });
      calls++;
      if (mode === "not-connected" || (mode === "late" && calls === 1)) { send({ jsonrpc: "2.0", id: m.id, result: NOT_CONNECTED }); continue; }
      if (mode === "empty-sentence") { send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "No browsers are connected. Open Chrome with the Claude extension." }] } }); continue; }
      send({ jsonrpc: "2.0", id: m.id, result: mode === "error" ? { isError: true, content: [{ type: "text", text: "not available" }] } : { content } });
    }
  }
});
process.stdin.on("end", () => process.exit(0));
if (mode === "hang") setInterval(() => {}, 1000);
