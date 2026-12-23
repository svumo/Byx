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
// on Windows the Chrome root is outside npm test's run folder, under the original temp folder (helpers/chrome-dir.js)
const TMP = path.resolve((process.platform === "win32" && process.env.BYX_TEST_BASE_TMP) || os.tmpdir());
const notReal = (p, what) => { for (const r of REAL) assert.ok(!inside(path.resolve(p), r) && !inside(r, path.resolve(p)), what + " (" + p + ") must not be or hold the real Chrome profiles (" + r + ")"); };

test("the test Chrome folder: baseDir() resolves under the temp folder, never to the real profiles, and stays the same between runs", () => {
  const { TEST_CHROME_DIR } = require("./helpers/chrome-dir");
  const { baseDir, dirFor } = require("../server/chrome-profile");
  assert.equal(baseDir(), TEST_CHROME_DIR, "requiring the helper sets BYX_CHROME_DIR for this process");
  assert.ok(inside(baseDir(), TMP), "under the temp folder");
  notReal(baseDir(), "baseDir()"); notReal(dirFor("livetest"), "the livetest slot");
  delete require.cache[require.resolve("./helpers/chrome-dir")];
  assert.equal(require("./helpers/chrome-dir").TEST_CHROME_DIR, TEST_CHROME_DIR, "a fixed folder, not a new one per run (a new profile folder costs a failed Windows logon)");
});

test("each test file has its own fixed subfolder (npm test runs files in parallel; one shared folder let two files fight over a profile slot)", () => {
  const { TEST_CHROME_DIR, TEST_CHROME_ROOT, chromeDirFor } = require("./helpers/chrome-dir");
  assert.equal(TEST_CHROME_DIR, chromeDirFor(__filename), "this file's folder is keyed by its own name");
  assert.equal(path.basename(TEST_CHROME_DIR), "test-chrome-dir");
  assert.equal(path.dirname(TEST_CHROME_DIR), TEST_CHROME_ROOT, "one level under the shared fixed root");
  assert.ok(inside(TEST_CHROME_ROOT, TMP), "the root is under the temp folder");
  assert.equal(chromeDirFor(path.join("x", "y", "v2-livebrowser.test.js")), chromeDirFor(path.join("other", "v2-livebrowser.test.js")), "the same file name gives the same folder wherever the checkout is");
  assert.equal(path.dirname(chromeDirFor("../../evil name.test.js")), TEST_CHROME_ROOT, "a name never climbs out of the root");
  const drivers = fs.readdirSync(__dirname).filter((f) => f.endsWith(".test.js") && /require\(["']\.\/helpers\/chrome-dir["']\)/.test(fs.readFileSync(path.join(__dirname, f), "utf8")));
  assert.ok(drivers.length >= 3, "the live-browser tests are found (" + drivers.join(", ") + ")");
  const dirs = drivers.map((f) => chromeDirFor(f));
  assert.equal(new Set(dirs).size, dirs.length, "no two test files share a folder: " + dirs.join(", "));
  for (const d of dirs) notReal(d, "a test file's folder");
});

test("servers started by the test helper get the test Chrome folder too (their HOME is temp, but LOCALAPPDATA would be inherited)", () => {
  const { serverEnv } = require("./helpers/server");
  const { TEST_CHROME_DIR } = require("./helpers/chrome-dir");
  const env = serverEnv(path.join(os.tmpdir(), "byx-guard-home"), 0);
  assert.equal(env.BYX_CHROME_DIR, TEST_CHROME_DIR);
  const { baseDir } = require("../server/chrome-profile"); const saved = process.env.BYX_CHROME_DIR;
  try { process.env.BYX_CHROME_DIR = env.BYX_CHROME_DIR; notReal(baseDir(), "a test server's baseDir()"); } finally { process.env.BYX_CHROME_DIR = saved; }
});

test("every test file that drives the live browser or a Chrome profile uses the test folder", () => {
  const files = fs.readdirSync(__dirname).filter((f) => f.endsWith(".js")).map((f) => [f, fs.readFileSync(path.join(__dirname, f), "utf8")]);
  const drivers = files.filter(([, src]) => /createLiveBrowser\s*\(|require\(["']\.\.\/v2\/livebrowser["']\)|require\(["']\.\.\/server\/chrome-profile["']\)/.test(src));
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

test("a test server is never the service: the service markers a chat inherits are dropped and tmux gets the temp home as its socket folder", () => {
  const { serverEnv } = require("./helpers/server");
  const home = path.join(os.tmpdir(), "byx-guard-home");
  const saved = {}; const marks = { INVOCATION_ID: "abc", JOURNAL_STREAM: "9:1", SYSTEMD_EXEC_PID: "1", BYX_PROFILE: "server", TMUX: "/tmp/tmux-1000/byx,1,0", BYX_TMUX_SOCKET: "byx" };
  for (const [k, v] of Object.entries(marks)) { saved[k] = process.env[k]; process.env[k] = v; }
  try {
    const env = serverEnv(home, 0);
    for (const k of Object.keys(marks)) assert.equal(env[k], undefined, k);
    assert.equal(env.TMUX_TMPDIR, home);
    assert.equal(serverEnv(home, 0, { BYX_PROFILE: "server" }).BYX_PROFILE, "server", "a test can still ask for the profile on purpose");
  } finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
});
