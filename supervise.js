const { spawn } = require("child_process");
const fs = require("fs"), path = require("path");
function run() {
  const log = fs.openSync(path.join(__dirname, "server.log"), "a");
  const p = spawn(process.execPath, ["server.js"], { cwd: __dirname, stdio: ["ignore", log, log], env: { ...process.env, PORT: "8601" }, windowsHide: true });
  p.on("exit", (c) => setTimeout(run, 2000));
}
run();
