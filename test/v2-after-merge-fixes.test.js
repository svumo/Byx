"use strict";
// Fixes from the after-merge review of #66, #67, #68 and #70.
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("fs"), path = require("path");
const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");

test("the split-view bar always keeps empty space to grab the window by", () => {
  const css = read("web/src/split.css");
  assert.match(css, /\.mwin-ctabs \{[^}]*max-width: calc\(100% - 128px\)/);
  assert.match(css, /\.mwin-gap \{[^}]*min-width: 48px/);
});

test("split-view tabs take the chat's recorded project for colour and dot, as the sidebar does", () => {
  const src = read("web/src/lib/chatRow.js");      // the one row logic (drawStrip and the phone tabs use it)
  assert.match(read("web/src/ui/mux.js"), /chatRow\(st, cid\)/);
  assert.match(src, /const cp = r\.s \? chatProject\(r\.s\) : null; r\.proj = cp \? cp\.name : projName\(r\.cwd\); r\.pc = projColor\(cp \? cp\.key : r\.cwd\)/);
  assert.match(read("web/src/ui/mux.js"), /chatDot\(r\.dot, r\.who \|\| r\.s \|\| r\.cwd\)/);      // r.who: a Linked Server's row (its Server's colour, lib/chatRow.js)
});

test("Top in the move menu files a server above the folders", async () => {
  const P = await import("../web/src/lib/sidebarPrefs.js");
  const lay = { serverOrder: ["@home", "a", "b", "@f=Lab", "c"], serverFolders: ["Lab"], serverIn: ["c=Lab"] };
  const key = P.firstFolderKey(lay, ["a", "b", "c"]); assert.equal(key, "@f=Lab");
  const out = P.dropServer(lay, ["a", "b", "c"], "c", "", key);
  assert.ok(out.serverOrder.indexOf("c") < out.serverOrder.indexOf("@f=Lab"), JSON.stringify(out.serverOrder));
  assert.deepEqual(out.serverIn, []);
  assert.equal(P.firstFolderKey({ serverOrder: ["a"] }, ["a"]), null);
});

test("every New session link and the logo start in the default folder (fresh)", () => {
  for (const f of ["web/src/ui/sidebar.js", "web/src/ui/fleet.js"]) {
    const src = read(f);
    for (const m of src.matchAll(/h\("a", \{[^}]*href: "#\/new"[^}]*\}/g)) assert.match(m[0], /fresh=|onClick: freshNew/, f + ": " + m[0].slice(0, 80));
  }
});
