"use strict";
// The move-to-project picker on touch screens: a long press opens it (iOS never sends contextmenu for a link), and its rows and field are 44px.
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("fs"), path = require("path");
const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");

test("a long press on a chat row opens the project picker, and moving the finger cancels it", () => {
  const src = read("web/src/ui/sidebarRows.js");
  assert.match(src, /addEventListener\("touchstart"[\s\S]{0,200}setTimeout\(\(\) => \{[^}]*pick\(at\)/);
  assert.match(src, /addEventListener\("touchmove", stopHold/);
  assert.match(src, /addEventListener\("contextmenu"/);
});

test("on touch the picker's rows and search field are at least 44px and four rows show", () => {
  const css = read("web/src/components.css");
  const m = css.match(/@media \(hover: none\) \{ \.ppk-q \{([^}]*)\} \.ppk-row \{([^}]*)\} \.ppk-list \{([^}]*)\}/);
  assert.ok(m, "a (hover: none) rule for the picker");
  assert.match(m[1], /height: 44px/); assert.match(m[2], /height: 44px/); assert.match(m[3], /max-height: 176px/);
});
