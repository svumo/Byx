// The chat view and the sidebar are split into focused modules (Phase 6). These keep the split honest: every part is imported by its view,
// the view keeps its exports, and the source-reading tests (helpers/web-src.js) read every part.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { VIEWS, UI } = require("./helpers/web-src");

for (const [view, files] of Object.entries(VIEWS)) {
  test(view + ": each part exists, is imported by " + view + ".js and imports nothing back from it", () => {
    const main = fs.readFileSync(path.join(UI, files[0]), "utf8");
    assert.equal(files[0], view + ".js");
    for (const f of files.slice(1)) {
      assert.ok(fs.existsSync(path.join(UI, f)), f + " exists");
      assert.ok(main.includes('from "./' + f + '"'), view + ".js imports " + f);
      const part = fs.readFileSync(path.join(UI, f), "utf8");
      assert.ok(!part.includes('from "./' + view + '.js"'), f + " does not import " + view + ".js (no cycle)");
    }
    const listed = new Set(files), strays = fs.readdirSync(UI).filter((n) => !listed.has(n) && fs.readFileSync(path.join(UI, n), "utf8").includes('from "./' + view + '.js"') && n !== "mux.js" && n !== "remoteChat.js");      // the hosts: a split window, and a chat on a Linked Server (the same view pointed at that Server)
    assert.deepEqual(strays, [], "no other module reaches into " + view + ".js");
  });
}

test("the views keep their exports", () => {
  const tv = fs.readFileSync(path.join(UI, "termView.js"), "utf8");
  assert.match(tv, /export function createTermView\(\{ ws, bus, getState, nav = /);
  assert.match(tv, /flashFor, attachNote,\r?\n/);
  const sb = fs.readFileSync(path.join(UI, "sidebar.js"), "utf8");
  assert.match(sb, /export function createSidebar\(\{ store, nav, newChat, refreshLists, setLayout, createProject, openBeside = /);
  assert.ok(sb.includes("export { NAV_H_KEY, FLEET_STATE_KEY }") && sb.includes("export { CLOSED_KEY, LIVE_ONLY_KEY }"), "the four storage keys are still exported from sidebar.js");
});

test("the sidebar's storage keys keep their values (each is kept in the browser: a new name would forget the person's choice)", async () => {
  const nav = fs.readFileSync(path.join(UI, "sidebarNav.js"), "utf8"), tg = fs.readFileSync(path.join(UI, "sidebarToggles.js"), "utf8");
  assert.ok(nav.includes('NAV_H_KEY = "byx.v2.sidebar.navH"') && nav.includes('FLEET_STATE_KEY = "byx.v2.fleet.state"'));
  assert.ok(tg.includes('CLOSED_KEY = "byx.v2.sidebar.closed"') && tg.includes('LIVE_ONLY_KEY = "byx.v2.sidebar.liveOnly"'));
});
