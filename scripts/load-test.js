#!/usr/bin/env node
"use strict";
// Load test: many terminals and a few browsers on one real server.js, measured from the inside.
//   node scripts/load-test.js [--terminals 30] [--cap N] [--seconds 120] [--warmup 15] [--clients 3] [--fps 10] [--lines 20] [--busy-ms 20000] [--idle-ms 10000]
//                             [--idle] [--prof] [--tmux on|off|auto] [--label name] [--out folder]
// The server runs isolated the way the tests run it (test/helpers/server.js: a temp HOME, the whois stub, an authenticator already enrolled, every data folder in that home),
// with BYX_CLAUDE_BIN pointing at test/fixtures/load-agent.js: a fake agent that draws a TUI-ish screen and writes hook events and a transcript. It is not claude, so the
// RSS of the agents measured here is the fake's; the server's own numbers are what this is for.
// It opens --terminals terminals (BYX_MAX_TERMINALS is set to --cap, default the same number), then --clients client processes each open /ws (v2_term_open on every
// terminal: status, items) and one /term-ws per terminal (the raw stream), and after --warmup seconds measures for --seconds:
//   server RSS and CPU, event-loop delay p50/p99/max (scripts/load-probe.js inside the server), time from agent output to client frame p50/p99 (the agent stamps each
//   content line), and on Linux the server's open fds and inotify instances and watches.
// Writes <out>/<label>.json and <out>/<label>.md (default out: <tmp>/byx-load). --idle: the agents never start a turn (the idle-terminal cost).
// --prof: also a CPU profile of the server over the measuring window (<out>/<label>.cpuprofile; scripts/load-prof.js sums it by function).
const fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");
const ROOT = path.join(__dirname, "..");
const AGENT = path.join(ROOT, "test", "fixtures", "load-agent.js"), PROBE = path.join(__dirname, "load-probe.js");
const BUDGET_LAG_P99_MS = 50;      // docs/linux.md: event-loop p99 under 50 ms with 30 terminals

function args(argv) {
  const o = { terminals: 30, cap: null, seconds: 120, warmup: 15, clients: 3, fps: 10, lines: 20, busyMs: 20000, idleMs: 10000, idle: false, prof: false, tmux: "auto", label: "", out: path.join(os.tmpdir(), "byx-load"), client: false, port: "", cookie: "", ids: "" };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i].replace(/^--/, "").replace(/-(\w)/g, (_, c) => c.toUpperCase()), v = argv[i + 1];
    if (k === "idle" || k === "client" || k === "prof") { o[k] = true; continue; }
    if (!(k in o)) throw new Error("unknown option " + argv[i]);
    o[k] = typeof o[k] === "number" || k === "cap" ? Number(v) : String(v); i++;
  }
  if (o.cap == null || !(o.cap > 0)) o.cap = o.terminals;
  return o;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (xs, p) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p / 100 * s.length))]; };
const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const mb = (b) => (b == null ? null : Math.round(b / 1048576 * 10) / 10);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]|\x1b[\]P^_][^\x07\x1b]*(\x07|\x1b\\)|\x1b[@-Z\\-_]/g, "");

// ---- a client process: one /ws with every terminal open, one /term-ws per terminal. Latency samples between "start" and "stop" on stdin; a JSON summary on stdout at "stop".
async function client(o) {
  const { wsConnect } = require("../test/helpers/server.js");
  const port = Number(o.port), cookie = o.cookie, ids = String(o.ids).split(",").filter(Boolean);
  const lat = [], seen = new Map(), counts = { frames: 0, bytes: 0, ws: 0, wsBytes: 0, types: {} };
  let measuring = false;
  const ws = wsConnect(port, "/ws", { cookie });
  let csrf = "";
  ws.on("message", (d) => {
    counts.ws++; counts.wsBytes += d.length; let m; try { m = JSON.parse(String(d)); } catch { return; }
    counts.types[m.type] = (counts.types[m.type] || 0) + 1;
    if (m.type === "csrf") { csrf = m.token; for (const id of ids) ws.send(JSON.stringify({ type: "v2_term_open", id, limit: 50, csrf })); }
  });
  for (const id of ids) {
    const t = wsConnect(port, "/term-ws?id=" + id, { cookie }); let carry = "";
    const got = seen.get(id) || new Set(); seen.set(id, got);
    t.on("message", (d) => {
      const now = Date.now(); counts.frames++; counts.bytes += d.length;
      let m; try { m = JSON.parse(String(d)); } catch { return; }
      if (m.type !== "out" && m.type !== "hello") return;
      const text = carry + strip(String(m.data || "")); let last = 0;
      for (const x of text.matchAll(/@@(\d+):(\d{13})@@/g)) { last = x.index + x[0].length; const seq = Number(x[1]); if (got.has(seq)) continue; got.add(seq); if (measuring && m.type === "out") lat.push(now - Number(x[2])); }
      carry = text.slice(Math.max(last, text.length - 40));
    });
    t.on("error", () => {});
  }
  ws.on("error", () => {});
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (s) => {
    if (s.includes("start")) { measuring = true; counts.frames = counts.bytes = counts.ws = counts.wsBytes = 0; counts.types = {}; }
    if (s.includes("stop")) {
      measuring = false;
      process.stdout.write(JSON.stringify({ n: lat.length, p50: q(lat, 50), p99: q(lat, 99), max: lat.length ? Math.max(...lat) : null, counts }) + "\n");
      setTimeout(() => process.exit(0), 100);
    }
  });
}

// ---- Linux: the RSS of processes whose command line has a word (the fake agents, the tmux server), from /proc
function procRss(word) {
  if (process.platform !== "linux") return null;
  const out = [];
  for (const d of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(d)) continue;
    let c = "", st = ""; try { c = fs.readFileSync("/proc/" + d + "/cmdline", "utf8").split("\0").join(" "); if (!c.includes(word)) continue; st = fs.readFileSync("/proc/" + d + "/status", "utf8"); } catch { continue; }
    const m = /VmRSS:\s+(\d+) kB/.exec(st); if (m) out.push(Number(m[1]) * 1024);
  }
  return { count: out.length, total: out.reduce((a, b) => a + b, 0), avg: out.length ? avg(out) : null };
}

async function main() {
  const o = args(process.argv.slice(2));
  if (o.client) return client(o);
  const H = require("../test/helpers/server.js");
  const label = o.label || [process.platform, o.terminals + "t", "cap" + o.cap, o.idle ? "idle" : "busy", "tmux-" + o.tmux].join("-");
  fs.mkdirSync(o.out, { recursive: true });
  const cleanups = [], t = { after: (fn) => cleanups.push(fn) };
  const sock = "byxload" + process.pid;
  let agentWord = AGENT;
  const env = (home) => {
    const proj = path.join(home, "projects", "load"); fs.mkdirSync(path.join(proj, ".git"), { recursive: true });
    fs.mkdirSync(path.join(home, "transcripts"), { recursive: true });
    fs.writeFileSync(path.join(proj, "load.json"), JSON.stringify({ fps: o.fps, lines: o.lines, busyMs: o.idle ? 1e9 : o.busyMs, idleMs: o.idle ? 1e9 : o.idleMs, transcript: path.join(home, "transcripts") }));
    let bin = AGENT;
    if (process.platform === "win32") { bin = path.join(home, "load-agent.cmd"); fs.writeFileSync(bin, "@\"" + process.execPath + "\" \"" + AGENT + "\" %*\r\n"); }      // node-pty starts a .cmd through cmd.exe; a .js it cannot
    const e = { BYX_CLAUDE_BIN: bin, BYX_PROJECTS: path.join(home, "projects"), BYX_MAX_TERMINALS: String(o.cap), BYX_IDLE_CLOSE_MIN: "0", BYX_LOAD_PROBE: path.join(home, "probe.jsonl"), BYX_LOAD_PROF: o.prof ? "1" : undefined, INVOCATION_ID: undefined, BYX_PROFILE: undefined, TMUX: undefined };
    if (o.tmux === "on") Object.assign(e, { BYX_TMUX: "1", BYX_TMUX_SOCKET: sock }); else if (o.tmux === "off") e.BYX_TMUX = "0"; else e.BYX_TMUX_SOCKET = sock;
    return e;
  };
  let s, kids = [];
  const finish = async () => {
    for (const k of kids) { try { k.kill(); } catch { /* gone */ } }
    if (s) { try { await s.req("POST", "/api/terminals/kill-all", { "x-byx": "1", "content-type": "application/json" }, "{}"); } catch { /* the server is gone */ } await sleep(1500); }
    for (const fn of cleanups) { try { fn(); } catch { /* best effort */ } }
    if (process.platform !== "win32") { try { cp.execFileSync("tmux", ["-L", sock, "kill-server"], { stdio: "ignore" }); } catch { /* no tmux server */ } }
  };
  try {
    s = await H.startServer(t, { prefix: "byx-load-", env, nodeArgs: ["--require", PROBE], tries: 300 });
    const probeFile = s.env.BYX_LOAD_PROBE;
    const probe = () => { try { return fs.readFileSync(probeFile, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
    await sleep(5000);
    const base = probe().slice(-3), baseRss = avg(base.map((x) => x.rss));
    log("server up on " + s.port + " (baseline RSS " + mb(baseRss) + " MB); opening " + o.terminals + " terminals, cap " + o.cap);
    const J = { "x-byx": "1", "content-type": "application/json" }, ids = [], refused = [];
    for (let i = 0; i < o.terminals; i++) {
      const r = await s.req("POST", "/api/terminals/new", J, JSON.stringify({ project: "load", name: "load-" + (i + 1) }));
      if (r.json && r.json.ok) ids.push(r.json.terminal.id); else refused.push(String((r.json && r.json.error) || r.status).slice(0, 120));
      await sleep(150);
    }
    const up = async () => { const r = await s.req("GET", "/api/terminals"); return (r.json && r.json.terminals) || []; };
    for (let i = 0; i < 100; i++) { const l = await up(); if (l.filter((x) => x.live && x.status !== "starting").length >= ids.length) break; await sleep(300); }
    const list = await up(), running = list.filter((x) => x.live).length;
    const tmuxOn = !!((await s.req("GET", "/api/terminals")).json || {}).capacity?.tmux;
    log(running + " running (" + refused.length + " refused" + (refused.length ? ": " + refused[0] : "") + "), tmux " + (tmuxOn ? "on" : "off") + "; starting " + o.clients + " clients");
    const live = list.filter((x) => x.live).map((x) => x.id);
    const results = [];
    for (let c = 0; c < o.clients; c++) {
      const k = cp.spawn(process.execPath, [__filename, "--client", "--port", String(s.port), "--cookie", s.cookie, "--ids", live.join(",")], { stdio: ["pipe", "pipe", "inherit"] });
      let buf = ""; k.stdout.on("data", (d) => { buf += d; const i = buf.indexOf("\n"); if (i >= 0) { try { results.push(JSON.parse(buf.slice(0, i))); } catch { /* bad line */ } buf = buf.slice(i + 1); } });
      kids.push(k);
    }
    await sleep(o.warmup * 1000);
    fs.writeFileSync(probeFile + ".reset", String(Date.now()));
    for (const k of kids) k.stdin.write("start\n");
    const t0 = Date.now(); log("measuring for " + o.seconds + " s");
    const agentRss = [], tmuxRss = [], sys = [];
    let cpu0 = cpuTimes();
    while (Date.now() - t0 < o.seconds * 1000) { await sleep(10000); const c = cpuTimes(); sys.push(Math.round((1 - (c.idle - cpu0.idle) / (c.all - cpu0.all)) * 1000) / 10); cpu0 = c; const a = procRss(agentWord), tm = procRss("-L " + sock); if (a) agentRss.push(a); if (tm && tm.count) tmuxRss.push(tm); }
    for (const k of kids) k.stdin.write("stop\n");
    if (o.prof) { fs.writeFileSync(probeFile + ".stop", "1"); for (let i = 0; i < 50 && !fs.existsSync(probeFile + ".cpuprofile"); i++) await sleep(200); try { fs.copyFileSync(probeFile + ".cpuprofile", path.join(o.out, label + ".cpuprofile")); } catch { log("no CPU profile was written"); } }
    for (let i = 0; i < 50 && results.length < kids.length; i++) await sleep(100);
    const win = probe().filter((x) => x.t > t0 + 1000), last = win[win.length - 1] || {};
    const lat = { n: results.reduce((a, r) => a + r.n, 0), p50: q(results.map((r) => r.p50).filter((x) => x != null), 50), p99: Math.max(...results.map((r) => r.p99 || 0)), max: Math.max(...results.map((r) => r.max || 0)) };
    const fdsW = win.map((x) => x.fds).filter(Boolean);
    const res = {
      label, at: new Date().toISOString(), platform: process.platform, arch: process.arch, node: process.version, cpus: os.cpus().length, totalMemMb: mb(os.totalmem()),
      config: { terminals: o.terminals, cap: o.cap, clients: o.clients, seconds: o.seconds, warmup: o.warmup, fps: o.fps, lines: o.lines, busyMs: o.busyMs, idleMs: o.idleMs, idle: o.idle, tmux: o.tmux },
      running, refused: refused.length, tmux: tmuxOn,
      server: { baselineRssMb: mb(baseRss), rssAvgMb: mb(avg(win.map((x) => x.rss))), rssMaxMb: mb(Math.max(...win.map((x) => x.rss))), heapAvgMb: mb(avg(win.map((x) => x.heap))),
        perTerminalRssMb: running ? mb((avg(win.map((x) => x.rss)) - baseRss) / running) : null,
        cpuAvgPct: Math.round(avg(win.map((x) => x.cpu)) * 10) / 10, cpuMaxPct: Math.max(...win.map((x) => x.cpu)),
        lag: { p50: last.run ? last.run.p50 : null, p99: last.run ? last.run.p99 : null, max: last.run ? last.run.max : null, worstSecondP99: Math.max(...win.map((x) => x.lag.p99)) } },
      machineCpuPct: { avg: Math.round(avg(sys) * 10) / 10, max: Math.max(...sys) },
      latencyMs: lat,
      client: results.map((r) => ({ n: r.n, p50: r.p50, p99: r.p99, frames: r.counts.frames, bytes: r.counts.bytes, ws: r.counts.ws, wsBytes: r.counts.wsBytes, types: r.counts.types })),
      linux: fdsW.length ? { fdMax: Math.max(...fdsW.map((x) => x.fd)), inotifyInstances: Math.max(...fdsW.map((x) => x.inotify)), inotifyWatches: Math.max(...fdsW.map((x) => x.watches)),
        agents: agentRss.length ? { count: agentRss[agentRss.length - 1].count, rssAvgMb: mb(avg(agentRss.map((x) => x.avg))) } : null,
        tmuxServerRssMb: tmuxRss.length ? mb(avg(tmuxRss.map((x) => x.total))) : null } : null,
      budget: { lagP99Ms: BUDGET_LAG_P99_MS, pass: last.run ? last.run.p99 < BUDGET_LAG_P99_MS : false },
    };
    fs.writeFileSync(path.join(o.out, label + ".json"), JSON.stringify(res, null, 2) + "\n");
    fs.writeFileSync(path.join(o.out, label + ".md"), summary(res));
    process.stdout.write(summary(res));
    log("wrote " + path.join(o.out, label + ".json") + " and .md");
  } catch (e) {
    log("load test failed: " + (e && e.stack || e) + (s ? "\n" + s.output() : ""));
    process.exitCode = 1;
  } finally { await finish(); }
}
function cpuTimes() { let idle = 0, all = 0; for (const c of os.cpus()) { idle += c.times.idle; all += c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq; } return { idle, all }; }
function log(s) { process.stderr.write("[load] " + s + "\n"); }
function summary(r) {
  const L = r.server.lag, l = r.latencyMs;
  return [
    "## " + r.label, "",
    r.platform + " " + r.arch + ", node " + r.node + ", " + r.cpus + " CPUs, " + r.totalMemMb + " MB; tmux " + (r.tmux ? "on" : "off") + "; " + r.running + " of " + r.config.terminals + " terminals running (cap " + r.config.cap + (r.refused ? ", " + r.refused + " refused" : "") + "), " + r.config.clients + " clients, " + r.config.seconds + " s" + (r.config.idle ? ", agents idle" : ", agents busy " + r.config.busyMs / 1000 + " s / idle " + r.config.idleMs / 1000 + " s at " + r.config.lines + " lines/s, " + r.config.fps + " redraws/s"),
    "",
    "| measure | value |", "|---|---|",
    "| event-loop delay p50 / p99 / max | " + L.p50 + " / " + L.p99 + " / " + L.max + " ms (worst one-second p99 " + L.worstSecondP99 + " ms) |",
    "| budget: p99 under " + r.budget.lagP99Ms + " ms | " + (r.budget.pass ? "pass" : "FAIL") + " |",
    "| output to client frame p50 / p99 / max | " + l.p50 + " / " + l.p99 + " / " + l.max + " ms (" + l.n + " samples) |",
    "| server RSS baseline / avg / max | " + r.server.baselineRssMb + " / " + r.server.rssAvgMb + " / " + r.server.rssMaxMb + " MB (" + r.server.perTerminalRssMb + " MB per running terminal) |",
    "| server CPU avg / max (one core = 100) | " + r.server.cpuAvgPct + " / " + r.server.cpuMaxPct + " % |",
    "| whole machine CPU avg / max (all cores = 100) | " + r.machineCpuPct.avg + " / " + r.machineCpuPct.max + " % |",
    ...(r.linux ? ["| fds / inotify instances / watches (max) | " + r.linux.fdMax + " / " + r.linux.inotifyInstances + " / " + r.linux.inotifyWatches + " |",
      ...(r.linux.agents ? ["| fake agents (not claude): count / RSS avg | " + r.linux.agents.count + " / " + r.linux.agents.rssAvgMb + " MB |"] : []),
      ...(r.linux.tmuxServerRssMb != null ? ["| tmux server RSS | " + r.linux.tmuxServerRssMb + " MB |"] : [])] : []),
    "",
  ].join("\n");
}
main();
