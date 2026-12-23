"use strict";
// A run's own git worktree and branch, under Byx's worktree root. Nothing is merged or pushed. A folder that is not a git project runs in place.
const fs = require("fs"), path = require("path"), cp = require("child_process"), crypto = require("crypto");
const { scrubEnv } = require("../../server/child-env");

const git = (cwd, args) => new Promise((resolve, reject) => {
  cp.execFile("git", ["-c", "core.quotePath=false", ...args], { cwd, env: scrubEnv(process.env), encoding: "utf8", timeout: 60000, windowsHide: true, maxBuffer: 8 << 20 },
    (error, stdout, stderr) => (error ? reject(Object.assign(error, { stderr })) : resolve(String(stdout).replace(/\s+$/, ""))));
});

/** -> { cwd, tree, branch, repo } or { cwd: dir, note }. A project that is a folder inside a repository runs in that same folder of the worktree. */
async function createWorktree(dir, root, runId) {
  let top; try { top = await git(dir, ["rev-parse", "--show-toplevel"]); await git(top, ["rev-parse", "--verify", "HEAD"]); }
  catch { return { cwd: dir, note: "This folder is not a git project with a commit, so the run works in the folder itself." }; }
  const branch = "byx-flow/" + runId.slice(2), tree = path.join(root, "flow-" + runId.slice(2));
  try { fs.mkdirSync(root, { recursive: true }); await git(top, ["worktree", "add", "-b", branch, tree]); }
  catch (e) { throw Object.assign(new Error("Could not make the worktree: " + String(e.stderr || e.message).trim().slice(0, 200)), { code: "bad_request" }); }
  const cwd = path.join(tree, path.relative(fs.realpathSync.native(top), fs.realpathSync.native(dir)));
  fs.mkdirSync(cwd, { recursive: true });
  return { cwd, tree, branch, repo: top };
}

/** What Remove would lose: uncommitted and ignored files. A status that fails is an error, never "nothing". -> { changes (at most 50), more, sig } */
async function changes(tree) {
  const all = (await git(tree, ["status", "--porcelain", "--ignored"])).split("\n").filter(Boolean);
  return { changes: all.slice(0, 50), more: Math.max(0, all.length - 50), sig: crypto.createHash("sha256").update(all.join("\n")).digest("hex") };
}

/** The folder goes; the branch and its commits stay. */
async function removeWorktree(repo, tree) { await git(repo, ["worktree", "remove", "--force", tree]); }

module.exports = { createWorktree, changes, removeWorktree };
