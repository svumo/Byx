"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), path = require("path");
const { norm, isInside } = require("../server/paths");
const PLAT = require("../src/platform/index.ts");

const base = path.resolve("proj-root");
const sub = (...a) => path.join(base, ...a);

test("a folder and anything below it is inside; a sibling with the same prefix is not", () => {
  assert.equal(isInside(base, base), true);
  assert.equal(isInside(sub("a", "b"), base), true);
  assert.equal(isInside(base + "-other", base), false);      // proj-root-other is not inside proj-root
  assert.equal(isInside(path.dirname(base), base), false);   // the parent is not inside the child
});

test("allowEqual: false excludes the folder itself (the Library never copies onto the kind folder)", () => {
  assert.equal(isInside(base, base, { allowEqual: false }), false);
  assert.equal(isInside(sub("a"), base, { allowEqual: false }), true);
});

test("trailing separators and .. segments do not change the answer", () => {
  assert.equal(isInside(sub("a") + path.sep, base + path.sep), true);
  assert.equal(isInside(sub("a", "..", ".."), base), false);   // resolves to the parent
  assert.equal(isInside(sub("a", "..", "b"), base), true);
});

test("a file-system root as the parent contains its children", () => {
  const root = path.parse(base).root;
  assert.equal(isInside(base, root), true);
});

test("case: ignored where the file system ignores it (Windows, macOS's default APFS: PLAT.foldsCase), kept elsewhere", () => {
  const upper = base.toUpperCase(), folds = PLAT.foldsCase;
  assert.equal(isInside(upper, base), folds);
  assert.equal(norm(upper) === norm(base), folds);
});

test("empty or odd input does not throw", () => {
  assert.doesNotThrow(() => isInside("", base));
  assert.doesNotThrow(() => norm(null));
});
