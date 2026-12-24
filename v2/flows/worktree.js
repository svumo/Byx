"use strict";
// A run's own git worktree and branch, under Byx's worktree root. Nothing is merged or pushed. A folder that is not a git project runs in place.
const fs = require("fs"), path = require("path"), cp = require("child_process"), crypto = require("crypto");
const { scrubEnv } = require("../../server/child-env");

const git = (cwd, args, env = scrubEnv(process.env)) => new Promise((resolve, reject) => {
  cp.execFile("git", ["-c", "core.quotePath=false", ...args], { cwd, env, encoding: "utf8", timeout: 60000, windowsHide: true, maxBuffer: 64 << 20 },
    (error, stdout, stderr) => (error ? reject(Object.assign(error, { stderr })) : resolve(String(stdout).replace(/\s+$/, ""))));
});

/** -> { cwd, tree, branch, repo } or { cwd: dir, note }. A project that is a folder inside a repository runs in that same folder of the worktree. */
async function createWorktree(dir, root, runId, env = undefined) {
  let top; try { top = await git(dir, ["rev-parse", "--show-toplevel"], env); await git(top, ["rev-parse", "--verify", "HEAD"], env); }
  catch { return { cwd: dir, note: "This folder is not a git project with a commit, so the run works in the folder itself." }; }
  const branch = "byx-flow/" + runId.slice(2), tree = path.join(root, "flow-" + runId.slice(2));
  try { fs.mkdirSync(root, { recursive: true }); await git(top, ["worktree", "add", "-b", branch, tree], env); }
  catch (e) {
    await discardWorktree({ repo: top, tree, branch }, env);      // a failing post-checkout hook leaves both behind
    throw Object.assign(new Error("Could not make the worktree: " + String(e.stderr || e.message).trim().slice(0, 200)), { code: "bad_request" });
  }
  const cwd = path.join(tree, path.relative(fs.realpathSync.native(top), fs.realpathSync.native(dir)));
  fs.mkdirSync(cwd, { recursive: true });
  return { cwd, tree, branch, repo: top };
}

/** What Remove would lose: uncommitted and ignored files. A status that fails is an error, never "nothing". -> { changes (at most 50), more, sig } */
async function changes(tree, env = undefined) {
  // every new file by name (an ignored folder as a whole); -z: names as they are. A rename is followed by its old name.
  const fields = (await git(tree, ["status", "--porcelain", "-z", "--untracked-files=all", "--ignored=matching"], env)).split("\0").filter(Boolean);
  const all = [], hash = crypto.createHash("sha256");
  for (let i = 0; i < fields.length; i++) {
    const line = fields[i], name = line.slice(3);
    if (/^([RC]|.[RC])/.test(line)) i++;
    let stamp = "gone"; try { const st = fs.lstatSync(path.join(tree, name)); stamp = st.size + ":" + st.mtimeMs; } catch { /* deleted */ }
    all.push(line); hash.update(line + "\0" + stamp + "\0");      // rewritten since the person looked: another signature
  }
  return { changes: all.slice(0, 50), more: Math.max(0, all.length - 50), sig: hash.digest("hex") };
}

/** The folder goes; the branch and its commits stay. Only this worktree is touched, also when its folder was deleted by hand: never "worktree prune", which
 *  would forget every worktree of the repository that is not there right now (an unplugged drive). */
async function removeWorktree(repo, tree, env = undefined) {
  if (!fs.existsSync(repo)) return;
  try { await git(repo, ["worktree", "remove", "--force", tree], env && { ...env, LC_ALL: "C" }); }
  catch (e) { if (fs.existsSync(tree) || !/is not a working tree/.test(e.stderr)) throw e; }      // git has forgotten it already
}

/** A worktree no run came of: the folder and its new branch both go. */
async function discardWorktree({ repo, tree, branch }, env = undefined) {
  try { await removeWorktree(repo, tree, env); await git(repo, ["branch", "-D", branch], env); } catch { /* what is left can be removed by hand */ }
}

module.exports = { createWorktree, changes, removeWorktree, discardWorktree };
