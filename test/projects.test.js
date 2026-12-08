const test = require("node:test"), assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path"), { spawnSync } = require("child_process");
const { scanProjects, scanRoots, checkFolder } = require("../server/projects");

function fixture() {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), "proj-"));
  const mk = (name, head, url) => { const g = path.join(r, name, ".git"); fs.mkdirSync(g, { recursive: true }); fs.writeFileSync(path.join(g, "HEAD"), head); fs.writeFileSync(path.join(g, "config"), url ? `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[branch "main"]\n\tremote = origin\n` : "[core]\n"); };
  mk("zeta", "ref: refs/heads/main\n", "https://github.com/example/zeta.git");
  mk("Alpha", "ref: refs/heads/feat/x\n", "git@github.com:example/alpha.git");
  mk("detached", "0123456789abcdef0123\n", null);
  fs.mkdirSync(path.join(r, "plain-folder"));                                   // not a repo
  fs.mkdirSync(path.join(r, "worktree")); fs.writeFileSync(path.join(r, "worktree", ".git"), "gitdir: ../x"); // worktree: .git is a file
  fs.mkdirSync(path.join(r, ".hidden", ".git"), { recursive: true });           // hidden: skipped
  // a repo reached through a junction/symlink (e.g. a WordPress plugin folder) must still be listed
  const real = fs.mkdtempSync(path.join(os.tmpdir(), "real-")); fs.mkdirSync(path.join(real, ".git")); fs.writeFileSync(path.join(real, ".git", "HEAD"), "ref: refs/heads/dev\n");
  fs.symlinkSync(real, path.join(r, "linked"), "junction");
  return r;
}

test("lists only real repos, sorted case-insensitively, with branch and GitHub repo", () => {
  const p = scanProjects(fixture());
  assert.deepEqual(p.map((x) => x.name), ["Alpha", "detached", "linked", "zeta"]);
  assert.deepEqual(p.map((x) => x.branch), ["feat/x", "01234567", "dev", "main"]);
  assert.deepEqual(p.map((x) => x.repo), ["example/alpha", "", "", "example/zeta"]);
  assert.ok(path.isAbsolute(p[0].path));
});

test("a git worktree folder in the projects root is a project; worktrees elsewhere and Byx's own worktree folder are not listed", (t) => {
  const { allowedFolder } = require("../src/terminals/bridge/create.ts");
  const real = (d) => fs.realpathSync.native(d);      // (Windows: the temp folder can be an 8.3 short name; git writes the long one)
  const root = real(fs.mkdtempSync(path.join(os.tmpdir(), "proj-wt-"))), away = real(fs.mkdtempSync(path.join(os.tmpdir(), "wt-away-")));
  t.after(() => { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(away, { recursive: true, force: true }); });
  const git = (args, cwd) => { const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", windowsHide: true, timeout: 20000 }); assert.equal(r.status, 0, args.join(" ") + ": " + r.stderr); };
  const repo = path.join(root, "app"); fs.mkdirSync(repo); git(["init", "-b", "main"], repo); git(["commit", "--allow-empty", "-m", "x"], repo);
  for (let i = 1; i <= 5; i++) git(["worktree", "add", "-b", "rev/" + i, path.join(away, "rev-" + i)], repo);      // five worktrees outside the root (~/wt/rev-*)
  assert.deepEqual(scanProjects(root).map((x) => x.name), ["app"], "a repo with 5 worktrees outside the root is 1 project, not 6");
  git(["worktree", "add", "-b", "feat/a", path.join(root, "app-a")], repo);                    // inside the root: its .git is a file, and it counts
  const p = scanProjects(root), by = Object.fromEntries(p.map((x) => [x.name, x]));
  assert.deepEqual(p.map((x) => x.name), ["app", "app-a"]);
  assert.equal(by["app-a"].branch, "feat/a"); assert.equal(by["app-a"].worktree, true); assert.equal(by.app.worktree, undefined);
  const inner = path.join(root, "app-a", "src"); fs.mkdirSync(inner);
  assert.equal(allowedFolder({ cwd: inner, projScan: () => p }), path.resolve(inner), "a chat may start inside it");
  assert.equal(allowedFolder({ cwd: path.join(away, "rev-1"), projScan: () => p }), null, "not in one outside the root");
  // Byx's own worktree folder for chats (BYX_WT_ROOT) set to the projects root: the worktrees in it are never projects, the real repos still are
  assert.deepEqual(scanProjects(root, { skip: [root] }).map((x) => x.name), ["app"]);
  assert.deepEqual(scanProjects(root, { skip: [away] }).map((x) => x.name), ["app", "app-a"], "a skip folder elsewhere changes nothing here");
});

// a bare repo folder: <dir>/.git/HEAD (and an origin url when given)
const repo = (dir, url) => { fs.mkdirSync(path.join(dir, ".git"), { recursive: true }); fs.writeFileSync(path.join(dir, ".git", "HEAD"), "ref: refs/heads/main\n"); fs.writeFileSync(path.join(dir, ".git", "config"), url ? `[remote "origin"]\n\turl = ${url}\n` : "[core]\n"); };
const tmp = (t, p) => { const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), p))); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test("two levels deep: root/group/repo when the first-level folder is not a repo; never node_modules, dot folders or the home folder's Library, Music, Pictures, Movies", (t) => {
  const home = tmp(t, "proj-home-");
  repo(path.join(home, "top"));
  repo(path.join(home, "acme", "api")); repo(path.join(home, "acme", "web"));            // a group folder per client
  repo(path.join(home, "acme", "web", "nested"));                                          // inside a repo: not looked for
  repo(path.join(home, "deep", "a", "b"));                                                 // three levels: too deep
  repo(path.join(home, "node_modules", "pkg")); repo(path.join(home, ".cache", "x")); repo(path.join(home, "acme", ".hidden"));
  for (const n of ["Library", "Music", "Pictures", "Movies"]) repo(path.join(home, n, "inside"));
  fs.writeFileSync(path.join(home, "notes.txt"), "a file is not a group");
  assert.deepEqual(scanProjects(home, { home }).map((x) => x.name), ["api", "top", "web"]);
  assert.equal(scanProjects(home, { home }).find((x) => x.name === "api").path, path.join(home, "acme", "api"));
  // the same Music folder name outside the home folder is an ordinary group
  const other = tmp(t, "proj-other-"); repo(path.join(other, "Music", "tool"));
  assert.deepEqual(scanProjects(other, { home }).map((x) => x.name), ["tool"]);
  // Byx's own worktree folder inside a root is not opened as a group
  const wt = path.join(other, "byx-worktrees"); repo(path.join(wt, "chat-1"));
  assert.deepEqual(scanProjects(other, { home, skip: [wt] }).map((x) => x.name), ["tool"]);
});

test("scanRoots: every folder merged, one entry per repo, clashing names told apart by their parent folder; extra projects listed, a gone one left out", (t) => {
  const a = tmp(t, "proj-a-"), b = tmp(t, "proj-b-"), loose = tmp(t, "proj-x-");
  repo(path.join(a, "app")); repo(path.join(a, "shared"));
  repo(path.join(b, "app")); repo(path.join(b, "client", "App")); repo(path.join(b, "only-b"));
  repo(path.join(loose, "solo"), "git@github.com:example/solo.git");
  const p = scanRoots([a, b, a, path.join(a, "shared", "..")], { home: a, extras: [path.join(loose, "solo"), path.join(loose, "gone"), path.join(a, "app")] });
  const by = Object.fromEntries(p.map((x) => [x.name, x.path]));
  assert.deepEqual(Object.keys(by).sort(), ["app", "App (client)", "app (" + path.basename(b) + ")", "only-b", "shared", "solo"].sort());
  assert.equal(by.app, path.join(a, "app"), "the first folder's repo keeps the plain name");
  assert.equal(by["app (" + path.basename(b) + ")"], path.join(b, "app"));
  assert.equal(p.find((x) => x.name === "solo").extra, true); assert.equal(p.find((x) => x.name === "solo").repo, "example/solo");
  assert.equal(p.filter((x) => x.path === path.join(a, "app")).length, 1, "an extra that a folder already lists is not listed twice");
  assert.equal(new Set(p.map((x) => x.name.toLowerCase())).size, p.length, "names are unique, case ignored");
  assert.deepEqual(scanRoots([]), []);
});

test("checkFolder: a real folder, ~ expanded; not a file, a missing path, a relative path, the disk's root or ~/Library", (t) => {
  const home = tmp(t, "proj-chk-"); fs.mkdirSync(path.join(home, "code")); fs.mkdirSync(path.join(home, "Library", "x"), { recursive: true }); fs.writeFileSync(path.join(home, "f.txt"), "");
  assert.deepEqual(checkFolder(path.join(home, "code"), { home }), { path: path.join(home, "code") });
  assert.deepEqual(checkFolder("~/code", { home }), { path: path.join(home, "code") });
  assert.deepEqual(checkFolder("  " + path.join(home, "code", "..", "code") + "  ", { home }), { path: path.join(home, "code") });
  assert.match(checkFolder(path.join(home, "f.txt"), { home }).error, /is a file/);
  assert.match(checkFolder(path.join(home, "nope"), { home }).error, /there is no folder/);
  assert.match(checkFolder("code", { home }).error, /full path/);
  assert.match(checkFolder("", { home }).error, /full path/);
  assert.match(checkFolder(path.parse(home).root, { home }).error, /root of the disk/);
  assert.match(checkFolder(path.join(home, "Library"), { home }).error, /Library/);
  assert.match(checkFolder(path.join(home, "Library", "x"), { home }).error, /Library/);
  assert.match(checkFolder(home + "\u0000x", { home }).error, /not a folder path/);
});

test("missing root gives an empty list, not an exception", () => {
  assert.deepEqual(scanProjects(path.join(os.tmpdir(), "nope-" + Date.now())), []);
});

test("createProject makes a git repo that scanProjects lists, and rejects names that are not one plain folder name", () => {
  const { createProject } = require("../server/projects");
  const r = fs.mkdtempSync(path.join(os.tmpdir(), "proj-new-"));
  const ok = createProject(r, "  My Project 2  ");
  assert.equal(ok.ok, true, JSON.stringify(ok)); assert.equal(ok.project.name, "My Project 2"); assert.equal(ok.project.branch, "main");
  assert.deepEqual(scanProjects(r).map((x) => x.name), ["My Project 2"]);
  assert.match(createProject(r, "My Project 2").error, /already exists/);
  for (const bad of ["", "a/b", "a\\b", "..", "../x", ".git", "nul", "COM1.txt", "x:y", "trailing."]) assert.equal(createProject(r, bad).ok, false, bad);
  assert.deepEqual(fs.readdirSync(r), ["My Project 2"], "nothing else was created");
});
