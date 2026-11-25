"use strict";
// GitHub Copilot CLI session lines (<COPILOT_HOME>/session-state/<sid>/events.jsonl) -> the same item stream v2/transcript.js produces for Claude Code.
// The reader lives in src/terminals/transcript/copilot.ts (on the shared engine base.ts); this file keeps the old name.
const T = require("../src/terminals/transcript/copilot.ts");

module.exports = { createNormalizer: T.createNormalizer, toolLabel: T.toolLabel };
