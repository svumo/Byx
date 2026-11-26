// The Server usage view's shapes: what a reader gives (raw counters), what the sampler turns them into (Snapshot, MinutePoint), and what the page gets.
// One reader per operating system (linux.ts first; macOS and Windows later) implements SysReader; caps says what it can give, and the page hides the rest.
// Rules: a reader only reads (Linux: /proc, /sys/fs/cgroup, statfs; no child process), and never a process's cmdline or environ (they can hold secrets):
// a process is shipped as its program name (comm) and user only, which any local user can already see with ps.
// Units: sizes in bytes, rates per second, CPU in percent (100 = one core for a process, 100 = the whole machine for cpu.pct), times in ms since the epoch.

/** What this machine's reader can give. A false member hides that section of the page. */
export interface Caps {
  /** per-core CPU */
  cores: boolean;
  load: boolean;
  /** pressure stall information (/proc/pressure) */
  psi: boolean;
  /** macOS memorystatus level instead of PSI */
  memPressureLevel: boolean;
  disks: boolean;
  diskIo: boolean;
  net: boolean;
  /** the process list covers every user (false: hidepid, or an OS that shows only ours) */
  allProcs: boolean;
  /** byx-terminals.slice and the per-agent scopes */
  slice: boolean;
}

// ---------------------------------------------------------------------------------------------------- raw counters (what a reader returns)
/** One /proc/stat cpu line in clock ticks (Linux), or the os.cpus() times (other OSes). */
export interface CpuTicks { user: number; nice: number; system: number; idle: number; iowait: number; irq: number; softirq: number; steal: number }
export interface PsiLine { avg10: number; avg60: number; avg300: number; total: number }
export interface PsiKind { some: PsiLine | null; full: PsiLine | null }
export interface NetCounters { name: string; rxBytes: number; txBytes: number; rxErrs: number; txErrs: number; rxDrop: number; txDrop: number }
export interface DiskCounters { dev: string; readSectors: number; writeSectors: number; ioMs: number }
export interface MountUsage { mount: string; fs: string; dev: string; total: number; used: number; avail: number; inodes: number; inodesFree: number }
/** A cgroup's counters (cgroup v2 files). max/high are null for "max" (no limit). */
export interface CgCounters { current: number | null; peak: number | null; high: number | null; max: number | null; swap: number | null; events: Record<string, number>; cpuUsec: number | null; psiMem10: number | null; psiCpu10: number | null }
/** One process from the walk. Never holds the command line. */
export interface RawProc {
  pid: number; ppid: number; pgid: number; uid: number; user: string; comm: string; state: string;
  /** tty_nr as text, "" when none (compare only within one walk, like ProcRow.tty) */
  tty: string;
  /** utime + stime, clock ticks */
  ticks: number;
  /** start time in clock ticks since boot: with pid, the process's identity across samples */
  start: number;
  rss: number;
}
export interface RawCheap {
  t: number;
  cpu: CpuTicks;
  cores: CpuTicks[];
  load: [number, number, number] | null;
  mem: { total: number; avail: number; free: number; buffers: number; cached: number; swapTotal: number; swapFree: number };
  psi: { cpu: PsiKind; memory: PsiKind; io: PsiKind } | null;
  net: NetCounters[];
  disks: DiskCounters[];
  uptimeS: number;
  slice: CgCounters | null;
}
export interface RawFull extends RawCheap {
  procs: RawProc[];
  mounts: MountUsage[];
  /** the cgroup path (under the cgroup root) of each pid asked for, null when unknown */
  cgroupOf: (pid: number) => string | null;
  /** counters of a cgroup path as cgroupOf gives it */
  cg: (path: string) => CgCounters | null;
}
export interface HostInfo { name: string; kernel: string; cores: number; model: string }

/** One operating system's reader. Methods may return a Promise so a reader that has to ask a program (macOS, Windows) fits too. */
export interface SysReader {
  readonly caps: Caps;
  host(): HostInfo;
  /** the counters for the always-on minute tick: no process walk, no statfs */
  cheap(): RawCheap | Promise<RawCheap>;
  /** cheap() plus the process walk, mount usage and cgroup lookups, for the live 5 s tick */
  full(): RawFull | Promise<RawFull>;
}

// ---------------------------------------------------------------------------------------------------- what the page gets
export interface TopProc { pid: number; comm: string; user: string; cpu: number; rss: number; state: string; /** the Byx terminal id it belongs to */ term: string | null }
export interface TermUsage { id: string; name: string | null; account: string | null; cpu: number | null; rss: number | null; procs: number; memMax: number | null }
export interface SliceUsage { current: number | null; peak: number | null; high: number | null; max: number | null; swap: number | null; events: Record<string, number>; cpu: number | null; psiMem: number | null; psiCpu: number | null }
export interface Snapshot {
  t: number;
  host: HostInfo & { uptimeS: number };
  /** null on the first sample (no previous counters to compare with) or when a counter went backwards */
  cpu: { pct: number | null; iowait: number | null; steal: number | null; cores: (number | null)[] };
  load: [number, number, number] | null;
  mem: { total: number; avail: number; used: number; buffers: number; cached: number; swapTotal: number; swapUsed: number };
  psi: { cpu: { some: [number, number, number] | null }; memory: { some: [number, number, number] | null; full: [number, number, number] | null }; io: { some: [number, number, number] | null; full: [number, number, number] | null } } | null;
  disks: { mount: string; fs: string; total: number; used: number; avail: number; inodesPct: number | null }[];
  diskIo: { dev: string; rBps: number; wBps: number; util: number }[];
  net: { total: { rxBps: number; txBps: number }; ifaces: { name: string; rxBps: number; txBps: number; errs: number; drops: number }[] };
  procs: { count: number; running: number; top: TopProc[] };
  self: { cpu: number | null; rss: number };
  terminals: TermUsage[];
  slice: SliceUsage | null;
}
/** One minute of the hour ring: averages over the whole minute (the counters are cumulative). null where not known. */
export interface MinutePoint {
  t: number; cpu: number | null; iowait: number | null; load1: number | null; memUsed: number; swapUsed: number;
  psiCpu: number | null; psiMem: number | null; psiIo: number | null;
  rxBps: number; txBps: number; rBps: number; wBps: number;
  sliceMem: number | null; sliceCpu: number | null;
}
/** one live point of the GET history: only what the 5 minute chart draws (the full current snapshot comes in `snapshot`) */
export interface LivePoint { t: number; cpu: { pct: number | null } | null }
/** GET /api/v2/server-usage */
export interface UsageReply { ok: true; supported: boolean; caps: Caps | null; now: number; snapshot: Snapshot | null; history: { minute: MinutePoint[]; live: LivePoint[] } }
