"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
test("idle closing: a terminal whose session file still grows (a turn a Stop hook kept going) is not idle", async () => {
  const { idleToClose, idleSince } = await import("../src/terminals/capacity.ts");
  const now = Date.now(), base = { p: {}, killed: false, status: "idle", sessionStarted: true, idleSince: now - 40 * 60000, launchedAt: now - 60 * 60000 };
  const quiet = { ...base, id: "a" }, working = { ...base, id: "b", transcriptAt: now - 2 * 60000 };
  assert.equal(idleSince(working), working.transcriptAt);
  const out = idleToClose([quiet, working], { now, idleCloseMs: 30 * 60000, queued: () => false }).map((t) => t.id);
  assert.deepEqual(out, ["a"]);
});
test("index.ts notes the session file time before the idle sweep", () => {
  const s = require("fs").readFileSync(require("path").join(__dirname, "..", "src", "terminals", "index.ts"), "utf8");
  assert.match(s, /noteBackground\(\); noteTranscripts\(\); for \(const t of idleToClose\(/);
});
