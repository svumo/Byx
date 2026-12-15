// (the link is built by newChatHash in lib/group.js, which app.js's newChat uses)
// New session in the sidebar starts in the default folder (#/new?fresh=...), not in the folder picked last time; a project's + still names its folder.
const test = require("node:test"), assert = require("node:assert/strict"), path = require("path"), fs = require("fs"), { pathToFileURL } = require("url");
const lib = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);

test("parseRoute: #/new?fresh= is a fresh draft; ?project= still names the folder", async () => {
  const G = await lib("group.js");
  assert.deepEqual(G.parseRoute("#/new?fresh=abc"), { dest: "sessions", id: null, draft: true, project: "", fresh: "abc" });
  assert.equal(G.parseRoute("#/new?project=%2Fsrv%2Fapp").project, "/srv/app");
  assert.equal(G.parseRoute("#/new").fresh, undefined);
});

test("the sidebar's New session asks for a fresh draft, and the new-chat screen then forgets the last folder", () => {
  const app = fs.readFileSync(path.join(__dirname, "..", "web", "src", "lib", "group.js"), "utf8"), nc = fs.readFileSync(path.join(__dirname, "..", "web", "src", "ui", "newChat.js"), "utf8");
  assert.match(app, /"\?fresh=" \+ \(fresh \|\| Date\.now\(\)/);
  assert.match(nc, /else if \(st\.route\.fresh && !desktop\) \{ project = ""; ls\.set\("byx\.v2\.project", ""\); \}/, "(Byx Desktop keeps the last folder, spec 9: test/v2-first-run-web.test.js)");
});
