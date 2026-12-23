"use strict";
// A stand-in for the claude program in the Workflows tests (BYX_CLAUDE_BIN). It records each start and the NAMES of the variables it received in
// FLOW_AGENT_LOG, one JSON line each. Words in the prompt choose what it does: ECHO_KEY, BADKEY, NOCREDIT, SPEND, HANG, ASK.
const fs = require("fs"), cp = require("child_process"), path = require("path");
const args = process.argv.slice(2);
if (args.includes("--help")) { process.stdout.write("--setting-sources --strict-mcp-config --max-budget-usd --output-format --session-id --permission-mode --resume\n"); process.exit(0); }
const arg = (n) => { const i = args.indexOf(n); return i < 0 ? null : args[i + 1]; };
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
let prompt = "";
process.stdin.on("data", (d) => { prompt += d; });
process.stdin.on("end", async () => {
  if (process.env.FLOW_AGENT_LOG) fs.appendFileSync(process.env.FLOW_AGENT_LOG, JSON.stringify({ pid: process.pid, args, env: Object.keys(process.env).sort(), cwd: process.cwd(), prompt }) + "\n");
  const finish = (result, extra = {}) => out({ type: "result", subtype: "success", is_error: false, result, total_cost_usd: 0.01, ...extra });
  const spend = (tokens) => out({ type: "assistant", message: { id: "m" + Math.random(), model: "claude-sonnet-test", content: [{ type: "text", text: "working" }], usage: { input_tokens: tokens, output_tokens: tokens } } });
  if (prompt.includes("BADKEY")) { finish("API Error: 401 authentication_error: invalid x-api-key", { is_error: true }); process.exitCode = 1; return; }
  if (prompt.includes("NOCREDIT")) { finish("Credit balance is too low", { is_error: true }); process.exitCode = 1; return; }
  if (prompt.includes("SPEND") && !args.includes("--resume")) { spend(2000000); setInterval(() => {}, 1000); return; }
  if (prompt.includes("HANG")) { spend(1); setInterval(() => {}, 1000); return; }
  if (prompt.includes("ASK")) {
    const server = JSON.parse(fs.readFileSync(arg("--mcp-config"), "utf8")).mcpServers.byx;
    const mcp = cp.spawn(server.command, server.args, { stdio: ["pipe", "pipe", "inherit"] });
    mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ask", arguments: { tool_name: "Bash", input: { command: "echo hi" } } } }) + "\n");
    const answer = await new Promise((res) => { let buf = ""; mcp.stdout.on("data", (d) => { buf += d; if (buf.includes("\n")) res(JSON.parse(buf)); }); });
    mcp.kill();
    return finish("answered " + JSON.parse(answer.result.content[0].text).behavior);
  }
  spend(10);
  fs.writeFileSync(path.join(process.cwd(), "made-by-step.txt"), "hello\n");
  finish(prompt.includes("ECHO_KEY") ? "the key is " + process.env.ANTHROPIC_API_KEY : "done");
});
