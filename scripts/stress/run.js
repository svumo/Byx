#!/usr/bin/env node
"use strict";
// Stress harness for a Linux server-profile Byx (tmux backend, systemd user manager). It runs a SEPARATE test instance: its own port, its own data folder (a copy),
// its own HOME, the whois stub of test/helpers and a test authenticator, and BYX_CLAUDE_BIN / BYX_COPILOT_BIN / BYX_CODEX_BIN all pointing at scripts/stress/agent.js
// (a replay driver, never a real agent; the instance's PATH leaves out ~/.local/bin and the npm global bin as well). Nothing here touches a running Byx service.
//   node scripts/stress/run.js prep   --root <dir> --repo <git repo to copy> --source <transcript .jsonl to replay> [--terminals 5] [--data <data folder to copy>]
//                                     [--memory <memory store to copy>] [--settings-login <login whose console settings the copy keeps>] [--port 8611] [--max 4] [--idle-min 1]
//   node scripts/stress/run.js start  [--node-args "--max-old-space-size=512"] [--env K=V,K=V]   the instance as the transient user unit byx-stress (Restart=always)
//   node scripts/stress/run.js stop | restart | kill9 | status
//   node scripts/stress/run.js login                       unlocks with the test authenticator; the cookie goes to <root>/inst/session.json
//   node scripts/stress/run.js open <n> [--from 1]         POST /api/terminals/new for projects s<from>..s<from+n-1> (account "stress"); prints the replies
//   node scripts/stress/run.js send <id> <text...>         POST /api/terminals/send
//   node scripts/stress/run.js list                        GET /api/terminals (live rows, capacity, orphans)
//   node scripts/stress/run.js panes                       the tmux panes of the instance's socket, with pids
//   node scripts/stress/run.js sample --seconds N --label L   every 5 s: VM CPU/RAM/PSI/load, the server probe, tmux server, agents and their cgroup, the browsers;
//                                     writes <root>/out/<label>.jsonl and <label>.json (a summary). Stops early, exit 3, when <root>/ABORT exists.
// --root defaults to two folders above this file's repo (the layout <root>/byx = this checkout).
const fs = require("fs"), path = require("path"), os = require("os"), cp = require("child_process"), crypto = require("crypto"), http = require("http");
const SF = require("../../server/secure-file.js");      // files with secrets (the instance's authenticator seed, token, session) through the one permissions helper
const { makeLinuxReader } = require("../../src/sysstats/linux.ts");      // the Server usage view's reader: the machine-wide counters below come from it
const BYX = path.join(__dirname, "..", "..");
const argv = process.argv.slice(2), cmd = argv[0], pos = [], opt = {};
for (let i = 1; i < argv.length; i++) { if (argv[i].startsWith("--")) { opt[argv[i].slice(2)] = argv[i + 1]; i++; } else pos.push(argv[i]); }
const ROOT = path.resolve(opt.root || path.join(BYX, ".."));
const P = { inst: path.join(ROOT, "inst"), home: path.join(ROOT, "home"), repos: path.join(ROOT, "repos"), cfg: path.join(ROOT, "cfg", ".claude-stress"), out: path.join(ROOT, "out"), abort: path.join(ROOT, "ABORT") };
// --tag <name>: a second instance beside the first (its own env file inst/env-<name>, session, unit byx-stress-<name> and probe file), e.g. one whose terminals run the real CLI
const TAG = opt.tag ? "-" + String(opt.tag).replace(/[^a-z0-9]/gi, "") : "";
const ENVF = path.join(P.inst, "env" + TAG), SES = path.join(P.inst, "session" + TAG + ".json"), UNIT = "byx-stress" + TAG;
const probeFile = () => readEnv().BYX_STRESS_PROBE || path.join(P.out, "probe.jsonl");
const ID = { "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.1.1.1" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (bin, args, o = {}) => cp.execFileSync(bin, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...o });
const tryRun = (bin, args, o) => { try { return run(bin, args, o); } catch (e) { return null; } };
const readEnv = () => { const e = {}; try { for (const l of fs.readFileSync(ENVF, "utf8").split("\n")) { const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(l); if (m) e[m[1]] = m[2]; } } catch { /* none yet */ } return e; };
const PROFILES = [
  { name: "test", setup: [["npm", "ci", "--no-audit", "--no-fund"]], loop: [[["npm", "test"]]] },
  { name: "build", setup: [["npm", "ci", "--no-audit", "--no-fund"], ["npm", "--prefix", "web", "ci", "--no-audit", "--no-fund"]], loop: [[["npm", "run", "web:build"]], [["npm", "run", "typecheck"]]] },
  { name: "test-git", setup: [["npm", "ci", "--no-audit", "--no-fund"]], loop: [[["npm", "test"]], [["@edit"], ["git", "add", "-A"], ["git", "commit", "-qm", "stress edit"]], [["git", "log", "--stat", "-200"]]] },
  { name: "git-build", setup: [["npm", "--prefix", "web", "ci", "--no-audit", "--no-fund"]], loop: [[["@edit"], ["git", "add", "-A"], ["git", "commit", "-qm", "stress edit"]], [["git", "log", "--stat", "-500"]], [["git", "gc", "--quiet"]], [["npm", "run", "web:build"]], [["git", "checkout", "-q", "-B", "stress-a"]], [["git", "rebase", "-q", "main"]]] },
];

function b32(buf) { const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; let bits = 0, v = 0, o = ""; for (const x of buf) { v = (v << 8) | x; bits += 8; while (bits >= 5) { o += A[(v >>> (bits - 5)) & 31]; bits -= 5; } } if (bits > 0) o += A[(v << (5 - bits)) & 31]; return o; }
function hotp(key, counter) { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(counter)); const h = crypto.createHmac("sha1", key).update(b).digest(); const off = h[h.length - 1] & 15; return String(((h.readUInt32BE(off) & 0x7fffffff) % 1e6)).padStart(6, "0"); }

function prep() {
  for (const d of Object.values(P)) if (d !== P.abort) { fs.mkdirSync(d, { recursive: true }); SF.lockDownDir(d); }
  const secretF = path.join(P.inst, "secret.hex");
  if (!fs.existsSync(secretF)) SF.writeSecretFile(secretF, crypto.randomBytes(20).toString("hex"));
  SF.writeSecretFile(path.join(P.inst, "totp"), b32(Buffer.from(fs.readFileSync(secretF, "utf8"), "hex")) + "\n");
  const tok = path.join(P.home, ".byx-token"); if (!fs.existsSync(tok)) SF.writeSecretFile(tok, crypto.randomBytes(24).toString("hex"));
  fs.mkdirSync(path.join(P.home, ".byx"), { recursive: true });
  const data = path.join(P.inst, "data");
  if (opt.data && !fs.existsSync(data)) fs.cpSync(opt.data, data, { recursive: true });
  fs.mkdirSync(path.join(data, "terminals"), { recursive: true });
  try { fs.unlinkSync(path.join(data, "terminals", "byx.lock")); } catch { /* none */ }
  // the copy's accounts plus "stress" (its own config folder: replayed transcripts go there, never into a real account's)
  const accF = path.join(data, "accounts.json"); let acc = { accounts: [] }; try { acc = JSON.parse(fs.readFileSync(accF, "utf8")); } catch { /* none */ }
  if (!acc.accounts.some((x) => x.id === "stress")) acc.accounts.push({ id: "stress", label: "stress", configDir: P.cfg });
  SF.writeSecretFile(accF, JSON.stringify(acc, null, 2));
  if (opt["settings-login"]) { const sf = path.join(data, "settings.json"); try { const s = JSON.parse(fs.readFileSync(sf, "utf8")); if (s[opt["settings-login"]]) { s[ID["tailscale-user-login"]] = s[opt["settings-login"]]; delete s[opt["settings-login"]]; SF.writeSecretFile(sf, JSON.stringify(s)); } } catch { /* no settings */ } }
  const mem = path.join(P.inst, "memory"); if (opt.memory && !fs.existsSync(mem)) fs.cpSync(opt.memory, mem, { recursive: true });
  for (const d of ["library", "ssh", "wt"]) { fs.mkdirSync(path.join(P.inst, d), { recursive: true }); SF.lockDownDir(path.join(P.inst, d)); }
  const n = Number(opt.terminals || 5);
  for (let i = 1; i <= n; i++) {
    const dir = path.join(P.repos, "s" + i);
    if (!fs.existsSync(dir)) {
      run("git", ["clone", "-q", "--no-hardlinks", opt.repo, dir]);
      for (const r of (tryRun("git", ["-C", dir, "remote"]) || "").split("\n").filter(Boolean)) run("git", ["-C", dir, "remote", "remove", r]);      // never pushed anywhere
      run("git", ["-C", dir, "config", "user.name", "stress"]); run("git", ["-C", dir, "config", "user.email", "stress@localhost"]);
    }
    const pr = PROFILES[(i - 1) % PROFILES.length];
    fs.writeFileSync(path.join(dir, ".git", "byx-stress.json"), JSON.stringify({ profile: pr.name, source: opt.source || "", setup: pr.setup, loop: pr.loop, idleMs: 4000, fps: 10, linesPerTurn: 12, mode: "loop" }, null, 1));
  }
  const agent = path.join(__dirname, "agent.js");      // executable in git (tmux-exec.js execs it)
  const uid = process.getuid(), node = process.execPath;
  const env = {
    HOME: P.home, USERPROFILE: P.home, PORT: String(opt.port || 8611), NODE_ENV: "test", BYX_WHOIS_STUB: path.join(BYX, "test", "helpers", "whois-stub.js"), BYX_ALLOWED: ID["tailscale-user-login"], BYX_DEVICES: "",
    BYX_DATA: data, BYX_TOTP: path.join(P.inst, "totp"), BYX_PASSKEYS: path.join(P.inst, "passkeys.json"), BYX_PROJECTS: P.repos, BYX_MEMORY: mem, BYX_LIBRARY: path.join(P.inst, "library"),
    BYX_MCP: path.join(P.inst, "mcp.json"), BYX_SSH_DIR: path.join(P.inst, "ssh"), BYX_WT_ROOT: path.join(P.inst, "wt"), BYX_SESSIONS_DIR: path.join(P.home, ".byx", "sessions"),
    BYX_CLAUDE_BIN: agent, BYX_COPILOT_BIN: agent, BYX_CODEX_BIN: agent, PATH: path.dirname(node) + ":/usr/local/bin:/usr/bin:/bin",
    BYX_PROFILE: "server", BYX_TMUX_SOCKET: "byxstress", BYX_MAX_TERMINALS: String(opt.max || 4), BYX_IDLE_CLOSE_MIN: String(opt["idle-min"] != null ? opt["idle-min"] : 1),
    BYX_STRESS_PROBE: path.join(P.out, "probe.jsonl"), LANG: "C.UTF-8", TERM: "xterm-256color", COLORTERM: "truecolor",
    XDG_RUNTIME_DIR: "/run/user/" + uid, DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/" + uid + "/bus",
  };
  SF.writeSecretFile(ENVF, Object.entries(env).map(([k, v]) => k + "=" + v).join("\n") + "\n");
  console.log(JSON.stringify({ root: ROOT, port: env.PORT, repos: n, data, env: ENVF }));
}

function unitProps() { const s = tryRun("systemctl", ["--user", "show", UNIT, "-p", "MainPID", "-p", "ActiveState", "-p", "NRestarts", "-p", "MemoryCurrent", "-p", "MemoryPeak"]) || ""; const o = {}; for (const l of s.split("\n")) { const i = l.indexOf("="); if (i > 0) o[l.slice(0, i)] = l.slice(i + 1); } return o; }
async function waitUp(ms = 30000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const r = await req("GET", "/ver", null, { raw: true }); if (r.status) return Date.now() - t0; } catch { /* not yet */ } await sleep(200); } throw new Error("the instance did not answer in " + ms + " ms"); }
async function start() {
  const extra = opt["node-args"] ? opt["node-args"].split(" ").filter(Boolean) : [];
  const props = ["Restart=always", "RestartSec=2", "KillMode=control-group", "TimeoutStopSec=15", "UMask=0077", "LimitNOFILE=65536", "EnvironmentFile=" + ENVF, "WorkingDirectory=" + BYX];
  if (opt.env) for (const kv of opt.env.split(",")) props.push("Environment=" + kv);
  run("systemd-run", ["--user", "--quiet", "--unit=" + UNIT, ...props.flatMap((p) => ["-p", p]), "--", process.execPath, ...extra, "--require", path.join(__dirname, "probe.js"), path.join(BYX, "server", "server.js")]);
  const ms = await waitUp(); console.log(JSON.stringify({ started: true, ms, ...unitProps() }));
}
function sessionGet() { try { return JSON.parse(fs.readFileSync(SES, "utf8")); } catch { return {}; } }
function req(method, p, body, o = {}) {
  const env = readEnv(), port = Number(env.PORT || 8611), ses = sessionGet();
  const headers = { host: "127.0.0.1:" + port, ...ID, ...(o.headers || {}) };
  if (!o.raw && ses.cookie) { headers.cookie = ses.cookie; headers["x-csrf-token"] = ses.csrf; headers["x-byx"] = "1"; }
  if (body != null) headers["content-type"] = o.form ? "application/x-www-form-urlencoded" : "application/json";
  return new Promise((resolve, reject) => {
    const r = http.request({ host: "127.0.0.1", port, method, path: p, headers, timeout: 15000 }, (res) => { const c = []; res.on("data", (d) => c.push(d)); res.on("end", () => { const s = Buffer.concat(c).toString("utf8"); let json = null; try { json = JSON.parse(s); } catch { /* not json */ } resolve({ status: res.statusCode, headers: res.headers, body: s, json }); }); });
    r.on("error", reject); r.on("timeout", () => r.destroy(new Error("timeout")));
    if (body != null) r.write(typeof body === "string" ? body : JSON.stringify(body)); r.end();
  });
}
async function login() {
  const key = Buffer.from(fs.readFileSync(path.join(P.inst, "secret.hex"), "utf8"), "hex"), prev = sessionGet();
  const nowStep = Math.floor(Date.now() / 30000), step = prev.step && prev.step >= nowStep ? prev.step + 1 : nowStep;
  if (step - nowStep > 1) { await sleep((nowStep + 1) * 30000 - Date.now() + 200); return login(); }
  const r = await req("POST", "/unlock", "code=" + hotp(key, step), { raw: true, form: true, headers: { "x-forwarded-proto": "https" } });
  const m = /byx_step_[0-9a-f]+=[^;]+/.exec([].concat(r.headers["set-cookie"] || []).join(";")); if (!m) throw new Error("unlock failed: " + r.status + " " + r.body.slice(0, 200));
  const st = await req("GET", "/api/stepup", null, { raw: true, headers: { cookie: m[0], "x-forwarded-proto": "https" } });
  const ses = { cookie: m[0], csrf: (st.json && st.json.csrf) || "", step, at: Date.now(), port: Number(readEnv().PORT) };
  SF.writeSecretFile(SES, JSON.stringify(ses)); console.log(JSON.stringify({ ok: true, csrf: !!ses.csrf }));
}
async function open(n) {
  const from = Number(opt.from || 1), outR = [];
  for (let i = from; i < from + n; i++) { const r = await req("POST", "/api/terminals/new", { project: "s" + i, name: "stress s" + i, account: opt.account || "stress" }); outR.push({ project: "s" + i, status: r.status, ok: !!(r.json && r.json.ok), id: r.json && r.json.terminal && r.json.terminal.id, error: r.json && r.json.error, code: r.json && r.json.code }); await sleep(300); }
  console.log(JSON.stringify(outR));
}
async function list() {
  const r = await req("GET", "/api/terminals"); const j = r.json || {};
  const live = (j.terminals || []).filter((t) => t.live || t.running || t.status === "busy" || t.status === "idle");
  console.log(JSON.stringify({ status: r.status, rows: (j.terminals || []).length, capacity: j.capacity, orphans: j.orphans, live: live.map((t) => ({ id: t.id, name: t.name, status: t.status, live: t.live, pid: t.pid, closed: t.closed || t.closedWhy })) }));
}
function panes() { const s = tryRun("tmux", ["-L", readEnv().BYX_TMUX_SOCKET || "byxstress", "list-panes", "-a", "-F", "#{session_name} #{pane_pid} #{session_attached}"]) || ""; return s.trim().split("\n").filter(Boolean).map((l) => { const [name, pid, att] = l.split(" "); return { name, pid: Number(pid), attached: Number(att) }; }); }

// ---- sampling
const rd = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return ""; } };
const READER = makeLinuxReader();
// The shipped reader's counters in the shapes the jsonl rows have always had. cg() stays below: the reader gives null for "max" where the rows keep the text.
function cpuTimes() { const s = READER.read.stat(), c = s ? s.cpu : { user: 0, nice: 0, system: 0, idle: 0, iowait: 0, irq: 0, softirq: 0, steal: 0 }; return { idle: c.idle + c.iowait, all: Object.values(c).reduce((a, b) => a + b, 0), steal: c.steal }; }
function psi(kind) { const p = READER.read.psi(), k = p && p[kind], o = {}; for (const w of ["some", "full"]) if (k && k[w]) o[w] = { avg10: k[w].avg10, avg60: k[w].avg60, total: k[w].total }; return o; }
function meminfo() { const m = READER.read.meminfo(); return { MemTotal: m.total, MemAvailable: m.avail, SwapTotal: m.swapTotal, SwapFree: m.swapFree }; }
function procs() { const out = []; for (const d of fs.readdirSync("/proc")) { if (!/^\d+$/.test(d)) continue; const c = rd("/proc/" + d + "/cmdline"); if (!c) continue; out.push({ pid: +d, cmd: c.split("\0").join(" ") }); } return out; }
function pss(pid) { const m = /^Pss:\s+(\d+) kB/m.exec(rd("/proc/" + pid + "/smaps_rollup")); return m ? +m[1] * 1024 : 0; }
function rss(pid) { const m = /^VmRSS:\s+(\d+) kB/m.exec(rd("/proc/" + pid + "/status")); return m ? +m[1] * 1024 : 0; }
function cpuTicks(pid) { const f = rd("/proc/" + pid + "/stat").split(") ").pop().split(" "); return f.length > 13 ? (+f[11] + +f[12]) : null; }      // utime + stime, clock ticks
function cgOf(pid) { const p = READER.read.cgroupOf(pid); return p ? "/sys/fs/cgroup" + p : null; }
function cg(dir) { if (!dir) return null; const n = (f) => { const v = rd(path.join(dir, f)).trim(); return v === "" ? null : v === "max" ? "max" : +v; }; const ev = {}; for (const l of rd(path.join(dir, "memory.events")).split("\n")) { const [k, v] = l.split(" "); if (k) ev[k] = +v; } const cpu = /usage_usec (\d+)/.exec(rd(path.join(dir, "cpu.stat"))); return { dir: dir.replace(/^\/sys\/fs\/cgroup/, ""), current: n("memory.current"), peak: n("memory.peak"), high: n("memory.high"), max: n("memory.max"), swap: n("memory.swap.current"), events: ev, cpuUsec: cpu ? +cpu[1] : null, pressure: psiDir(dir) }; }
function psiDir(dir) { const m = /some avg10=([\d.]+)/.exec(rd(path.join(dir, "memory.pressure"))), c = /some avg10=([\d.]+)/.exec(rd(path.join(dir, "cpu.pressure"))); return { mem10: m ? +m[1] : null, cpu10: c ? +c[1] : null }; }
const q = (xs, p) => { const s = xs.filter((x) => x != null).sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] : null; };
const avg = (xs) => { const s = xs.filter((x) => x != null); return s.length ? Math.round((s.reduce((a, b) => a + b, 0) / s.length) * 100) / 100 : null; };
const mx = (xs) => { const s = xs.filter((x) => x != null); return s.length ? Math.max(...s) : null; };
const mn = (xs) => { const s = xs.filter((x) => x != null); return s.length ? Math.min(...s) : null; };
const MB = (b) => (b == null ? null : Math.round(b / 1048576));
function snapshot(prev) {
  const env = readEnv(), sock = env.BYX_TMUX_SOCKET || "byxstress", now = Date.now(), c = cpuTimes(), mi = meminfo(), ps = procs();
  const tmuxSrv = ps.filter((p) => p.cmd.includes("-L " + sock) && !p.cmd.includes("attach-session") && /(^|\/)tmux /.test(p.cmd));
  const agents = ps.filter((p) => p.cmd.includes("scripts/stress/agent.js") || (opt.agent && (p.cmd.split(" ")[0].endsWith("/" + opt.agent) || p.cmd.split(" ")[0] === opt.agent || p.cmd.includes("/" + opt.agent + "/versions/"))));      // --agent claude: the real CLI's processes (argv[0] ends in /claude)
  const chrome = ps.filter((p) => p.cmd.includes(path.join(ROOT, "chrome")));
  const u = unitProps(), mainPid = Number(u.MainPID) || 0;
  const probe = rd(probeFile()).trim().split("\n").slice(-1)[0]; let pr = null; try { pr = JSON.parse(probe); } catch { /* none yet */ }
  const scopeDir = tmuxSrv[0] ? cgOf(tmuxSrv[0].pid) : null;
  const s = {
    t: now, cpu: prev ? Math.round((1 - (c.idle - prev.c.idle) / (c.all - prev.c.all)) * 1000) / 10 : null, steal: prev ? Math.round(((c.steal - prev.c.steal) / (c.all - prev.c.all)) * 1000) / 10 : null,
    load: READER.read.loadavg() || [0, 0, 0], memAvail: mi.MemAvailable, memTotal: mi.MemTotal, swapUsed: (mi.SwapTotal || 0) - (mi.SwapFree || 0),
    psi: { cpu: psi("cpu"), memory: psi("memory"), io: psi("io") },
    server: { pid: mainPid, rss: mainPid ? rss(mainPid) : null, pss: mainPid ? pss(mainPid) : null, unit: { mem: +u.MemoryCurrent || null, restarts: +u.NRestarts || 0, state: u.ActiveState }, probe: pr && now - pr.t < 15000 ? pr : null },
    tmux: { pids: tmuxSrv.map((p) => p.pid), rss: tmuxSrv.reduce((a, p) => a + rss(p.pid), 0) },
    agents: { n: agents.length, pss: agents.reduce((a, p) => a + pss(p.pid), 0), each: agents.map((p) => ({ pid: p.pid, rss: rss(p.pid), cpu: cpuTicks(p.pid) })) },
    scope: cg(scopeDir), slice: scopeDir ? cg(path.dirname(scopeDir)) : null, serverCg: cg(mainPid ? cgOf(mainPid) : null),
    chrome: { n: chrome.length, pss: chrome.reduce((a, p) => a + pss(p.pid), 0) },
    abort: fs.existsSync(P.abort),
  };
  return { s, c };
}
async function sample() {
  const secs = Number(opt.seconds || 60), label = opt.label || "sample", file = path.join(P.out, label + ".jsonl");
  fs.mkdirSync(P.out, { recursive: true }); fs.writeFileSync(file, "");
  fs.writeFileSync(probeFile() + ".reset", "1");
  await sleep(5200);       // the probe's "all" starts again with this window
  let prev = snapshot(null); const rows = [], t0 = Date.now();
  while (Date.now() - t0 < secs * 1000) {
    await sleep(5000); const n = snapshot(prev); prev = n; rows.push(n.s); fs.appendFileSync(file, JSON.stringify(n.s) + "\n");
    if (n.s.abort) { console.log(JSON.stringify({ aborted: true, at: new Date().toISOString() })); break; }
  }
  const pr = rows.map((r) => r.server.probe).filter(Boolean), last = pr[pr.length - 1];
  const sum = {
    label, at: new Date(t0).toISOString(), seconds: Math.round((Date.now() - t0) / 1000), samples: rows.length, aborted: rows.some((r) => r.abort),
    lag: { p50: last && last.all.p50, p99: last && last.all.p99, max: mx(pr.map((x) => x.win.max)), worstWindowP99: mx(pr.map((x) => x.win.p99)) },
    serverCpuCore: { avg: avg(pr.map((x) => x.cpu)), max: mx(pr.map((x) => x.cpu)) }, elu: { avg: avg(pr.map((x) => x.elu)), max: mx(pr.map((x) => x.elu)) },
    serverRssMB: { avg: MB(avg(rows.map((r) => r.server.rss))), max: MB(mx(rows.map((r) => r.server.rss))) }, heapUsedMB: { max: MB(mx(pr.map((x) => x.heapUsed))) }, fds: { max: mx(pr.map((x) => x.fds)) },
    vmCpuPct: { avg: avg(rows.map((r) => r.cpu)), p95: q(rows.map((r) => r.cpu), 95), max: mx(rows.map((r) => r.cpu)) }, stealPct: { avg: avg(rows.map((r) => r.steal)), max: mx(rows.map((r) => r.steal)) },
    load1: { avg: avg(rows.map((r) => r.load[0])), max: mx(rows.map((r) => r.load[0])) },
    memAvailMB: { min: MB(mn(rows.map((r) => r.memAvail))), avg: MB(avg(rows.map((r) => r.memAvail))) }, memUsedMB: { max: MB(mx(rows.map((r) => r.memTotal - r.memAvail))) }, swapUsedMB: { max: MB(mx(rows.map((r) => r.swapUsed))) },
    psiSome10: { cpu: { avg: avg(rows.map((r) => r.psi.cpu.some && r.psi.cpu.some.avg10)), max: mx(rows.map((r) => r.psi.cpu.some && r.psi.cpu.some.avg10)) }, memory: { avg: avg(rows.map((r) => r.psi.memory.some && r.psi.memory.some.avg10)), max: mx(rows.map((r) => r.psi.memory.some && r.psi.memory.some.avg10)) }, io: { avg: avg(rows.map((r) => r.psi.io.some && r.psi.io.some.avg10)), max: mx(rows.map((r) => r.psi.io.some && r.psi.io.some.avg10)) } },
    tmuxRssMB: { avg: MB(avg(rows.map((r) => r.tmux.rss))), max: MB(mx(rows.map((r) => r.tmux.rss))) }, agents: { n: mx(rows.map((r) => r.agents.n)), pssMB: MB(mx(rows.map((r) => r.agents.pss))) },
    terminalsCgMB: { avg: MB(avg(rows.map((r) => r.scope && r.scope.current))), max: MB(mx(rows.map((r) => r.scope && r.scope.current))), peak: MB(mx(rows.map((r) => r.scope && r.scope.peak))) },
    chromePssMB: { max: MB(mx(rows.map((r) => r.chrome.pss))) }, serverRestarts: mx(rows.map((r) => r.server.unit.restarts)),
  };
  fs.writeFileSync(path.join(P.out, label + ".json"), JSON.stringify(sum, null, 1)); console.log(JSON.stringify(sum));
}

(async () => {
  if (cmd === "prep") return prep();
  if (cmd === "start") return start();
  if (cmd === "stop") { tryRun("systemctl", ["--user", "stop", UNIT]); tryRun("systemctl", ["--user", "reset-failed", UNIT]); return console.log(JSON.stringify(unitProps())); }
  if (cmd === "restart") { const b = unitProps(); const t0 = Date.now(); run("systemctl", ["--user", "restart", UNIT]); const ms = await waitUp(); return console.log(JSON.stringify({ before: b.MainPID, after: unitProps().MainPID, ms: Date.now() - t0, upMs: ms })); }
  if (cmd === "kill9") { const b = unitProps(); process.kill(Number(b.MainPID), "SIGKILL"); const t0 = Date.now(); await sleep(500); const ms = await waitUp(); return console.log(JSON.stringify({ before: b.MainPID, after: unitProps().MainPID, restarts: unitProps().NRestarts, ms: Date.now() - t0 })); }
  if (cmd === "status") return console.log(JSON.stringify({ unit: unitProps(), panes: panes() }));
  if (cmd === "login") return login();
  if (cmd === "open") return open(Number(pos[0] || 1));
  if (cmd === "send") { const r = await req("POST", "/api/terminals/send", { id: pos[0], text: pos.slice(1).join(" ") }); return console.log(JSON.stringify({ status: r.status, body: r.body.slice(0, 300) })); }
  if (cmd === "list") return list();
  if (cmd === "panes") return console.log(JSON.stringify(panes()));
  if (cmd === "sample") return sample();
  if (cmd === "create") {      // the console's own new chat (v2_term_create over /ws): --cwd <a folder inside a listed project> --account A --mode M --name N --text-file F
    const WebSocket = require("ws"), ses = sessionGet(), port = Number(readEnv().PORT);
    const text = opt["text-file"] ? fs.readFileSync(opt["text-file"], "utf8") : (opt.text || "");
    const r = await new Promise((resolve, reject) => {
      const ws = new WebSocket("ws://127.0.0.1:" + port + "/ws", { headers: { ...ID, origin: "http://127.0.0.1:" + port, host: "127.0.0.1:" + port, cookie: ses.cookie } });
      const rid = "c" + Date.now().toString(36); let csrf = "";
      const timer = setTimeout(() => { ws.terminate(); reject(new Error("no answer to v2_term_create")); }, 60000);
      ws.on("message", (d) => { let m; try { m = JSON.parse(String(d)); } catch { return; }
        if (m.type === "csrf") { csrf = m.token; ws.send(JSON.stringify({ type: "v2_term_create", rid, csrf, cwd: opt.cwd, account: opt.account, permissionMode: opt.mode || "default", name: opt.name || "", model: opt.model || "", text })); }
        else if (m.rid === rid) { clearTimeout(timer); ws.close(); resolve(m); } });
      ws.on("error", reject);
    });
    return console.log(JSON.stringify({ ok: r.ok !== false, id: r.id || (r.terminal && r.terminal.id) || null, error: r.error || null, code: r.code || null, type: r.type }));
  }
  if (cmd === "key") {      // key <id> <JSON string>: what the console's raw Terminal tab sends (/term-ws {type:"in"}), e.g. key t1 '"\r"'
    const WebSocket = require("ws"), ses = sessionGet(), port = Number(readEnv().PORT), data = JSON.parse(pos[1]);
    await new Promise((resolve, reject) => { const ws = new WebSocket("ws://127.0.0.1:" + port + "/term-ws?id=" + pos[0], { headers: { ...ID, origin: "http://127.0.0.1:" + port, host: "127.0.0.1:" + port, cookie: ses.cookie } });
      ws.on("message", (d) => { let m; try { m = JSON.parse(String(d)); } catch { return; } if (m.type === "csrf") { ws.send(JSON.stringify({ type: "in", data, csrf: m.token })); setTimeout(() => { ws.close(); resolve(); }, 500); } }); ws.on("error", reject); setTimeout(() => { ws.terminate(); reject(new Error("no csrf from /term-ws")); }, 10000); });
    return console.log(JSON.stringify({ sent: pos[0], bytes: data.length }));
  }
  if (cmd === "get") { const r = await req("GET", pos[0]); return console.log(r.body); }
  if (cmd === "post") { const r = await req("POST", pos[0], pos[1] || "{}"); return console.log(JSON.stringify({ status: r.status, body: r.body.slice(0, 500) })); }
  console.error("usage: see the top of " + __filename); process.exit(2);
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
