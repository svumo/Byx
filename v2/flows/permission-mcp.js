"use strict";
// The permission question of a step that is not on Bypass: a small stdio MCP server that claude calls (--permission-prompt-tool mcp__byx__ask). It passes the
// question to Byx over a per-step local pipe or socket and waits for the person's Allow or Refuse. The pipe's address and one-time secret are in an owner-only
// file named on the command line (the environment may be scrubbed). Anything that goes wrong is a refusal.
const fs = require("fs"), net = require("net");

function main(file) {
  const { address, secret } = JSON.parse(fs.readFileSync(file, "utf8"));
  const send = (o) => process.stdout.write(JSON.stringify(o) + "\n");
  const ask = (tool, input, use) => new Promise((resolve) => {
    const deny = { behavior: "deny", message: "Byx could not ask the person, so the answer is no." };
    let buf = "";
    const s = net.connect(address, () => s.write(JSON.stringify({ secret, tool, input, use }) + "\n"));
    s.setEncoding("utf8");
    s.on("data", (d) => { buf += d; });
    s.on("error", () => resolve(deny));
    s.on("close", () => {
      let a; try { a = JSON.parse(buf); } catch { return resolve(deny); }
      resolve(a.allow === true ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: "The person refused this action." });
    });
  });
  async function handle(m) {
    if (m.id === undefined || m.id === null) return;      // a notification
    const reply = (result) => send({ jsonrpc: "2.0", id: m.id, result });
    if (m.method === "initialize") return reply({ protocolVersion: (m.params && m.params.protocolVersion) || "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "byx", version: "1" } });
    if (m.method === "tools/list") return reply({ tools: [{ name: "ask", description: "Ask the person at the Byx run page whether a tool may run", inputSchema: { type: "object", properties: { tool_name: { type: "string" }, input: { type: "object" }, tool_use_id: { type: "string" } }, required: ["tool_name", "input"] } }] });
    if (m.method === "tools/call") { const a = (m.params && m.params.arguments) || {}; return reply({ content: [{ type: "text", text: JSON.stringify(await ask(String(a.tool_name || ""), a.input || {}, String(a.tool_use_id || ""))) }] }); }
    if (m.method === "ping") return reply({});
    send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "method not found" } });
  }
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (d) => { buf += d; let at; while ((at = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, at); buf = buf.slice(at + 1); let m; try { m = JSON.parse(line); } catch { continue; } handle(m); } });
  process.stdin.on("end", () => process.exit(0));
}

if (require.main === module) main(process.argv[2]);
