// The page header and its menu button live in web/src/components.js (menuButton, topbar); no screen builds its own copy any more.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const SRC = path.join(__dirname, "..", "web", "src");
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith(".js") ? [path.join(d, e.name)] : []));

test("only components.js dispatches byx:sidebar (the menu button); app.js is the one listener", () => {
  const users = walk(SRC).filter((f) => fs.readFileSync(f, "utf8").includes("byx:sidebar")).map((f) => path.relative(SRC, f).split(path.sep).join("/")).sort();
  assert.deepEqual(users, ["app.js", "components.js"]);
  const c = fs.readFileSync(path.join(SRC, "components.js"), "utf8");
  assert.match(c, /export const menuButton =/); assert.match(c, /export function topbar\(/);
});

test("every screen that uses menuButton() or topbar() imports it from components.js, and none builds its own hamburger", () => {
  for (const f of walk(path.join(SRC, "ui"))) {
    const s = fs.readFileSync(f, "utf8");
    if (/Open sidebar/.test(s)) assert.fail(path.basename(f) + " has its own Open sidebar button");
    if (/menuButton\(\)|topbar\(/.test(s)) assert.match(s, /import \{[^}]*\b(menuButton|topbar)\b[^}]*\} from "\.\.\/components\.js"/, path.basename(f) + " uses it without importing it");
  }
});
