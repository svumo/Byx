// Touch and contrast rules found by the 1.1.0 UI check (390 / 768 / 1280 px, dark and light): they live in the stylesheets, so these read the source.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const src = (f) => fs.readFileSync(path.join(__dirname, "..", "web", "src", f), "utf8");

test("Fleet rows: every row is 56px tall, and Check all, the ... buttons, Details and the row buttons are 44px tap targets at 899px and below", () => {
  const c = src("fleet.css");
  assert.match(c, /\.fl-mrow, \.fl-run, \.fl-arow-main, \.fl-trow \{[^}]*min-height: 56px;/);
  assert.match(c, /\.fl-checkall, \.fl-treemore, \.fl-gmore, \.fl-ainfo, \.fl-hmore \{ min-height: 44px; min-width: 44px; \}/);
  assert.match(c, /\.fl-tacts \.btn, \.fl-abar-row \.btn \{ min-height: 44px; \}/);
});

test("Stop all live dialog: the \"also close the outside sessions\" label is a 44px tap target on touch screens", () => {
  assert.match(src("fleet.css"), /@media \(max-width: 899px\) \{ \.sa-tick \{ min-height: 44px; \}/);
});

test("the live badge and the active Live only toggle keep 4.5:1 text contrast on the light theme (--live alone is 4.3:1)", () => {
  const c = src("sidebar.css");
  assert.match(c, /\.nbadge--live \{[^}]*color: color-mix\(in srgb, var\(--live\) 70%, var\(--tx\)\)/);
  assert.match(c, /\.sb-live\.on \{ color: color-mix\(in srgb, var\(--live\) 70%, var\(--tx\)\)/);
});
