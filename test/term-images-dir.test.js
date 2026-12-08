// Chat images live in <data>/term-images (src/terminals/imagesDir.ts): the folder the bridge saves to and serves from, and the one a Copilot terminal is given
// with --add-dir. An earlier build gave Copilot <data>/terminals/term-images (the terminals' store folder, a folder nothing saved to): anything there moves over
// at start, and the empty folder goes. A chat's images go when the chat is removed; New chat's "new-..." images take the chat's id first.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const D = require("../src/terminals/imagesDir.ts");
const { createTerminals } = require("../server/terminals");

const ROOT = path.join(__dirname, "..");
const rd = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "timg-"));
const put = (dir, name, body = "x") => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name), body); };

test("the folder: <data>/term-images, one name for the bridge, its HTTP side and Copilot", () => {
  assert.equal(D.imagesDirOf(path.join("srv", "data")), path.join("srv", "data", "term-images"));
  assert.match(rd("src/terminals/bridge/images.ts"), /const dir = imagesDirOf\(dataDir\)/);
  assert.match(rd("src/terminals/bridge/http.ts"), /path\.join\(imagesDirOf\(dataDir\), m\[1\]\)/);
  assert.match(rd("server/server.js"), /dataDir: TERMS_DIR, imagesDir: imagesDirOf\(DATA\)/, "the terminals are told the data folder's images folder, not their own store's");
  assert.match(rd("v2/index.js"), /if \(termsDir\) moveStrayImages\(imagesDirOf\(termsDir\), imagesDirOf\(dataDir\), log\)/, "the old folder is carried over at start");
  assert.doesNotMatch(rd("src/terminals/agents/copilot.ts"), /dataDir, "term-images"/, "Copilot no longer builds it from the terminals' folder");
});

test("moveStrayImages: image names move, anything else and a name already there stay, the emptied old folder goes; the same folder does nothing", () => {
  const root = tmp(), from = path.join(root, "terminals", "term-images"), to = path.join(root, "term-images");
  put(from, "t1-1700000000000-a1b2c3.png", "one"); put(from, "new-1700000000001-d4e5f6.jpg", "two");
  put(from, "t2-1700000000002-0a0b0c.png", "old copy"); put(to, "t2-1700000000002-0a0b0c.png", "kept");
  put(from, "notes.txt");
  const logs = [];
  assert.equal(D.moveStrayImages(from, to, (s) => logs.push(s)), 2);
  assert.equal(fs.readFileSync(path.join(to, "t1-1700000000000-a1b2c3.png"), "utf8"), "one"); assert.ok(fs.existsSync(path.join(to, "new-1700000000001-d4e5f6.jpg")));
  assert.equal(fs.readFileSync(path.join(to, "t2-1700000000002-0a0b0c.png"), "utf8"), "kept", "never overwritten");
  assert.deepEqual(fs.readdirSync(from).sort(), ["notes.txt", "t2-1700000000002-0a0b0c.png"], "what did not move stays, so the folder stays");
  assert.match(logs.join("\n"), /moved 2 from/);
  const empty = path.join(root, "x", "term-images"); put(empty, "t3-1700000000003-abcdef.webp");
  D.moveStrayImages(empty, to); assert.equal(fs.existsSync(empty), false, "an emptied old folder is removed");
  assert.equal(D.moveStrayImages(to, path.join(root, ".", "term-images")), 0, "the same folder: nothing");
  assert.equal(D.moveStrayImages(path.join(root, "none"), to), 0, "no old folder: nothing");
  fs.rmSync(root, { recursive: true, force: true });
});

test("removeChatImages: only that chat's images (exact name shape)", () => {
  const dir = path.join(tmp(), "term-images");
  for (const n of ["t1-1700000000000-a1b2c3.png", "t1-1700000000001-a1b2c4.gif", "t12-1700000000000-a1b2c3.png", "t1-notes.png", "t1-1700000000000-a1b2c3.txt"]) put(dir, n);
  assert.equal(D.removeChatImages(dir, "t1"), 2);
  assert.deepEqual(fs.readdirSync(dir).sort(), ["t1-1700000000000-a1b2c3.txt", "t1-notes.png", "t12-1700000000000-a1b2c3.png"]);
  assert.equal(D.removeChatImages(path.join(dir, "missing"), "t1"), 0);
});

function fakePty() { const spawned = []; return { spawned, spawn(file, args, opts) { const h = { file, args, opts }; h.p = { pid: 6000 + spawned.length, onData() {}, onExit() {}, resize() {}, kill() {}, write() {} }; spawned.push(h); return h.p; } }; }

test("terminals: a Copilot terminal gets the images folder it was given (--add-dir), and removing a chat removes its images", () => {
  const dir = tmp(), cwd = tmp(), pty = fakePty(), imgs = path.join(dir, "data", "term-images");
  const m = createTerminals({ allowBypass: true, pty, claudeBin: "/fake/claude", copilotBin: "/fake/copilot", dataDir: path.join(dir, "data", "terminals"), imagesDir: imgs, hookScript: "/x/terminal-hook.js", nodeBin: "/node/node", env: { PATH: "x", HOME: dir, USERPROFILE: dir } });
  const t = m.create({ cwd, name: "c", account: "copilot" });
  const a = pty.spawned[0].args, at = a.lastIndexOf("--add-dir");
  assert.equal(a[at + 1], imgs, "the data folder's term-images, not <terminals>/term-images");
  assert.equal(fs.existsSync(path.join(dir, "data", "terminals", "term-images")), false, "no stray folder in the terminals' store");
  put(imgs, t.id + "-1700000000000-a1b2c3.png"); put(imgs, "t99-1700000000000-a1b2c3.png");
  m.remove(t.id);
  assert.deepEqual(fs.readdirSync(imgs), ["t99-1700000000000-a1b2c3.png"], "the removed chat's image went, another chat's stayed");
  if (m.stop) m.stop();
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(cwd, { recursive: true, force: true });
});

test("a tool's picture (bridge/images.ts saveToolImage): named by its content in the shape the route serves and removeChatImages knows, written once, gone with its chat", () => {
  const { createImages } = require("../src/terminals/bridge/images.ts");
  const { readerFor } = require("../src/terminals/bridge/transcript-tail.ts");
  const data = tmp(), I = createImages({ dataDir: data, now: () => 1700000000000, bad: (m) => new Error(m) }), dir = D.imagesDirOf(data);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(30, 9)]);
  const name = I.saveToolImage("t7", png, "image/png");
  assert.match(name, D.IMG_FILE); assert.match(name, /^t7-\d+-[0-9a-f]{6}\.png$/);
  assert.match("/api/v2/term-images/" + name, /^\/api\/v2\/term-images\/([A-Za-z0-9]+-\d+-[0-9a-f]{6}\.(png|jpg|webp|gif))$/, "the route's own pattern (bridge/http.ts)");
  assert.deepEqual(fs.readFileSync(path.join(dir, name)), png);
  const at = fs.statSync(path.join(dir, name)).mtimeMs;
  assert.equal(I.saveToolImage("t7", png, "image/png"), name, "the same picture again: the same name"); assert.equal(fs.statSync(path.join(dir, name)).mtimeMs, at, "and nothing written");
  assert.deepEqual(fs.readdirSync(dir), [name], "no temporary file left behind");
  assert.equal(I.saveToolImage("t7", png, "image/svg+xml"), null, "only the four picture types"); assert.equal(I.saveToolImage("../x", png, "image/png"), null, "only a terminal id");
  assert.equal(createImages({ dataDir: "", now: Date.now, bad: (m) => new Error(m) }).saveToolImage("t7", png, "image/png"), null, "no data folder: nothing saved");
  // the watcher's reader gets the saver: a Read of a picture in the transcript ends up as that file
  const n = readerFor({ cli: null, cop: false, image: (buf, type) => I.saveToolImage("t7", buf, type) });
  n.push(JSON.stringify({ type: "assistant", uuid: "a", message: { id: "m", role: "assistant", content: [{ type: "tool_use", id: "r1", name: "Read", input: { file_path: "/w/p.png" } }] } }) + "\n");
  n.push(JSON.stringify({ type: "user", uuid: "u", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "r1", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: png.toString("base64") } }] }] } }) + "\n");
  assert.deepEqual(n.items()[0].blocks[0].result.images, [{ name, mediaType: "image/png" }]);
  assert.equal(D.removeChatImages(dir, "t7"), 1); assert.deepEqual(fs.readdirSync(dir), []);
});
