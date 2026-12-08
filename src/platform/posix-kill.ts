// What Linux and macOS share when they stop a set of processes: SIGTERM to every process listed now, up to graceMs for them to go, then SIGKILL to whatever
// is still listed. linux.ts lists from /proc, darwin.ts from one `ps` table; the polling and the escalation are the same, so they live here.
export type Signal = "SIGTERM" | "SIGKILL" | "SIGHUP" | 0;
export type KillFn = (pid: number, sig: Signal) => void;

export const GRACE_MS = 3000;

export interface EscalateOpts {
  kill: KillFn;
  sleep: (ms: number) => Promise<void>;
  /** how often the grace period looks whether everything has gone */
  pollMs: number;
}

/** kill() that reports whether the signal was delivered, never throws. */
export const signalWith = (kill: KillFn) => (pid: number, sig: Signal): boolean => { try { kill(pid, sig); return true; } catch { return false; } };

/** SIGTERM to every process list() gives now, then up to graceMs for list() to come back empty, then SIGKILL to what it still gives. Resolves true when something was signalled. */
export async function escalate(list: () => number[], graceMs: number, o: EscalateOpts): Promise<boolean> {
  const signal = signalWith(o.kill), first = list(); let sent = false;
  for (const p of first) if (signal(p, "SIGTERM")) sent = true;
  if (!sent) return false;
  for (const end = Date.now() + graceMs; Date.now() < end;) { await o.sleep(o.pollMs); if (!list().length) return true; }
  for (const p of list()) signal(p, "SIGKILL");
  return true;
}

/** The processes that belong to one of Byx's terminals, from one process table: the PTY's process group (forkpty's setsid makes pid the group id), every process on
 *  the same controlling terminal (a background job a shell put in a group of its own keeps the tty) and the descendants of pid. tty: the leader's terminal when the
 *  caller already knows it ("" for none); left out, it is read from the leader's row (pid itself, else any row of its group). Missed: a daemon that called setsid and
 *  was re-parented to init or launchd. darwin.ts's killPtyGroup and the memory watchdog (terminals/index.ts) share it. */
export function ptyMembers<R extends { pid: number; ppid: number; pgid: number; tty: string }>(rows: R[], pid: number, tty?: string): R[] {
  if (tty === undefined) { const lead = rows.find((x) => x.pid === pid) || rows.find((x) => x.pgid === pid); tty = lead ? lead.tty : ""; }
  const inTree = new Set<number>([pid]);
  for (let grew = true; grew;) { grew = false; for (const r of rows) if (!inTree.has(r.pid) && inTree.has(r.ppid)) { inTree.add(r.pid); grew = true; } }
  return rows.filter((r) => r.pgid === pid || (!!tty && r.tty === tty) || inTree.has(r.pid));
}

/** The synchronous part of a PTY group kill, for the exit path (process.exit runs no promise): SIGTERM and SIGHUP to the whole process group, best effort. */
export function groupKillSync(pid: number, kill: KillFn): boolean {
  const signal = signalWith(kill);
  const a = signal(-pid, "SIGTERM"), b = signal(-pid, "SIGHUP");
  return a || b;
}
