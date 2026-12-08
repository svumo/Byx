"use strict";
// The direct backend when tmux was asked for and cannot be used (Linux and macOS; skipped on Windows): BYX_TMUX=1 with a tmux that is too old, so Byx says so in its log
// and runs the agent with node-pty itself. The agent is test/fixtures/hup-agent.js (BYX_CLAUDE_BIN), whose marked child ignores SIGHUP and outlives it. Byx exiting
// (process.exit, whose exit handler detaches the terminals as server.js does) leaves neither the agent nor its child: the PTY group gets its signals synchronously.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const cp = require("node:child_process");
const { pidsWith } = require("./helpers/procs.js");

const ROOT = path.join(__dirname, "..");
const SKIP = !(process.platform === "linux" || process.platform === "darwin") && "needs Linux or macOS (node-pty process groups)";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000, what = "condition") { const end = Date.now() + ms; for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) throw new Error("timed out waiting for " + what); await sleep(50); } }

test("direct fallback: an unusable tmux is logged and the terminal runs with node-pty; Byx exiting leaves no agent and no child", { skip: SKIP, timeout: 60000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-direct-")), mark = String(80000 + Math.floor(Math.random() * 9000));
  const bin = path.join(dir, "claude"); fs.copyFileSync(path.join(ROOT, "test", "fixtures", "hup-agent.js"), bin); fs.chmodSync(bin, 0o755); fs.writeFileSync(path.join(dir, "mark"), mark);      // (test only: an executable stand-in for claude)
  const oldTmux = path.join(dir, "tmux"); fs.writeFileSync(oldTmux, "#!/bin/sh\necho 'tmux 2.9'\n"); fs.chmodSync(oldTmux, 0o755);      // (test only: a tmux too old to use)
  t.after(() => { for (const p of [...pidsWith(bin), ...pidsWith("hup-kid", mark)]) { try { process.kill(p, "SIGKILL"); } catch { /* gone */ } } fs.rmSync(dir, { recursive: true, force: true }); });
  const env = { ...process.env, BYX_CLAUDE_BIN: bin, BYX_TMUX: "1", BYX_TMUX_BIN: oldTmux, BYX_IDLE_CLOSE_MIN: "0" };
  delete env.INVOCATION_ID; delete env.BYX_PROFILE; delete env.TMUX; delete env.XPC_SERVICE_NAME;
  const script = path.join(dir, "byx.js");
  fs.writeFileSync(script, [
    "const { createTerminals } = require(" + JSON.stringify(path.join(ROOT, "server", "terminals.js")) + ");",
    "const T = createTerminals({ dataDir: " + JSON.stringify(path.join(dir, "terminals")) + ", env: process.env, log: (l) => process.stdout.write('LOG ' + l + '\\n'), pollMs: 50 });",
    "process.on('exit', () => { try { T.detach(); } catch {} });      // as server.js",
    "const a = T.create({ cwd: " + JSON.stringify(dir) + ", name: 'a' });",
    "const iv = setInterval(() => { const x = T._T.get(a.id); if (x.sessionStarted && x.pid && x.status === 'idle') { clearInterval(iv); process.stdout.write('READY ' + JSON.stringify({ pid: x.pid, cap: T.capacity() }) + '\\n'); } }, 50);",
    "process.stdin.on('data', () => process.exit(0));",
  ].join("\n"));
  const child = cp.spawn(process.execPath, [script], { env, stdio: ["pipe", "pipe", "inherit"] });
  let out = ""; child.stdout.on("data", (d) => { out += d; });
  t.after(() => { try { child.kill("SIGKILL"); } catch { /* gone */ } });
  const ready = JSON.parse(await until(() => (/^READY (.*)$/m.exec(out) || [])[1], 30000, "the terminal to start"));
  assert.match(out, /^LOG terminals: tmux backend off: tmux 2\.9 is older than 3\.2; terminals run directly with node-pty/m);
  assert.equal(ready.cap.tmux, false, "no tmux backend");
  assert.deepEqual(pidsWith(bin), [ready.pid], "the agent runs, as the PTY's own process");
  await until(() => pidsWith("hup-kid", mark).length === 1, 10000, "the agent's child");
  child.stdin.write("bye\n"); await new Promise((r) => child.on("exit", r));
  await until(() => pidsWith(bin).length === 0 && pidsWith("hup-kid", mark).length === 0, 10000, "the agent and its child to end after Byx exited");
});
