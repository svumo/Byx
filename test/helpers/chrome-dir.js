// The Chrome profile folder base every test uses, in place of the real one (~/.byx/chrome-profiles, or %LOCALAPPDATA%\byx\chrome-profiles on Windows).
// A test that started the live browser against the real base reused (and, through killHolders, could stop the browser holding) the owner's own profile slots.
//   const { TEST_CHROME_DIR } = require("./helpers/chrome-dir");   // also sets BYX_CHROME_DIR for this process, so chrome-profile.js baseDir() resolves here
// It is a FIXED folder under the temp folder, not a new one per run: Chrome makes one failed Windows logon the first time it sees a profile folder, and a new
// folder per run adds those up to an account lockout (chrome-profile.js explains). On a shared /tmp the user id keeps each user's folder apart.
// Each test file gets its own fixed subfolder, named after the file: npm test runs the files in parallel, and two files sharing one folder fought over
// the same profile slot (one test's killHolders stopped the other's Chrome), which showed up as live-browser failures under load.
// On Windows the root stays put under the real temp folder (BYX_TEST_BASE_TMP), not the per-run folder npm test makes, for the logon reason above.
// Linux and macOS have no such logon, so there the root is under os.tmpdir(), the run folder, and goes with it.
// test/test-chrome-dir.test.js fails if a test that drives the live browser does not use it.
const os = require("os"), path = require("path");

const uid = typeof process.getuid === "function" ? "-" + process.getuid() : "";
const TEST_CHROME_ROOT = path.join((process.platform === "win32" && process.env.BYX_TEST_BASE_TMP) || os.tmpdir(), "byx-test-chrome-profiles" + uid);

/** the fixed folder for one test file: <root>/<file name without .test.js>, only [A-Za-z0-9._-] */
function chromeDirFor(testFile) {
  const name = path.basename(String(testFile || "unknown")).replace(/\.test\.js$|\.js$/, "").replace(/[^A-Za-z0-9._-]/g, "_") || "unknown";
  return path.join(TEST_CHROME_ROOT, name);
}

// node --test runs every test file in its own process, so the main module is the test file
const mainFile = (require.main && require.main.filename) || process.argv[1];
const TEST_CHROME_DIR = chromeDirFor(mainFile);
process.env.BYX_CHROME_DIR = TEST_CHROME_DIR;

module.exports = { TEST_CHROME_DIR, TEST_CHROME_ROOT, chromeDirFor };
