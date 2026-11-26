// Linux's SysReader for the Server usage view: everything comes from /proc, /sys and /sys/fs/cgroup with synchronous file reads, plus statfs for the disks.
// It never starts a child process, and it never reads a process's cmdline or environ (they can hold secrets): a process is its stat line and the Uid line of status.
//   cheap()   /proc/stat (cpu and every cpuN), meminfo, loadavg, uptime, /proc/pressure/{cpu,memory,io}, /proc/net/dev, /proc/diskstats, byx-terminals.slice's counters
//   full()    cheap() plus the process walk, the mounts' usage (statfs) and cgroupOf / cg for the terminals' scopes
//   host()    the host name, kernel, core count and CPU model, read once
// makeLinuxReader(o) takes fake roots, a fake statfs, a fake fs and our own pid, so the tests can run anywhere. A missing or unreadable file never throws:
// the reader gives null, an empty list or zeroes for it instead.
import nodeFs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Caps, CgCounters, CpuTicks, DiskCounters, HostInfo, MountUsage, NetCounters, PsiKind, PsiLine, RawCheap, RawFull, RawProc, SysReader } from "./types.ts";

/** The few fs calls the reader makes, so a test can wrap them (and see every path that is opened). */
export interface ReaderFs {
  readFileSync(p: string, enc: "utf8"): string;
  readdirSync(p: string): string[];
  existsSync(p: string): boolean;
}
/** What statfs gives (fs.statfsSync's fields the reader uses). */
export interface StatFs { bsize: number; blocks: number; bfree: number; bavail: number; files: number; ffree: number }

export interface LinuxReaderOpts {
  /** the proc file system (default /proc) */
  proc?: string;
  /** the cgroup v2 file system (default /sys/fs/cgroup) */
  cgroup?: string;
  /** sysfs (default /sys): /sys/block tells a whole disk from a partition */
  sys?: string;
  statfs?: (p: string) => StatFs;
  /** where user names come from (default /etc/passwd) */
  passwd?: string;
  /** our own pid (default process.pid): its cgroup finds byx-terminals.slice, and its mounts file lists the mounts */
  self?: number;
  /** our own uid (default process.getuid()): the walk uses it to tell whether hidepid hides other users' processes */
  uid?: number | null;
  now?: () => number;
  fs?: ReaderFs;
  /** bytes per page for the stat rss field (default: worked out once from our own statm and VmRSS, else 4096) */
  pageSize?: number;
}

/** The SysReader, plus the single counter reads that scripts/stress/run.js uses on their own. */
export interface LinuxReader extends SysReader {
  cheap(): RawCheap;
  full(): RawFull;
  read: {
    stat(): { cpu: CpuTicks; cores: CpuTicks[] } | null;
    meminfo(): RawCheap["mem"];
    loadavg(): [number, number, number] | null;
    uptime(): number;
    psi(): RawCheap["psi"];
    netDev(): NetCounters[];
    diskstats(): DiskCounters[];
    mounts(): MountUsage[];
    procWalk(): RawProc[];
    cgroupOf(pid: number): string | null;
    cg(p: string): CgCounters | null;
    slicePath(): string | null;
  };
}

const USERS_MS = 5 * 60 * 1000;      // how long the /etc/passwd names are kept before they are read again
const MAX_MOUNTS = 12;
// The local, disk-backed file systems whose usage is shown. Anything else is left out: pseudo file systems (tmpfs, proc, cgroup2 ...), network ones (nfs, cifs, 9p ...)
// and fuse ones, so statfs is never called on a mount a dead server could block. overlay is kept only on "/" (a container's root).
const DISK_FS = new Set(["ext2", "ext3", "ext4", "xfs", "btrfs", "zfs", "f2fs", "bcachefs", "jfs", "reiserfs", "vfat", "exfat", "ntfs", "ntfs3", "hfsplus"]);
const HIDDEN_UNDER = ["/proc", "/sys", "/dev", "/run", "/snap"];
const ZERO: CpuTicks = { user: 0, nice: 0, system: 0, idle: 0, iowait: 0, irq: 0, softirq: 0, steal: 0 };

/** /proc/self/mounts writes a space, tab, newline and backslash in a path as \040, \011, \012 and \134. */
export const unescapeMount = (s: string): string => s.replace(/\\([0-7]{3})/g, (_m, o: string) => String.fromCharCode(parseInt(o, 8)));

export function makeLinuxReader(o: LinuxReaderOpts = {}): LinuxReader {
  const proc = o.proc || "/proc", cgRoot = o.cgroup || "/sys/fs/cgroup", sys = o.sys || "/sys", passwd = o.passwd || "/etc/passwd";
  const fs: ReaderFs = o.fs || nodeFs;
  const statfs = o.statfs || ((p: string) => nodeFs.statfsSync(p));
  const self = o.self !== undefined ? o.self : process.pid;
  const myUid = o.uid !== undefined ? o.uid : typeof process.getuid === "function" ? process.getuid() : null;
  const now = o.now || Date.now;
  const rd = (p: string): string | null => { try { return fs.readFileSync(p, "utf8"); } catch { return null; } };
  const exists = (p: string): boolean => { try { return fs.existsSync(p); } catch { return false; } };
  const P = (...parts: string[]): string => path.join(proc, ...parts);
  const num = (s: string | undefined): number => { const n = Number(s); return Number.isFinite(n) ? n : 0; };

  // ---- /proc/stat: the "cpu" line and every "cpuN" line, in clock ticks (guest time is already inside user, so it is not added again)
  function stat(): { cpu: CpuTicks; cores: CpuTicks[] } | null {
    const s = rd(P("stat")); if (!s) return null;
    let cpu: CpuTicks | null = null; const cores: CpuTicks[] = [];
    for (const l of s.split("\n")) {
      const m = /^cpu(\d*)\s+(.*)$/.exec(l); if (!m) continue;
      const f = m[2]!.trim().split(/\s+/).map(num);
      const t: CpuTicks = { user: f[0] || 0, nice: f[1] || 0, system: f[2] || 0, idle: f[3] || 0, iowait: f[4] || 0, irq: f[5] || 0, softirq: f[6] || 0, steal: f[7] || 0 };
      if (m[1] === "") cpu = t; else cores[Number(m[1])] = t;
    }
    if (!cpu) return null;
    for (let i = 0; i < cores.length; i++) if (!cores[i]) cores[i] = { ...ZERO };      // an offline core in the middle: zeroes, so the indexes stay the core numbers
    return { cpu, cores };
  }

  // ---- /proc/meminfo, in bytes (the file says kB)
  function meminfo(): RawCheap["mem"] {
    const m: Record<string, number> = {};
    for (const l of (rd(P("meminfo")) || "").split("\n")) { const x = /^(\w+):\s+(\d+)/.exec(l); if (x) m[x[1]!] = Number(x[2]) * 1024; }
    const free = m.MemFree || 0, buffers = m.Buffers || 0, cached = m.Cached || 0;
    return { total: m.MemTotal || 0, avail: m.MemAvailable !== undefined ? m.MemAvailable : free + buffers + cached, free, buffers, cached, swapTotal: m.SwapTotal || 0, swapFree: m.SwapFree || 0 };
  }

  function loadavg(): [number, number, number] | null {
    const f = (rd(P("loadavg")) || "").trim().split(/\s+/);
    if (f.length < 3) return null;
    const v = f.slice(0, 3).map(Number); return v.every(Number.isFinite) ? [v[0]!, v[1]!, v[2]!] : null;
  }
  const uptime = (): number => num((rd(P("uptime")) || "").trim().split(/\s+/)[0]);

  // ---- pressure stall information: "some avg10=0.00 avg60=0.00 avg300=0.00 total=0" (and a "full" line). null when the kernel has PSI off.
  function psiText(s: string | null): PsiKind | null {
    if (s === null) return null;
    const k: PsiKind = { some: null, full: null };
    for (const l of s.split("\n")) {
      const m = /^(some|full) avg10=([\d.]+) avg60=([\d.]+) avg300=([\d.]+) total=(\d+)/.exec(l); if (!m) continue;
      const line: PsiLine = { avg10: Number(m[2]), avg60: Number(m[3]), avg300: Number(m[4]), total: Number(m[5]) };
      if (m[1] === "some") k.some = line; else k.full = line;
    }
    return k;
  }
  function psi(): RawCheap["psi"] {
    const cpu = psiText(rd(P("pressure", "cpu"))); if (!cpu) return null;
    const none: PsiKind = { some: null, full: null };
    return { cpu, memory: psiText(rd(P("pressure", "memory"))) || none, io: psiText(rd(P("pressure", "io"))) || none };
  }

  // ---- /proc/net/dev: one line per interface after two header lines; lo is left out
  function netDev(): NetCounters[] {
    const out: NetCounters[] = [];
    for (const l of (rd(P("net", "dev")) || "").split("\n")) {
      const i = l.indexOf(":"); if (i < 0) continue;
      const name = l.slice(0, i).trim(); if (!name || name === "lo" || name.includes("|")) continue;
      const f = l.slice(i + 1).trim().split(/\s+/).map(num); if (f.length < 12) continue;
      out.push({ name, rxBytes: f[0]!, rxErrs: f[2]!, rxDrop: f[3]!, txBytes: f[8]!, txErrs: f[10]!, txDrop: f[11]! });
    }
    return out;
  }

  // ---- /proc/diskstats: whole devices only (those with a /sys/block/<dev> folder; a partition has none), never loop or ram devices.
  // After major, minor and name: 0 reads, 2 sectors read, 4 writes, 6 sectors written, 9 the ms the device was busy (io_ticks). A sector is always 512 bytes here.
  function diskstats(): DiskCounters[] {
    const out: DiskCounters[] = [];
    for (const l of (rd(P("diskstats")) || "").split("\n")) {
      const f = l.trim().split(/\s+/); if (f.length < 14) continue;
      const dev = f[2]!; if (/^(loop|ram|zram)\d/.test(dev)) continue;      // zram is swap in memory, not disk traffic
      const blk = path.join(sys, "block", dev.replace(/\//g, "!"));      // sysfs writes a "/" in a name (cciss/c0d0) as "!"
      if (!exists(blk)) continue;
      // A stacked device (LVM, LUKS, mdraid: dm-*, md*) sits on disks that are listed too; counting both would count every write twice. Its slaves folder names them.
      let slaves: string[] = []; try { slaves = fs.readdirSync(path.join(blk, "slaves")); } catch { /* a plain disk has none, or no folder */ }
      if (slaves.length) continue;
      const g = f.slice(3).map(num);
      out.push({ dev, readSectors: g[2]!, writeSectors: g[6]!, ioMs: g[9]! });
    }
    return out;
  }

  // ---- mounts: the disk-backed ones (DISK_FS), not under /proc, /sys, /dev, /run or /snap, one per device (the first one listed: a btrfs subvolume or a bind mount
  // of the same device is the same space), at most MAX_MOUNTS. statfs gives the sizes; a mount statfs cannot read is left out.
  function mountList(): { dev: string; mount: string; fs: string; opts: string }[] {
    const out: { dev: string; mount: string; fs: string; opts: string }[] = [];
    for (const l of (rd(P(String(self), "mounts")) || "").split("\n")) {
      const f = l.split(" "); if (f.length < 4) continue;
      out.push({ dev: unescapeMount(f[0]!), mount: unescapeMount(f[1]!), fs: f[2]!, opts: f[3]! });
    }
    return out;
  }
  function mounts(): MountUsage[] {
    const out: MountUsage[] = [], seen = new Set<string>();
    for (const m of mountList()) {
      if (out.length >= MAX_MOUNTS) break;
      if (!(DISK_FS.has(m.fs) || (m.fs === "overlay" && m.mount === "/"))) continue;
      if (HIDDEN_UNDER.some((d) => m.mount === d || m.mount.startsWith(d + "/"))) continue;
      if (seen.has(m.dev)) continue;
      let s: StatFs; try { s = statfs(m.mount); } catch { continue; }
      seen.add(m.dev);
      const b = Number(s.bsize) || 0;
      out.push({ mount: m.mount, fs: m.fs, dev: m.dev, total: Number(s.blocks) * b, used: (Number(s.blocks) - Number(s.bfree)) * b, avail: Number(s.bavail) * b, inodes: Number(s.files), inodesFree: Number(s.ffree) });
    }
    return out;
  }
  // hidepid=1/2/noaccess/invisible/ptraceable on the proc mount: other users' processes are hidden or unreadable (hidepid=0 or off shows them).
  const hidepid = (): boolean => mountList().some((m) => m.fs === "proc" && /(^|,)hidepid=(?!0(,|$)|off(,|$))/.test(m.opts));

  // ---- user names from /etc/passwd (name:x:uid:...), read again after USERS_MS. A uid it does not list is shown as its number.
  let users: { at: number; map: Map<number, string> } | null = null;
  function userOf(uid: number): string {
    const t = now();
    if (!users || t - users.at > USERS_MS) {
      const map = new Map<number, string>();
      for (const l of (rd(passwd) || "").split("\n")) { const f = l.split(":"); if (f.length >= 3 && /^\d+$/.test(f[2]!) && !map.has(Number(f[2]))) map.set(Number(f[2]), f[0]!); }
      users = { at: t, map };
    }
    return users.map.get(uid) ?? String(uid);
  }

  // ---- bytes per page, for the rss field of stat: our own statm (resident pages) against our own VmRSS (kB), rounded to a size Linux uses
  let page = o.pageSize || 0;
  function pageSize(): number {
    if (page) return page;
    const pages = num((rd(P(String(self), "statm")) || "").split(" ")[1]), kb = /^VmRSS:\s+(\d+)/m.exec(rd(P(String(self), "status")) || "");
    const guess = pages > 0 && kb ? (Number(kb[1]) * 1024) / pages : 4096;
    page = [4096, 16384, 65536].reduce((a, b) => (Math.abs(b - guess) < Math.abs(a - guess) ? b : a));
    return page;
  }

  // ---- the process walk: /proc/<pid>/stat and the Uid line of /proc/<pid>/status, nothing else. The program name is between the FIRST "(" and the LAST ")"
  // (it may hold spaces and parentheses itself); field n of proc(5) after it is f[n - 3]. A process that goes away between two reads, or that cannot be read, is left out.
  // caps.allProcs: false when the proc mount has hidepid, or when some process could not be read (permission) and every one that could is ours.
  const caps: Caps = { cores: true, load: false, psi: false, memPressureLevel: false, disks: true, diskIo: true, net: true, allProcs: true, slice: false };
  function procWalk(): RawProc[] {
    let names: string[] = []; try { names = fs.readdirSync(proc); } catch { return []; }
    const out: RawProc[] = [], ps = pageSize(); let denied = 0, others = 0;
    for (const n of names) {
      if (!/^\d+$/.test(n)) continue;
      let s: string; try { s = fs.readFileSync(P(n, "stat"), "utf8"); } catch (e) { const c = (e as { code?: string }).code; if (c === "EACCES" || c === "EPERM") denied++; continue; }
      const a = s.indexOf("("), b = s.lastIndexOf(")"); if (a < 0 || b < a) continue;
      const f = s.slice(b + 2).trim().split(/\s+/); if (f.length < 22) continue;
      const u = /^Uid:\s+(\d+)/m.exec(rd(P(n, "status")) || ""); if (!u) continue;
      const uid = Number(u[1]); if (myUid !== null && uid !== myUid) others++;
      out.push({ pid: Number(n), ppid: num(f[1]), pgid: num(f[2]), uid, user: userOf(uid), comm: s.slice(a + 1, b), state: f[0]!, tty: f[4] && f[4] !== "0" ? f[4] : "",
        ticks: num(f[11]) + num(f[12]), start: num(f[19]), rss: num(f[21]) * ps });
    }
    caps.allProcs = !hidepid() && !(denied > 0 && others === 0);
    return out;
  }

  // ---- cgroups (v2): a pid's cgroup is the path of its "0::" line in /proc/<pid>/cgroup, relative to the cgroup root
  function cgroupOf(pid: number): string | null {
    if (!Number.isInteger(pid) || pid < 1) return null;
    const l = (rd(P(String(pid), "cgroup")) || "").split("\n").find((x) => x.startsWith("0::"));
    return l ? l.slice(3).trim() || "/" : null;
  }
  // A cgroup's counters. null when the folder is not there (or the path tries to leave the cgroup root). "max" in memory.high / memory.max is no limit: null.
  function cg(p: string): CgCounters | null {
    if (typeof p !== "string" || !p.startsWith("/") || p.split("/").includes("..")) return null;
    const dir = path.join(cgRoot, p); if (!exists(dir)) return null;
    const n = (f: string): number | null => { const v = (rd(path.join(dir, f)) || "").trim(); return v === "" || v === "max" ? null : Number.isFinite(Number(v)) ? Number(v) : null; };
    const events: Record<string, number> = {};
    for (const l of (rd(path.join(dir, "memory.events")) || "").split("\n")) { const [k, v] = l.trim().split(/\s+/); if (k && v !== undefined) events[k] = num(v); }
    const cpu = /^usage_usec (\d+)/m.exec(rd(path.join(dir, "cpu.stat")) || "");
    const some10 = (f: string): number | null => { const m = /^some avg10=([\d.]+)/m.exec(rd(path.join(dir, f)) || ""); return m ? Number(m[1]) : null; };
    return { current: n("memory.current"), peak: n("memory.peak"), high: n("memory.high"), max: n("memory.max"), swap: n("memory.swap.current"), events,
      cpuUsec: cpu ? Number(cpu[1]) : null, psiMem10: some10("memory.pressure"), psiCpu10: some10("cpu.pressure") };
  }
  // byx-terminals.slice: our own cgroup cut after user@<uid>.service, then the slice. systemd nests a slice by the dashes in its name, so it is
  // byx.slice/byx-terminals.slice there; a plain byx-terminals.slice right under the user manager is tried too. null when Byx does not run under a user manager or there is no slice.
  function slicePath(): string | null {
    const me = cgroupOf(self); if (!me) return null;
    const m = /^(.*?\/user@\d+\.service)(\/|$)/.exec(me); if (!m) return null;
    for (const p of [m[1] + "/byx.slice/byx-terminals.slice", m[1] + "/byx-terminals.slice"]) if (exists(path.join(cgRoot, p))) return p;
    return null;
  }

  let hostInfo: HostInfo | null = null;
  function host(): HostInfo {
    if (hostInfo) return hostInfo;
    const ci = rd(P("cpuinfo")) || "";
    const model = (/^(?:model name|Model|Hardware|cpu model)\s*:\s*(.+)$/m.exec(ci) || [])[1] || "";
    const st = stat(), procCount = (ci.match(/^processor\s*:/gm) || []).length;
    hostInfo = { name: (rd(P("sys", "kernel", "hostname")) || "").trim() || os.hostname(), kernel: (rd(P("sys", "kernel", "osrelease")) || "").trim() || os.release(),
      cores: st && st.cores.length ? st.cores.length : procCount || 1, model: model.trim() };
    return hostInfo;
  }

  function cheap(): RawCheap {
    const st = stat(), load = loadavg(), p = psi(), sp = slicePath();
    caps.load = load !== null; caps.psi = p !== null; caps.slice = sp !== null;
    return { t: now(), cpu: st ? st.cpu : { ...ZERO }, cores: st ? st.cores : [], load, mem: meminfo(), psi: p, net: netDev(), disks: diskstats(), uptimeS: uptime(), slice: sp ? cg(sp) : null };
  }
  function full(): RawFull {
    return { ...cheap(), procs: procWalk(), mounts: mounts(), cgroupOf, cg };
  }

  // What the machine can give is known before the first sample: load and PSI from their files, the slice from our cgroup, hidepid from the proc mount.
  caps.load = loadavg() !== null; caps.psi = exists(P("pressure", "cpu")); caps.slice = slicePath() !== null; caps.allProcs = !hidepid();
  return { caps, host, cheap, full, read: { stat, meminfo, loadavg, uptime, psi, netDev, diskstats, mounts, procWalk, cgroupOf, cg, slicePath } };
}
