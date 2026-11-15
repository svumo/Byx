"use strict";
// A stand-in for the pi coding agent in `--mode rpc`: reads one JSON command per line on stdin, answers each with a { type: "response" } line
// and emits the same events the real agent does (agent_start, message_*, tool_execution_*, agent_settled, extension_ui_request).
// Used through sessions.js's spawnPi seam (test/sessions.test.js) and by tests that need a pi CLI. It is not a model: replies are canned.
//
// argv:  --mode rpc [--no-extensions] [-e <ext>]... [--session <file>]
//   --session <file>   the "saved session": a JSONL file with one message object per line; get_messages returns them
// env:   FAKE_PI_LOG        append every command line received to this file
//        FAKE_PI_FILE       the session file get_state reports for a new session (default: none yet)
//        FAKE_PI_DELAY      ms between emitted events (default 2)
//        FAKE_PI_HOLD=1     a prompt starts the run but does not settle until an "abort" command (to test runs in flight); an abort that comes first still ends the run
//        FAKE_PI_EXIT_ON    a prompt containing this text makes the process exit at once (a crash mid-run)
// A prompt answers with the deltas "ok:" and each word of the prompt. Special prompt texts: "tool" runs one tool call,
// "dialog" asks for a confirm dialog, "notify" sends a notify request, "reject" is refused with success:false.
const fs = require("fs");

const argv = process.argv.slice(2);
const sessionArg = argv.indexOf("--session") >= 0 ? argv[argv.indexOf("--session") + 1] : "";
const delay = +process.env.FAKE_PI_DELAY || 2;
const hold = process.env.FAKE_PI_HOLD === "1";
const st = { name: "", model: { provider: "fake", id: "fake-1", name: "Fake One" }, thinking: "off", file: sessionArg || process.env.FAKE_PI_FILE || "", running: false };
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reply = (c, success = true, data = {}, error) => out({ type: "response", id: c.id, command: c.type, success, ...(success ? { data } : { error }) });
const saved = () => { if (!sessionArg) return []; try { return fs.readFileSync(sessionArg, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
let settle = null;
let abortEarly = false;                                                    // an abort that arrives while the run is still emitting (before it reaches the hold) must not be lost: the real agent aborts the run in flight

async function run(text) {
  st.running = true;
  out({ type: "agent_start" });
  out({ type: "message_start", message: { role: "user" } });
  out({ type: "message_end", message: { role: "user", content: [{ type: "text", text }] } });
  await sleep(delay);
  if (text === "dialog") out({ type: "extension_ui_request", id: "d1", method: "confirm", title: "Allow?", message: "really?" });
  if (text === "notify") out({ type: "extension_ui_request", id: "n1", method: "notify", message: "heads up", notifyType: "info" });
  if (text === "tool") {
    out({ type: "tool_execution_start", toolCallId: "c1", toolName: "bash", args: { command: "echo hi" } });
    await sleep(delay);
    out({ type: "tool_execution_end", toolCallId: "c1", toolName: "bash", isError: false, durationMs: 3, result: { content: [{ type: "text", text: "hi" }] } });
  }
  out({ type: "message_start", message: { role: "assistant" } });
  const words = ["ok:", ...text.split(/\s+/).filter(Boolean)];
  for (const w of words) { out({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: w + " " } }); await sleep(delay); }
  out({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: words.join(" ") }] } });
  if (hold && !abortEarly) { await new Promise((r) => { settle = r; }); settle = null; }
  abortEarly = false;
  st.running = false;
  out({ type: "agent_settled" });
}

function handle(c) {
  switch (c.type) {
    case "get_state": return reply(c, true, { model: st.model, thinkingLevel: st.thinking, sessionFile: st.file || undefined, sessionName: st.name || undefined, isStreaming: st.running });
    case "get_commands": return reply(c, true, { commands: [{ name: "acc", description: "switch account" }, { name: "compact" }] });
    case "get_messages": return reply(c, true, { messages: saved() });
    case "get_session_stats": return reply(c, true, { contextUsage: { percent: 12, tokens: 1200, contextWindow: 10000 } });
    case "get_available_models": return reply(c, true, { models: [{ provider: "fake", id: "fake-1", name: "Fake One" }, { provider: "zai", id: "glm-x", name: "GLM X" }] });
    case "set_session_name": st.name = String(c.name || ""); return reply(c);
    case "set_model": st.model = { provider: c.provider, id: c.modelId, name: c.modelId }; return reply(c);
    case "set_thinking_level": st.thinking = String(c.level || ""); return reply(c);
    case "compact": return reply(c, true, { summary: "compacted" });
    case "new_session": return reply(c, true, { cancelled: false });
    case "abort": if (settle) settle(); else if (st.running) abortEarly = true; return reply(c);
    case "extension_ui_response": return;                                  // no response line for these
    case "prompt": {
      const text = String(c.message || "");
      if (process.env.FAKE_PI_EXIT_ON && text.includes(process.env.FAKE_PI_EXIT_ON)) process.exit(1);
      if (text === "reject") return reply(c, false, undefined, "rejected by fake pi");
      reply(c);
      if (text.startsWith("/")) return;                                    // a slash command is answered, nothing runs
      run(text);
      return;
    }
    default: return c.id ? reply(c) : undefined;                           // any other set_* / unknown command is just accepted
  }
}

let buf = "";
process.stdin.on("data", (d) => {
  buf += d; let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const l = buf.slice(0, i).replace(/\r$/, ""); buf = buf.slice(i + 1);
    if (!l.trim()) continue;
    if (process.env.FAKE_PI_LOG) fs.appendFileSync(process.env.FAKE_PI_LOG, l + "\n");
    let c; try { c = JSON.parse(l); } catch { continue; }
    handle(c);
  }
});
process.stdin.on("end", () => process.exit(0));                           // the registry went away: stop, so temp folders can be removed
setInterval(() => {}, 1000);
