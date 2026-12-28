// menu() in web/src/components.js: a { note } row is a plain sentence (not a button, so it can't take focus), and the menu sizes to the room on the side it opens.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const js = fs.readFileSync(path.join(__dirname, "..", "web", "src", "components.js"), "utf8");
const css = fs.readFileSync(path.join(__dirname, "..", "web", "src", "components.css"), "utf8");

test("menu notes render as a non-interactive div, not a menuitem button", () => {
  const m = js.match(/if \(it\.note\) \{([^\n]*)\}/);
  assert.ok(m, "menu() handles { note } items");
  assert.match(m[1], /h\("div", \{ class: "menu-note" \}, it\.note\)/); assert.doesNotMatch(m[1], /button|menuitem|tabindex/i);
  assert.match(css, /\.menu \.menu-note \{/);
});

test("menu max-height comes from the room on the side it opens; labels and hints end in an ellipsis", () => {
  assert.match(js, /el\.style\.maxHeight = mh \+ "px"/); assert.match(js, /down = innerHeight - r\.bottom/); assert.match(js, /up = r\.top/);
  assert.match(js, /const above = \(up1 && up >= 120\) \|\| \(full > down && up > down\)/);
  assert.doesNotMatch(css, /\.menu \{[^}]*max-height/);
  assert.match(css, /\.menu \.menu-l \{[^}]*text-overflow: ellipsis/); assert.match(css, /\.menu small \{[^}]*text-overflow: ellipsis/);
  assert.match(css, /\.menu \{[^}]*overflow-x: hidden/);
});
