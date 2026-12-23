"use strict";
// A run's own git worktree and branch, under Byx's worktree root. Nothing is merged or pushed. A folder that is not a git project runs in place.
const fs = require("fs"), path = require("path"), cp = require("child_process");
const { scrubEnv } = require("../../server/child-env");

const git = (cwd, args) => cp.execFileSync("git", args, { cwd, env: scrubEnv(process.env), encoding: "utf8", timeout: 60000, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }).trim();

/** -> { cwd, branch, repo } or { cwd: dir, note } */
function createWorktree(dir, root, runId) {
  let top; try { top = git(dir, ["rev-parse", "--show-toplevel"]); git(top, ["rev-parse", "--verify", "HEAD"]); }
  catch { return { cwd: dir, note: "This folder is not a git project with a commit, so the run works in the folder itself." }; }
  const branch = "byx-flow/" + runId.slice(2), dest = path.join(root, "flow-" + runId.slice(2));
  try { fs.mkdirSync(root, { recursive: true }); git(top, ["worktree", "add", "-b", branch, dest]); }
  catch (e) { throw Object.assign(new Error("Could not make the worktree: " + String(e.stderr || e.message).trim().slice(0, 200)), { code: "bad_request" }); }
  return { cwd: dest, branch, repo: top };
}

/** Uncommitted files of a worktree (at most 50), so the person sees what Remove would lose. */
function changes(cwd) { try { return git(cwd, ["status", "--porcelain"]).split("\n").filter(Boolean).slice(0, 50); } catch { return []; } }

/** The folder goes; the branch and its commits stay. */
function removeWorktree(repo, cwd) { git(repo, ["worktree", "remove", "--force", cwd]); }

module.exports = { createWorktree, changes, removeWorktree };
