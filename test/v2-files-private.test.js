"use strict";
// The Files tab of a Read only device in the usual git layouts: the folders it leaves out (v2/files.js privateDirs) are the same ones however git ties a folder to its repository. Real git, no server.
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), { execFile, execFileSync } = require("child_process");
// (Windows keeps the temp folder inside the home folder, in AppData, which is too broad to browse: a home of its own, as in v2-files.test.js)
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "byx-hidden-home-")); process.env.USERPROFILE = HOME; process.env.HOME = HOME; test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));
const { createFiles, privateDirs, isProtected } = require("../v2/files"), { createRoutes } = require("../server/http-kit");

const GIT = ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "init.defaultBranch=main", "-c", "protocol.file.allow=always"];
const git = (dir, ...a) => execFileSync("git", ["-C", dir, ...GIT, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const put = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const repo = (dir, files) => { for (const [f, text] of Object.entries(files)) put(path.join(dir, f), text); git(dir, "init", "-q"); git(dir, "add", "-A"); git(dir, "commit", "-qm", "one"); return dir; };
const temp = (t) => { const d = path.join(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "byx-hidden-"))), "a", "b"); fs.mkdirSync(d, { recursive: true }); t.after(() => fs.rmSync(path.join(d, "..", ".."), { recursive: true, force: true })); return d; };
/** ask(scope, folder, "files?path=x") -> { status, code, text } */
function asker(dirs, more = {}) {
  let root = "", scope = ""; const api = createRoutes({ send: (res, status, o) => { res.out = { status, code: o.code || "", text: JSON.stringify(o), json: o }; }, writeAllowed: () => true, deviceScope: () => scope, onError: (c, e) => c.send(500, { error: String(e.stack || e) }) });
  createFiles({ rootOf: () => root, hidden: typeof dirs === "function" ? dirs : () => privateDirs(dirs), ...more }).routes(api);
  return async (k, folder, what) => { root = folder; scope = k; const res = { setHeader() {} }; await api.handle({ method: "GET", headers: {} }, res, new URL("http://x/api/v2/term/t1/" + what)); return res.out; };
}
const LOOK = ["files", "changes", "file?path=note.md", "diff?path=note.md"];

test("one rule for every git layout, and a repository of its own as usual", async (t) => {
  const d = temp(t), at = (n) => path.join(d, n), store = repo(at("store"), { "note.md": "kept note\n" }), sep = at("sep"), sepGit = at("sep-git");
  fs.mkdirSync(sep); put(path.join(sep, "note.md"), "kept note\n"); execFileSync("git", [...GIT, "init", "-q", "--separate-git-dir", sepGit, sep], { stdio: "ignore" }); git(sep, "add", "-A"); git(sep, "commit", "-qm", "one");
  const sup = repo(at("super"), { "own.md": "x\n" }); git(sup, "submodule", "add", "-q", store, "mod"); git(sup, "commit", "-qm", "sub");      // protected as a whole: super/mod is a submodule's work tree, its git folder is super/.git/modules/mod
  const cases = {};
  git(store, "worktree", "add", "-q", at("w1"), "-b", "w1"); cases.w1 = at("w1");
  git(sep, "worktree", "add", "-q", at("w2"), "-b", "w2"); cases.w2 = at("w2");
  git(path.join(sup, "mod"), "worktree", "add", "-q", at("w3"), "-b", "w3"); cases.w3 = at("w3");
  put(path.join(at("w4"), ".git", "commondir"), path.join(store, ".git") + "\n"); fs.copyFileSync(path.join(store, ".git", "HEAD"), path.join(at("w4"), ".git", "HEAD")); cases.w4 = at("w4");
  put(path.join(at("w5"), ".git"), "gitdir: " + path.relative(at("w5"), path.join(store, ".git")) + "\n"); cases.w5 = at("w5");
  put(path.join(at("w6"), ".git"), "gitdir: " + sepGit + "\n"); cases.w6 = at("w6");
  git(store, "worktree", "add", "-q", at("w8"), "-b", "w8"); fs.rmSync(path.join(at("w8"), ".git")); put(path.join(at("w8"), ".git"), "gitdir: ../store/.git/worktrees/w8\n");      // (removed first: git hides the file on Windows, and a hidden one is not opened for writing)
  cases.w8 = at("w8");
  const inner = repo(path.join(store, "inner"), { "note.md": "kept note\n" }); git(inner, "worktree", "add", "-q", at("w7"), "-b", "w7"); cases.w7 = at("w7"); put(path.join(at("w7"), "note.md"), "kept note, changed\n");
  put(path.join(at("w1"), "sub", "deep", "note.md"), "kept note\n"); fs.mkdirSync(path.join(at("w1"), "sub", ".git")); cases.w1sub = path.join(at("w1"), "sub", "deep");
  for (const dir of [at("w4"), at("w5"), at("w6"), at("w1"), at("w2"), at("w3"), at("w8")]) put(path.join(dir, "note.md"), "kept note, changed\n");
  const own = repo(at("own"), { "note.md": "ordinary\n" }); put(path.join(own, "note.md"), "ordinary, changed\n");
  const ask = asker([store, sep, path.join(sup, "mod")]);
  for (const [what, dir] of Object.entries(cases)) for (const q of LOOK) {
    const r = await ask("read", dir, q); assert.equal(r.code, "denied", what + ", " + q + ": " + r.text);
    const f = await ask("full", dir, q); assert.notEqual(f.code, "denied", what + ", " + q);
  }
  assert.equal((await ask("read", sepGit, "files")).code, "denied", "the git folder");
  assert.deepEqual((await ask("read", d, "files")).json.entries.map((e) => e.name), ["own", "super"], "the folder above");
  for (const q of LOOK) assert.deepEqual(await ask("read", own, q), await ask("full", own, q), q);
  assert.deepEqual((await asker([path.join(own, ".git")])("read", d, "files")).json.entries.map((e) => e.name).includes("own"), false, "a .git folder on the list");
  assert.equal((await ask("read", sup, "files")).status, 200, "the repository around it");
});

test("the protected folders are worked out once for each request, however many files a folder or a change list has; and a folder without git is an ordinary one", async (t) => {
  const d = temp(t), store = repo(path.join(d, "store"), { "note.md": "x\n" }), plain = path.join(d, "plain"), ordinary = path.join(d, "ordinary"), small = path.join(d, "small"), big = path.join(d, "big"); fs.mkdirSync(plain); fs.mkdirSync(ordinary);
  for (const [dir, n] of [[small, 3], [big, 200]]) { repo(dir, { "readme.md": "x\n" }); for (let i = 0; i < n; i++) { put(path.join(dir, "f" + i + ".txt"), "x"); fs.mkdirSync(path.join(dir, "sub" + i)); put(path.join(dir, "sub" + i, "x.txt"), "x"); if (i < n / 10) git(path.join(dir, "sub" + i), "init", "-q"); } }      // some of them repositories of their own: git lists such a one as a folder
  put(path.join(ordinary, "a.txt"), "ordinary\n"); put(path.join(ordinary, "sub", "b.txt"), "x\n");
  let lists = 0, gits = 0; const asked = {}, was = fs.realpathSync.native, stat = fs.statSync;
  t.mock.method(fs.realpathSync, "native", (p, ...a) => { asked[p] = (asked[p] || 0) + 1; return was(p, ...a); }); t.mock.method(fs, "statSync", (p, ...a) => { if (path.basename(String(p)) === ".git" && path.dirname(String(p)) === d) asked.up = (asked.up || 0) + 1; return stat(p, ...a); });
  const ask = asker(() => { lists++; return privateDirs([store]); }, { protect: () => [plain], gitRun: (...a) => { gits++; return execFile(...a); } });
  for (const what of ["files", "changes"]) {
    const cost = async (k, dir) => { lists = gits = 0; for (const p of Object.keys(asked)) delete asked[p]; const r = await ask(k, dir, what); assert.equal(r.status, 200, r.text); return { n: (r.json.entries || r.json.files).length, lists, gits, plain: asked[plain] || 0, store: asked[store] || 0, up: asked.up || 0 }; };
    for (const k of ["read", "full"]) {
      const few = await cost(k, small), many = await cost(k, big); assert.ok(many.n >= 200 && few.n < 10, what);
      assert.deepEqual({ ...many, n: 0 }, { ...few, n: 0 }, what + ", " + k + ": as much work for 200 files as for 3"); assert.equal(many.lists, k === "read" ? 1 : 0); assert.ok(many.plain <= 6 && many.store <= 6 && many.up <= 2, JSON.stringify(many));
    }
  }
  for (const q of ["files", "files?path=sub", "file?path=a.txt"]) { const r = await ask("read", ordinary, q); assert.equal(r.status, 200, r.text); assert.deepEqual(r, await ask("full", ordinary, q), q); }
});

test("the list of changes: a repository inside the chat's folder is one entry", async (t) => {
  const d = temp(t), store = repo(path.join(d, "store"), { "note.md": "x\n" }), proj = repo(path.join(d, "proj"), { "readme.md": "x\n" }); git(store, "worktree", "add", "-q", path.join(proj, "copy"), "-b", "copy"); repo(path.join(proj, "own"), { "a.txt": "x\n" });
  const ask = asker([store]), listed = async (k) => (await ask(k, proj, "changes")).json.files.map((f) => f.path.replace(/\/$/, "")).sort(); assert.deepEqual([await listed("read"), await listed("full")], [["own"], ["copy", "own"]]);
});

test("a part of a larger repository: the rest of the project as usual", async (t) => {
  const d = temp(t), big = repo(path.join(d, "big"), { "readme.md": "project\n", "docs/notes/note.md": "kept note\n", "docs/notes/gone.md": "kept, deleted\n", "docs/other.md": "project doc\n" }), wt = path.join(d, "copy");
  git(big, "worktree", "add", "-q", wt, "-b", "copy"); const ask = asker([path.join(big, "docs", "notes")]);
  for (const dir of [big, wt]) {
    put(path.join(dir, "docs/notes/note.md"), "kept note, changed\n"); fs.rmSync(path.join(dir, "docs/notes/gone.md")); put(path.join(dir, "docs/notes/new.md"), "kept, new\n"); put(path.join(dir, "readme.md"), "project, changed\n");
    for (const q of ["files?path=docs/notes", "file?path=docs/notes/note.md", "diff?path=docs/notes/note.md", "diff?path=docs/notes/gone.md", "diff?path=docs/notes/new.md"]) { assert.equal((await ask("read", dir, q)).code, "denied", dir + " " + q); assert.equal((await ask("full", dir, q)).status, 200, dir + " " + q); }
    assert.deepEqual((await ask("read", dir, "files?path=docs")).json.entries.map((e) => e.name), ["other.md"]);
    assert.deepEqual((await ask("read", dir, "changes")).json.files.map((f) => f.path), ["readme.md"]); assert.equal((await ask("full", dir, "changes")).json.files.length, 4);
    assert.match((await ask("read", dir, "diff?path=readme.md")).json.text, /project, changed/);
    assert.equal((await ask("read", path.join(dir, "docs", "notes"), "files")).code, "denied", "a chat in that part");
    assert.equal(isProtected(path.join(dir, "docs"), privateDirs([path.join(big, "docs", "notes")])), false);
  }
});

test("links in a diff", { skip: process.platform === "win32" && "links in git need a setting there" }, async (t) => {
  const d = temp(t), store = path.join(d, "zqstore"), proj = path.join(d, "proj"); put(path.join(store, "note.md"), "x\n"); fs.mkdirSync(proj);
  const links = { "gone": store, "moved": path.join(store, "nothing-here"), "typed": "../zqstore/note.md", "around": "./../proj/../zqstore", "fine": "readme.md", "fine2": "../elsewhere" };
  for (const [n, to] of Object.entries(links)) fs.symlinkSync(to, path.join(proj, n)); repo(proj, { "readme.md": "x\n" });
  for (const n of ["gone", "around", "fine", "fine2", "moved", "typed"]) fs.unlinkSync(path.join(proj, n));
  fs.symlinkSync("readme.md", path.join(proj, "moved")); put(path.join(proj, "typed"), "a file now\n"); fs.symlinkSync(path.join(store, "later"), path.join(proj, "dangling"));
  const ask = asker([store]);
  for (const n of ["gone", "around", "moved", "typed", "dangling"]) {
    const r = await ask("read", proj, "diff?path=" + n); assert.equal(r.code, "denied", n + ": " + r.text); assert.doesNotMatch(r.text, /zqstore/);
    assert.match((await ask("full", proj, "diff?path=" + n)).text, /zqstore/, n);
  }
  for (const n of ["fine", "fine2"]) assert.deepEqual(await ask("read", proj, "diff?path=" + n), await ask("full", proj, "diff?path=" + n), n);
  assert.doesNotMatch((await ask("read", proj, "changes")).text, /zqstore/);
});
