"use strict";
// The fake claude (test/fixtures/parity-agent.js) must not outlive whoever started it outside a terminal. The server runs `claude auth status` through execFile; the
// fixture used to ignore the arguments and keep running, so a test server killed within the 15 s timeout left the agent and its child behind for good.
const test = require("node:test"), assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path"), { spawn } = require("child_process");
const AGENT = path.join(__dirname, "fixtures", "parity-agent.js");
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

function start(t, args) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-agentleak-"));
  const p = spawn(process.execPath, [AGENT, ...args], { cwd: dir, stdio: ["pipe", "pipe", "ignore"] });
  const exited = new Promise((ok) => p.on("exit", (code, signal) => ok({ code, signal })));
  t.after(async () => { try { p.kill(); } catch { /* gone */ } await exited; fs.rmSync(dir, { recursive: true, force: true }); });
  return { p, dir, exited };
}
const within = (pr, ms) => { let h; return Promise.race([pr, new Promise((ok) => { h = setTimeout(() => ok(null), ms); })]).finally(() => clearTimeout(h)); };

test("auth status: the fake agent exits on its own, starts no child and writes nothing", async (t) => {
  const a = start(t, ["auth", "status"]);
  const r = await within(a.exited, 5000);
  assert.ok(r, "still running after 5 s");
  assert.equal(r.code, 1);
  assert.equal(fs.existsSync(path.join(a.dir, ".parity")), false);
});

test("outside a terminal the fake agent and its child go when stdin closes (its parent died)", async (t) => {
  const a = start(t, ["--session-id", "leak-test"]), pids = path.join(a.dir, ".parity", "leak-test.pids");
  for (let i = 0; i < 100 && !fs.existsSync(pids); i++) await new Promise((r) => setTimeout(r, 50));
  await new Promise((r) => { a.p.stdout.once("data", r); });      // "ready": its handlers are in place
  const { kid } = JSON.parse(fs.readFileSync(pids, "utf8"));
  a.p.stdin.end();
  assert.ok(await within(a.exited, 5000), "still running 5 s after stdin closed");
  for (let i = 0; i < 40 && alive(kid); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(alive(kid), false, "its child is gone");
});
