"use strict";
// npm run test:fast and npm run test:slow: the files of npm test, split in two. Slow = *-browser.test.js and the files listed in
// test/slow-tests.json. test:fast also runs the security tests, slow as they are (SECURITY in suite.js), and fails on a test over the
// limit in any other file, after running that file up to twice more on its own. "-- --list" prints the files and runs nothing.
const fs = require("fs"), os = require("os"), path = require("path");
const { suite, run, posix, SECURITY } = require("./suite");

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

/** what each tier runs: { run, left }. test:fast = the fast files and the security tests; test:slow = every slow file. */
function choose(tier, files, list) {
  const { fast, slow } = split(files, list);
  if (tier === "slow") return { run: slow, left: fast };
  const always = slow.filter((f) => SECURITY.includes(f));
  return { run: files.filter((f) => fast.includes(f) || always.includes(f)), left: slow.filter((f) => !always.includes(f)) };
}

async function main(argv, root = ROOT) {
  const tier = argv[0], listOnly = argv.includes("--list");
  if (tier !== "fast" && tier !== "slow") { console.error("usage: node scripts/tests/tier.js fast|slow [--list]"); return 2; }
  // BYX_TEST_FAST_LIMIT_MS: for test/test-tiers.test.js only, so that it does not have to race a real clock
  const limit = Number(process.env.BYX_TEST_FAST_LIMIT_MS) || LIMIT_MS;
  if (tier === "fast" && limit !== LIMIT_MS) console.log("test:fast: BYX_TEST_FAST_LIMIT_MS is set, so a test is called slow over " + limit / 1000 + " s, not " + LIMIT_MS / 1000 + " s.");
  const { flags, files } = suite(root), chosen = choose(tier, files, slowList(root));
  const kept = tier === "fast" ? chosen.run.filter((f) => SECURITY.includes(f)).length : 0;
  console.log("test:" + tier + ": " + chosen.run.length + " of " + files.length + " test files" + (kept ? " (" + kept + " security tests among them, slow or not)" : "") + ". "
    + chosen.left.length + " left out" + (listOnly ? ":" : ", listed by: npm run test:" + tier + " -- --list"));
  if (listOnly) {
    for (const f of chosen.run) console.log("  run   " + f);
    for (const f of chosen.left) console.log("  left  " + f);
    return 0;
  }
  if (tier === "slow") return run(root, flags, chosen.run);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-times-"));
  try {
    let n = 0;
    const relOf = (file) => posix(path.relative(fs.realpathSync(root), fs.realpathSync(file)));
    const timed = async (list) => {
      const out = path.join(dir, "times-" + n++);
      const code = await run(root, flags, list, out);
      let lines = [];
      try { lines = fs.readFileSync(out, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { /* stopped before any test */ }
      return { code, over: lines.filter((t) => t.ms > limit && t.file).map((t) => ({ ...t, rel: relOf(t.file) })).filter((t) => !SECURITY.includes(t.rel)) };
    };
    const first = await timed(chosen.run);
    if (first.code !== 0) return first.code;
    const still = [];
    for (const rel of new Set(first.over.map((t) => t.rel))) {
      console.log("test:fast: a test in " + rel + " took over " + limit / 1000 + " s. Running the file again on its own, up to twice.");
      // the better of two runs alone: one busy moment on the machine must not fail a test that is close to the limit
      let over = null;
      for (let i = 0; i < 2 && (!over || over.length); i++) {
        const again = await timed([rel]);
        if (again.code !== 0) return again.code;
        over = !over ? again.over : over.flatMap((a) => again.over.filter((b) => b.name === a.name).map((b) => (b.ms < a.ms ? b : a)));
      }
      still.push(...over);
    }
    if (!still.length) return 0;
    console.error("\ntest:fast: too slow for the fast tier (over " + limit / 1000 + " s, also when run alone):");
    for (const t of still) console.error("  " + (t.ms / 1000).toFixed(1) + " s  " + t.rel + "  \"" + t.name + "\"");
    console.error("Make the test faster, or add its file to test/slow-tests.json with a short reason.");
    return 1;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

if (require.main === module) main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(e); process.exitCode = 1; });
module.exports = { main, split, choose, slowList, LIMIT_MS };
