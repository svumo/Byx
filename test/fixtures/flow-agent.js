"use strict";
// A stand-in for the claude program in the Workflows tests (BYX_CLAUDE_BIN), shaped like Claude Code 2.1.357 (test/flows-real-claude.test.js checks the real one):
// a system:init line first that names the permission mode in force (Byx always asks for "default"), usage in stream and assistant lines that only has the opening
// count (output_tokens 1) until message_delta, final figures in the result line (usage for this go; modelUsage and total_cost_usd for the whole session), and
// --resume of a session that never began fails. It records each start and the NAMES of the variables it received in FLOW_AGENT_LOG, one JSON line each.
// Like claude it gets its key from the apiKeyHelper of --settings, unless the prompt says NOKEY.
// Words in the prompt choose what it does: ECHO_KEY, BADKEY, NOCREDIT, SPEND, HANG, EARLYHANG, DENIED, ASK, LONGASK, NOSPACE, OTHERKEY.
const fs = require("fs"), cp = require("child_process"), path = require("path"), crypto = require("crypto");
const args = process.argv.slice(2);
if (args.includes("--help")) { process.stdout.write("--setting-sources --settings --strict-mcp-config --max-budget-usd --output-format --include-partial-messages --session-id --permission-mode --allowedTools --disallowedTools --resume\n"); process.exit(0); }
const arg = (n) => { const i = args.indexOf(n); return i < 0 ? null : args[i + 1]; };
const settings = () => { const s = arg("--settings"); return JSON.parse(s.startsWith("{") ? s : fs.readFileSync(s, "utf8")); };      // text or a file, as claude takes it
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const MODEL = "claude-sonnet-5-6";
let prompt = "";
process.stdin.on("data", (d) => { prompt += d; });
process.stdin.on("end", async () => {
  if (process.env.FLOW_AGENT_LOG) fs.appendFileSync(process.env.FLOW_AGENT_LOG, JSON.stringify({ pid: process.pid, args, env: Object.keys(process.env).sort(), cwd: process.cwd(), prompt }) + "\n");
  if (prompt.includes("NOSPACE")) { process.stderr.write("ENOSPC: no space left on device\n"); process.exitCode = 1; return; }
  let key = "";
  if (!prompt.includes("NOKEY")) try { key = cp.execSync(settings().apiKeyHelper, { encoding: "utf8" }); } catch { /* the helper failed */ }
  const id = arg("--resume") || arg("--session-id");
  const dir = path.join(process.env.CLAUDE_CONFIG_DIR, "projects", "stand-in"), file = path.join(dir, id + ".jsonl");
  const zero = { input_tokens: 0, output_tokens: 0 };
  if (arg("--resume") && !fs.existsSync(file)) { process.stderr.write("No conversation found with session ID: " + id + "\n"); out({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["No conversation found with session ID: " + id], usage: zero, modelUsage: {}, total_cost_usd: 0 }); process.exitCode = 1; return; }
  if (prompt.includes("EARLYHANG") && !arg("--resume") && !fs.existsSync(path.join(process.cwd(), "began-once"))) { fs.writeFileSync(path.join(process.cwd(), "began-once"), ""); setInterval(() => {}, 1000); return; }
  fs.mkdirSync(dir, { recursive: true });
  const totals = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { input: 0, output: 0 };
  fs.writeFileSync(file, JSON.stringify(totals));
  out({ type: "system", subtype: "init", session_id: id, permissionMode: "default", apiKeySource: prompt.includes("OTHERKEY") ? "ANTHROPIC_API_KEY" : "apiKeyHelper" });
  const used = { input_tokens: 0, output_tokens: 0 };
  /** one answer of the model: its opening count, its text, then the true count */
  const spend = (tokens, finished = true) => {
    const message = { id: "msg_" + crypto.randomBytes(6).toString("hex"), model: MODEL, usage: { input_tokens: tokens, output_tokens: 1 } };
    out({ type: "stream_event", event: { type: "message_start", message } });
    out({ type: "assistant", message: { ...message, content: [{ type: "text", text: "working" }] } });
    used.input_tokens += tokens;
    if (!finished) return;
    out({ type: "stream_event", event: { type: "message_delta", usage: { output_tokens: tokens } }, api_message_id: message.id });
    used.output_tokens += tokens;
  };
  const finish = (result, extra = {}) => {
    const now = { input: totals.input + used.input_tokens, output: totals.output + used.output_tokens };
    fs.writeFileSync(file, JSON.stringify(now));
    const usd = (now.input * 2 + now.output * 10) / 1e6;
    out({ type: "result", subtype: "success", is_error: false, result, usage: used, total_cost_usd: usd, modelUsage: { [MODEL]: { inputTokens: now.input, outputTokens: now.output, costUSD: usd } }, permission_denials: [], ...extra });
  };
  if (prompt.includes("RETRY401")) { out({ type: "system", subtype: "api_retry", error: "authentication_failed" }); setInterval(() => {}, 1000); return; }
  if (prompt.includes("BADKEY")) { finish("API Error: 401 authentication_error: invalid x-api-key", { is_error: true }); process.exitCode = 1; return; }
  if (prompt.includes("NOCREDIT")) { finish("Credit balance is too low", { is_error: true }); process.exitCode = 1; return; }
  if (prompt.includes("SPEND") && !args.includes("--resume")) { spend(2000000); setInterval(() => {}, 1000); return; }
  if (prompt.includes("HANG") && !prompt.includes("EARLYHANG")) { spend(1); setInterval(() => {}, 1000); return; }
  if (prompt.includes("DENIED")) { spend(10); return finish("could not write", { permission_denials: [{ tool_name: "Write", tool_use_id: "toolu_unseen" }] }); }
  if (prompt.includes("ASK")) {
    const server = JSON.parse(fs.readFileSync(arg("--mcp-config"), "utf8")).mcpServers.byx;
    const mcp = cp.spawn(server.command, server.args, { stdio: ["pipe", "pipe", "inherit"] });
    const command = prompt.includes("LONGASK") ? "echo " + "x".repeat(30000) + " END" : "echo hi";
    mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ask", arguments: { tool_name: "Bash", input: { command }, tool_use_id: "toolu_1" } } }) + "\n");
    const answer = await new Promise((res) => { let buf = ""; mcp.stdout.on("data", (d) => { buf += d; if (buf.includes("\n")) res(JSON.parse(buf)); }); });
    mcp.kill();
    const behavior = JSON.parse(answer.result.content[0].text).behavior;
    return finish("answered " + behavior, { permission_denials: behavior === "deny" ? [{ tool_name: "Bash", tool_use_id: "toolu_1" }] : [] });
  }
  spend(10);
  fs.writeFileSync(path.join(process.cwd(), "made-by-step.txt"), "hello\n");
  finish(prompt.includes("ECHO_KEY") ? "the key is " + key : "done");
});
