// Preview (lib/mux.js follow/keep/soloPreview/previewOf, lib/preview.js): one click opens a chat in preview, the next one click replaces it, Keep ends it.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const load = (p) => import(pathToFileURL(path.join(__dirname, "..", p)).href);

test("in the split a preview tab is replaced by the next preview, a kept tab stays", async () => {
  const { open, follow, keep, previewOf, allIds, readMux, saveMux } = await load("web/src/lib/mux.js");
  let m = open({ ids: [], groups: [], focus: "", tree: null, tabs: {}, preview: "" }, "t2", "t1");
  m = follow(m, "t3", true);
  assert.deepEqual(allIds(m), ["t1", "t2", "t3"]); assert.equal(previewOf(m), "t3");
  m = follow(m, "t4", true);
  assert.deepEqual(allIds(m), ["t1", "t2", "t4"], "t4 took t3's place"); assert.equal(m.focus, "t4");
  m = keep(m, "t4"); assert.equal(previewOf(m), "");
  m = follow(m, "t5", true);
  assert.deepEqual(allIds(m), ["t1", "t2", "t4", "t5"], "a kept tab is not replaced");
  m = follow(m, "t6", false);
  assert.deepEqual(allIds(m), ["t1", "t2", "t4", "t5", "t6"], "a plain open never replaces"); assert.equal(previewOf(m), "t5");
  assert.equal(readMux(saveMux(m)).preview, "t5", "kept across a reload");
});

test("one chat on screen: soloPreview marks it, previewOf only names the chat showing", async () => {
  const { soloPreview, previewOf, keep } = await load("web/src/lib/mux.js");
  let m = { ids: [], groups: [], focus: "", tree: null, tabs: {}, preview: "" };
  m = soloPreview(m, "t1", true); assert.equal(previewOf(m, "t1"), "t1"); assert.equal(previewOf(m, "t2"), "");
  assert.equal(soloPreview(m, "t1", true), m, "no change, same state");
  assert.equal(soloPreview(m, "t2", false).preview, "");
  assert.equal(keep(m, "t1").preview, "");
});

test("the one-click mark is used once and only for its chat", async () => {
  const { markPreview, takePreview } = await load("web/src/lib/preview.js");
  markPreview("t1"); assert.equal(takePreview("t2"), false); assert.equal(takePreview("t1"), false, "used up by the first take");
  markPreview("t1"); assert.equal(takePreview("t1"), true);
});

test("chat names: rename, put back, and sessionTitle reads them", async () => {
  const { renameChat, setChatNames, sessionTitle, chatName } = await load("web/src/lib/group.js");
  let list = renameChat([], "t1", "Upload fix"); list = renameChat(list, "t2", "Other");
  setChatNames(list); assert.equal(sessionTitle({ id: "t1", name: "x" }), "Upload fix"); assert.equal(chatName("t2"), "Other");
  list = renameChat(list, "t1", ""); setChatNames(list); assert.equal(sessionTitle({ id: "t1", name: "x" }), "x");
  setChatNames([]);
});

test("a double-click drops the preview mark its clicks left; Alt+Left is only Byx Desktop's (a browser keeps its own Back)", async () => {
  const P = await import(require("url").pathToFileURL(require("path").join(__dirname, "..", "web", "src", "lib", "preview.js")).href);
  P.markPreview("c1"); P.dropPreview();
  assert.equal(P.takePreview("c1"), false, "after a double-click the chat is not taken for a preview");
  const app = require("fs").readFileSync(require("path").join(__dirname, "..", "web", "src", "app.js"), "utf8");
  assert.match(app, /e\.key !== "ArrowLeft"\) return;\s*if \(store\.get\(\)\.mode !== "desktop"\) return;/);
});
