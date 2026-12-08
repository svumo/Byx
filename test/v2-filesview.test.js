// Pure helpers of the Files tab (web/src/lib/filesView.js): paths, URLs, sizes, what kind of preview a file gets, the @path the composer takes.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const lib = () => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "filesView.js")).href);

test("crumbs: the root, then each folder with the path that opens it", async () => {
  const V = await lib();
  assert.deepEqual(V.crumbs("", "proj"), [{ name: "proj", path: "" }]);
  assert.deepEqual(V.crumbs("src/ui/deep", "proj"), [{ name: "proj", path: "" }, { name: "src", path: "src" }, { name: "ui", path: "src/ui" }, { name: "deep", path: "src/ui/deep" }]);
  assert.deepEqual(V.crumbs("a//b/", "p").map((c) => c.path), ["", "a", "a/b"]);
});

test("join and parent keep the page's paths relative with forward slashes", async () => {
  const V = await lib();
  assert.equal(V.joinPath("", "a.txt"), "a.txt"); assert.equal(V.joinPath("src", "a.txt"), "src/a.txt"); assert.equal(V.joinPath("src/ui", "x"), "src/ui/x");
  assert.equal(V.parentOf("src/ui/x.js"), "src/ui"); assert.equal(V.parentOf("x.js"), ""); assert.equal(V.parentOf(""), "");
});

test("urls: the path is one encoded query value, never part of the route", async () => {
  const V = await lib();
  assert.equal(V.listUrl("t4", ""), "/api/v2/term/t4/files");
  assert.equal(V.listUrl("t4", "src/my dir"), "/api/v2/term/t4/files?path=src%2Fmy%20dir");
  assert.equal(V.fileUrl("t4", "a&b=c.txt"), "/api/v2/term/t4/file?path=a%26b%3Dc.txt");
  assert.equal(V.fileUrl("t4", "p.png", true), "/api/v2/term/t4/file?path=p.png&raw=1");
});

test("fmtSize: short and human", async () => {
  const V = await lib();
  assert.deepEqual([0, 1, 999, 1024, 1536, 10240, 1048576, 5.5 * 1048576].map(V.fmtSize), ["0 B", "1 B", "999 B", "1 KB", "1.5 KB", "10 KB", "1 MB", "5.5 MB"]);
  assert.equal(V.fmtSize(undefined), ""); assert.equal(V.fmtSize(-1), "");
});

test("previewKind: markdown by name, everything else by what the server says; an SVG is never a picture", async () => {
  const V = await lib();
  assert.equal(V.previewKind({ kind: "text", name: "README.md" }), "markdown"); assert.equal(V.previewKind({ kind: "text", name: "notes.MARKDOWN" }), "markdown");
  assert.equal(V.previewKind({ kind: "text", name: "a.js" }), "text"); assert.equal(V.previewKind({ kind: "text", name: "logo.svg" }), "text");
  assert.equal(V.previewKind({ kind: "image", name: "p.png" }), "image"); assert.equal(V.previewKind({ kind: "binary", name: "x.bin" }), "binary"); assert.equal(V.previewKind(null), "none");
});

test("atPath: what the composer gets when a file is dragged in or sent to the chat", async () => {
  const V = await lib();
  assert.equal(V.atPath("src/app.js"), "@src/app.js "); assert.equal(V.atPath("my dir/a b.txt"), "@\"my dir/a b.txt\" ", "a path with a space is quoted");
  assert.equal(V.FILE_MIME, "application/x-byx-file");
});

test("errorText: a refusal reads as a sentence, never a raw code", async () => {
  const V = await lib();
  assert.match(V.errorText({ code: "too_broad" }), /home folder|too broad/i); assert.match(V.errorText({ code: "denied" }), /not available/i);
  assert.match(V.errorText({ code: "no_such_terminal" }), /terminal/i); assert.equal(V.errorText({ code: "weird", error: "x" }), "x"); assert.match(V.errorText(null), /server/i);
});
