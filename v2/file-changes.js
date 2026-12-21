"use strict";
// What a terminal chat changed in its folder, for the Files tab's "Changed in this folder" list and its diff view (v2/files.js routes these):
//   GET /api/v2/term/<id>/changes                 { ok, git, branch, files: [{ path, status: "M"|"A"|"D"|"T", add, del }], truncated, error? }
//   GET /api/v2/term/<id>/diff?path=<relative>     { ok, path, status, text, truncated }   (a unified diff against HEAD, no colour)
// It is git's own view of the chat's folder (the working tree and index against HEAD, plus untracked files that are not ignored), limited to that folder
// (--relative, pathspec "."), so a chat in a subfolder of a repository sees only its own part. Same refusals as the explorer: the folder is the SERVER's record
// of where the terminal runs, a home folder or a drive is refused (too_broad), a protected folder is refused, secrets by name are left out of the list and
// refused as a diff. A diff is only given for a path git reports as changed, so nothing outside the chat's changes can be read through it.
// Every path is a literal path to git (GIT_LITERAL_PATHSPECS): "[id].js" or "*" is that file, never a pattern.
// git runs with no pager, no external diff or textconv driver, no fsmonitor hook and no optional locks, and every filter driver the repository's config names is
// switched off for the call (its clean, smudge and process commands are emptied): a repository's own config or .gitattributes cannot make it run a program.
// error: "timeout" (git took too long), "too_big" (git's answer was too large to read) or "failed": the list may then be incomplete, and says so.
const cp = require("child_process"), fs = require("fs"), path = require("path");

const MAX_FILES = 300, MAX_DIFF = 512 * 1024, MAX_COUNT = 256 * 1024, TIMEOUT = 8000;
const SAFE = ["-c", "core.fsmonitor=false", "-c", "core.quotePath=false", "-c", "diff.external=", "-c", "core.pager=cat", "--no-pager"];
// --ignore-submodules=dirty: a submodule is listed when its commit moved, but git does not look inside it for edits (that runs status in the submodule, with the
// submodule's own config and filter drivers, which the -c settings here do not reach).
const DIFF_FLAGS = ["--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--ignore-submodules=dirty", "--relative"];

/** Run git in a folder: { code, out, big, slow } (never throws; code is non-zero when it failed or is not there). pre: extra -c settings (the switched-off filters). */
function git(cwd, args, { max = 4 * 1024 * 1024, run = cp.execFile, pre = [] } = {}) {
  return new Promise((resolve) => {
    try {
      run("git", ["-C", cwd, ...SAFE, ...pre, ...args], { maxBuffer: max, timeout: TIMEOUT, windowsHide: true, encoding: "buffer",
        env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat", GIT_LITERAL_PATHSPECS: "1", GIT_ATTR_NOSYSTEM: "1" } },
      (e, out) => resolve({ code: e ? (typeof e.code === "number" ? e.code : 1) : 0, out: Buffer.isBuffer(out) ? out : Buffer.from(String(out || "")),
        big: !!(e && /maxBuffer/i.test(String(e.message || ""))), slow: !!(e && e.killed && !/maxBuffer/i.test(String(e.message || ""))) }));
    } catch { resolve({ code: 127, out: Buffer.alloc(0), big: false, slow: false }); }
  });
}
const zsplit = (buf) => buf.toString("utf8").split("\0").filter((s, i, a) => s !== "" || i < a.length - 1);

/**
 * The -c settings that switch off every filter driver the repository's config names (filter.<name>.clean / smudge / process emptied, required off).
 * Reading the config runs nothing. -> { pre } or { bad: true } when a name cannot be passed safely on the command line (git then is not run for the diffs).
 */
async function noFilters(root, o) {
  const r = await git(root, ["config", "-z", "--name-only", "--get-regexp", "^filter\\."], o);
  if (r.slow || r.big || (r.code !== 0 && r.code !== 1)) return { bad: true };      // exit 1 is "no such key"; anything else and the filters are not known: git is not run
  const names = new Set();
  for (const key of zsplit(r.out)) { const m = /^filter\.(.+)\.[^.]+$/s.exec(key); if (m) names.add(m[1]); }
  const pre = [];
  for (const n of names) {
    if (/[=\n\r\0]/.test(n)) return { bad: true };
    for (const k of ["clean", "smudge", "process"]) pre.push("-c", "filter." + n + "." + k + "=");
    pre.push("-c", "filter." + n + ".required=false");
  }
  return { pre };
}

/** "--numstat -z" -> Map(path -> { add, del }) ("-" for a binary file is null). */
function parseNumstat(buf) {
  const out = new Map();
  for (const rec of buf.toString("utf8").split("\0")) {
    const m = /^(\d+|-)\t(\d+|-)\t(.+)$/s.exec(rec); if (!m) continue;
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
/**
 * Lines in an untracked file (its "+" count): null for a binary file, a link, a pipe or anything that is not a plain file (never opened, so a FIFO cannot block).
 * Reads at most MAX_COUNT, without blocking, into `buf` when one is given (reused across files).
 */
async function countLines(file, buf = Buffer.alloc(MAX_COUNT)) {
  let st; try { st = await fs.promises.lstat(file); } catch { return null; }
  if (!st.isFile()) return null;
  let fh; try { fh = await fs.promises.open(file, "r"); } catch { return null; }
  try {
    const { bytesRead: n } = await fh.read(buf, 0, Math.min(buf.length, MAX_COUNT), 0), b = buf.subarray(0, n);
    if (b.includes(0)) return null;
    let lines = 0; for (let i = 0; i < n; i++) if (b[i] === 10) lines++;
    return n && b[n - 1] !== 10 ? lines + 1 : lines;
  } catch { return null; } finally { await fh.close().catch(() => {}); }
}

const errorOf = (...rs) => (rs.some((r) => r.slow) ? "timeout" : rs.some((r) => r.big) ? "too_big" : rs.some((r) => r.code !== 0) ? "failed" : "");

/** Whether the folder is in a work tree, and its HEAD and branch. -> { git, head, branch, error } */
async function repoOf(root, o) {
  const inside = await git(root, ["rev-parse", "--is-inside-work-tree"], o);
  if (inside.slow) return { git: false, error: "timeout" };
  if (inside.code !== 0 || inside.out.toString().trim() !== "true") return { git: false };
  const head = (await git(root, ["rev-parse", "--verify", "-q", "HEAD"], o)).code === 0;
  const branch = head ? (await git(root, ["rev-parse", "--abbrev-ref", "HEAD"], o)).out.toString().trim() : "";
  return { git: true, head, branch: branch === "HEAD" ? "" : branch };
}

/**
 * The changes in a folder. root: its real path (already checked by the caller). denied(segs): the explorer's secret-name rule. hidden(rel): a further check
 * (a protected folder), asked only for the files that are kept.
 * -> { git: false } outside a repository, else { git: true, branch, head, files, truncated, error? }.
 * The list is sorted and cut to MAX_FILES before anything is read from the disk: only the kept new files have their lines counted.
 */
async function listChanges(root, { denied = () => false, hidden = () => false, run } = {}) {
  const o = { run };
  const repo = await repoOf(root, o);
  if (!repo.git) return { git: false, branch: "", files: [], truncated: false, ...(repo.error ? { error: repo.error } : {}) };
  const nf = await noFilters(root, o);
  if (nf.bad) return { git: true, branch: repo.branch, head: repo.head, files: [], truncated: false, error: "failed" };
  const g = { ...o, pre: nf.pre }, base = repo.head ? ["diff", "HEAD"] : ["diff", "--cached"];      // a repository with no commit yet: what is staged is all new
  const [ns, st, un] = await Promise.all([git(root, [...base, "--numstat", "-z", ...DIFF_FLAGS, "--", "."], g), git(root, [...base, "--name-status", "-z", ...DIFF_FLAGS, "--", "."], g),
    git(root, ["ls-files", "--others", "--exclude-standard", "-z", "--", "."], g)]);
  const nums = parseNumstat(ns.out), letters = parseNameStatus(st.out), all = [];
  const ok = (p) => !denied(p.split("/").filter(Boolean));
  for (const [p, s] of letters) if (ok(p)) all.push({ path: p, status: repo.head ? s : "A" });
  for (const p of zsplit(un.out)) if (p && !letters.has(p) && ok(p)) all.push({ path: p, status: "A", untracked: true });
  all.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const files = []; let i = 0;
  for (; i < all.length && files.length < MAX_FILES; i++) if (!hidden(all[i].path)) files.push(all[i]);
  const buf = Buffer.alloc(MAX_COUNT);
  for (const f of files) {
    if (f.untracked) { f.add = await countLines(path.join(root, ...f.path.split("/")), buf); f.del = f.add == null ? null : 0; }
    else { const n = nums.get(f.path) || { add: null, del: null }; f.add = n.add; f.del = n.del; }
  }
  const error = errorOf(ns, st, un);
  return { git: true, branch: repo.branch, head: repo.head, files, truncated: i < all.length, ...(error ? { error } : {}) };
}

/**
 * One path's entry, if git reports it as changed (the same view as listChanges, for that path only: nothing else is listed or read).
 * rel: a clean relative path with "/". -> { entry: { path, status, untracked? } | null, head, error? }
 */
async function findChange(root, rel, { run } = {}) {
  const o = { run };
  const repo = await repoOf(root, o);
  if (!repo.git) return { entry: null, head: false, ...(repo.error ? { error: repo.error } : {}) };
  const nf = await noFilters(root, o); if (nf.bad) return { entry: null, head: repo.head, error: "failed" };
  const g = { ...o, pre: nf.pre };
  const st = await git(root, [...(repo.head ? ["diff", "HEAD"] : ["diff", "--cached"]), "--name-status", "-z", ...DIFF_FLAGS, "--", rel], g);
  const s = parseNameStatus(st.out).get(rel);
  if (s) return { entry: { path: rel, status: repo.head ? s : "A" }, head: repo.head, pre: nf.pre };
  const un = await git(root, ["ls-files", "--others", "--exclude-standard", "-z", "--", rel], g);
  if (zsplit(un.out).includes(rel)) return { entry: { path: rel, status: "A", untracked: true }, head: repo.head, pre: nf.pre };
  const error = errorOf(st, un);
  return { entry: null, head: repo.head, ...(error ? { error } : {}) };
}

/** One changed file's unified diff. entry: from listChanges or findChange (the caller checks the path). -> { text, truncated } */
async function fileDiff(root, entry, { head = true, run, pre } = {}) {
  if (!pre) { const nf = await noFilters(root, { run }); if (nf.bad) return { text: "", truncated: true }; pre = nf.pre; }
  const o = { run, max: MAX_DIFF * 2, pre };
  const r = entry.untracked
    ? await git(root, ["diff", "--no-index", ...DIFF_FLAGS.filter((f) => f !== "--relative"), "--", process.platform === "win32" ? "NUL" : "/dev/null", entry.path], o)      // exits 1 when they differ, which they do
    : await git(root, [...(head ? ["diff", "HEAD"] : ["diff", "--cached"]), ...DIFF_FLAGS, "--", entry.path], o);
  let text = r.out.toString("utf8"), truncated = r.big || r.slow;
  if (text.length > MAX_DIFF) { text = text.slice(0, MAX_DIFF); truncated = true; }
  return { text, truncated };
}

module.exports = { listChanges, findChange, fileDiff, parseNumstat, parseNameStatus, countLines, noFilters, git, MAX_FILES, MAX_DIFF };
