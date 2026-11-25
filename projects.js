// Lists the git repos under the projects root (default ~/Documents/github) so the UI can offer them as projects.
// Read-only and cheap: it only looks at <repo>/.git/HEAD and .git/config. A linked git worktree (its .git is a FILE, "gitdir: <path>") is a project too: one directly
// under the root, and every worktree of a listed repo wherever it lives (read from <repo>/.git/worktrees/*/gitdir, and only when the worktree's own .git points back).
const fs = require("fs"), path = require("path"), { spawnSync } = require("child_process");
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

// The linked worktrees of one repo (its <common>/worktrees/<n>/gitdir names the worktree's .git file), each only when that folder's .git points back at the same entry.
function worktreesOf(common) {
  let ents; try { ents = fs.readdirSync(path.join(common, "worktrees"), { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const e of ents) {
    if (!e.isDirectory()) continue;
    const entry = path.join(common, "worktrees", e.name);
    let gf; try { gf = fs.readFileSync(path.join(entry, "gitdir"), "utf8").trim(); } catch { continue; }
    if (!gf) continue;
    const dir = path.dirname(path.resolve(entry, gf)), g = gitDirsOf(dir);
    if (g && g.linked && key(g.gitDir) === key(entry)) out.push({ dir, g });
  }
  return out;
}

function scanProjects(root) {
  let ents; try { ents = fs.readdirSync(root, { withFileTypes: true }); } catch { return []; }
  const out = [], seen = new Set(), names = new Set();
  const add = (name, dir, g, extra) => { const k = key(dir); if (seen.has(k)) return; seen.add(k); names.add(name.toLowerCase()); out.push({ name, path: dir, branch: branchOf(g.gitDir), repo: remoteOf(g.common), ...extra }); };
  const repos = [];
  for (const e of ents) {
    if (e.name.startsWith(".")) continue;
    const dir = path.join(root, e.name), g = gitDirsOf(dir);      // (statSync follows links: a repo folder can be a junction/symlink, which readdir reports as "not a directory")
    if (!g) continue;
    add(e.name, dir, g, g.linked ? { worktree: true } : {});
    if (!g.linked) repos.push({ name: e.name, g });
  }
  // a listed repo's worktrees elsewhere (~/wt/..., Byx's own byx-worktrees): named after their folder, or "<folder> (<repo>)" when that name is taken
  for (const r of repos) for (const w of worktreesOf(r.g.common)) {
    let name = path.basename(w.dir); if (names.has(name.toLowerCase())) name = name + " (" + r.name + ")";
    for (let n = 2; names.has(name.toLowerCase()); n++) name = path.basename(w.dir) + " (" + r.name + " " + n + ")";
    add(name, w.dir, w.g, { worktree: true, of: r.name });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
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

module.exports = { scanProjects, createProject };
