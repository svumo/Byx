"use strict";
// Claude Code transcript lines (the <session id>.jsonl a real terminal writes) -> the stable item stream the v2 console renders. Shapes are in v2/terminal-bridge.README.md.
// The reader lives in src/terminals/transcript/ (claude.ts on the shared engine base.ts, the same one the Codex and Copilot readers use); this file keeps the old name.
const T = require("../src/terminals/transcript/claude.ts");

module.exports = { createNormalizer: T.createNormalizer, mergeMarkers: T.mergeMarkers, snapshot: T.snapshot, contextStats: T.contextStats, contextWindowFor: T.contextWindowFor, toolLabel: T.toolLabel, clampInput: T.clampInput, decisionOf: T.decisionOf, textBlocks: T.textBlocks };
