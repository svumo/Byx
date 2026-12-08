"use strict";
// Starts server.js and starts it again 2 seconds after it exits. `npm start` (start.js) runs this; `node server/supervise.js` still works on its own.
//   supervise({ cwd, env, logFile, onLine, delayMs })  ->  { stop(), pid() }
// It starts on the pre-stripped TypeScript unless BYX_PRESTRIP=0, and with the V8 size flags when BYX_SIZE_FLAGS=1 (prestrip.js); o.nodeArgs overrides both.
// The server's output goes to <data folder>/server.log (owner-only, because the first-run line holds a one-time setup address) and, line by line, to onLine.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path");
const { createLockedFile, lockDownFile } = require("./secure-file");
const { engineArgs, optsFromEnv } = require("./prestrip");

const REPO = path.join(__dirname, "..");      // the checkout folder: the server runs from it, and data/ is in it

function supervise(o = {}) {
  const cwd = o.cwd || REPO, env = o.env || process.env, delay = o.delayMs === undefined ? 2000 : o.delayMs;
  const nodeArgs = o.nodeArgs || engineArgs({ ...optsFromEnv(env), root: cwd });      // the hook of the tree server.js runs from
  const spawnFn = o.spawn || spawn, warn = o.warn || ((m) => console.error(m));
  require("../src/profile.ts").profileOrExit(env, { err: warn, exit: o.exit });      // an unknown BYX_PROFILE: one line and exit 1, not a stack trace or a server.js restarted every 2 seconds
  const logFile = o.logFile === undefined ? path.join(require("../src/platform/index.ts").defaultDirs(env, { root: REPO }).data, "server.log") : o.logFile;
  let fd = null, child = null, timer = null, stopped = false;
  if (logFile) {
    try { if (!createLockedFile(logFile)) lockDownFile(logFile); fd = fs.openSync(logFile, "a"); }
    catch (e) { fd = null; warn("byx: could not make the server log owner-only (" + String((e && (e.code || e.message)) || e).slice(0, 80) + "), so no log file is kept"); }
  }
  const pipe = (stream) => {
    let rest = "";
    stream.on("data", (b) => {
      if (fd !== null) { try { fs.writeSync(fd, b); } catch { /* the log is a convenience */ } }
      if (!o.onLine) return;
      rest += b.toString("utf8"); const lines = rest.split(/\r?\n/); rest = lines.pop();
      for (const l of lines) { try { o.onLine(l); } catch { /* a listener must not stop the server */ } }
    });
  };
  function run() {
    if (stopped) return;
    child = spawnFn(process.execPath, [...nodeArgs, "server/server.js"], { cwd, stdio: ["ignore", "pipe", "pipe"], env: { ...env, PORT: env.PORT || "8601" }, windowsHide: true });
    if (child.stdout) pipe(child.stdout);
    if (child.stderr) pipe(child.stderr);
    child.on("exit", () => { child = null; if (!stopped) timer = setTimeout(run, delay); });
    child.on("error", () => { /* the exit handler restarts it */ });
  }
  run();
  return {
    pid: () => (child ? child.pid : 0),
    stop() { stopped = true; clearTimeout(timer); if (child) { try { child.kill(); } catch { /* already gone */ } } if (fd !== null) { try { fs.closeSync(fd); } catch { /* closed */ } fd = null; } },
  };
}

module.exports = { supervise };
if (require.main === module) supervise();
