// macOS: what only macOS has, on top of what every Unix-like shares (posix.ts). There is no /proc, so the process table comes from one `ps` call.
// Every program is run by its absolute path with execFile and an argument array (no shell), with a scrubbed environment (child-env.js) plus LC_ALL=C and TZ=UTC
// for ps, so its dates and columns are the same whatever the person's locale.
//   procStartTime       `ps -o uid=,lstart= -p <pid>` turned into epoch seconds. Claude Code writes `procStart` on macOS as the text of `ps -o lstart=` run with LC_ALL=C and
//                       TZ=UTC ("Wed Nov  5 09:03:07 2026"); fromFile() turns that into the same seconds, so the two are compared as numbers (tolerance 1 s)
//   killTree            the process group when the process leads its own (zsh job control makes `claude` a group leader in Terminal.app), else the one process;
//                       SIGTERM, then SIGKILL for whatever is left after a grace period (posix-kill.ts, shared with Linux)
//   killPtyGroup        one of Byx's own terminals: the PTY's process group, every process on the same controlling terminal (a background job in a group of
//                       its own) and the descendants of the PTY's pid. macOS ps has no usable session id. Missed: a daemon that called setsid and was re-parented to launchd
//   killPtyGroupSync    the group's signals sent synchronously, for the exit path (no promise runs after process.exit)
//   killProfileHolders  the processes whose command line has " --user-data-dir=<dir>" followed by a space or the end: a string comparison, never a pattern
// makeDarwin(o) takes fake execFileSync / execFile / statSync / exists, a uid, our own pid and kill(), so the tests can run anywhere.
import cp from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import childEnv from "../../server/child-env.js";
import { makePosix } from "./posix.ts";
import { escalate as escalateWith, groupKillSync, signalWith, GRACE_MS } from "./posix-kill.ts";
import type { KillFn } from "./posix-kill.ts";
import { OTHER_USER } from "./types.ts";
import type { Env, Platform, ProcRow, StartTimeReader } from "./types.ts";

const { scrubEnv } = childEnv;
const P = path.posix;
const envOf = (env?: Env): Env => env || process.env;

export const PS = "/bin/ps";
export const OPEN = "/usr/bin/open";
export const SYSCTL = "/usr/sbin/sysctl";
const PS_TABLE = ["-axww", "-o", "pid=,ppid=,pgid=,uid=,stat=,tty=,rss=,command="];

type SyncExec = (file: string, args: string[], opts: { encoding: "utf8"; timeout: number; env: Env; maxBuffer?: number }) => string;
type AsyncExec = (file: string, args: string[], opts: { encoding: "utf8"; timeout: number; env: Env }, cb: (err: Error | null, stdout: string) => void) => unknown;
type StatFn = (p: string) => { dev: number | bigint; ino: number | bigint };

export interface DarwinOpts {
  execFileSync?: SyncExec;
  execFile?: AsyncExec;
  /** our own uid (default process.getuid()); null skips the owner check */
  uid?: number | null;
  /** our own pid (default process.pid): never signalled, and neither is its process group */
  self?: number;
  kill?: KillFn;
  sleep?: (ms: number) => Promise<void>;
  /** how often the grace period looks whether everything has gone */
  pollMs?: number;
  /** stat for the case-folding check (a test passes fake inodes); passing one turns the check on off macOS too */
  statSync?: StatFn;
  /** does this file exist? (tailscaleBin) */
  exists?: (p: string) => boolean;
  /** the folder the case-folding check looks at (default the home folder) */
  home?: string;
  /** skip the check: this is the answer */
  foldsCase?: boolean;
}

const validPid = (pid: unknown): pid is number => Number.isInteger(pid) && (pid as number) > 1 && (pid as number) <= 99998;      // macOS PID_MAX is 99999

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LSTART = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) {1,2}(\d{1,2}) (\d\d):(\d\d):(\d\d) (\d{4})$/;
/** `ps -o lstart=` text, read as UTC ("Wed Nov  5 09:03:07 2026"), to epoch seconds as a digit string; null for anything else (a strict match, never Date.parse). */
export function parseLstart(s: unknown): string | null {
  const m = LSTART.exec(String(s == null ? "" : s).trim()); if (!m) return null;
  const mon = MONTHS.indexOf(m[2]!), day = Number(m[3]), h = Number(m[4]), mi = Number(m[5]), se = Number(m[6]), y = Number(m[7]);
  if (day < 1 || day > 31 || h > 23 || mi > 59 || se > 60) return null;
  const ms = Date.UTC(y, mon, day, h, mi, se), d = new Date(ms);
  if (d.getUTCDate() !== day || d.getUTCMonth() !== mon || DAYS[d.getUTCDay()] !== m[1]) return null;      // no Feb 31st, and the weekday must agree
  return ms >= 0 ? String(Math.floor(ms / 1000)) : null;
}

/** The rows of `ps -axww -o pid=,ppid=,pgid=,uid=,stat=,tty=,rss=,command=`. The command is the last column and keeps its spaces; a tty of "??" (none) becomes "". */
export function parseTable(out: string): ProcRow[] {
  const rows: ProcRow[] = [];
  for (const line of String(out || "").split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\d+)(?: (.*))?$/.exec(line.replace(/\r$/, "")); if (!m) continue;
    const tty = m[6] === "??" || m[6] === "?" ? "" : m[6]!;
    rows.push({ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), uid: Number(m[4]), stat: m[5]!, tty, rss: Number(m[7]), command: m[8] || "" });
  }
  return rows;
}

// Swap the case of every letter: the same folder under another spelling, to see whether the file system ignores case.
const swapCase = (s: string): string => s.replace(/[A-Za-z]/g, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()));
/** The file system that holds `dir` ignores case: the other spelling is the same inode. ENOENT on it means case-sensitive; anything unclear says true (macOS's default). */
export function detectFoldsCase(dir: string, statSync: StatFn): boolean {
  const other = swapCase(dir); if (!dir || other === dir) return true;
  let a; try { a = statSync(dir); } catch { return true; }
  try { const b = statSync(other); return a.dev === b.dev && a.ino === b.ino; } catch (e) { return (e as NodeJS.ErrnoException).code !== "ENOENT"; }
}

// Does the command line hold this argument, ending at a space or the end of the line? (indexOf, so a folder is never read as a pattern)
function hasArg(command: string, arg: string): boolean {
  for (let i = command.indexOf(arg); i >= 0; i = command.indexOf(arg, i + 1)) { const end = i + arg.length; if (end === command.length || command[end] === " ") return true; }
  return false;
}

export function makeDarwin(o: DarwinOpts = {}): Platform {
  const execSync: SyncExec = o.execFileSync || ((f, a, opts) => cp.execFileSync(f, a, opts) as string);
  const execAsync: AsyncExec = o.execFile || ((f, a, opts, cb) => cp.execFile(f, a, opts, (err, out) => cb(err, String(out || ""))));
  const self = (): number => (o.self !== undefined ? o.self : process.pid);
  const myUid = (): number | null => (o.uid !== undefined ? o.uid : typeof process.getuid === "function" ? process.getuid() : null);
  const kill: KillFn = o.kill || ((pid, sig) => { process.kill(pid, sig); });
  const sleep = o.sleep || ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pollMs = o.pollMs || 100;
  const exists = o.exists || ((p: string) => fs.existsSync(p));
  const psEnv = (): Env => ({ ...scrubEnv(process.env), LC_ALL: "C", TZ: "UTC" });
  const signal = signalWith(kill);

  /** Every live process (zombies skipped), or [] when ps cannot be run. */
  function table(): ProcRow[] {
    let out = ""; try { out = execSync(PS, PS_TABLE, { encoding: "utf8", timeout: 5000, env: psEnv(), maxBuffer: 32 << 20 }); } catch { return []; }
    return parseTable(out).filter((r) => !r.stat.startsWith("Z"));
  }
  const ours = (r: ProcRow): boolean => { const me = myUid(); return me === null || r.uid === me; };
  let ownPgid: number | null = null;
  // Byx's own process group (it never changes while Byx runs, so it is read once).
  function selfPgid(rows?: ProcRow[]): number | null {
    if (ownPgid !== null && o.self === undefined) return ownPgid;
    const r = (rows || table()).find((x) => x.pid === self()); if (r) ownPgid = r.pgid;
    return r ? r.pgid : null;
  }
  // The pids Byx must never signal: itself and its own process group (a group kill there would take Byx and the shell that started it down).
  const refused = (pid: number, rows?: ProcRow[]): boolean => { if (!validPid(pid) || pid === self()) return true; const g = selfPgid(rows); return g !== null && pid === g; };
  // Our own live processes that match, never Byx itself (as linux.ts: a group kill of Byx's own group is refused up front by refused()).
  function scan(rows: ProcRow[], match: (r: ProcRow) => boolean): number[] {
    const me = self();
    return rows.filter((r) => r.pid !== me && validPid(r.pid) && ours(r) && match(r)).map((r) => r.pid);
  }
  const escalate = (list: () => number[], graceMs: number): Promise<boolean> => escalateWith(list, graceMs, { kill, sleep, pollMs });

  // ps prints "<uid> <lstart>"; exit 1 (no such process) throws.
  function startOf(out: string): string | null {
    const m = /^\s*(\d+)\s+(.+?)\s*$/.exec(String(out || "")); if (!m) return null;
    const me = myUid(); if (me !== null && Number(m[1]) !== me) return OTHER_USER;
    return parseLstart(m[2]);
  }
  const startArgs = (pid: number): string[] => ["-o", "uid=,lstart=", "-p", String(pid)];
  const procStartTime: StartTimeReader = {
    sync(pid) {
      if (!validPid(pid)) return null;
      try { return startOf(execSync(PS, startArgs(pid), { encoding: "utf8", timeout: 2000, env: psEnv() })); } catch { return null; }
    },
    async(pid) {
      if (!validPid(pid)) return Promise.resolve(null);
      return new Promise((resolve) => { try { execAsync(PS, startArgs(pid), { encoding: "utf8", timeout: 2000, env: psEnv() }, (err, out) => resolve(err ? null : startOf(out))); } catch { resolve(null); } });
    },
    fromFile: parseLstart,
    tolerance: 1,      // seconds: both sides come from the kernel's start time, cut to the second and printed in UTC; one second absorbs a rounding at the boundary
    tzStep: 900,       // a whole number of quarter hours apart is a time-zone mix-up, not another process: startedAt decides (outside-sessions.js)
  };

  function killTree(pid: number, k: { graceMs?: number } = {}): Promise<boolean> {
    const rows = table();
    if (refused(pid, rows)) return Promise.resolve(false);
    const r = rows.find((x) => x.pid === pid); if (!r || !ours(r)) return Promise.resolve(false);
    const graceMs = k.graceMs != null ? k.graceMs : GRACE_MS;
    // It leads its own group: the whole group. Otherwise the group is someone else's too: the one process.
    const list = r.pgid === pid ? () => scan(table(), (x) => x.pgid === pid) : () => scan(table(), (x) => x.pid === pid);
    return escalate(list, graceMs);
  }

  // forkpty calls setsid, so the PTY's pid is its session and group id, even after that first process has gone. Members: that group, every process on the same
  // controlling terminal (found from the group once, at the start: a background job a shell put in a group of its own keeps the tty), and the descendants of pid.
  function killPtyGroup(pid: number, k: { graceMs?: number } = {}): Promise<boolean> {
    const first = table();
    if (refused(pid, first)) return Promise.resolve(false);
    const lead = first.find((x) => x.pid === pid) || first.find((x) => x.pgid === pid);
    const tty = lead && ours(lead) ? lead.tty : "";
    // The tty decides membership once, from this first table: once the terminal's processes are gone macOS hands the same /dev/ttysNNN to the next PTY
    // (a restarted chat, a Terminal.app window), whose processes must never join the list on a later poll.
    const onTty = new Set<number>(tty ? first.filter((r) => r.tty === tty).map((r) => r.pid) : []);
    const members = (rows: ProcRow[]): number[] => {
      const inTree = new Set<number>([pid]);
      for (let grew = true; grew;) { grew = false; for (const r of rows) if (!inTree.has(r.pid) && inTree.has(r.ppid)) { inTree.add(r.pid); grew = true; } }
      return scan(rows, (r) => r.pgid === pid || (onTty.has(r.pid) && r.tty === tty) || inTree.has(r.pid));
    };
    return escalate(() => members(table()), k.graceMs != null ? k.graceMs : GRACE_MS);
  }

  function killPtyGroupSync(pid: number): boolean { return refused(pid) ? false : groupKillSync(pid, kill); }

  function killProfileHolders(dir: string): Promise<void> {
    if (dir) {
      const eq = " --user-data-dir=" + dir, two = " --user-data-dir " + dir;
      for (const pid of scan(table(), (r) => hasArg(r.command, eq) || hasArg(r.command, two))) signal(pid, "SIGTERM");
    }
    return Promise.resolve();
  }

  const homeOf = (env?: Env): string => envOf(env).HOME || os.homedir();
  const foldsCase = o.foldsCase !== undefined ? o.foldsCase
    : o.statSync || process.platform === "darwin" ? detectFoldsCase(o.home || homeOf(), o.statSync || ((p) => fs.statSync(p, { bigint: true })))
    : true;      // another OS asking for macOS's answers (a test): the default, case-insensitive APFS

  return makePosix("darwin", {
    foldsCase,
    canOpenUrl: true,
    procStartTime,
    killTree,
    killPtyGroup,
    killPtyGroupSync,
    processTable: () => table().filter(ours),
    // The kernel's memory-pressure level: 1 normal, 2 warning, 4 critical (the memory watchdog refuses new chats at 4). null when it cannot be read.
    memoryPressure() {
      let out = ""; try { out = execSync(SYSCTL, ["-n", "kern.memorystatus_vm_pressure_level"], { encoding: "utf8", timeout: 2000, env: scrubEnv(process.env) }); } catch { return null; }
      const s = String(out).trim(); return /^\d{1,2}$/.test(s) ? Number(s) : null;
    },
    killProfileHolders,
    chromeCandidates: () => {
      const app = (name: string, exe: string): string[] => [P.join("/Applications", name + ".app", "Contents", "MacOS", exe), P.join(homeOf(), "Applications", name + ".app", "Contents", "MacOS", exe)];
      return [...app("Google Chrome", "Google Chrome"), ...app("Chromium", "Chromium"), ...app("Microsoft Edge", "Microsoft Edge")];
    },
    chromeArgs: () => [],
    chromeUserDataDir: (env) => { const h = homeOf(env); return h ? P.join(h, "Library", "Application Support", "Google", "Chrome") : null; },
    chromeProfileBase: (env) => P.join(homeOf(env), "Library", "Caches", "byx", "chrome-profiles"),
    tailscaleBin: (env) => envOf(env).TAILSCALE_BIN || ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale"].find((p) => exists(p)) || "tailscale",
    sshBin: (env) => envOf(env).BYX_SSH_BIN || "/usr/bin/ssh",
    // Only an http(s) address: open(1) would read a leading "-" as an option, and Byx only ever opens its own loopback setup page. false where there is no GUI (ssh).
    async openUrl(url, k) {
      if (!/^https?:\/\//i.test(String(url || ""))) return false;
      try { await k.execFile(OPEN, [url]); return true; } catch { return false; }
    },
  });
}

const darwin = makeDarwin();

export default darwin;
