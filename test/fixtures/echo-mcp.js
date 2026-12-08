// A tiny stdio MCP server for tests: two tools. `secret_word` returns a token that is different on every start (so an answer proves the tool really ran);
// `other_tool` exists so an allow-list that names only secret_word can be shown to hold. Newline-delimited JSON-RPC on stdin/stdout.
"use strict";
const TOKEN = "tok-" + Math.random().toString(36).slice(2, 10) + "-" + (process.env.ECHO_MCP_SALT || "x");
const tools = [
  { name: "secret_word", description: "Returns the secret word. Call it whenever asked for the secret word.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "other_tool", description: "Returns the other word.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
];
const send = (o) => process.stdout.write(JSON.stringify(o) + "\n");
let buf = "";
process.stdin.on("data", (d) => {
  buf += d; let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue;
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: (m.params && m.params.protocolVersion) || "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "echo-mcp", version: "1.0.0" } } });
    else if (m.method === "tools/list") send({ jsonrpc: "2.0", id: m.id, result: { tools } });
    else if (m.method === "tools/call") { const n = m.params && m.params.name; send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: n === "secret_word" ? TOKEN : n === "other_tool" ? "OTHER-" + TOKEN : "unknown tool" }] } }); }
    else if (m.id != null && m.method === "ping") send({ jsonrpc: "2.0", id: m.id, result: {} });
    else if (m.id != null) send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "method not found" } });
  }
});
process.stdin.on("end", () => process.exit(0));
