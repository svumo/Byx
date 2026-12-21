"use strict";
// What a terminal chat changed in its folder, for the Files tab's "Changed in this chat" list and its diff view (v2/files.js routes these):
//   GET /api/v2/term/<id>/changes                 { ok, git, branch, files: [{ path, status: "M"|"A"|"D"|"T", add, del }], truncated }
//   GET /api/v2/term/<id>/diff?path=<relative>     { ok, path, status, text, truncated }   (a unified diff against HEAD, no colour)
// It is git's own view of the chat's folder (the working tree and index against HEAD, plus untracked files that are not ignored), limited to that folder
// (--relative, pathspec "."), so a chat in a subfolder of a repository sees only its own part. Same refusals as the explorer: the folder is the SERVER's record
// of where the terminal runs, a home folder or a drive is refused (too_broad), a protected folder is refused, secrets by name are left out of the list and
// refused as a diff. A diff is only given for a path that is in the list, so nothing outside the chat's changes can be read through it.
// git runs with no pager, no external diff or textconv driver, no fsmonitor hook and no optional locks: a repository's own config cannot make it run a program.
const cp = require("child_process"), fs = require("fs"), path = require("path");

const MAX_FILES = 300, MAX_DIFF = 512 * 1024, MAX_COUNT = 512 * 1024, TIMEOUT = 8000;
const SAFE = ["-c", "core.fsmonitor=false", "-c", "core.quotePath=false", "-c", "diff.external=", "-c", "core.pager=cat", "--no-pager"];
const DIFF_FLAGS = ["--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--relative"];

/** Run git in a folder: { code, out } (never throws; code is non-zero when it failed or is not there). */
function git(cwd, args, { max = 4 * 1024 * 1024, run = cp.execFile } = {}) {
  return new Promise((resolve) => {
    try {
      run("git", ["-C", cwd, ...SAFE, ...args], { maxBuffer: max, timeout: TIMEOUT, windowsHide: true, encoding: "buffer", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat" } },
        (e, out) => resolve({ code: e ? (typeof e.code === "number" ? e.code : 1) : 0, out: Buffer.isBuffer(out) ? out : Buffer.from(String(out || "")), big: !!(e && /maxBuffer/i.test(String(e.message || ""))) }));
    } catch { resolve({ code: 127, out: Buffer.alloc(0), big: false }); }
  });
}
const zsplit = (buf) => buf.toString("utf8").split("\0").filter((s, i, a) => s !== "" || i < a.length - 1);

/** "--numstat -z" -> Map(path -> { add, del }) ("-" for a binary file is null). */
function parseNumstat(buf) {
  const out = new Map();
  for (const rec of buf.toString("utf8").split("\0")) {
    const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(rec); if (!m) continue;
    out.set(m[3], { add: m[1] === "-" ? null : +m[1], del: m[2] === "-" ? null : +m[2] });
  }
  return out;
}
/** "--name-status -z" -> Map(path -> letter). */
function parseNameStatus(buf) {
  const out = new Map(), parts = zsplit(buf);
  for (let i = 0; i + 1 < parts.length; i += 2) { const s = parts[i].charAt(0); if (/^[A-Z]$/.test(s)) out.set(parts[i + 1], s === "U" ? "M" : s); }
  return out;
}
/** Lines in an untracked file (its "+" count): null for a binary one; read at most MAX_COUNT. */
function countLines(file) {
  let fd; try { fd = fs.openSync(file, "r"); } catch { return null; }
  try {
    const buf = Buffer.alloc(MAX_COUNT), n = fs.readSync(fd, buf, 0, MAX_COUNT, 0), b = buf.subarray(0, n);
    if (b.includes(0)) return null;
    let lines = 0; for (const c of b) if (c === 10) lines++;
    return n && b[n - 1] !== 10 ? lines + 1 : lines;
  } catch { return null; } finally { fs.closeSync(fd); }
}

/**
 * The changes in a folder. root: its real path (already checked by the caller). denied(segs): the explorer's secret-name rule.
 * -> { git: false } outside a repository, else { git: true, branch, head, files, truncated }.
 */
async function listChanges(root, { denied = () => false, run } = {}) {
  const o = { run };
  const inside = await git(root, ["rev-parse", "--is-inside-work-tree"], o);
  if (inside.code !== 0 || inside.out.toString().trim() !== "true") return { git: false, branch: "", files: [], truncated: false };
  const head = (await git(root, ["rev-parse", "--verify", "-q", "HEAD"], o)).code === 0;
  const branch = head ? (await git(root, ["rev-parse", "--abbrev-ref", "HEAD"], o)).out.toString().trim() : "";
  const base = head ? ["diff", "HEAD"] : ["diff", "--cached"];      // a repository with no commit yet: what is staged is all new
  const [ns, st, un] = await Promise.all([git(root, [...base, "--numstat", "-z", ...DIFF_FLAGS, "--", "."], o), git(root, [...base, "--name-status", "-z", ...DIFF_FLAGS, "--", "."], o),
    git(root, ["ls-files", "--others", "--exclude-standard", "-z", "--", "."], o)]);
  const nums = parseNumstat(ns.out), letters = parseNameStatus(st.out), files = [];
  const ok = (p) => !denied(p.split("/").filter(Boolean));
  for (const [p, s] of letters) { if (!ok(p)) continue; const n = nums.get(p) || { add: null, del: null }; files.push({ path: p, status: head ? s : "A", add: n.add, del: n.del }); }
  for (const p of zsplit(un.out)) { if (!p || letters.has(p) || !ok(p)) continue; const add = countLines(path.join(root, ...p.split("/"))); files.push({ path: p, status: "A", add, del: add == null ? null : 0, untracked: true }); }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { git: true, branch: branch === "HEAD" ? "" : branch, head, files: files.slice(0, MAX_FILES), truncated: files.length > MAX_FILES };
}

/** One changed file's unified diff. rel: a path from listChanges (the caller checks that). -> { text, truncated } */
async function fileDiff(root, entry, { head = true, run } = {}) {
  const o = { run, max: MAX_DIFF * 2 };
  const r = entry.untracked
    ? await git(root, ["diff", "--no-index", ...DIFF_FLAGS.filter((f) => f !== "--relative"), "--", process.platform === "win32" ? "NUL" : "/dev/null", entry.path], o)      // exits 1 when they differ, which they do
    : await git(root, [...(head ? ["diff", "HEAD"] : ["diff", "--cached"]), ...DIFF_FLAGS, "--", entry.path], o);
  let text = r.out.toString("utf8"), truncated = r.big;
  if (text.length > MAX_DIFF) { text = text.slice(0, MAX_DIFF); truncated = true; }
  return { text, truncated };
}

module.exports = { listChanges, fileDiff, parseNumstat, parseNameStatus, countLines, git, MAX_FILES, MAX_DIFF };
