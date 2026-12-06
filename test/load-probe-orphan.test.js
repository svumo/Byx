"use strict";
// A server under load test (scripts/load-probe.js) exits by itself once the load test that started it is killed, instead of running on.
const test = require("node:test");
const assert = require("node:assert/strict");
const cp = require("child_process"), fs = require("fs"), os = require("os"), path = require("path");

test("a load-probed server exits when the process that started it is killed", { skip: process.platform === "win32" && "process.ppid does not change on Windows" }, async (t) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "byx-lprobe-")); t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const fake = path.join(d, "server.js"), pidFile = path.join(d, "pid");
  fs.writeFileSync(fake, "require('fs').writeFileSync(process.env.PID_FILE, String(process.pid)); setInterval(() => {}, 1000);\n");
  const probe = path.join(__dirname, "..", "scripts", "load-probe.js");
  // a middle process plays the load test: it starts the probed server, then is killed with SIGKILL so none of its own clean-up runs
  const mid = cp.spawn(process.execPath, ["-e", `require("child_process").spawn(process.execPath, ["--require", ${JSON.stringify(probe)}, ${JSON.stringify(fake)}], { stdio: "ignore", env: { ...process.env, BYX_LOAD_PROBE: ${JSON.stringify(path.join(d, "probe.jsonl"))}, PID_FILE: ${JSON.stringify(pidFile)} } }); setInterval(() => {}, 1000);`], { stdio: "ignore" });
  const until = async (ok, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (ok()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };
  assert.ok(await until(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, "utf8"), 10000), "the server started");
  const pid = Number(fs.readFileSync(pidFile, "utf8"));
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  assert.ok(alive());
  mid.kill("SIGKILL");
  t.after(() => { if (alive()) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } });
  assert.ok(await until(() => !alive(), 8000), "the orphaned server exited by itself");
});
