"use strict";
// npm run test:changed: the tests a change can affect (rules in pick.js). "npm run test:changed -- --list" only prints the choice.
const fs = require("fs"), path = require("path"), cp = require("child_process");
const { pick } = require("./pick");
const { suite, run } = require("./suite");

const ROOT = path.join(__dirname, "..", "..");
const TEXT = /\.(js|mjs|cjs|ts|json|md|css|html|sh|zsh|yml|yaml|rs|toml)$/i;

const git = (root, ...args) => cp.execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 2 ** 26 });
const list = (s) => s.split("\0").filter(Boolean);

/** every path that differs from where this branch left main, committed or not; null when there is no main to compare with */
function changedFiles(root) {
  let base = null;
  for (const main of ["origin/main", "main"]) {
    try { base = git(root, "merge-base", "HEAD", main).trim(); break; } catch { /* no such branch */ }
  }
  if (!base) return null;
  // --no-renames: a rename is its old path (deleted) and its new one
  const diff = list(git(root, "diff", "--name-only", "--no-renames", "-z", base, "--"));
  const staged = list(git(root, "diff", "--name-only", "--no-renames", "-z", "--cached", "--"));
  const untracked = list(git(root, "ls-files", "--others", "--exclude-standard", "-z"));
  return [...new Set([...diff, ...staged, ...untracked])].sort();
}

function repoFiles(root) {
  const files = new Map();
  for (const f of list(git(root, "ls-files", "--cached", "--others", "--exclude-standard", "-z"))) {
    let text = "";
    // public/ holds no test's text (the console build in it is ignored by git and not listed at all)
    if (TEXT.test(f) && !f.startsWith("public/")) try { text = fs.readFileSync(path.join(root, f), "utf8"); } catch { continue; }
    else if (!fs.existsSync(path.join(root, f))) continue;
    files.set(f, text);
  }
  return files;
}

async function main(argv, root = ROOT) {
  const listOnly = argv.includes("--list");
  const { flags, files: tests } = suite(root);
  const changed = changedFiles(root);
  let result;
  if (!changed) result = { all: "no main branch was found to compare with (origin/main or main)", picked: tests.map((file) => ({ file, reasons: [] })), left: [] };
  else if (!changed.length) { console.log("test:changed: nothing changed."); return 0; }
  else {
    let views = {};
    try { views = require(path.join(root, "test", "helpers", "web-src.js")).VIEWS; } catch { /* no such helper */ }
    result = pick({ changed, files: repoFiles(root), tests, views });
  }
  if (result.all) console.log("test:changed: running everything: " + result.all + " (" + result.picked.length + " files).");
  else {
    console.log("test:changed: " + result.picked.length + " of " + tests.length + " test files");
    for (const p of result.picked) console.log("  run   " + p.file + "  (" + p.reasons.join("; ") + ")");
    for (const l of result.left) console.log("  left  " + l.file + "  (" + l.reason + ")");
  }
  let ui = "";
  try { ui = require(path.join(root, "server", "build-console.js")).state({ root }); } catch { /* a checkout without it */ }
  if (ui === "missing" || ui === "stale") console.log("test:changed: warning: the console build is " + (ui === "missing" ? "missing" : "out of date") + ": run  npm ci  (browser tests use it).");
  if (listOnly) return 0;
  return run(root, flags, result.picked.map((p) => p.file));
}

if (require.main === module) main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(e); process.exitCode = 1; });
module.exports = { main, changedFiles, repoFiles };
