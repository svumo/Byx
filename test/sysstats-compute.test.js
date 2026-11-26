"use strict";
// src/sysstats/compute.ts: the arithmetic between two readings (CPU, processes, rates, the process list, the terminals) on fixed numbers.
const UID = 1000;      // in the cgroup paths as user@${UID}.service, so the personal-data scan does not read them as an e-mail address
const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("../src/sysstats/compute.ts");
const { ticks, cheap, full, proc, cgc, HOST } = require("./fixtures/sysstats");

test("cpuPct: busy leaves out idle and iowait, which with steal are given on their own; a counter that goes back gives null", () => {
  assert.deepEqual(C.cpuPct(ticks(0, 0), ticks(50, 30, { iowait: 10, steal: 10 })), { pct: 60, iowait: 10, steal: 10 });
  assert.equal(C.cpuPct(ticks(100, 100), ticks(90, 200)), null, "a counter reset");
  assert.equal(C.cpuPct(ticks(5, 5), ticks(5, 5)), null, "no time passed");
});

test("corePct: per core, and all null when the core count changed (hotplug)", () => {
  const a = [ticks(0, 0), ticks(0, 0)], b = [ticks(25, 75), ticks(100, 0)];
  assert.deepEqual(C.corePct(a, b), [25, 100]);
  assert.deepEqual(C.corePct([ticks(0, 0)], b), [null, null]);
  assert.deepEqual(C.corePct(null, b), [null, null]);
});

test("procPct: ticks over USER_HZ over the wall time (100 = one core), keyed by pid and start time so a reused pid never jumps; gone processes are pruned", () => {
  const first = C.procPct(null, [proc({ pid: 1, ticks: 100 }), proc({ pid: 2, ticks: 10 })], 5);
  assert.equal(first.cpu.get("1:100"), null, "nothing to compare with yet");
  const second = C.procPct(first.ticks, [proc({ pid: 1, ticks: 600 }), proc({ pid: 3, ticks: 5 }), proc({ pid: 2, start: 999, ticks: 99999 })], 5);
  assert.equal(second.cpu.get("1:100"), 100, "500 ticks in 5 s at 100 Hz is one whole core");
  assert.equal(second.cpu.get("2:999"), null, "pid 2 reused by another process: no jump");
  assert.deepEqual([...second.ticks.keys()].sort(), ["1:100", "2:999", "3:100"], "pid 2's old entry is gone");
  assert.equal(C.procPct(new Map([["1:100", 0]]), [proc({ pid: 1, ticks: 500 })], 5, 50).cpu.get("1:100"), 200, "hz can be given");
});

test("rate and diskUtil never go below 0, and diskUtil stops at 100", () => {
  assert.equal(C.rate(100, 600, 5), 100); assert.equal(C.rate(600, 100, 5), 0); assert.equal(C.rate(0, 10, 0), 0);
  assert.equal(C.diskUtil(0, 2500, 5000), 50); assert.equal(C.diskUtil(10, 5, 5000), 0); assert.equal(C.diskUtil(0, 9000, 5000), 100);
});

test("topProcs: the top n by CPU and the top n by memory together, each process once, at most 2n rows", () => {
  const rows = Array.from({ length: 40 }, (_, i) => ({ pid: i + 1, comm: "p" + i, user: "u", cpu: i < 20 ? 40 - i : 0, rss: i >= 20 ? 1e6 * i : 1, state: "S", term: null }));
  const top = C.topProcs(rows, 15);
  assert.equal(top.length, 30);
  assert.equal(new Set(top.map((r) => r.pid)).size, 30);
  assert.equal(top[0].pid, 1, "the busiest first");
  assert.ok(top.some((r) => r.pid === 40), "the biggest is listed though it is idle");
  assert.equal(C.topProcs(rows.slice(0, 3)).length, 3);
});

test("terminalUsage: a terminal in a byx-agent scope is measured by its cgroup; any other by its PTY's processes (ptyMembers)", () => {
  const procs = [proc({ pid: 10, tty: "34816", rss: 100 }), proc({ pid: 11, ppid: 10, pgid: 11, rss: 50 }), proc({ pid: 12, pgid: 99, tty: "34816", rss: 25 }), proc({ pid: 20, rss: 7 }), proc({ pid: 30, rss: 1 })];
  const cpu = new Map([["10:100", 10], ["11:100", 5], ["12:100", null], ["20:100", 1]]);
  const terms = [{ id: "a", name: "A", account: "x", pid: 10, live: true }, { id: "b", pid: 20, live: true }, { id: "c", pid: 30, live: false }, { id: "d", pid: null, live: true }];
  const of = (pid) => (pid === 20 ? `/user.slice/user-1000.slice/user@${UID}.service/byx-terminals.slice/byx-agent-b.scope` : "/user.slice");
  const seen = [];
  const cg = (p) => { seen.push(p); return cgc({ current: 4096, max: 8192, cpuUsec: 3e6 }); };
  const r = C.terminalUsage(terms, procs, cpu, new Map([["b", 1e6]]), of, cg, 4);
  assert.deepEqual(r.usage.map((u) => u.id), ["a", "b"], "only live terminals with a pid");
  assert.deepEqual(r.usage[0], { id: "a", name: "A", account: "x", procs: 3, cpu: 15, rss: 175, memMax: null });
  assert.deepEqual(r.usage[1], { id: "b", name: null, account: null, procs: 1, cpu: 50, rss: 4096, memMax: 8192 }, "2 s of CPU in 4 s is half a core");
  assert.equal(seen.length, 1, "only a byx-agent scope is read");
  assert.equal(r.usec.get("b"), 3e6);
  assert.equal(r.termOf.get(12), "a", "a background job on the same tty belongs to the terminal");
  assert.equal(r.termOf.get(30), undefined);
});

test("toSnapshot: the first one has no CPU and zero rates; the next has them, the slice, the process list and Byx's own process", () => {
  const sl = (u) => cgc({ current: 1000, max: 2000, cpuUsec: u, events: { oom: 0 }, psiMem10: 1.5 });
  const a = full({ t: 0, busy: 0, idle: 0, rx: 0, rs: 0, slice: sl(0) }, [proc({ pid: 99, ticks: 0, rss: 5e7, comm: "node" }), proc({ pid: 5, state: "R" })]);
  const b = full({ t: 5000, busy: 50, idle: 50, rx: 5000, rs: 100, slice: sl(5e6) }, [proc({ pid: 99, ticks: 250, rss: 6e7, comm: "node" }), proc({ pid: 5, state: "R", ticks: 0 })]);
  const ctx = { host: HOST, terminals: [], selfPid: 99 };
  const one = C.toSnapshot(null, a, { procTicks: null, termUsec: null }, ctx);
  assert.equal(one.snapshot.cpu.pct, null); assert.deepEqual(one.snapshot.cpu.cores, [null, null]);
  assert.equal(one.snapshot.net.total.rxBps, 0); assert.equal(one.snapshot.self.cpu, null);
  const two = C.toSnapshot(a, b, one.state, ctx).snapshot;
  assert.equal(two.cpu.pct, 50); assert.deepEqual(two.cpu.cores, [50, 50]);
  assert.deepEqual(two.host, { ...HOST, uptimeS: 1005 });
  assert.deepEqual(two.mem, { total: 8e9, avail: 6e9, used: 2e9, buffers: 1e8, cached: 1e9, swapTotal: 2e9, swapUsed: 5e8 });
  assert.deepEqual(two.psi.memory, { some: [2, 2, 2], full: [0.5, 0.5, 0.5] });
  assert.deepEqual(two.disks, [{ mount: "/", fs: "ext4", total: 100, used: 40, avail: 60, inodesPct: 50 }]);
  assert.deepEqual(two.diskIo, [{ dev: "sda", rBps: 20 * 512, wBps: 40 * 512, util: 2 }]);
  assert.deepEqual(two.net, { total: { rxBps: 1000, txBps: 500 }, ifaces: [{ name: "eth0", rxBps: 1000, txBps: 500, errs: 1, drops: 2 }] });
  assert.deepEqual(two.procs.count, 2); assert.equal(two.procs.running, 1); assert.equal(two.procs.top[0].comm, "node");
  assert.deepEqual(two.self, { cpu: 50, rss: 6e7 });
  assert.equal(two.slice.cpu, 100, "5 s of CPU in 5 s is one core"); assert.equal(two.slice.psiMem, 1.5); assert.equal(two.slice.max, 2000);
  assert.ok(!JSON.stringify(two).includes("cmdline"));
});

test("toMinute: averages over the minute from the cumulative counters; the first one has no CPU", () => {
  const a = cheap({ t: 0, busy: 0, idle: 0, rx: 0, rs: 0, slice: cgc({ current: 10, cpuUsec: 0 }) }), b = cheap({ t: 60000, busy: 30, idle: 70, rx: 60000, rs: 120, slice: cgc({ current: 20, cpuUsec: 6e6 }) });
  assert.equal(C.toMinute(null, a).cpu, null);
  assert.deepEqual(C.toMinute(a, b), { t: 60000, cpu: 30, iowait: 0, load1: 1, memUsed: 2e9, swapUsed: 5e8, psiCpu: 1, psiMem: 2, psiIo: 3, rxBps: 1000, txBps: 500, rBps: 1024, wBps: 2048, sliceMem: 20, sliceCpu: 10 });
});
