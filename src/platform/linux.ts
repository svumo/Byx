// Linux: what only Linux has, on top of what every Unix-like shares (posix.ts). Everything here reads /proc with synchronous file reads: no child process, no shell.
//   procStartTime       /proc/<pid>/stat field 22 (starttime, clock ticks since boot), exactly the string Claude Code writes as `procStart` on Linux
//   killTree            the process group when the process leads its own (forkpty and setsid make one, and so does a shell for each job), else the one process;
//                       SIGTERM, then SIGKILL for whatever is left after a grace period
//   killPtyGroup        one of Byx's own terminals: every process in the PTY's session or process group, so background jobs and MCP servers do not outlive it
//   killPtyGroupSync    the same group's signals sent synchronously, for the exit path (no promise runs after process.exit)
//   killProfileHolders  the processes whose command line has exactly --user-data-dir=<dir> (an argument compared as a whole, never a pattern)
//   processTable        every live process of ours with its group, tty and resident memory (the memory watchdog in terminals/index.ts)
//   systemReader        the Server usage view's reader (src/sysstats/linux.ts) on the same /proc root, made once
// makeLinux(o) takes a fake /proc root, uid, own pid and kill() so the tests can run anywhere.
import fs from "node:fs";
import path from "node:path";
import { makePosix } from "./posix.ts";
import { escalate as escalateWith, groupKillSync, signalWith, GRACE_MS } from "./posix-kill.ts";
import type { Signal } from "./posix-kill.ts";
import { OTHER_USER } from "./types.ts";
import { makeLinuxReader } from "../sysstats/linux.ts";
import type { SysReader } from "../sysstats/types.ts";
import type { Platform, ProcRow, StartTimeReader } from "./types.ts";

export interface LinuxOpts {
  /** the proc file system (default /proc) */
  root?: string;
  /** our own uid (default process.getuid()); null skips the owner check */
  uid?: number | null;
  /** our own pid (default process.pid): never signalled, and neither is its process group */
  self?: number;
  kill?: (pid: number, sig: Signal) => void;
  sleep?: (ms: number) => Promise<void>;
  /** how often the grace period looks whether everything has gone */
  pollMs?: number;
}

const validPid = (pid: unknown): pid is number => Number.isInteger(pid) && (pid as number) > 1 && (pid as number) <= 4194304;      // pid_max on 64-bit Linux

export function makeLinux(o: LinuxOpts = {}): Platform {
  const root = o.root || "/proc";
  const self = (): number => (o.self !== undefined ? o.self : process.pid);
  const myUid = (): number | null => (o.uid !== undefined ? o.uid : typeof process.getuid === "function" ? process.getuid() : null);
  const kill = o.kill || ((pid: number, sig: Signal) => { process.kill(pid, sig); });
  const sleep = o.sleep || ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pollMs = o.pollMs || 100;
  const read = (pid: number | string, name: string): string | null => { try { return fs.readFileSync(path.join(root, String(pid), name), "utf8"); } catch { return null; } };

  // The fields of /proc/<pid>/stat after the command name (which may itself hold spaces and parentheses, so it is cut at the LAST ")"):
  // f[0] is field 3 (state), so field n of proc(5) is f[n - 3]: 5 pgrp = f[2], 6 session = f[3], 22 starttime = f[19].
  function stat(pid: number | string): string[] | null {
    const s = read(pid, "stat"); if (!s) return null;
    const i = s.lastIndexOf(")"); if (i < 0) return null;
    const f = s.slice(i + 2).trim().split(" ");
    return f.length >= 20 ? f : null;
  }
  // The real uid (the first number of the Uid: line of /proc/<pid>/status), or null when it cannot be read.
  function uidOf(pid: number | string): number | null {
    const m = /^Uid:\s+(\d+)/m.exec(read(pid, "status") || ""); return m ? Number(m[1]) : null;
  }
  const ours = (pid: number | string): boolean => { const me = myUid(); return me === null || uidOf(pid) === me; };
  const pgidOf = (pid: number): number | null => { const f = stat(pid); return f ? Number(f[2]) : null; };
  // Every live (not zombie) process of ours that matches, never Byx itself.
  function scan(match: (pid: number, f: string[]) => boolean): number[] {
    let names: string[] = []; try { names = fs.readdirSync(root); } catch { return []; }
    const out: number[] = [];
    for (const n of names) {
      if (!/^\d+$/.test(n)) continue;
      const pid = Number(n); if (pid === self()) continue;
      const f = stat(pid); if (!f || f[0] === "Z" || !match(pid, f) || !ours(pid)) continue;
      out.push(pid);
    }
    return out;
  }
  const signal = signalWith(kill);
  // SIGTERM to every process listed now, then up to graceMs for them to go, then SIGKILL to whatever is still listed (posix-kill.ts, shared with macOS).
  const escalate = (list: () => number[], graceMs: number): Promise<boolean> => escalateWith(list, graceMs, { kill, sleep, pollMs });
  // The pids Byx must never signal: itself and its own process group (a group kill there would take Byx and the shell that started it down).
  const refused = (pid: number): boolean => { if (!validPid(pid) || pid === self()) return true; const g = pgidOf(self()); return g !== null && pid === g; };

  const procStartTime: StartTimeReader = {
    sync(pid) {
      if (!validPid(pid)) return null;
      const f = stat(pid), start = f ? f[19] : undefined; if (!start || !/^\d{1,20}$/.test(start)) return null;
      const me = myUid(); if (me !== null) { const u = uidOf(pid); if (u === null) return null; if (u !== me) return OTHER_USER; }
      return start;
    },
    async(pid) { return Promise.resolve(procStartTime.sync(pid)); },
    tolerance: 0,      // Claude Code and Byx read the very same field: one process gives one value
  };

  function killTree(pid: number, k: { graceMs?: number } = {}): Promise<boolean> {
    if (refused(pid)) return Promise.resolve(false);
    const f = stat(pid); if (!f || f[0] === "Z" || !ours(pid)) return Promise.resolve(false);
    const pgid = Number(f[2]), graceMs = k.graceMs != null ? k.graceMs : GRACE_MS;
    // It leads its own group: the whole group (what it started stays in it unless it moved itself out). Otherwise the group is someone else's too: the one process.
    const list = pgid === pid ? () => scan((_p, g) => Number(g[2]) === pgid) : () => { const g = stat(pid); return g && g[0] !== "Z" ? [pid] : []; };
    return escalate(list, graceMs);
  }

  // node-pty starts the program with setsid (forkpty), so the PTY's pid is its session and process group id, even after that first process has exited.
  // A shell with job control puts each background job in a group of its own, inside the same session: matching the session as well catches those.
  function killPtyGroup(pid: number, k: { graceMs?: number } = {}): Promise<boolean> {
    if (refused(pid)) return Promise.resolve(false);
    return escalate(() => scan((_p, f) => Number(f[2]) === pid || Number(f[3]) === pid), k.graceMs != null ? k.graceMs : GRACE_MS);
  }

  // The exit path: no promise runs after process.exit, so the group gets its signals here and now (SIGTERM and SIGHUP to -pid).
  function killPtyGroupSync(pid: number): boolean { return refused(pid) ? false : groupKillSync(pid, kill); }

  // Every live process of ours, for the memory watchdog: stat for ppid, pgid, state and tty_nr (field 7, f[4]; 0 is none), status for the uid and VmRSS (KiB, so no page size is assumed),
  // cmdline for the command. A process that goes away between two reads is left out.
  function processTable(): ProcRow[] {
    let names: string[] = []; try { names = fs.readdirSync(root); } catch { return []; }
    const me = myUid(), out: ProcRow[] = [];
    for (const n of names) {
      if (!/^\d+$/.test(n)) continue;
      const f = stat(n); if (!f || f[0] === "Z") continue;
      const st = read(n, "status") || "", u = /^Uid:\s+(\d+)/m.exec(st); if (!u || (me !== null && Number(u[1]) !== me)) continue;
      const rss = /^VmRSS:\s+(\d+)\s*kB/m.exec(st), tty = f[4] && f[4] !== "0" ? f[4] : "";
      out.push({ pid: Number(n), ppid: Number(f[1]), pgid: Number(f[2]), uid: Number(u[1]), stat: f[0]!, tty, rss: rss ? Number(rss[1]) : 0, command: (read(n, "cmdline") || "").split("\0").filter(Boolean).join(" ") });
    }
    return out;
  }

  function killProfileHolders(dir: string): Promise<void> {
    if (dir) {
      const want = "--user-data-dir=" + dir;
      for (const pid of scan((p) => { const a = (read(p, "cmdline") || "").split("\0"); const i = a.indexOf("--user-data-dir"); return a.includes(want) || (i >= 0 && a[i + 1] === dir); })) signal(pid, "SIGTERM");
    }
    return Promise.resolve();
  }

  let reader: SysReader | null = null;
  const systemReader = (): SysReader => reader || (reader = makeLinuxReader({ proc: root, self: self() }));

  return makePosix("linux", {
    procStartTime,
    killTree,
    killPtyGroup,
    killPtyGroupSync,
    processTable,
    killProfileHolders,
    systemReader,
    chromeCandidates: () => ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium"],
    chromeArgs: () => ["--disable-dev-shm-usage"],
    // a data folder moved by the environment is not the one below: say "not known" rather than read the wrong profiles
    chromeUserDataDir: (env) => { const e = env || process.env; if (e.CHROME_USER_DATA_DIR || e.CHROME_CONFIG_HOME) return null; const base = e.XDG_CONFIG_HOME || (e.HOME ? path.join(e.HOME, ".config") : ""); return base ? path.join(base, "google-chrome") : null; },
  });
}

const linux = makeLinux();

export default linux;
