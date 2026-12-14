// The project scan as a list of git repos (discover.js does the walking, and finds local folders too), and "+" on Projects: a new folder, git-initialised.
const fs = require("fs"), os = require("os"), path = require("path"), { spawnSync } = require("child_process");
const { scrubEnv } = require("./child-env");
const { discoverProjects, gitDirsOf, branchOf, folderKey: key, checkFolder } = require("./discover");

// scanRoots: every project folder scanned and merged, plus the picked projects (repos picked for a new chat outside every folder, project-folders.js), as
// one list: one entry per repo, every name unique, sorted by name. scanProjects: one folder. No budget here: a caller of these gets the whole list.
// skip: folders whose worktrees are never listed (Byx's own worktree folder for chats, BYX_WT_ROOT); a real repo in one still is.
// home: whose ~/Library, ~/Music, ~/Pictures and ~/Movies are skipped (the real home folder unless a test says otherwise).
const NO_LIMIT = { folders: Infinity, ms: Infinity };
const scanRoots = (roots, { skip = [], home = os.homedir(), extras = [] } = {}) => discoverProjects(roots || [], { skip, home, extras: extras || [], budget: NO_LIMIT, listOnly: true }).projects;
const scanProjects = (root, o = {}) => scanRoots([root], { skip: o.skip, home: o.home });

// `git init -b main` in a folder, with the scrubbed environment. -> { ok } | { ok: false, error }. run: spawnSync (a test passes its own to see the env).
function gitInit(dir, run = spawnSync) {
  const r = run("git", ["init", "-b", "main"], { cwd: dir, encoding: "utf8", windowsHide: true, timeout: 15000, env: scrubEnv(process.env) });
  return r.status === 0 ? { ok: true } : { ok: false, error: "git init failed: " + String(r.stderr || r.error || "").trim().slice(0, 160) };
}

// Create <root>/<name> and `git init` it, so it shows up in scanProjects like the other projects. The name is one folder name only.
const NAME = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,63}$/;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;               // Windows device names
function createProject(root, rawName) {
  const name = String(rawName || "").trim();
  if (!NAME.test(name) || /[. ]$/.test(name) || name.includes("..") || RESERVED.test(name)) return { ok: false, error: "use letters, numbers, spaces, dots, dashes or underscores (up to 64), starting with a letter or number" };
  const dir = path.join(root, name);
  try { fs.mkdirSync(root, { recursive: true }); fs.mkdirSync(dir); }
  catch (e) { return { ok: false, error: e.code === "EEXIST" ? "a folder called " + name + " already exists" : "could not create the folder: " + e.code }; }
  const r = gitInit(dir);
  if (!r.ok) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} return r; }
  const g = path.join(dir, ".git");
  return { ok: true, project: { name, path: dir, branch: branchOf(g), repo: "", kind: "git" } };
}

module.exports = { scanProjects, scanRoots, checkFolder, gitDirsOf, sameFolder: (a, b) => key(a) === key(b), folderKey: key, createProject, gitInit };
