// Lists the git repos under the projects root (default ~/Documents/github) so the UI can offer them as projects.
// Read-only and cheap: it only looks at <repo>/.git/HEAD and .git/config. Worktrees (where .git is a file) are skipped on purpose.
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

function scanProjects(root) {
  let ents; try { ents = fs.readdirSync(root, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const e of ents) {
    if (e.name.startsWith(".")) continue;
    const dir = path.join(root, e.name), g = path.join(dir, ".git");
    // statSync follows links: a repo folder can be a junction/symlink, which readdir reports as "not a directory"
    let st; try { if (!fs.statSync(dir).isDirectory()) continue; st = fs.statSync(g); } catch { continue; }
    if (!st.isDirectory()) continue;
    out.push({ name: e.name, path: dir, branch: branchOf(g), repo: remoteOf(g) });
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
