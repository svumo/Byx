// A short temp folder for tmux sockets: a socket path is limited to 104 bytes on macOS (108 on Linux).
// Inside the run folder (scripts/run-tests.js) when that path is short enough, so it is cleared with the run; otherwise /tmp.
const fs = require("fs"), path = require("path");

function shortTmp(prefix) {
  const run = process.env.BYX_TEST_RUN_DIR;
  return fs.mkdtempSync(path.join(run && Buffer.byteLength(run) <= 40 ? run : "/tmp", prefix));
}

module.exports = { shortTmp };
