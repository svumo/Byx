// Lists the git repos under the projects root (default ~/Documents/github) so the UI can offer them as projects.
// Read-only and cheap: it only looks at <repo>/.git/HEAD and .git/config. Worktrees (where .git is a file) are skipped on purpose.
const fs = require("fs"), path = require("path");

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

module.exports = { scanProjects };
