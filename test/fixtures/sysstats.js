// Fixtures shared by the Server usage tests: readings as a reader gives them (src/sysstats/types.ts), built from a few numbers.
"use strict";
const ticks = (busy, idle, extra = {}) => ({ user: busy, nice: 0, system: 0, idle, iowait: 0, irq: 0, softirq: 0, steal: 0, ...extra });
const CAPS = { cores: true, load: true, psi: true, memPressureLevel: false, disks: true, diskIo: true, net: true, allProcs: true, slice: true };
const psiLine = (a) => ({ avg10: a, avg60: a, avg300: a, total: 0 });
function cheap({ t = 0, busy = 0, idle = 0, cores = 2, rx = 0, rs = 0, slice = null } = {}) {
  return {
    t, cpu: ticks(busy, idle), cores: Array.from({ length: cores }, () => ticks(busy / cores, idle / cores)), load: [1, 0.5, 0.25],
    mem: { total: 8e9, avail: 6e9, free: 5e9, buffers: 1e8, cached: 1e9, swapTotal: 2e9, swapFree: 1.5e9 },
    psi: { cpu: { some: psiLine(1), full: null }, memory: { some: psiLine(2), full: psiLine(0.5) }, io: { some: psiLine(3), full: psiLine(1) } },
    net: [{ name: "eth0", rxBytes: rx, txBytes: rx / 2, rxErrs: 1, txErrs: 0, rxDrop: 0, txDrop: 2 }],
    disks: [{ dev: "sda", readSectors: rs, writeSectors: rs * 2, ioMs: rs }], uptimeS: 1000 + t / 1000, slice,
  };
}
const proc = (p) => ({ ppid: 1, pgid: p.pid, uid: 1000, user: "byx", comm: "x", state: "S", tty: "", ticks: 0, start: 100, rss: 1000, ...p });
function full(o = {}, procs = [], cg = {}) {
  return { ...cheap(o), procs, mounts: [{ mount: "/", fs: "ext4", dev: "/dev/sda1", total: 100, used: 40, avail: 60, inodes: 10, inodesFree: 5 }],
    cgroupOf: (pid) => (cg.of ? cg.of(pid) : null), cg: (p) => (cg.counters ? cg.counters(p) : null) };
}
const cgc = (o = {}) => ({ current: null, peak: null, high: null, max: null, swap: null, events: {}, cpuUsec: null, psiMem10: null, psiCpu10: null, ...o });
const HOST = { name: "box", kernel: "6.1", cores: 2, model: "cpu" };
module.exports = { ticks, CAPS, cheap, full, proc, cgc, HOST };
