"use strict";
const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), path = require("path");
const { createNormalizer } = require("../v2/copilot-transcript");
const { createTranslator } = require("../server/copilot-events");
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

test("copilot transcript: a tool's picture (session.binary_asset, then the result naming it in binaryResultsForLlm) is saved through the image option and named on the result", () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(30, 2)]), asset = "sha256:" + "a".repeat(64), saved = [];
  const lines = [L("tool.execution_start", { toolCallId: "c1", toolName: "view", arguments: { path: "C:\\w\\test.png" } }),
    L("session.binary_asset", { assetId: asset, type: "image", mimeType: "image/png", byteLength: png.length, data: png.toString("base64"), description: "Image file at path C:\\w\\test.png" }),
    L("tool.execution_complete", { toolCallId: "c1", success: true, result: { content: "Viewed image file successfully.", binaryResultsForLlm: [{ type: "image", assetId: asset, mimeType: "image/png", byteLength: png.length }] } })];
  const x = createNormalizer({ image: (buf, type) => { saved.push([buf.length, type]); return "t3-1-abcdef.png"; } }); for (const l of lines) x.push(l);
  const b = x.items()[0].blocks[0];
  assert.strictEqual(b.status, "done"); assert.strictEqual(b.result.text, "Viewed image file successfully.");
  assert.deepStrictEqual(b.result.images, [{ name: "t3-1-abcdef.png", mediaType: "image/png" }]); assert.deepStrictEqual(saved, [[png.length, "image/png"]]);
  assert.ok(!JSON.stringify(x.items()).includes(png.toString("base64")), "no picture bytes in the items");
  const plain = createNormalizer(); for (const l of lines) plain.push(l);
  assert.strictEqual(plain.items()[0].blocks[0].result.images, undefined); assert.strictEqual(plain.items()[0].blocks[0].result.imagesLeft, 1, "no image option: counted, not shown");
});

test("copilot transcript: a Synced copy (sync-redact.js) of an assistant message with encrypted reasoning still shows redacted thinking, with no blob in it", () => {
  const { cleanLine, REASONING_MARK } = require("../server/sync-redact");
  const blob = Buffer.from("synthetic-reasoning-".repeat(40)).toString("base64");      // made up: never a real session's reasoning
  const line = L("assistant.message", { messageId: "a1", content: "Done.", reasoningOpaque: blob, encryptedContent: blob, toolRequests: [] }).trim();
  const synced = cleanLine(line).line;
  assert.ok(!synced.includes(blob)); assert.strictEqual(JSON.parse(synced).data.reasoningOpaque, REASONING_MARK);
  for (const src of [line, synced]) {
    const x = createNormalizer(); x.push(src + "\n");
    const [a] = x.items();
    assert.deepStrictEqual(a.blocks.map((b) => [b.type, b.redacted || false, b.text]), [["thinking", true, ""], ["text", false, "Done."]]);
  }
});

test("copilot transcript: activity card facts: MCP names, a start that comes after the request, the end time", () => {
  const x = createNormalizer(), t = (s) => ({ timestamp: "2026-11-19T10:00:0" + s + ".000Z" });
  x.push(L("assistant.message", { messageId: "a1", toolRequests: [{ toolCallId: "c1", name: "gh-list", mcpServerName: "gh", mcpToolName: "list", arguments: {} }, { toolCallId: "c2", name: "view", arguments: { path: "a" } }] }, t(0)));
  assert.ok(!("startedAt" in x.items()[0].blocks[0]), "asked for, not started");
  x.push(L("tool.execution_start", { toolCallId: "c1", toolName: "gh-list", mcpServerName: "gh", mcpToolName: "list" }, t(1)) + L("tool.execution_complete", { toolCallId: "c1", success: true, result: { content: "ok" } }, t(3)));
  const [c1, c2] = x.items()[0].blocks;
  assert.deepEqual(c1.mcp, { server: "gh", tool: "list" }); assert.equal(c1.endedAt - c1.startedAt, 2000); assert.ok(!("mcp" in c2) && !("endedAt" in c2));
  assert.strictEqual(x.items().length, 1, "the start of a known call adds no item");
});
