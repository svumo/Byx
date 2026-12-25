"use strict";
// npm run test:fast and npm run test:slow: the files of npm test, split in two. Slow = *-browser.test.js and the files listed in
// test/slow-tests.json. test:fast also fails on a test over the limit, after running its file up to twice more on its own.
const fs = require("fs"), os = require("os"), path = require("path");
const { suite, run, posix } = require("./suite");

const ROOT = path.join(__dirname, "..", "..");
const LIMIT_MS = process.platform === "win32" ? 9000 : 3000;      // Windows runs the tests about 3 times slower

function slowList(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, "test", "slow-tests.json"), "utf8")); }
  catch (e) { if (e.code === "ENOENT") return {}; throw e; }
}

function split(files, list) {
  const slow = files.filter((f) => f.endsWith("-browser.test.js") || Object.hasOwn(list, f));
  return { fast: files.filter((f) => !slow.includes(f)), slow };
}

function main(argv, root = ROOT) {
  const tier = argv[0];
  if (tier !== "fast" && tier !== "slow") { console.error("usage: node scripts/tests/tier.js fast|slow"); return 2; }
  const { flags, files } = suite(root), chosen = split(files, slowList(root))[tier];
  console.log("test:" + tier + ": " + chosen.length + " of " + files.length + " test files");
  if (tier === "slow") return run(root, flags, chosen);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-times-"));
  try {
    let n = 0;
    const timed = (list) => {
      const out = path.join(dir, "times-" + n++);
      const code = run(root, flags, list, out);
      let lines = [];
      try { lines = fs.readFileSync(out, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { /* stopped before any test */ }
      return { code, over: lines.filter((t) => t.ms > LIMIT_MS && t.file) };
    };
    const first = timed(chosen);
    if (first.code !== 0) return first.code;
    const still = [];
    for (const file of new Set(first.over.map((t) => t.file))) {
      const rel = posix(path.relative(fs.realpathSync(root), fs.realpathSync(file)));
      console.log("test:fast: a test in " + rel + " took over " + LIMIT_MS / 1000 + " s. Running the file again on its own, up to twice.");
      // the better of two runs alone: one busy moment on the machine must not fail a test that is close to the limit
      let over = null;
      for (let i = 0; i < 2 && (!over || over.length); i++) {
        const again = timed([rel]);
        if (again.code !== 0) return again.code;
        over = !over ? again.over : over.flatMap((a) => again.over.filter((b) => b.name === a.name).map((b) => (b.ms < a.ms ? b : a)));
      }
      still.push(...over.map((t) => ({ ...t, rel })));
    }
    if (!still.length) return 0;
    console.error("\ntest:fast: too slow for the fast tier (over " + LIMIT_MS / 1000 + " s, also when run alone):");
    for (const t of still) console.error("  " + (t.ms / 1000).toFixed(1) + " s  " + t.rel + "  \"" + t.name + "\"");
    console.error("Make the test faster, or add its file to test/slow-tests.json with a short reason.");
    return 1;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));
module.exports = { main, split, slowList, LIMIT_MS };
