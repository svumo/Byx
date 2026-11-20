// Claude Code PermissionRequest hook for pi-web terminals (see terminal-perm.js for the protocol). argv[2] = the terminal's .perm folder.
// It holds the permission step until the person answers in the pi-web chat, and prints Claude Code's decision JSON. In every other case it prints nothing and exits 0,
// which leaves the dialog to Claude Code: a server that is gone, a stale heartbeat, the question and plan tools, a timeout, an answer of "terminal instead".
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const P = require("./terminal-perm.js");

const dir = process.argv[2], WAIT_MS = Math.max(1000, Math.min(Number(process.env.PI_PERM_WAIT_MS) || 300000, 600000)), POLL_MS = 100;
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => { if (buf.length < 8 << 20) buf += d; });
const noStdin = setTimeout(() => process.exit(0), 5000);         // no stdin at all: never hold Claude up
noStdin.unref();
process.stdin.on("end", () => { clearTimeout(noStdin); run().catch(() => process.exit(0)); });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fresh = (ms) => { try { return Date.now() - fs.statSync(path.join(dir, "alive")).mtimeMs < ms; } catch { return false; } };

async function run() {
  if (!dir) process.exit(0);
  let j; try { j = JSON.parse(buf); } catch { process.exit(0); }
  if (!j || typeof j.tool_name !== "string" || P.NEVER_HOLD.has(j.tool_name)) process.exit(0);
  if (!fresh(P.ALIVE_MS)) process.exit(0);                // nobody is listening: the terminal's own dialog
  const rid = crypto.randomBytes(6).toString("hex"), req = path.join(dir, rid + ".req.json"), res = path.join(dir, rid + ".res.json");
  const d = P.describe(j);
  try { const tmp = req + "." + process.pid + ".tmp"; fs.writeFileSync(tmp, JSON.stringify({ rid, pid: process.pid, at: Date.now(), ...d })); fs.renameSync(tmp, req); } catch { process.exit(0); }
  const done = (out) => { for (const f of [req, res]) { try { fs.unlinkSync(f); } catch { /* gone */ } } if (out) process.stdout.write(JSON.stringify(out) + "\n", () => process.exit(0)); else process.exit(0); };
  process.on("SIGTERM", () => done(null)); process.on("SIGINT", () => done(null));
  const until = Date.now() + WAIT_MS;
  while (Date.now() < until) {
    let r = null; try { r = JSON.parse(fs.readFileSync(res, "utf8")); } catch { /* not there yet, or half written */ }
    if (r) return done(P.decisionOutput(r, j.permission_suggestions));
    if (!fresh(P.ALIVE_MS * 2)) return done(null);        // the server went away while we waited
    await sleep(POLL_MS);
  }
  done(null);
}
