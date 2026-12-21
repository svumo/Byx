// v2/screen-background.js: the background work Claude Code's footer line says it has, and the guard that can only clear the transcript's ledger.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const SB = require("../v2/screen-background");

const FX = path.join(__dirname, "fixtures", "v2-term");
const rows = (f) => fs.readFileSync(path.join(FX, f), "utf8").split("\n");

test("backgroundOfRows: the real footer says 2 background tasks; a footer without the words says 0; no footer says nothing", () => {
  assert.deepEqual(SB.backgroundOfRows(rows("claude-background-footer.txt")), { total: 2, agents: 0, jobs: 0, monitors: 0 }, "'background tasks' does not say which kind");
  assert.deepEqual(SB.backgroundOfRows(rows("screens/idle-after-answer.txt")), { total: 0, agents: 0, jobs: 0, monitors: 0 }, "'manual mode on · ? for shortcuts'");
  assert.equal(SB.backgroundOfRows(rows("screens/permission-webfetch-nofooter.txt")), null, "a dialog covers the footer");
  assert.equal(SB.backgroundOfRows(null), null); assert.equal(SB.backgroundOfRows([]), null);
  const f = (s) => SB.backgroundOfRows(["", "  \u23F5\u23F5 auto mode on \u00b7 " + s + " \u00b7 esc to stop"]);
  assert.deepEqual(f("1 monitor"), { total: 1, agents: 0, jobs: 0, monitors: 1 });
  assert.deepEqual(f("1 shell, 2 local agents"), { total: 3, agents: 2, jobs: 1, monitors: 0 });
  assert.equal(f("3 background tasks").total, 3);
  assert.equal(SB.backgroundOfRows(["I ran 2 background tasks yesterday", "  \u23F5\u23F5 auto mode on \u00b7 esc to stop"]).total, 0, "only the footer line counts, never Claude's own text");
});

test("the guard clears only after the footer showed no background words on several reads in a row, spaced apart; it never adds", () => {
  const none = rows("screens/idle-after-answer.txt"), some = rows("claude-background-footer.txt"), dialog = rows("screens/permission-webfetch-nofooter.txt");
  const g = SB.createGuard({ reads: 3, gapMs: 1000 });
  assert.equal(g.read(none, 0), false); assert.equal(g.read(none, 100), false, "a second read within a moment is the same look"); assert.equal(g.read(none, 1000), false);
  assert.equal(g.read(none, 2000), true, "the third spaced read: clear");
  assert.equal(g.read(none, 3000), false, "and the count starts over");
  const h = SB.createGuard({ reads: 3, gapMs: 1000 });
  h.read(none, 0); h.read(none, 1000); assert.equal(h.read(some, 2000), false, "the footer shows work again: the count starts over"); assert.equal(h.read(none, 3000), false); assert.equal(h.read(none, 4000), false); assert.equal(h.read(none, 5000), true);
  const d = SB.createGuard({ reads: 3, gapMs: 1000 });
  d.read(none, 0); d.read(none, 1000); assert.equal(d.read(dialog, 2000), false, "no footer on the screen (a dialog): nothing is known, the count starts over"); assert.equal(d.read(none, 3000), false);
  for (const t of [0, 1000, 2000, 3000]) assert.equal(SB.createGuard().read(some, t), false, "work on the footer never clears");
});
