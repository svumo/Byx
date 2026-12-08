"use strict";
// OpenAI Codex CLI session lines (<CODEX_HOME>/sessions/YYYY/MM/DD/rollout-*.jsonl) -> the same item stream v2/transcript.js produces for Claude Code.
// The reader lives in src/terminals/transcript/codex.ts (on the shared engine base.ts); this file keeps the old name.
const T = require("../src/terminals/transcript/codex.ts");

module.exports = { createNormalizer: T.createNormalizer, toolLabel: T.toolLabel, SYNTHETIC: T.SYNTHETIC };
