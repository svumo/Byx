// Finds the projects on this computer (docs/adr/0002-project-discovery.md): git repos and local folders (a project file, no .git) under the project folders
// (two levels deep: <root>/<folder> and <root>/<group>/<folder>), and the folders Claude Code and Codex chats ran in (chat-folders.js). Read-only, and
// only when asked: nothing here runs on a timer. node_modules, dot folders and the big media/system folders of a home folder (~/Library, ~/Music,
// ~/Pictures, ~/Movies) are never looked into. A linked git worktree directly under a root (its .git is a FILE, "gitdir: <path>") is a project too;
// worktrees elsewhere (~/wt/..., Byx's own byx-worktrees) are not: on a real machine there are dozens of them.
//
//   discoverProjects(roots, { homes, extras, picked, hidden, skip, home, budget, listOnly })
//     -> { projects, candidates, notAdded, notAddedPaths, limitReached, refused, historySources }
//   projects: what Byx lists: the git repos in the roots that are not hidden, and the picked folders (extras is the older name for picked).
//   candidates: everything found, listed or not: { name, path, kind: "git" | "plain", signals, lastActive, chats, listed, auto }.
//   homes: home folders whose chat history is read (none: no history). listOnly: only what is listed (what a new chat needs), nothing else is looked at.
const fs = require("fs"), os = require("os"), path = require("path");
const { chatFolders } = require("./chat-folders");

const DEFAULT_BUDGET = Object.freeze({ folders: 3000, files: 20000, ms: 2000 });      // for the offer list (first run, Settings), which walks a whole home folder
const NO_LIMIT = Object.freeze({ folders: Infinity, ms: Infinity });                   // for the everyday list: a project it leaves out is "unknown project"
const PROJECT_FILES = new Set(["package.json", "Cargo.toml", "pyproject.toml", "go.mod", "CLAUDE.md", "AGENTS.md"]), PROJECT_EXT = /\.(sln|csproj)$/i;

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
const folderKey = (p) => { let r = path.resolve(p); try { r = fs.realpathSync.native(r); } catch { /* not there: compared as written */ } return process.platform === "win32" || process.platform === "darwin" ? r.toLowerCase() : r; };

// Folders never looked into while scanning: by name anywhere, and these folders of the home folder (macOS keeps its own data and the photo and music
// libraries there; reading ~/Library or ~/Pictures can also raise a macOS privacy prompt for the node binary).
const SKIP_NAMES = new Set(["node_modules"]);
const HOME_SKIP = ["Library", "Music", "Pictures", "Movies"];
const skippedDir = (dir, name, homeSkip) => name.startsWith(".") || SKIP_NAMES.has(name) || homeSkip.has(folderKey(dir));

// A folder the person typed or a chat ran in: the full path to keep, or { error } in plain words.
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
  if (path.parse(p).root === p || folderKey(p) === folderKey(path.parse(p).root)) return { error: "the root of the disk is too wide: pick the folder your repos are in" };
  const lib = home ? folderKey(path.join(home, "Library")) : "";
  if (lib && (folderKey(p) === lib || folderKey(p).startsWith(lib + path.sep))) return { error: "~/Library holds the system's own data, not repos: pick another folder" };
  return { path: p };
}

const entriesOf = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } };
// (statSync follows links: a repo folder can be a junction/symlink, which readdir reports as "not a directory")
const isDirEntry = (e, dir) => { if (e.isDirectory()) return true; if (!e.isSymbolicLink()) return false; try { return fs.statSync(dir).isDirectory(); } catch { return false; } };
// The project files in a folder, by name only: no file is opened.
const signalsIn = (ents) => ents.filter((e) => PROJECT_FILES.has(e.name) || PROJECT_EXT.test(e.name) || (e.name === ".claude" && !e.isFile())).map((e) => e.name).sort();
const projectSignals = (dir) => signalsIn(entriesOf(dir));
// When the folder was last worked in, from file times only.
const lastChanged = (files) => Math.round(Math.max(0, ...files.map((f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } })));

// Names unique, because chats and the host's POST /api/new pick a project by name. The first one keeps its plain name (an existing chat that names it keeps
// working); a later one with the same name (case ignored) becomes "name (parent)", the folder it sits in, and "name (parent) 2" if that clashes too.
function uniqueNames(list) {
  const used = new Set();
  for (const p of list) {
    let name = p.name;
    if (used.has(name.toLowerCase())) { const base = name + " (" + (path.basename(path.dirname(p.path)) || "root") + ")"; name = base; for (let n = 2; used.has(name.toLowerCase()); n++) name = base + " " + n; }
    used.add(name.toLowerCase()); p.name = name;
  }
  return list;
}
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

const gitProject = (name, dir, g) => ({ name, path: dir, branch: branchOf(g.gitDir), repo: remoteOf(g.common), kind: "git", ...(g.linked ? { worktree: true } : {}) });
const plainProject = (name, dir) => ({ name, path: dir, branch: "", repo: "", kind: "plain" });

// One root, two levels. ctx.spent() counts a folder looked at and says whether the budget is gone.
function walkRoot(root, ctx) {
  const { never, homeSkip, listOnly } = ctx, found = [];
  let ents;
  try { ents = fs.readdirSync(root, { withFileTypes: true }); }
  catch (e) { if (e.code === "EPERM" || e.code === "EACCES") ctx.refused.push({ path: root, code: e.code }); return found; }
  const git = (dir, name) => {
    const g = gitDirsOf(dir); if (!g) return false;
    if (!(g.linked && never.some((n) => folderKey(dir).startsWith(n + path.sep)))) found.push({ ...gitProject(name, dir, g), signals: [".git"], auto: true, ...(listOnly ? {} : { lastActive: lastChanged(["index", "HEAD", "logs/HEAD"].map((f) => path.join(g.gitDir, f))) }) });
    return true;
  };
  const plain = (dir, name, signals) => found.push({ ...plainProject(name, dir), signals, auto: false, lastActive: lastChanged([dir, ...signals.map((s) => path.join(dir, s))]) });
  for (const e of ents) {
    const dir = path.join(root, e.name);
    if (skippedDir(dir, e.name, homeSkip) || !isDirEntry(e, dir)) continue;
    if (ctx.spent()) break;
    if (git(dir, e.name) || never.includes(folderKey(dir))) continue;      // Byx's own worktree folder inside the root: its worktrees are never projects
    // Not a repo: one level further and no more. A local folder still shows the repos inside it; a group folder shows its local folders too.
    const inside = entriesOf(dir), signals = listOnly ? [] : signalsIn(inside);
    if (signals.length) plain(dir, e.name, signals); else ctx.notAdded.push(dir);
    for (const f of inside) {
      const sub = path.join(dir, f.name);
      if (skippedDir(sub, f.name, homeSkip) || !isDirEntry(f, sub)) continue;
      if (ctx.spent()) break;
      if (git(sub, f.name) || listOnly || signals.length || never.includes(folderKey(sub))) continue;
      const s = projectSignals(sub); if (s.length) plain(sub, f.name, s);
    }
  }
  return found.sort(byName);
}

function discoverProjects(roots, { homes = [], extras = [], picked = [], hidden = [], skip = [], home = os.homedir(), budget = {}, listOnly = false } = {}) {
  const max = { ...DEFAULT_BUDGET, ...budget }, deadline = Date.now() + max.ms;
  let folders = 0, limitReached = false;
  const ctx = {
    listOnly, refused: [], notAdded: [], never: skip.filter(Boolean).map(folderKey), homeSkip: new Set(home ? HOME_SKIP.map((n) => folderKey(path.join(home, n))) : []),
    spent: () => { if (folders >= max.folders || Date.now() > deadline) return (limitReached = true); folders++; return false; },
  };
  const found = new Map();      // folderKey -> candidate, the first root's first
  for (const r of roots || []) for (const c of walkRoot(r, ctx)) { const k = folderKey(c.path); if (!found.has(k)) found.set(k, { chats: 0, ...c }); }

  let historySources = [];
  if (!listOnly && homes.length) {
    const h = chatFolders(homes, { maxFiles: max.files, deadline });
    historySources = h.sources; limitReached = limitReached || h.limitReached;
    addHistory(found, h.folders, { roots: roots || [], home, never: ctx.never, homeSkip: ctx.homeSkip });
  }

  // What is listed: the repos in the roots that were not unticked, then the picked folders (a gone one is left out; it stays in Settings, to be removed).
  const off = new Set(hidden.map(folderKey)), listed = new Map();
  for (const [k, c] of found) if (c.auto && !off.has(k)) listed.set(k, c);
  for (const x of [...picked, ...extras]) {
    const dir = path.resolve(String(x || "")), k = folderKey(dir); if (!x || listed.has(k)) continue;
    let isDir = false; try { isDir = fs.statSync(dir).isDirectory(); } catch { /* gone */ }
    if (!isDir) continue;
    const g = gitDirsOf(dir);
    const file = g ? "" : projectSignals(dir)[0];      // its row's tag (Settings › Project folders): a project file's name, nothing opened
    listed.set(k, { ...(g ? gitProject(path.basename(dir), dir, g) : plainProject(path.basename(dir), dir)), ...(file ? { file } : {}), extra: true });
  }
  const projects = uniqueNames([...listed.values()].map(({ name, path: dir, branch, repo, kind, worktree, extra, file }) => ({ name, path: dir, branch, repo, kind, ...(worktree ? { worktree } : {}), ...(extra ? { extra } : {}), ...(file ? { file } : {}) }))).sort(byName);
  const candidates = listOnly ? [] : uniqueNames([...found].map(([k, c]) => ({ name: c.name, path: c.path, kind: c.kind, ...(c.branch ? { branch: c.branch } : {}), signals: c.signals, lastActive: c.lastActive || 0, chats: c.chats, listed: listed.has(k), auto: c.auto }))).sort(byName);
  return { projects, candidates, notAdded: ctx.notAdded.length, notAddedPaths: ctx.notAdded.slice(0, 200), limitReached, refused: ctx.refused, historySources };
}

// The folders chats ran in, into what the walk found: the same folder (folderKey) gets the chats; a folder inside a repo counts toward the repo; any other
// folder that still exists becomes a candidate of its own, listed only when ticked. Never: the home folder, a root, dot folders, a linked worktree.
function addHistory(found, folders, { roots, home, never, homeSkip }) {
  const not = new Set([...roots, ...(home ? [home] : [])].map(folderKey));
  const count = (c, h) => { c.chats += h.chats; c.lastActive = Math.max(c.lastActive || 0, h.at); if (!c.signals.includes("history")) c.signals = [...c.signals, "history"]; };
  for (const h of [...folders].sort((a, b) => a.cwd.length - b.cwd.length)) {      // a repo's own folder before the folders inside it
    const ok = checkFolder(h.cwd, { home }); if (ok.error) continue;
    const k = folderKey(ok.path), same = found.get(k);
    if (same) { count(same, h); continue; }
    if (not.has(k)) continue;
    const under = home && ok.path.startsWith(home + path.sep) ? ok.path.slice(home.length + 1) : ok.path;
    if (under.split(path.sep).some((s) => s.startsWith(".") || SKIP_NAMES.has(s))) continue;
    if ([...never, ...homeSkip].some((n) => k === n || k.startsWith(n + path.sep))) continue;
    const g = gitDirsOf(ok.path); if (g && g.linked) continue;
    if (!g) {
      const repo = [...found].filter(([rk, c]) => c.kind === "git" && k.startsWith(rk + path.sep)).sort((a, b) => b[0].length - a[0].length)[0];
      if (repo) { count(repo[1], h); continue; }
    }
    const signals = [...(g ? [".git"] : projectSignals(ok.path)), "history"];
    found.set(k, { ...(g ? gitProject(path.basename(ok.path), ok.path, g) : plainProject(path.basename(ok.path), ok.path)), signals, auto: false, lastActive: h.at, chats: h.chats });
  }
}

module.exports = { discoverProjects, DEFAULT_BUDGET, NO_LIMIT, gitDirsOf, branchOf, folderKey, checkFolder, projectSignals };
