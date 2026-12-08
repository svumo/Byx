// Settings › Project folders (project-folders.js, the /api/projects/folders routes in server.js): the folders Byx looks for projects in, BYX_PROJECTS locked
// as the first, and the extra projects (a repo picked for a new chat outside every folder). The scan itself is in test/projects.test.js.
"use strict";
const test = require("node:test"), assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { createProjectFolders } = require("../server/project-folders");
const { startServer, request, ID } = require("./helpers/server");

const repo = (dir) => { fs.mkdirSync(path.join(dir, ".git"), { recursive: true }); fs.writeFileSync(path.join(dir, ".git", "HEAD"), "ref: refs/heads/main\n"); };
const tmp = (t, p) => { const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), p))); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test("starts from the guess; add and remove folders; saved in the file only on a change and read back", (t) => {
  const home = tmp(t, "pf-"), file = path.join(home, "data", "project-folders.json");
  for (const d of ["guess", "work", "Library"]) fs.mkdirSync(path.join(home, d));
  const F = createProjectFolders({ file, guess: path.join(home, "guess"), home });
  assert.deepEqual(F.view(), { roots: [{ path: path.join(home, "guess"), locked: false }], extras: [] });
  assert.equal(fs.existsSync(file), false, "nothing written until something changes");
  assert.deepEqual(F.addRoot("~/work"), { ok: true });
  assert.match(F.addRoot(path.join(home, "work")).error, /already in the list/);
  assert.match(F.addRoot(path.join(home, "Library")).error, /Library/);
  assert.match(F.addRoot(path.parse(home).root).error, /root of the disk/);
  assert.match(F.addRoot(path.join(home, "missing")).error, /there is no folder/);
  assert.deepEqual(F.roots(), [path.join(home, "guess"), path.join(home, "work")]);
  assert.deepEqual(F.removeRoot(path.join(home, "guess")), { ok: true });
  assert.match(F.removeRoot(path.join(home, "guess")).error, /not in the list/);
  const again = createProjectFolders({ file, guess: path.join(home, "guess"), home });
  assert.deepEqual(again.roots(), [path.join(home, "work")], "the saved list wins over the guess, even with the guess removed");
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { roots: [path.join(home, "work")], extras: [] });
});

test("BYX_PROJECTS is the first folder and locked; the person's folders follow it", (t) => {
  const home = tmp(t, "pf-env-"), file = path.join(home, "pf.json");
  for (const d of ["env", "more"]) fs.mkdirSync(path.join(home, d));
  const F = createProjectFolders({ file, envRoot: path.join(home, "env"), guess: path.join(home, "env"), home });
  assert.deepEqual(F.view().roots, [{ path: path.join(home, "env"), locked: true }]);
  assert.match(F.removeRoot(path.join(home, "env")).error, /BYX_PROJECTS/);
  assert.match(F.addRoot(path.join(home, "env")).error, /already in the list/);
  F.addRoot(path.join(home, "more"));
  assert.deepEqual(F.view().roots, [{ path: path.join(home, "env"), locked: true }, { path: path.join(home, "more"), locked: false }]);
});

test("extra projects: only a git repo, not one a folder already lists, removable", (t) => {
  const home = tmp(t, "pf-x-"), file = path.join(home, "pf.json");
  repo(path.join(home, "loose")); fs.mkdirSync(path.join(home, "plain"));
  const F = createProjectFolders({ file, guess: "", home });
  assert.equal(F.addExtra(path.join(home, "plain")).code, "not_git");
  assert.deepEqual(F.addExtra(path.join(home, "loose"), { listed: () => true }), { ok: true, path: path.join(home, "loose"), already: true });
  assert.deepEqual(F.extras(), [], "already a project: nothing remembered");
  assert.deepEqual(F.addExtra(path.join(home, "loose")), { ok: true, path: path.join(home, "loose") });
  assert.deepEqual(F.addExtra(path.join(home, "loose")), { ok: true, path: path.join(home, "loose") }, "twice is fine");
  assert.deepEqual(F.extras(), [path.join(home, "loose")]);
  assert.deepEqual(F.removeExtra(path.join(home, "loose")), { ok: true });
  assert.deepEqual(F.extras(), []);
  assert.match(F.removeExtra(path.join(home, "loose")).error, /not in the list/);
});

test("the server: /api/projects lists every folder (two levels deep) and the extra projects; POST /api/projects/folders changes them and needs the write guards", async (t) => {
  const s = await startServer(t, { prefix: "byx-pf-", env: (home) => ({ BYX_PROJECTS: path.join(home, "projects") }), setup(home) {
    repo(path.join(home, "projects", "app")); repo(path.join(home, "other", "acme", "app")); repo(path.join(home, "loose", "solo")); fs.mkdirSync(path.join(home, "plain"));
  } });
  const W = { ...ID, "x-byx": "1", "content-type": "application/json" };
  const post = (body, headers = W) => request(s.port, "POST", "/api/projects/folders", headers, JSON.stringify(body));
  const names = async () => (await s.req("GET", "/api/projects")).json.projects.map((p) => p.name).sort();
  assert.deepEqual(await names(), ["app"]);
  const v = await s.req("GET", "/api/projects/folders");
  assert.deepEqual(v.json.roots, [{ path: path.join(s.home, "projects"), locked: true }]); assert.deepEqual(v.json.extras, []); assert.deepEqual(v.json.projects.map((p) => p.name), ["app"]);
  assert.equal((await post({ op: "add-root", path: path.join(s.home, "other") }, ID)).status, 403, "a write without the write header is refused");
  const added = await post({ op: "add-root", path: path.join(s.home, "other") });
  assert.equal(added.status, 200, added.body); assert.deepEqual(added.json.projects.map((p) => p.name).sort(), ["app", "app (acme)"]);
  assert.equal((await post({ op: "add-root", path: "/" })).status, 400);
  assert.equal((await post({ op: "remove-root", path: path.join(s.home, "projects") })).status, 400, "BYX_PROJECTS is locked");
  assert.equal((await post({ op: "add-extra", path: path.join(s.home, "plain") })).json.code, "not_git");
  const x = await post({ op: "add-extra", path: path.join(s.home, "loose", "solo") });
  assert.equal(x.status, 200, x.body); assert.equal(x.json.project.name, "solo"); assert.equal(x.json.project.extra, true);
  assert.deepEqual(await names(), ["app", "app (acme)", "solo"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(s.home, "data", "project-folders.json"), "utf8")), { roots: [path.join(s.home, "other")], extras: [path.join(s.home, "loose", "solo")] });
  assert.equal((await post({ op: "remove-extra", path: path.join(s.home, "loose", "solo") })).status, 200);
  assert.equal((await post({ op: "bogus" })).status, 400);
  assert.deepEqual(await names(), ["app", "app (acme)"]);
});
