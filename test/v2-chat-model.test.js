// The model a chat shows and resumes on (src/terminals/bridge/model.ts).
"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const M = require("../src/terminals/bridge/model.ts");
const { BUILTIN } = require("../v2/model-lists");

const line = (o) => JSON.stringify(o) + "\n";
const answer = (model, extra = {}) => line({ type: "assistant", message: { model, content: [] }, ...extra });
const user = (content, extra = {}) => line({ type: "user", message: { content }, ...extra });
const setModel = (name) => user("<command-name>/model</command-name>\n<command-args></command-args>") + user("<local-command-stdout>Set model to " + name + "</local-command-stdout>");
const chat = (model) => { const t = { model }, r = M.claudeModelReader(() => BUILTIN.claude); return { t, feed: (s) => { for (const ev of r.push(s)) M.applyModel(t, ev); } }; };

test("a /model typed in the terminal changes the model the chat shows and resumes on", () => {
  const { t, feed } = chat("opus");
  assert.equal(M.shownModel(t), "opus", "before the first reply, the pick");
  feed(answer("claude-opus-5-5"));
  assert.equal(M.shownModel(t), "claude-opus-5-5"); assert.equal(t.pinned, "claude-opus-5-5");
  feed(setModel("`Sonnet 5.5` and saved as your default for new sessions") + answer("claude-sonnet-5-5"));
  assert.equal(M.shownModel(t), "claude-sonnet-5-5");
  assert.equal(M.resumeChoice(t, { source: "builtin" }).model, "claude-sonnet-5-5");
});

test("subagents, synthetic messages and pasted text change nothing; an automatic switch shows but does not move the resume", () => {
  const { t, feed } = chat("opus[1m]");
  feed(answer("claude-opus-5-5"));
  feed(answer("claude-haiku-5-5", { isSidechain: true }) + answer("<synthetic>") + user("<local-command-stdout>Set model to `Haiku 5.5`</local-command-stdout>") + user("please Set model to haiku"));
  assert.equal(M.shownModel(t), "claude-opus-5-5"); assert.equal(t.pinned, "claude-opus-5-5[1m]");
  feed(answer("claude-sonnet-5-5"));
  assert.equal(M.shownModel(t), "claude-sonnet-5-5"); assert.equal(M.switchedAway(t), true);
  assert.equal(M.resumeChoice(t, { source: "builtin" }).model, "claude-opus-5-5[1m]");
});

test("a pinned version the tool no longer offers resumes on the family's default and says so", () => {
  const list = { source: "tool", defaults: [{ id: "opus", label: "Opus 5.6" }], models: [{ id: "claude-opus-5-6", label: "Opus 5.6" }] };
  assert.deepEqual(M.resumeChoice({ model: "opus", pinned: "claude-opus-5-5" }, list), { model: "opus", note: "Opus 5.5 is no longer offered, so this chat resumed on Opus 5.6." });
  assert.equal(M.resumeChoice({ model: "opus", pinned: "claude-opus-5-5" }, { ...list, source: "builtin" }).model, "claude-opus-5-5");
});
