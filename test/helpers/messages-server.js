// A stand-in Anthropic Messages server on this computer, for the tests that run the real claude program. No request leaves the machine and no real key is used.
// reply(body) gives one content block, or { block, usage } to choose the figures. Like the real API, the usage of message_start holds only the opening count
// (output_tokens 1); the true output count arrives in message_delta.
"use strict";
const http = require("http"), crypto = require("crypto");

async function messagesServer(reply = () => ({ type: "text", text: "hello from the stand-in" })) {
  const got = [];
  const server = http.createServer((req, res) => {
    let raw = ""; req.on("data", (d) => { raw += d; });
    req.on("end", () => {
      let body = {}; try { body = JSON.parse(raw); } catch { /* not a JSON request */ }
      got.push({ url: req.url, headers: req.headers, body, raw });
      if (!/\/v1\/messages(\?|$)/.test(req.url)) { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ input_tokens: 10, data: [] })); }
      const out = reply(body), block = out.block || out, usage = { input_tokens: 10, output_tokens: 5, ...out.usage };
      const message = { id: "msg_" + crypto.randomBytes(6).toString("hex"), type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 1 } };
      const stop = block.type === "tool_use" ? "tool_use" : "end_turn";
      if (!body.stream) { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ ...message, usage, content: [block], stop_reason: stop })); }
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (type, data) => res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...data }) + "\n\n");
      send("message_start", { message });
      send("content_block_start", { index: 0, content_block: block.type === "tool_use" ? { ...block, input: {} } : { type: "text", text: "" } });
      send("content_block_delta", { index: 0, delta: block.type === "tool_use" ? { type: "input_json_delta", partial_json: JSON.stringify(block.input) } : { type: "text_delta", text: block.text } });
      send("content_block_stop", { index: 0 });
      send("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: usage.output_tokens } });
      send("message_stop", {});
      res.end();
    });
  });
  // asked to be a proxy: noted and refused
  server.on("connect", (req, sock) => { got.push({ url: "CONNECT " + req.url, headers: req.headers, body: {}, raw: "" }); sock.on("error", () => {}); sock.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: "http://127.0.0.1:" + server.address().port, got, messages: () => got.filter((x) => /\/v1\/messages(\?|$)/.test(x.url)), close() { server.closeAllConnections(); server.close(); } };
}

module.exports = { messagesServer };
