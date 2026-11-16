const test = require("node:test"), assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { scanProjects } = require("../projects");

function fixture() {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), "proj-"));
  const mk = (name, head, url) => { const g = path.join(r, name, ".git"); fs.mkdirSync(g, { recursive: true }); fs.writeFileSync(path.join(g, "HEAD"), head); fs.writeFileSync(path.join(g, "config"), url ? `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[branch "main"]\n\tremote = origin\n` : "[core]\n"); };
  mk("zeta", "ref: refs/heads/main\n", "https://github.com/svumo/zeta.git");
  mk("Alpha", "ref: refs/heads/feat/x\n", "git@github.com:Example-brand/alpha.git");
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
  assert.deepEqual(p.map((x) => x.repo), ["Example-brand/alpha", "", "", "svumo/zeta"]);
  assert.ok(path.isAbsolute(p[0].path));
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
