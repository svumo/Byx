// The Chrome profile folder base every test uses, in place of the real one (~/.byx/chrome-profiles, or %LOCALAPPDATA%\byx\chrome-profiles on Windows).
// A test that started the live browser against the real base reused (and, through killHolders, could stop the browser holding) the owner's own profile slots.
//   const { TEST_CHROME_DIR } = require("./helpers/chrome-dir");   // also sets BYX_CHROME_DIR for this process, so chrome-profile.js baseDir() resolves here
// It is a FIXED folder under the temp folder, not a new one per run: Chrome makes one failed Windows logon the first time it sees a profile folder, and a new
// folder per run adds those up to an account lockout (chrome-profile.js explains). On a shared /tmp the user id keeps each user's folder apart.
// test/test-chrome-dir.test.js fails if a test that drives the live browser does not use it.
const os = require("os"), path = require("path");

const uid = typeof process.getuid === "function" ? "-" + process.getuid() : "";
const TEST_CHROME_DIR = path.join(os.tmpdir(), "byx-test-chrome-profiles" + uid);
process.env.BYX_CHROME_DIR = TEST_CHROME_DIR;

module.exports = { TEST_CHROME_DIR };
