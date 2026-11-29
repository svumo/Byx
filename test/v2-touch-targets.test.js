// Touch and contrast rules found by the 1.1.0 UI check (390 / 768 / 1280 px, dark and light): they live in the stylesheets, so these read the source.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const src = (f) => fs.readFileSync(path.join(__dirname, "..", "web", "src", f), "utf8");

test("Fleet card Stop: stays 28px tall on touch screens (the global 44px .btn rule would cover the card's meta row), with a 44px tap area from ::after", () => {
  const c = src("fleet.css");
  assert.match(c, /\.agent-stop \.btn \{[^}]*height: 28px; min-height: 28px;/, "min-height beats the touch rule in components.css");
  assert.match(c, /\.agent-stop \.btn::after \{[^}]*inset: -9px -4px;/, "26px padding box + 18px = 44px");
});

test("Stop all live dialog: the \"also close the outside sessions\" label is a 44px tap target on touch screens", () => {
  assert.match(src("fleet.css"), /@media \(max-width: 899px\) \{ \.sa-tick \{ min-height: 44px; \}/);
});

test("the live badge and the active Live only toggle keep 4.5:1 text contrast on the light theme (--live alone is 4.3:1)", () => {
  const c = src("sidebar.css");
  assert.match(c, /\.nbadge--live \{[^}]*color: color-mix\(in srgb, var\(--live\) 70%, var\(--tx\)\)/);
  assert.match(c, /\.sb-live\.on \{ color: color-mix\(in srgb, var\(--live\) 70%, var\(--tx\)\)/);
});
