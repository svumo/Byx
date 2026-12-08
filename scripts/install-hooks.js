// Installs .git/hooks/pre-push: it runs the pre-push scan (secrets + your denylist, over the current files and the commits being pushed) and blocks the push if it fails.
//   node scripts/install-hooks.js            install into this repo
//   node scripts/install-hooks.js <repoDir>  install into another checkout (used by the tests)
// Re-running overwrites only a hook this script wrote; any other pre-push hook is left alone and reported.
"use strict";
const fs = require("fs"), path = require("path"), { spawnSync } = require("child_process");
const MARK = "# Byx pre-push scan (installed by scripts/install-hooks.js)";
const HOOK = `#!/bin/sh
${MARK}
root="$(git rev-parse --show-toplevel)"
if ! node "$root/scripts/prepush-scan.js" --pushed; then
  echo "pre-push: the scan did not print 'clean' (exit code above). Push blocked. Fix the findings, or give it a denylist of your identifiers (a file named in BYX_DENYLIST, or scripts/.pii-denylist.txt) if it is missing." >&2
  exit 1
fi
`;
function install(repoDir) {
  const g = spawnSync("git", ["rev-parse", "--git-path", "hooks/pre-push"], { cwd: repoDir, encoding: "utf8" });
  if (g.status !== 0) throw new Error("not a git repository: " + repoDir);
  const file = path.resolve(repoDir, g.stdout.trim());
  if (fs.existsSync(file) && !fs.readFileSync(file, "utf8").includes(MARK)) throw new Error("a different pre-push hook already exists, not overwriting: " + file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, HOOK, { mode: 0o755 });
  return file;
}
module.exports = { install, MARK };
if (require.main === module) {
  try { console.log("installed " + install(path.resolve(process.argv[2] || path.join(__dirname, "..")))); }
  catch (e) { console.error(e.message); process.exit(1); }
}
