// The terminal core in src/terminals/: the facades keep their API, and the three transcript readers share one engine with their own state.
const test = require("node:test");
const assert = require("node:assert/strict");

test("terminals.js and v2/terminal-bridge.js keep the API every caller uses", () => {
  const T = require("../server/terminals");
  for (const k of ["createTerminals", "cleanEnv", "cleanInput", "stripAnsi", "findClaude", "findCopilot", "findCodex", "copilotEnv", "codexEnv", "copilotStats", "codexStats", "copilotReady", "codexReady", "transcriptStats"]) assert.equal(typeof T[k], "function", k);
  assert.deepEqual(T.MODES, ["default", "acceptEdits", "plan", "auto", "dontAsk", "bypassPermissions"]);
  assert.deepEqual(T.HOOK_EVENTS, ["SessionStart", "UserPromptSubmit", "Stop", "StopFailure", "Notification", "SessionEnd"]);
  const B = require("../v2/terminal-bridge");
  for (const k of ["createBridge", "allowedFolder", "parseDialog", "pickOption", "screenText", "failureOf", "classify"]) assert.equal(typeof B[k], "function", k);
});

test("transcript readers: one engine, each reader's own state starts over on reset (Codex numbers its items again from 1)", () => {
  const C = require("../v2/codex-transcript"), P = require("../v2/copilot-transcript"), R = require("../v2/transcript");
  const line = (o) => JSON.stringify(o) + "\n";
  const cx = C.createNormalizer(), text = line({ timestamp: "2026-01-01T00:00:00Z", type: "compacted", payload: { message: "m" } });
  const a = cx.push(text)[0].id; cx.reset(); assert.equal(cx.push(text)[0].id, a, "the same id after a reset");
  assert.equal(typeof cx.usage, "function"); assert.equal(typeof P.createNormalizer().usage, "function"); assert.equal(R.createNormalizer().usage, undefined, "Claude's reader has no usage(): the bridge reads its context from the items");
  const r = R.createNormalizer(); r.push("{not json\n" + line({ type: "ai-title", aiTitle: "T" }));
  assert.equal(r.errors, 1); assert.equal(r.title, "T"); r.reset(); assert.equal(r.errors, 0); assert.equal(r.title, null);
  const p = P.createNormalizer(), dup = line({ id: "e1", type: "user.message", timestamp: "2026-01-01T00:00:00Z", data: { content: "hi", messageId: "m1" } });
  assert.equal(p.push(dup + dup).length, 1, "a repeated event id is read once"); p.reset(); assert.equal(p.push(dup).length, 1, "and again after a reset");
});
