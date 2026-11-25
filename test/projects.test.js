const test = require("node:test"), assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path"), { spawnSync } = require("child_process");
const { scanProjects } = require("../projects");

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

test("missing root gives an empty list, not an exception", () => {
  assert.deepEqual(scanProjects(path.join(os.tmpdir(), "nope-" + Date.now())), []);
});

test("createProject makes a git repo that scanProjects lists, and rejects names that are not one plain folder name", () => {
  const { createProject } = require("../projects");
  const r = fs.mkdtempSync(path.join(os.tmpdir(), "proj-new-"));
  const ok = createProject(r, "  My Project 2  ");
  assert.equal(ok.ok, true, JSON.stringify(ok)); assert.equal(ok.project.name, "My Project 2"); assert.equal(ok.project.branch, "main");
  assert.deepEqual(scanProjects(r).map((x) => x.name), ["My Project 2"]);
  assert.match(createProject(r, "My Project 2").error, /already exists/);
  for (const bad of ["", "a/b", "a\\b", "..", "../x", ".git", "nul", "COM1.txt", "x:y", "trailing."]) assert.equal(createProject(r, bad).ok, false, bad);
  assert.deepEqual(fs.readdirSync(r), ["My Project 2"], "nothing else was created");
});
