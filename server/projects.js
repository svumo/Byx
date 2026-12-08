// Lists the git repos under the project folders (Settings › Project folders, project-folders.js; the first one is the old single root, BYX_PROJECTS or the
// per-OS guess in src/platform/dirs.ts) so the UI can offer them as projects. Read-only and cheap: it only looks at <repo>/.git/HEAD and .git/config.
// Two levels deep: <root>/<repo>, and <root>/<group>/<repo> when <root>/<group> is not a repo itself (people keep repos in folders per client or per GitHub owner).
// node_modules, dot folders and the big media/system folders of a home folder (~/Library, ~/Music, ~/Pictures, ~/Movies) are never looked into. A linked git worktree directly under the root (its .git is a FILE, "gitdir: <path>")
// is a project too. Worktrees elsewhere (~/wt/..., Byx's own byx-worktrees) are not listed: on a real machine there are dozens of them.
const fs = require("fs"), os = require("os"), path = require("path"), { spawnSync } = require("child_process");
const { scrubEnv } = require("./child-env");

function branchOf(gitDir) {
  try {
    const head = fs.readFileSync(path.join(gitDir, "HEAD"), "utf8").trim();
    const m = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
    return m ? m[1] : head.slice(0, 8);
  } catch { return ""; }
}
function remoteOf(gitDir) {
  try {
    const cfg = fs.readFileSync(path.join(gitDir, "config"), "utf8");
    const sec = /\[remote "origin"\]([^[]*)/.exec(cfg);
    const url = sec && /url\s*=\s*(\S+)/.exec(sec[1]);
    if (!url) return "";
    const m = /github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?$/.exec(url[1]);
    return m ? m[1] : "";
  } catch { return ""; }
}

// A folder's git dirs: { gitDir, common, linked } for a repo (<dir>/.git a folder) or a linked worktree (<dir>/.git a file "gitdir: <path>", relative to <dir>;
// HEAD lives in that gitdir, config in its commondir). null when it is neither, or when the gitdir it names is not there (a stale or broken worktree).
function gitDirsOf(dir) {
  const g = path.join(dir, ".git");
  let st; try { if (!fs.statSync(dir).isDirectory()) return null; st = fs.statSync(g); } catch { return null; }
  if (st.isDirectory()) return { gitDir: g, common: g, linked: false };
  if (!st.isFile() || st.size > 4096) return null;
  let m; try { m = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(g, "utf8")); } catch { return null; }
  if (!m) return null;
  const gitDir = path.resolve(dir, m[1]);
  try { if (!fs.statSync(path.join(gitDir, "HEAD")).isFile()) return null; } catch { return null; }
  let common = gitDir; try { common = path.resolve(gitDir, fs.readFileSync(path.join(gitDir, "commondir"), "utf8").trim()); } catch { /* no commondir: a plain gitdir */ }
  return { gitDir, common, linked: true };
}
// one spelling of a path for comparing (links and Windows 8.3 short names resolved; case folded where the file system ignores it)
const key = (p) => { let r = path.resolve(p); try { r = fs.realpathSync.native(r); } catch { /* not there: compared as written */ } return process.platform === "win32" || process.platform === "darwin" ? r.toLowerCase() : r; };

// Folders never looked into while scanning: by name anywhere, and these folders of the home folder (macOS keeps its own data and the photo and music
// libraries there; reading ~/Library or ~/Pictures can also raise a macOS privacy prompt for the node binary).
const SKIP_NAMES = new Set(["node_modules"]);
const HOME_SKIP = ["Library", "Music", "Pictures", "Movies"];
const skippedDir = (dir, name, homeSkip) => name.startsWith(".") || SKIP_NAMES.has(name) || homeSkip.has(key(dir));

// skip: folders whose worktrees are never listed (Byx's own worktree folder for chats, BYX_WT_ROOT); a real repo in one still is.
// home: whose ~/Library, ~/Music, ~/Pictures and ~/Movies are skipped (the real home folder unless a test says otherwise).
// Each project: { name, path, branch, repo, worktree? }. name is the repo's folder name; scanRoots below makes the names unique across folders.
function scanProjects(root, { skip = [], home = os.homedir() } = {}) {
  const out = [], seen = new Set(), never = skip.filter(Boolean).map(key), homeSkip = new Set(home ? HOME_SKIP.map((n) => key(path.join(home, n))) : []);
  const list = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; } };
  const ents = list(root); if (!ents) return [];
  // one folder: a project when it is a repo (true), else false so the caller may look one level further in
  const take = (dir, name) => {
    const g = gitDirsOf(dir);      // (statSync follows links: a repo folder can be a junction/symlink, which readdir reports as "not a directory")
    if (!g) return false;
    const k = key(dir); if (seen.has(k) || (g.linked && never.some((n) => k.startsWith(n + path.sep)))) return true; seen.add(k);
    out.push({ name, path: dir, branch: branchOf(g.gitDir), repo: remoteOf(g.common), ...(g.linked ? { worktree: true } : {}) });
    return true;
  };
  for (const e of ents) {
    const dir = path.join(root, e.name);
    if (skippedDir(dir, e.name, homeSkip) || take(dir, e.name)) continue;
    // not a repo: a group folder (root/group/repo), one level further and no more. Only real folders and links to folders; a file is not opened.
    let isDir = e.isDirectory(); if (!isDir && e.isSymbolicLink()) { try { isDir = fs.statSync(dir).isDirectory(); } catch { isDir = false; } }
    if (!isDir || never.includes(key(dir))) continue;      // Byx's own worktree folder inside the root: its worktrees are never projects
    for (const f of list(dir) || []) { const sub = path.join(dir, f.name); if (!skippedDir(sub, f.name, homeSkip)) take(sub, f.name); }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

// Every project folder scanned and merged, plus the extra projects (repos picked for a new chat outside every folder, project-folders.js), as one list:
//   - one entry per repo (the same repo reached through two folders, or a folder inside another, is listed once: the first folder's);
//   - every name unique, because chats and the host's POST /api/new pick a project by name. The first one keeps its plain name (an existing chat that names it
//     keeps working); a later one with the same name (case ignored) becomes "name (parent)", the folder it sits in, and "name (parent) 2" if that clashes too;
//   - an extra project that is gone or no longer a repo is left out (it stays in the list in Settings, where it can be removed). Extras carry extra: true.
// Sorted by name like scanProjects.
function scanRoots(roots, { skip = [], home = os.homedir(), extras = [] } = {}) {
  const all = [], seen = new Set();
  const add = (p) => { const k = key(p.path); if (seen.has(k)) return; seen.add(k); all.push(p); };
  for (const r of roots || []) for (const p of scanProjects(r, { skip, home })) add(p);
  for (const x of extras || []) {
    const dir = path.resolve(String(x || "")), g = gitDirsOf(dir);
    if (g) add({ name: path.basename(dir), path: dir, branch: branchOf(g.gitDir), repo: remoteOf(g.common), extra: true, ...(g.linked ? { worktree: true } : {}) });
  }
  const used = new Set();
  for (const p of all) {
    let name = p.name;
    if (used.has(name.toLowerCase())) { const base = name + " (" + (path.basename(path.dirname(p.path)) || "root") + ")"; name = base; for (let n = 2; used.has(name.toLowerCase()); n++) name = base + " " + n; }
    used.add(name.toLowerCase()); p.name = name;
  }
  return all.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

// A folder the person typed for Settings › Project folders (or an extra project): the full path to keep, or { error } in plain words.
// Refused: not a folder, the file system's root (C:\, /: a scan of a whole disk), and ~/Library (macOS's own data, and a privacy prompt). "~" and "~/x" mean the home folder.
function checkFolder(raw, { home = os.homedir() } = {}) {
  let p = String(raw == null ? "" : raw).trim();
  if (!p) return { error: "type the full path of a folder" };
  if (p.length > 1000 || /[\u0000-\u001f]/.test(p)) return { error: "that is not a folder path" };
  if (home && (p === "~" || p.startsWith("~/") || p.startsWith("~\\"))) p = path.join(home, p.slice(1));
  if (!path.isAbsolute(p)) return { error: "type the full path, starting with " + (process.platform === "win32" ? "a drive letter like C:\\" : "/ or ~") };
  p = path.resolve(p);
  let st; try { st = fs.statSync(p); } catch { return { error: "there is no folder " + p }; }
  if (!st.isDirectory()) return { error: p + " is a file, not a folder" };
  if (path.parse(p).root === p || key(p) === key(path.parse(p).root)) return { error: "the root of the disk is too wide: pick the folder your repos are in" };
  const lib = home ? key(path.join(home, "Library")) : "";
  if (lib && (key(p) === lib || key(p).startsWith(lib + path.sep))) return { error: "~/Library holds the system's own data, not repos: pick another folder" };
  return { path: p };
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
  const r = spawnSync("git", ["init", "-b", "main"], { cwd: dir, encoding: "utf8", windowsHide: true, timeout: 15000, env: scrubEnv(process.env) });
  if (r.status !== 0) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} return { ok: false, error: "git init failed: " + String(r.stderr || r.error || "").trim().slice(0, 160) }; }
  const g = path.join(dir, ".git");
  return { ok: true, project: { name, path: dir, branch: branchOf(g), repo: "" } };
}

module.exports = { scanProjects, scanRoots, checkFolder, gitDirsOf, sameFolder: (a, b) => key(a) === key(b), folderKey: key, createProject };
