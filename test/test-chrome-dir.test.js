// Guard: no test may resolve chrome-profile.js baseDir() to the real Chrome profile folders (~/.byx/chrome-profiles, %LOCALAPPDATA%\byx\chrome-profiles).
// Found on the Linux VM: the live-browser tests wrote their profiles into the owner's real ~/.byx/chrome-profiles. Every test that drives the live browser now
// requires test/helpers/chrome-dir.js (a fixed folder under the temp folder), and servers started by test/helpers/server.js get the same BYX_CHROME_DIR.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");

const ROOT = path.join(__dirname, "..");
const PLAT = require("../src/platform/index.ts");
const REAL = [PLAT.chromeProfileBase(process.env), path.join(os.homedir(), ".byx", "chrome-profiles"), ...(process.env.BYX_CHROME_DIR ? [process.env.BYX_CHROME_DIR] : [])].map((p) => path.resolve(p));
const inside = (p, dir) => { const r = path.relative(dir, p); return r === "" || (!!r && !r.startsWith("..") && !path.isAbsolute(r)); };
const notReal = (p, what) => { for (const r of REAL) assert.ok(!inside(path.resolve(p), r) && !inside(r, path.resolve(p)), what + " (" + p + ") must not be or hold the real Chrome profiles (" + r + ")"); };

test("the test Chrome folder: baseDir() resolves under the temp folder, never to the real profiles, and stays the same between runs", () => {
  const { TEST_CHROME_DIR } = require("./helpers/chrome-dir");
  const { baseDir, dirFor } = require("../chrome-profile");
  assert.equal(baseDir(), TEST_CHROME_DIR, "requiring the helper sets BYX_CHROME_DIR for this process");
  assert.ok(inside(baseDir(), path.resolve(os.tmpdir())), "under the temp folder");
  notReal(baseDir(), "baseDir()"); notReal(dirFor("livetest"), "the livetest slot");
  delete require.cache[require.resolve("./helpers/chrome-dir")];
  assert.equal(require("./helpers/chrome-dir").TEST_CHROME_DIR, TEST_CHROME_DIR, "a fixed folder, not a new one per run (a new profile folder costs a failed Windows logon)");
});

test("servers started by the test helper get the test Chrome folder too (their HOME is temp, but LOCALAPPDATA would be inherited)", () => {
  const { serverEnv } = require("./helpers/server");
  const { TEST_CHROME_DIR } = require("./helpers/chrome-dir");
  const env = serverEnv(path.join(os.tmpdir(), "byx-guard-home"), 0);
  assert.equal(env.BYX_CHROME_DIR, TEST_CHROME_DIR);
  const { baseDir } = require("../chrome-profile"); const saved = process.env.BYX_CHROME_DIR;
  try { process.env.BYX_CHROME_DIR = env.BYX_CHROME_DIR; notReal(baseDir(), "a test server's baseDir()"); } finally { process.env.BYX_CHROME_DIR = saved; }
});

test("every test file that drives the live browser or a Chrome profile uses the test folder", () => {
  const files = fs.readdirSync(__dirname).filter((f) => f.endsWith(".js")).map((f) => [f, fs.readFileSync(path.join(__dirname, f), "utf8")]);
  const drivers = files.filter(([, src]) => /createLiveBrowser\s*\(|require\(["']\.\.\/v2\/livebrowser["']\)|require\(["']\.\.\/chrome-profile["']\)/.test(src));
  assert.ok(drivers.length >= 4, "the live-browser and chrome-profile tests are found (" + drivers.map(([f]) => f).join(", ") + ")");
  for (const [f, src] of drivers) {
    if (f === "chrome-profile.test.js") {        // works on its own temp folders: every withProfile and dirFor call is given a base
      for (const line of src.split("\n").filter((l) => /\b(withProfile|dirFor)\(/.test(l) && !/require\(/.test(l))) assert.match(line, /\bbase\b/, f + ": " + line.trim().slice(0, 80) + " passes a temp base");
      continue;
    }
    assert.match(src, /require\(["']\.\/helpers\/chrome-dir["']\)/, f + " requires test/helpers/chrome-dir.js");
    for (const m of src.matchAll(/createLiveBrowser\(\{([^}]*)\}/g)) assert.match(m[1], /chromeDir: TEST_CHROME_DIR/, f + ": createLiveBrowser is given the test folder");
  }
});
