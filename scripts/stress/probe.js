"use strict";
// Loaded into the server under test with  node --require scripts/stress/probe.js server.js  (scripts/stress/run.js does it). It changes nothing in the server:
// every BYX_STRESS_PROBE_MS (default 5000) it appends one JSON line to the file BYX_STRESS_PROBE names, with
//   win: event-loop delay over that window (perf_hooks.monitorEventLoopDelay at 1 ms resolution; p50/p99/max/mean in ms, the timer's own 1 ms included)
//   all: the same since the start or the last reset (a file <probe>.reset makes the probe start "all" again, and is removed)
//   cpu: the server's CPU over the window, as a fraction of one core; elu: event-loop utilisation; rss, heapUsed, heapTotal, external, arrayBuffers (bytes)
//   fds: open file descriptors (Linux)
// Nothing happens when BYX_STRESS_PROBE is unset.
const fs = require("fs");
const { monitorEventLoopDelay, performance } = require("perf_hooks");
const out = process.env.BYX_STRESS_PROBE;
if (out) {
  const every = Math.max(500, Number(process.env.BYX_STRESS_PROBE_MS) || 5000);
  const win = monitorEventLoopDelay({ resolution: 1 }), all = monitorEventLoopDelay({ resolution: 1 });
  win.enable(); all.enable();
  const ms = (ns) => (Number.isFinite(ns) ? Math.round(ns / 1e4) / 100 : null);
  const h = (x) => ({ p50: ms(x.percentile(50)), p99: ms(x.percentile(99)), max: ms(x.max), mean: ms(x.mean), n: x.count });
  let cpu = process.cpuUsage(), elu = performance.eventLoopUtilization(), t0 = Date.now();
  const fds = () => { if (process.platform !== "linux") return null; try { return fs.readdirSync("/proc/self/fd").length; } catch { return null; } };
  setInterval(() => {
    let reset = false; try { fs.unlinkSync(out + ".reset"); reset = true; } catch { /* no reset asked */ }
    const now = Date.now(), c = process.cpuUsage(cpu), e = performance.eventLoopUtilization(elu), mu = process.memoryUsage();
    const line = { t: now, pid: process.pid, win: h(win), all: h(all), cpu: Math.round((c.user + c.system) / 10 / (now - t0)) / 100, elu: Math.round(e.utilization * 1000) / 1000,
      rss: mu.rss, heapUsed: mu.heapUsed, heapTotal: mu.heapTotal, external: mu.external, arrayBuffers: mu.arrayBuffers, fds: fds() };
    try { fs.appendFileSync(out, JSON.stringify(line) + "\n"); } catch { /* the folder is gone */ }
    win.reset(); if (reset) all.reset();
    cpu = process.cpuUsage(); elu = performance.eventLoopUtilization(); t0 = now;
  }, every).unref();
}
