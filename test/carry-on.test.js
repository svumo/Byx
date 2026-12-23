// Carrying a chat on in a new chat (v2/earlier-handoff.js carryOnText) and the chat controls that depend on the tool (web/src/lib/termControls.js): the same rules for Claude, Copilot and Codex.
const test = require("node:test");
const assert = require("node:assert/strict");
const { carryOnText } = require("../v2/earlier-handoff");

const msg = (role, text, extra = {}) => ({ type: "message", id: role + text.length, role, blocks: [{ type: "text", text }], ...extra });

test("carryOnText: names both tools and accounts, the last turns oldest first, no tool output, no side chains", () => {
  const items = [msg("user", "fix the login"), { type: "message", id: "r", role: "user", blocks: [{ type: "tool_result", toolUseId: "x", text: "TOOL-OUTPUT" }] },
    msg("assistant", "on it"), msg("assistant", "hidden", { sidechain: true }), { type: "turn_end", id: "e" }, msg("user", "now a test")];
  const t = carryOnText({ name: "Login", cwd: "D:\\p", from: { tool: "OpenAI Codex", account: "codex" }, to: { tool: "Claude", account: "work" }, items });
  assert.match(t, /^\[Byx new chat\] You are carrying on a chat \(Login\)\. The old chat ran on OpenAI Codex \(account codex\) and stays open there, untouched\. This new chat runs on Claude \(account work\), so it has none of the old chat's memory/);
  assert.match(t, /You asked: fix the login\nOpenAI Codex replied: on it\nYou asked: now a test/); assert.doesNotMatch(t, /TOOL-OUTPUT|hidden/);
  assert.match(t, /The old chat ran in D:\\p\./);
});

test("carryOnText: the newest compaction summary goes in (Claude, Copilot and Codex all write one); the same account does not claim the memory is lost; a folder that fell back says so", () => {
  const items = [{ type: "compact", id: "c1", text: "OLD SUMMARY" }, msg("user", "a"), { type: "compact", id: "c2", text: "NEWEST SUMMARY" }, msg("assistant", "b")];
  const t = carryOnText({ name: "x", cwd: "C:\\other", fellBack: true, from: { tool: "GitHub Copilot", account: "copilot" }, to: { tool: "GitHub Copilot", account: "copilot" }, items });
  assert.match(t, /Summary the old chat wrote when it compacted its own conversation:\nNEWEST SUMMARY/); assert.doesNotMatch(t, /OLD SUMMARY/);
  assert.doesNotMatch(t, /none of the old chat's memory/); assert.match(t, /home folder instead/);
});

test("carryOnText: a chat with nothing in it still gives a short, valid note; long text is cut", () => {
  const t = carryOnText({ from: { tool: "Claude", account: "default" }, to: { tool: "Claude", account: "default" }, items: [] });
  assert.match(t, /^\[Byx new chat\]/); assert.doesNotMatch(t, /Recent turns/);
  const big = carryOnText({ from: {}, to: {}, items: [msg("user", "x".repeat(5000)), { type: "compact", id: "c", text: "s".repeat(9000) }] });
  assert.ok(big.length < 6000, "the note stays short whatever the old chat held: " + big.length);
});

test("chat controls follow the tool: Copilot and Codex have their own models and no 'Edits allowed'; a model change on them is a restart; wording names the right tool", async () => {
  const C = await import("../web/src/lib/termControls.js");
  const { modelsFor } = await import("../web/src/lib/newChatModels.js"), ids = (kind) => modelsFor(kind).map((m) => m[0]);
  assert.deepEqual(ids("codex"), ["auto"]);
  assert.deepEqual(ids(), ["sonnet", "fable", "opus", "haiku"], "no kind = Claude, as before");
  assert.ok(ids("copilot").includes("claude-sonnet-5.5"));
  assert.equal(C.modelChipLabel("auto", "codex"), "Auto (your Codex default)");
  const modes = ["bypassPermissions"];
  assert.ok(C.modeItems("default", modes).some((m) => m.value === "acceptEdits"));
  for (const k of ["copilot", "codex"]) assert.deepEqual(C.modeItems("default", modes, k).map((m) => m.value), ["plan", "default", "bypassPermissions"]);
  assert.equal(C.changeBlocked("model", "stopped", "codex"), "", "a stopped Codex terminal takes a model for its next start");
  assert.match(C.changeBlocked("model", "stopped", "claude"), /Resume it first/);
  assert.match(C.changeBlocked("mode", "running", "codex"), /^Codex is working/); assert.match(C.changeBlocked("mode", "needs_you", "copilot"), /^Copilot is waiting/); assert.match(C.changeBlocked("mode", "running", ""), /^Claude is working/);
});

test("the account chip: every account is offered for the new chat, the same one marked; the message carries the request id", async () => {
  const C = await import("../web/src/lib/termControls.js");
  const rows = C.carryOnItems([{ id: "default", label: "Claude", color: "#1", kind: "claude" }, { id: "codex", label: "OpenAI Codex", color: "#2", kind: "codex" }], "codex");
  assert.equal(rows.filter((r) => r.title).length, 1); assert.equal(rows.filter((r) => r.note).length, 1, "the sentence under the heading is a note, not a second heading"); assert.deepEqual(rows.filter((r) => r.value).map((r) => [r.value, r.hint]), [["default", "Claude"], ["codex", "same account"]]);
  assert.deepEqual(C.carryOnMessage("t3", "work", "r9"), { type: "v2_term_carry_on", id: "t3", account: "work", rid: "r9" });
});
