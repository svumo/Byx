"use strict";
// Idle memory of the engine with and without the pre-stripped TypeScript (prestrip.js) and the V8 size flags: starts server.js once per variant, waits, reads its memory.
//   node scripts/idle-rss.js [--wait <seconds>] [--runs <n>]      (npm run idle-rss)
// Each run is a throwaway server: its own empty data folder, authenticator, passkeys and projects folder in the temp folder, a free port on 127.0.0.1 (never 8601), no terminals.
// It reports RSS and private memory (Linux: /proc/<pid>/smaps_rollup Private_Clean + Private_Dirty; macOS: RSS only, from ps). Not Windows: measure there with Task Manager's
// "Memory (private working set)". Expect about 110 MB RSS as it is and about 75 MB pre-stripped on Linux (Node 24).
const { spawn } = require("child_process");
const fs = require("fs"), os = require("os"), path = require("path"), net = require("net");
const { engineArgs } = require("../server/prestrip");

const ROOT = path.join(__dirname, "..");
const arg = (name, d) => { const i = process.argv.indexOf(name); const v = i >= 0 ? Number(process.argv[i + 1]) : NaN; return Number.isFinite(v) && v > 0 ? v : d; };
const WAIT_S = arg("--wait", 20), RUNS = arg("--runs", 1);

const freePort = () => new Promise((resolve, reject) => { const s = net.createServer(); s.unref(); s.on("error", reject); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const mb = (kb) => Math.round(kb / 102.4) / 10;

function memory(pid) {
  if (process.platform === "linux") {
    const rss = Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync("/proc/" + pid + "/status", "utf8"))[1]);
    let priv = null;
    try { const s = fs.readFileSync("/proc/" + pid + "/smaps_rollup", "utf8"); priv = ["Private_Clean", "Private_Dirty"].reduce((a, k) => a + Number((new RegExp("^" + k + ":\\s+(\\d+)", "m").exec(s) || [0, 0])[1]), 0); } catch { /* an older kernel */ }
    return { rss: mb(rss), private: priv === null ? null : mb(priv) };
  }
  const out = require("child_process").execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" });
  return { rss: mb(Number(out.trim())), private: null };
}

async function once(label, nodeArgs, env) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "byx-idle-"));
  fs.mkdirSync(path.join(tmp, "projects"));
  const port = await freePort();
  const child = spawn(process.execPath, [...nodeArgs, "server/server.js"], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
    env: { ...process.env, ...env, PORT: String(port), BYX_ALLOWED: "idle@example.com", BYX_DATA: path.join(tmp, "data"), BYX_TOTP: path.join(tmp, "totp"), BYX_PASSKEYS: path.join(tmp, "passkeys.json"),
      BYX_PROJECTS: path.join(tmp, "projects"), BYX_SESSIONS_DIR: path.join(tmp, "sessions"), BYX_PROFILE: "", BYX_TMUX: "0" } });
  let log = "";
  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(label + ": the server did not start in 30 s:\n" + log.slice(-800))), 30000);
      const on = (b) => { log += b; if (/byx on 127\.0\.0\.1:/.test(log)) { clearTimeout(t); resolve(); } };
      child.stdout.on("data", on); child.stderr.on("data", on);
      child.on("exit", (c) => { clearTimeout(t); reject(new Error(label + ": the server exited (" + c + "):\n" + log.slice(-800))); });
      child.on("error", (e) => { clearTimeout(t); reject(e); });
    });
    if (nodeArgs.includes("--require") && /byx: .*pre-stripped TypeScript/.test(log)) throw new Error(label + ": the hook fell back to Node's stripper, so this would not measure the cache:\n" + log.slice(-800));
    await new Promise((r) => setTimeout(r, WAIT_S * 1000));
    return memory(child.pid);
  } finally {
    child.removeAllListeners("exit"); child.kill();
    await new Promise((r) => { if (child.exitCode !== null) r(); else child.once("exit", r); });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function main() {
  if (process.platform === "win32") { console.error("idle-rss: Linux and macOS only; on Windows read the node process's private working set in Task Manager."); process.exitCode = 2; return; }
  const cache = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "byx-tscache-")), "ts");
  require("child_process").execFileSync(process.execPath, [path.join(ROOT, "server", "prestrip.js"), "--out", cache], { stdio: "ignore" });      // a throwaway cache, built in a child so the stripper never loads here
  const variants = [
    ["as it is (Node strips the .ts)", [], {}],
    ["pre-stripped", engineArgs({ prestrip: true }), { BYX_TS_CACHE: cache }],
    ["pre-stripped + size flags", engineArgs({ prestrip: true, size: true }), { BYX_TS_CACHE: cache }],
  ];
  console.log("node " + process.version + ", " + process.platform + ", " + WAIT_S + " s idle, " + RUNS + " run(s) each");
  const rows = [];
  try {
    for (const [label, args, env] of variants) {
      const got = [];
      for (let i = 0; i < RUNS; i++) got.push(await once(label, args, env));
      const avg = (k) => (got.every((g) => g[k] !== null) ? Math.round(got.reduce((a, g) => a + g[k], 0) / got.length * 10) / 10 : null);
      rows.push({ variant: label, rssMB: avg("rss"), privateMB: avg("private") });
      console.log("  " + label.padEnd(34) + " RSS " + String(avg("rss")).padStart(6) + " MB   private " + (avg("private") === null ? "  n/a" : String(avg("private")).padStart(6) + " MB"));
    }
  } finally { fs.rmSync(path.dirname(cache), { recursive: true, force: true }); }
  if (process.argv.includes("--json")) console.log(JSON.stringify(rows));
}

if (require.main === module) main().catch((e) => { console.error(String((e && e.message) || e)); process.exitCode = 1; });
module.exports = { memory };
