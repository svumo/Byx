// Server usage: the pure arithmetic between two samples (src/sysstats/types.ts). No I/O here: the sampler (sampler.ts) hands in two readings and gets the page's numbers back.
// Counters from /proc are cumulative, so every figure is a difference between two readings divided by the time between them. A counter that went backwards (a
// reset, a CPU taken offline) gives null rather than a nonsense number, and a rate never goes below 0.
import { ptyMembers } from "../platform/posix-kill.ts";
import type { CgCounters, CpuTicks, MinutePoint, PsiKind, PsiLine, RawCheap, RawFull, RawProc, SliceUsage, Snapshot, TermUsage, TopProc, HostInfo } from "./types.ts";

/** Clock ticks per second of /proc/<pid>/stat and /proc/stat (USER_HZ). 100 on every Linux build Byx runs on; a test or another OS can give its own. */
export const USER_HZ = 100;
/** A Byx agent's own cgroup (systemd-run --scope under byx-terminals.slice). */
export const AGENT_SCOPE = /byx-agent-.*\.scope$/;

const r1 = (v: number): number => Math.round(v * 10) / 10;
const KEYS = ["user", "nice", "system", "idle", "iowait", "irq", "softirq", "steal"] as const;

/** CPU use between two readings of one cpu line, in percent of that line (all cores for "cpu", one core for "cpuN"). busy leaves out idle and iowait;
 *  iowait and steal are given on their own. null when a counter went backwards or no time passed. */
export function cpuPct(prev: CpuTicks, cur: CpuTicks): { pct: number; iowait: number; steal: number } | null {
  let total = 0;
  for (const k of KEYS) { const d = cur[k] - prev[k]; if (!(d >= 0)) return null; total += d; }
  if (total <= 0) return null;
  const idle = cur.idle - prev.idle, io = cur.iowait - prev.iowait, steal = cur.steal - prev.steal;
  return { pct: r1(((total - idle - io) / total) * 100), iowait: r1((io / total) * 100), steal: r1((steal / total) * 100) };
}

/** Per-core use. Every core is null when the core count changed between the readings (a CPU brought online or taken off), since the lines no longer pair up. */
export function corePct(prev: CpuTicks[] | null, cur: CpuTicks[]): (number | null)[] {
  if (!prev || prev.length !== cur.length) return cur.map(() => null);
  return cur.map((c, i) => { const p = prev[i]; const r = p ? cpuPct(p, c) : null; return r ? r.pct : null; });
}

/** A process's identity across samples: a pid can be reused, its start time with it cannot. */
export const procKey = (p: { pid: number; start: number }): string => p.pid + ":" + p.start;

/** Each process's CPU since the previous walk (100 = one core), and the ticks to keep for the next one. The kept map holds only the processes seen now, so it
 *  never grows. A process new since the last walk (or a reused pid) is null, not a jump. */
export function procPct(prev: Map<string, number> | null, rows: RawProc[], dtS: number, hz: number = USER_HZ): { cpu: Map<string, number | null>; ticks: Map<string, number> } {
  const cpu = new Map<string, number | null>(), ticks = new Map<string, number>();
  for (const r of rows) {
    const k = procKey(r), before = prev ? prev.get(k) : undefined; ticks.set(k, r.ticks);
    const d = before === undefined ? -1 : r.ticks - before;
    cpu.set(k, d >= 0 && dtS > 0 ? r1((d / hz / dtS) * 100) : null);
  }
  return { cpu, ticks };
}

/** A per-second rate from two readings of a cumulative counter; never below 0 (a counter that was reset gives 0 for that interval). */
export const rate = (prev: number, cur: number, dtS: number): number => (dtS > 0 && cur > prev ? Math.round((cur - prev) / dtS) : 0);

/** How busy a disk was, in percent of the interval: the growth of its io_ticks (ms spent doing I/O) over the time between the readings. */
export const diskUtil = (prevMs: number, curMs: number, dtMs: number): number => (dtMs > 0 && curMs > prevMs ? Math.min(100, r1(((curMs - prevMs) / dtMs) * 100)) : 0);

/** The processes the page lists: the top n by CPU and the top n by memory, together (at most 2n rows), by CPU first. */
export function topProcs(rows: TopProc[], n: number = 15): TopProc[] {
  const byCpu = [...rows].sort((a, b) => b.cpu - a.cpu || b.rss - a.rss).slice(0, n), byRss = [...rows].sort((a, b) => b.rss - a.rss).slice(0, n);
  const seen = new Set<number>(), out: TopProc[] = [];
  for (const r of [...byCpu, ...byRss]) if (!seen.has(r.pid)) { seen.add(r.pid); out.push(r); }
  return out.sort((a, b) => b.cpu - a.cpu || b.rss - a.rss);
}

/** A terminal as the sampler gets it from TERMS.list() (only these fields are read). */
export interface TermRow { id: string; name?: string | null; account?: string | null; pid?: number | null; live?: boolean }

/** What Byx's own terminals use. A terminal in a scope of its own (byx-agent-*.scope, found with cgroupOf) is measured by that cgroup: memory.current and
 *  memory.max, and the growth of cpu.stat usage_usec since the last sample (prevUsec, by terminal id). Any other terminal is the sum of its processes in the walk:
 *  its PTY's group, its tty and its descendants (ptyMembers, the same rule Stop uses). termOf maps each of those pids to its terminal's id, for the process list. */
export function terminalUsage(terms: TermRow[], procs: RawProc[], procCpu: Map<string, number | null>, prevUsec: Map<string, number> | null, cgroupOf: (pid: number) => string | null, cg: (path: string) => CgCounters | null, dtS: number): { usage: TermUsage[]; usec: Map<string, number>; termOf: Map<number, string> } {
  const usage: TermUsage[] = [], usec = new Map<string, number>(), termOf = new Map<number, string>();
  for (const t of terms) {
    if (!t || !t.live || !t.pid || t.pid <= 0) continue;
    const members = ptyMembers(procs, t.pid);
    for (const m of members) if (!termOf.has(m.pid)) termOf.set(m.pid, t.id);
    const base = { id: t.id, name: t.name ?? null, account: t.account ?? null, procs: members.length };
    const scope = cgroupOf(t.pid), c = scope && AGENT_SCOPE.test(scope) ? cg(scope) : null;
    if (c) {
      let cpu: number | null = null;
      if (c.cpuUsec !== null) { usec.set(t.id, c.cpuUsec); const p = prevUsec ? prevUsec.get(t.id) : undefined; if (p !== undefined && c.cpuUsec >= p && dtS > 0) cpu = r1(((c.cpuUsec - p) / 1e6 / dtS) * 100); }
      usage.push({ ...base, cpu, rss: c.current, memMax: c.max });
      continue;
    }
    let cpu: number | null = null, rss = 0;
    for (const m of members) { const v = procCpu.get(procKey(m)); if (typeof v === "number") cpu = r1((cpu || 0) + v); rss += m.rss > 0 ? m.rss : 0; }
    usage.push({ ...base, cpu, rss: members.length ? rss : null, memMax: null });
  }
  return { usage, usec, termOf };
}

const tri = (l: PsiLine | null): [number, number, number] | null => (l ? [l.avg10, l.avg60, l.avg300] : null);
const some = (k: PsiKind | undefined): [number, number, number] | null => (k ? tri(k.some) : null);
const full = (k: PsiKind | undefined): [number, number, number] | null => (k ? tri(k.full) : null);

/** CPU of a cgroup between two readings (100 = one core), from cpu.stat usage_usec. */
const cgCpu = (prev: CgCounters | null | undefined, cur: CgCounters | null, dtS: number): number | null =>
  prev && cur && prev.cpuUsec !== null && cur.cpuUsec !== null && cur.cpuUsec >= prev.cpuUsec && dtS > 0 ? r1(((cur.cpuUsec - prev.cpuUsec) / 1e6 / dtS) * 100) : null;

function sliceOf(prev: CgCounters | null | undefined, cur: CgCounters | null, dtS: number): SliceUsage | null {
  if (!cur) return null;
  return { current: cur.current, peak: cur.peak, high: cur.high, max: cur.max, swap: cur.swap, events: { ...cur.events }, cpu: cgCpu(prev, cur, dtS), psiMem: cur.psiMem10, psiCpu: cur.psiCpu10 };
}

/** Disk and network rates between two readings, matched by device and interface name (one that is new since the last reading counts from 0). */
function ioRates(prev: RawCheap | null, cur: RawCheap, dtS: number) {
  const pd = new Map((prev ? prev.disks : []).map((d) => [d.dev, d])), pn = new Map((prev ? prev.net : []).map((n) => [n.name, n]));
  const diskIo = cur.disks.map((d) => { const p = pd.get(d.dev); return p ? { dev: d.dev, rBps: rate(p.readSectors, d.readSectors, dtS) * 512, wBps: rate(p.writeSectors, d.writeSectors, dtS) * 512, util: diskUtil(p.ioMs, d.ioMs, dtS * 1000) } : { dev: d.dev, rBps: 0, wBps: 0, util: 0 }; });
  const ifaces = cur.net.map((n) => { const p = pn.get(n.name); return { name: n.name, rxBps: p ? rate(p.rxBytes, n.rxBytes, dtS) : 0, txBps: p ? rate(p.txBytes, n.txBytes, dtS) : 0, errs: n.rxErrs + n.txErrs, drops: n.rxDrop + n.txDrop }; });
  const total = ifaces.reduce((a, i) => ({ rxBps: a.rxBps + i.rxBps, txBps: a.txBps + i.txBps }), { rxBps: 0, txBps: 0 });
  return { diskIo, net: { total, ifaces } };
}
const memOf = (c: RawCheap) => ({ total: c.mem.total, avail: c.mem.avail, used: Math.max(0, c.mem.total - c.mem.avail), buffers: c.mem.buffers, cached: c.mem.cached, swapTotal: c.mem.swapTotal, swapUsed: Math.max(0, c.mem.swapTotal - c.mem.swapFree) });

/** What the sampler keeps between two full samples. */
export interface SnapState { procTicks: Map<string, number> | null; termUsec: Map<string, number> | null }
export interface SnapCtx { host: HostInfo; terminals: TermRow[]; selfPid: number; hz?: number; top?: number }

/** One live snapshot from two full readings (prev null: the first one, so CPU figures are null and rates 0), and the state to keep for the next. */
export function toSnapshot(prev: RawFull | null, cur: RawFull, state: SnapState, ctx: SnapCtx): { snapshot: Snapshot; state: SnapState } {
  const dtS = prev ? (cur.t - prev.t) / 1000 : 0, hz = ctx.hz || USER_HZ;
  const c = prev ? cpuPct(prev.cpu, cur.cpu) : null;
  const { cpu: procCpu, ticks } = procPct(prev ? state.procTicks : null, cur.procs, dtS, hz);
  const terms = terminalUsage(ctx.terminals, cur.procs, procCpu, prev ? state.termUsec : null, cur.cgroupOf, cur.cg, dtS);
  const rows: TopProc[] = cur.procs.map((p) => ({ pid: p.pid, comm: p.comm, user: p.user, cpu: procCpu.get(procKey(p)) ?? 0, rss: p.rss, state: p.state, term: terms.termOf.get(p.pid) ?? null }));
  const me = cur.procs.find((p) => p.pid === ctx.selfPid);
  const psi = cur.psi ? { cpu: { some: some(cur.psi.cpu) }, memory: { some: some(cur.psi.memory), full: full(cur.psi.memory) }, io: { some: some(cur.psi.io), full: full(cur.psi.io) } } : null;
  const snapshot: Snapshot = {
    t: cur.t,
    host: { ...ctx.host, uptimeS: cur.uptimeS },
    cpu: { pct: c ? c.pct : null, iowait: c ? c.iowait : null, steal: c ? c.steal : null, cores: corePct(prev ? prev.cores : null, cur.cores) },
    load: cur.load,
    mem: memOf(cur),
    psi,
    disks: cur.mounts.map((m) => ({ mount: m.mount, fs: m.fs, total: m.total, used: m.used, avail: m.avail, inodesPct: m.inodes > 0 ? r1(((m.inodes - m.inodesFree) / m.inodes) * 100) : null })),
    ...ioRates(prev, cur, dtS),
    procs: { count: cur.procs.length, running: cur.procs.filter((p) => p.state === "R").length, top: topProcs(rows, ctx.top || 15) },
    self: { cpu: me ? (procCpu.get(procKey(me)) ?? null) : null, rss: me ? me.rss : 0 },
    terminals: terms.usage,
    slice: sliceOf(prev ? prev.slice : null, cur.slice, dtS),
  };
  return { snapshot, state: { procTicks: ticks, termUsec: terms.usec } };
}

/** One point of the hour ring from two cheap readings a minute apart: the counters are cumulative, so these are averages over the whole minute. PSI is the kernel's
 *  own 60 s average. prev null (the first minute after start): no CPU or rates yet. */
export function toMinute(prev: RawCheap | null, cur: RawCheap): MinutePoint {
  const dtS = prev ? (cur.t - prev.t) / 1000 : 0, c = prev ? cpuPct(prev.cpu, cur.cpu) : null, io = ioRates(prev, cur, dtS), m = memOf(cur);
  const avg60 = (k: PsiKind | undefined): number | null => (k && k.some ? k.some.avg60 : null);
  return {
    t: cur.t, cpu: c ? c.pct : null, iowait: c ? c.iowait : null, load1: cur.load ? cur.load[0] : null, memUsed: m.used, swapUsed: m.swapUsed,
    psiCpu: cur.psi ? avg60(cur.psi.cpu) : null, psiMem: cur.psi ? avg60(cur.psi.memory) : null, psiIo: cur.psi ? avg60(cur.psi.io) : null,
    rxBps: io.net.total.rxBps, txBps: io.net.total.txBps, rBps: io.diskIo.reduce((a, d) => a + d.rBps, 0), wBps: io.diskIo.reduce((a, d) => a + d.wBps, 0),
    sliceMem: cur.slice ? cur.slice.current : null, sliceCpu: prev ? cgCpu(prev.slice, cur.slice, dtS) : null,
  };
}
