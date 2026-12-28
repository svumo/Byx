// Pinned chats: the pure list helpers (web/src/lib/pins.js) and the settings key that carries them (v2/settings.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const { validate } = require("../v2/settings");

const lib = () => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "pins.js")).href);

test("setPinned: newest first, no duplicates, unpin, the oldest drop off past 500, and the server takes a full list", async () => {
  const p = await lib();
  assert.deepEqual(p.setPinned(["t1"], "t2", true), ["t2", "t1"]);
  assert.deepEqual(p.setPinned(["t2", "t1"], "t1", true), ["t1", "t2"]);
  assert.deepEqual(p.setPinned(["t2", "t1"], "t2", false), ["t1"]);
  assert.equal(p.isPinned(["srv/t1"], "t1"), false);
  let list = [];
  for (let i = 0; i < 501; i++) list = p.setPinned(list, "t" + i, true);
  assert.deepEqual([list.length, list[0], list.includes("t0")], [500, "t500", false]);
  assert.equal(validate({ sidebar: { pinned: list } }).ok, true);
});
