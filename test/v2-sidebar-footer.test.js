// The sidebar footer is who is signed in plus What's new and Settings. Usage numbers live where they are about the thing on screen (chat header, Fleet, Tasks).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const src = (f) => fs.readFileSync(path.join(__dirname, "..", "web", "src", f), "utf8");
const { viewSource } = require("./helpers/web-src");

test("sidebar footer: no usage meter, refresh or stale label; still reaches What's new and Settings", () => {
  const s = viewSource("sidebar");
  for (const gone of ["usageRefreshButton", "staleBadge", "acct-u", "usageRowOf", "usageStatus", "meter("]) assert.ok(!s.includes(gone), gone + " is still in the sidebar");
  assert.match(s, /href: n \? "#\/settings\/security" : "#\/settings"/, "Settings (the approval card while a link request waits)"); assert.match(s, /href: "#\/changelog"/);
  assert.ok(!src("sidebar.css").includes(".acct-u"), "its CSS went with it");
});

test("the chat header shows only the local transcript estimate (context and cost), no account usage meter or refresh button", () => {
  const t = viewSource("termView");
  assert.ok(!t.includes("usageRefreshButton") && !t.includes("staleBadge") && t.includes("usageBits"));
});

test("sidebar: Fleet's tile carries its count (need you, else working) and says \"N live · M working\" in its label (the redesign's one row of tiles)", () => {
  const s = viewSource("sidebar");
  assert.match(s, /FLEET_STATE_KEY = "byx\.v2\.fleet\.state"/, "the key Fleet reads for its state filter (still exported)");
  assert.match(s, /class: "nav-item nav-tile"/, "each destination is one tile, one link");
  assert.match(s, /h\("span", \{ class: "nav-n", "data-kind"/, "the count badge on the tile");
  assert.ok(src("ui/fleet.js").includes('ls.get("byx.v2.fleet.state"'), "Fleet still reads its state key");
  assert.ok(s.includes("filter(isLive)") && !s.includes("s.alive !== false"), "the badge count uses the shared isLive test");
});

test("sidebar: Live only toggle in the Projects header, persisted, with a Show all way out", () => {
  const s = viewSource("sidebar");
  assert.match(s, /LIVE_ONLY_KEY = "byx\.v2\.sidebar\.liveOnly"/);
  assert.match(s, /localStorage\.getItem\(LIVE_ONLY_KEY\) === "1"/); assert.match(s, /localStorage\.setItem\(LIVE_ONLY_KEY/);
  assert.match(s, /"aria-pressed": String\(liveOnly\)/); assert.ok(s.includes('"Live only"'));
  assert.ok(s.includes("filterLive("), "the model is filtered");
  assert.ok(s.includes("No chats are live right now.") && s.includes('"Show all"'));
  assert.match(src("sidebar.css"), /@media \(max-width: 899px\) \{ \.sb-live \{ min-height: 44px; min-width: 44px; \}/, "44px tap target on touch-size screens");
});
