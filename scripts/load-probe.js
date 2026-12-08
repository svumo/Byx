"use strict";
// Loaded into the server under test by scripts/load-test.js (node --require scripts/load-probe.js server.js; never in normal use). Once a second it appends one JSON line to
// the file BYX_LOAD_PROBE names: RSS and heap, CPU since the last line (percent of one core), the event-loop delay of that second (perf_hooks.monitorEventLoopDelay
// p50/p99/max, ms), and on Linux the server's own open file descriptors and inotify instances and watches (/proc/self/fd, /proc/self/fdinfo).
// Writing <probe file>.reset starts the whole-run histogram over (the load test does that when its measuring window starts); each line carries that histogram too.
const fs = require("fs"), path = require("path"), { monitorEventLoopDelay } = require("perf_hooks");
const OUT = process.env.BYX_LOAD_PROBE;
if (OUT && /server\.js$/.test(process.argv[1] || "")) {
  // A load test killed from outside (a tool's time limit, Ctrl+C on a wrapper) never reaches its own clean-up, and its servers then ran on for hours at full
  // CPU. So the server watches the process that started it: once that is gone (the server is handed to init or a subreaper, so its parent changes) it exits.
  const PARENT = process.ppid;
  setInterval(() => { if (process.ppid !== PARENT) process.exit(0); }, 2000).unref();
  // The histogram holds the time between two of its 10 ms samples, so the lag is that less 10 ms (on Windows timers tick at about 15.6 ms, so an idle server there shows about 5.6).
  const RES = 10;
  const sec = monitorEventLoopDelay({ resolution: RES }), run = monitorEventLoopDelay({ resolution: RES }); sec.enable(); run.enable();
  let cpu = process.cpuUsage(), at = process.hrtime.bigint(), resetMark = "";
  const ms = (ns) => Math.max(0, Math.round((Number(ns) / 1e6 - RES) * 100) / 100);
  const pct = (h, p) => (h.count ? ms(h.percentile(p)) : 0);
  function fds() {
    if (process.platform !== "linux") return null;
    let fd = 0, inotify = 0, watches = 0;
    for (const n of fs.readdirSync("/proc/self/fd")) {
      fd++; let l = ""; try { l = fs.readlinkSync("/proc/self/fd/" + n); } catch { continue; }
      if (l === "anon_inode:inotify") { inotify++; try { watches += (fs.readFileSync("/proc/self/fdinfo/" + n, "utf8").match(/^inotify wd:/gm) || []).length; } catch { /* closed meanwhile */ } }
    }
    return { fd, inotify, watches };
  }
  // BYX_LOAD_PROF=1: a CPU profile of the measuring window (from the reset mark to <probe file>.stop), written to <probe file>.cpuprofile
  const PROF = process.env.BYX_LOAD_PROF === "1"; let prof = null;
  function profile(what) {
    const inspector = require("inspector");
    if (what === "start") { if (prof) return; prof = new inspector.Session(); prof.connect(); prof.post("Profiler.enable", () => prof.post("Profiler.setSamplingInterval", { interval: 500 }, () => prof.post("Profiler.start"))); return; }
    const s = prof; prof = null; s.post("Profiler.stop", (err, r) => { if (!err) fs.writeFileSync(OUT + ".cpuprofile", JSON.stringify(r.profile)); s.disconnect(); });
  }
  const iv = setInterval(() => {
    let mark = ""; try { mark = fs.readFileSync(OUT + ".reset", "utf8"); } catch { /* not yet */ }
    if (mark !== resetMark) { resetMark = mark; run.reset(); if (PROF) profile("start"); }
    if (PROF && prof && fs.existsSync(OUT + ".stop")) profile("stop");
    const now = process.hrtime.bigint(), c = process.cpuUsage(cpu), wall = Number(now - at) / 1e3; cpu = process.cpuUsage(); at = now;
    const mu = process.memoryUsage();
    const line = { t: Date.now(), rss: mu.rss, heap: mu.heapUsed, ext: mu.external, cpu: Math.round((c.user + c.system) / wall * 1000) / 10,
      lag: { p50: pct(sec, 50), p99: pct(sec, 99), max: sec.count ? ms(sec.max) : 0 }, run: { p50: pct(run, 50), p99: pct(run, 99), max: run.count ? ms(run.max) : 0, n: run.count }, fds: fds() };
    sec.reset();
    fs.appendFile(OUT, JSON.stringify(line) + "\n", () => { /* the load test is gone */ });      // (asynchronous: a slow disk must not show up as the server's own lag)
  }, 1000);
  iv.unref();
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
}
