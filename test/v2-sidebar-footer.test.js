// The sidebar footer is who is signed in plus What's new and Settings. Usage numbers live where they are about the thing on screen (chat header, Fleet, Tasks).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const src = (f) => fs.readFileSync(path.join(__dirname, "..", "web", "src", f), "utf8");

test("sidebar footer: no usage meter, refresh or stale label; still reaches What's new and Settings", () => {
  const s = src("ui/sidebar.js");
  for (const gone of ["usageRefreshButton", "staleBadge", "acct-u", "usageRowOf", "usageStatus", "meter("]) assert.ok(!s.includes(gone), gone + " is still in the sidebar");
  assert.match(s, /href: "#\/settings"/); assert.match(s, /href: "#\/changelog"/);
  assert.ok(!src("app.css").includes(".acct-u"), "its CSS went with it");
});

test("the chat header shows only the local transcript estimate (context and cost), no account usage meter or refresh button", () => {
  const t = src("ui/termView.js");
  assert.ok(!t.includes("usageRefreshButton") && !t.includes("staleBadge") && t.includes("usageBits"));
});
