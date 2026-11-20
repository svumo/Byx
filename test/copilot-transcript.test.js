"use strict";
const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), path = require("path");
const { createNormalizer } = require("../v2/copilot-transcript");
const { createTranslator } = require("../copilot-events");
const { parseScreen } = require("../v2/dialog");

const fx = (n) => path.join(__dirname, "fixtures", "copilot-items", n);
const proj = (i) => ({ type: i.type, role: i.role, sidechain: i.sidechain, parent: i.parentToolUseId, blocks: (i.blocks || []).map((b) => b.type + (b.status ? "/" + b.status : "") + (b.result && b.result.decision ? "#" + b.result.decision : "")) });

for (const n of ["basic", "subagent-abort", "wrapper-compact"]) {
  test("copilot transcript: " + n + " matches the researched items", () => {
    const x = createNormalizer(); x.push(fs.readFileSync(fx(n + ".events.jsonl"), "utf8") + "\n");
    const exp = JSON.parse(fs.readFileSync(fx(n + ".items.json"), "utf8"));
    assert.deepStrictEqual(x.items().map(proj), (exp.items || exp).map(proj));
  });
}

const L = (type, data, extra) => JSON.stringify({ type, data, id: "e" + Math.random().toString(36).slice(2), timestamp: "2026-11-19T10:00:00.000Z", ...extra }) + "\n";

test("copilot transcript: user text comes from content, never transformedContent; a tool that never completed closes on abort", () => {
  const x = createNormalizer();
  x.push(L("user.message", { messageId: "u1", content: "hello", transformedContent: "<current_datetime>x</current_datetime>hello" }));
  x.push(L("assistant.message", { messageId: "a1", content: "", toolRequests: [{ toolCallId: "c1", name: "powershell", arguments: { command: "sleep 99" } }] }));
  x.push(L("abort", { reason: "user_initiated" }));
  const [u, a] = x.items();
  assert.strictEqual(u.blocks[0].text, "hello");
  assert.strictEqual(a.blocks[0].status, "error"); assert.strictEqual(a.blocks[0].label, "sleep 99");
});

test("copilot transcript: context and cost come from usage records and checkpoints; sub-agent calls are not the context", () => {
  const x = createNormalizer();
  x.push(L("session.usage_record", { usage: { model: "claude-sonnet-5.5", inputTokens: 40000, maxPromptTokens: 200000, copilotUsage: { totalNanoAiu: 2e9 } } }));
  x.push(L("session.usage_record", { usage: { inputTokens: 9, initiator: "sub-agent", maxPromptTokens: 200000, copilotUsage: { totalNanoAiu: 1e9 } } }));
  let u = x.usage(); assert.strictEqual(u.tokens, 40000); assert.strictEqual(u.pct, 20); assert.strictEqual(u.aic, 3);
  x.push(L("session.usage_checkpoint", { totalNanoAiu: 5e9, totalPremiumRequests: 1 }));
  u = x.usage(); assert.strictEqual(u.aic, 5); assert.strictEqual(u.usd, 0.05); assert.strictEqual(u.premium, 1);
});

test("copilot events: a prompt with tool use is one turn, Stop fires once at the last turn_end", () => {
  const tr = createTranslator(), kinds = [];
  for (const l of [L("session.start", { sessionId: "s" }), L("user.message", { content: "go", messageId: "m" }), L("assistant.message", { content: "", toolRequests: [{ toolCallId: "c" }] }), L("assistant.turn_end", {}), L("assistant.message", { content: "done", toolRequests: [] }), L("assistant.turn_end", {})])
    for (const e of tr.push(l)) kinds.push(e.hook_event_name);
  assert.deepStrictEqual(kinds, ["SessionStart", "UserPromptSubmit", "Stop"]);
});

test("copilot dialog: the boxed permission menu is read as a permission dialog", () => {
  const f = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "copilot-term", "permission-screen.json"), "utf8"));
  const d = parseScreen(f.rows || f.screens || f);
  assert.strictEqual(d.kind, "permission"); assert.match(d.question, /run this command/i); assert.ok(d.options.length >= 2);
});
