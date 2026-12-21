// How many terminals may run at once, and which one gives way. Pure (records and a clock in, a choice out), so the rules can be tested with a fake clock.
//   BYX_MAX_TERMINALS   (default 4) agent processes running at once, idle ones included. A new chat that needs a slot when all are taken recycles the terminal that has been
//                       idle longest: its process is closed, its row stays and it can be resumed (--resume). Never one that is busy, waiting on the person (a permission
//                       prompt or a question), starting, or that has text queued to type. If none can give way, the new chat is refused.
//   BYX_IDLE_CLOSE_MIN  (default 30, 0 = off) a terminal idle that long is closed by the same rules, unless someone had it open in a browser in the last 5 minutes.
// A turn that ended while background agents still work (Claude Code's own subagents and workflows, which write their transcripts under <session>/subagents/) is not idle:
// bgActiveAt is the newest write there (index.ts reads it), and the idle clock starts from it. While a write is under BG_FRESH_MS old the terminal never gives way:
// not for idle closing, not when recycled for a new chat, and not for the memory watchdog's total-memory stop or critical-pressure close (the sampler refreshes bgActiveAt too).
// The chat's own session file works the same way (transcriptAt): a turn a Stop hook kept going (/goal, a loop) fires no new UserPromptSubmit, so its status reads idle while it
// writes. A write under BG_FRESH_MS old that landed clearly (TRANSCRIPT_AFTER_MS) after the turn ended holds the chat like background work; the last writes of a normally finished
// turn land at Stop, so that chat stays recyclable at once. The per-terminal hard memory limit never asks keepReason, so it is unchanged.
import type { Env } from "../platform/types.ts";
import type { Term } from "./types.ts";

export const DEFAULT_MAX = 4, DEFAULT_IDLE_CLOSE_MIN = 30, VIEWED_MS = 5 * 60000, MAX_MAX = 64, BG_FRESH_MS = 3 * 60000, TRANSCRIPT_AFTER_MS = 10000;

export interface Limits { max: number; idleCloseMs: number }

const int = (v: unknown): number | null => { const s = String(v == null ? "" : v).trim(); return /^\d{1,6}$/.test(s) ? Number(s) : null; };

/** The limits from the options (a test's) or the environment; a value that is not a whole number is ignored. */
export function readLimits(env: Env, o: { max?: number | null; idleCloseMin?: number | null } = {}): Limits {
  const m = o.max != null ? o.max : int(env.BYX_MAX_TERMINALS), i = o.idleCloseMin != null ? o.idleCloseMin : int(env.BYX_IDLE_CLOSE_MIN);
  const max = m != null && m >= 1 ? Math.min(MAX_MAX, Math.floor(m)) : DEFAULT_MAX;
  const idle = i != null && i >= 0 ? i : DEFAULT_IDLE_CLOSE_MIN;
  return { max, idleCloseMs: idle * 60000 };
}

/** A terminal that counts against the cap: its process runs and is not already being stopped. */
export const counts = (t: Term): boolean => !!t.p && !t.killed;

/**
 * Why this running terminal may not be closed to free its slot, or null when it may. queued: the bridge has text waiting to be typed into it.
 * memory: asked by the memory check, where background work (bgWork) does not hold a chat open: a persistent monitor, or a count whose end note never came,
 * must not keep a chat through memory trouble. It still holds it against idle closing and the cap's recycling.
 */
export function keepReason(t: Term, queued: (id: string) => boolean, now: number = Date.now(), memory = false): string | null {
  if (!counts(t)) return "not running";
  if (t.status === "busy") return "busy";
  if (t.status === "starting" || !t.sessionStarted) return "starting";
  if (t.needsInput || t.permReq) return "waiting on you";
  if (t.changing || (t.typing || 0) > 0 || queued(t.id)) return "has a message queued";
  if (t.status !== "idle") return t.status;
  if (!memory && (t.bgWork || 0) > 0) return "background work running";      // sub-agents, background jobs or monitors the bridge reads in its session file
  if (t.bgActiveAt && now - t.bgActiveAt < BG_FRESH_MS) return "background agents running";
  if (transcriptBusy(t, now)) return "still writing its session file";
  return null;
}

/** When its turn ended (ms): the status code's idle mark, else the last activity or the launch. */
const turnEnded = (t: Term): number => t.idleSince || t.lastActiveAt || t.launchedAt || 0;

/** The session file was written in the last BG_FRESH_MS and clearly after the turn ended: the turn goes on although the status reads idle. */
export const transcriptBusy = (t: Term, now: number): boolean => !!t.transcriptAt && now - t.transcriptAt < BG_FRESH_MS && t.transcriptAt - turnEnded(t) > TRANSCRIPT_AFTER_MS;

/** Notes the session file's last write (transcriptAt, never backwards) for a running idle terminal that has one; fs is the module (a test passes a stand-in). */
export function noteTranscript(t: Term, fsx: { statSync(p: string): { mtimeMs: number } }): void {
  if (!counts(t) || t.status !== "idle" || !t.transcript) return;
  try { const m = fsx.statSync(t.transcript).mtimeMs; if (m > (t.transcriptAt || 0)) t.transcriptAt = m; } catch { /* gone: nothing to note */ }
}

/** Since when it has been idle (ms). The end of its background work counts too: the idle clock starts again then (bgEndedAt). */
// transcriptAt: the session file last grew. A turn a Stop hook kept going (/goal, a loop) fires no new UserPromptSubmit, so its status reads idle while it still works;
// its transcript still grows, so it is not closed for idling while it does (a terminal closed that way mid-turn, 2026-12-21).
export const idleSince = (t: Term): number => Math.max(turnEnded(t), t.bgActiveAt || 0, t.bgEndedAt || 0, t.transcriptAt || 0);

/**
 * The bridge's count of a chat's background work. When it drops to 0 the idle clock starts again: the end note usually starts the turn that reports the
 * result, so a chat held open by its work is not closed or recycled the moment the work ends.
 */
export function noteBgWork(t: Term, n: number, now: number = Date.now()): void {
  const was = t.bgWork || 0, next = n > 0 ? n : 0;
  t.bgWork = next;
  if (was > 0 && next === 0) t.bgEndedAt = now;
}

/** Someone has it open now, or had it open (or typed into it) in the last 5 minutes. */
export const recentlyViewed = (t: Term, now: number): boolean => (t.viewers || 0) > 0 || now - Math.max(t.viewedAt || 0, t.lastInputAt || 0) < VIEWED_MS;

/** The terminal to recycle for a new one: the one idle longest among those that may give way, or null. */
export function pickRecycle(list: Iterable<Term>, queued: (id: string) => boolean): Term | null {
  let best: Term | null = null;
  for (const t of list) if (keepReason(t, queued) === null && (!best || idleSince(t) < idleSince(best))) best = t;
  return best;
}

/** The terminals to close for being idle too long (none when idle closing is off). */
export function idleToClose(list: Iterable<Term>, o: { now: number; idleCloseMs: number; queued: (id: string) => boolean }): Term[] {
  if (!(o.idleCloseMs > 0)) return [];
  const out: Term[] = [];
  for (const t of list) if (keepReason(t, o.queued, o.now) === null && o.now - idleSince(t) >= o.idleCloseMs && !recentlyViewed(t, o.now)) out.push(t);
  return out;
}

// ---- the memory watchdog: it acts only where no cgroup limit holds the terminals. On the Linux service (tmux in byx-terminals.slice) the kernel does that instead:
// each agent's own scope (MemoryMax from BYX_TERMINAL_MEMORY_MAX, tmux.ts) and the slice (BYX_TERMINALS_MEMORY_MAX), so the watchdog is off there and the two can never
// stop the same chat twice. It has variables of its own for that reason:
//   BYX_WATCHDOG_RSS_MAX        one terminal (its PTY's group, the processes on its tty and its descendants): a size such as 3G or 512M, a percentage of the machine's
//                               memory, or 0 / off. macOS: 3G by default on the server profile (the launchd agent), off on the desktop profile.
//   BYX_WATCHDOG_TOTAL_RSS_MAX  every terminal together, the same formats. macOS: 85% by default.
// Linux outside the slice (the desktop profile, BYX_TMUX=0, no systemd user manager): off unless one of them is set (build choice: nothing changes for an existing Linux
// install). Windows has no process table here, so there is no watchdog.
// The sampler (terminals/index.ts) reads the process table every 15 s and asks memoryVerdict. What it cannot do, plainly:
//   - it stops a terminal after the fact. Nothing slows it down first (as MemoryHigh does), and a spike between two samples gets through;
//   - resident memory (RSS) counts shared pages once per process, and misses compressed and swapped memory: macOS compresses and swaps rather than running out, so
//     RSS can look small while the real footprint is large;
//   - a process that left the terminal's tree (setsid, then re-parented to init or launchd) is not counted.
export const MEM_SAMPLE_MS = 15000, MEM_WARN = 0.8, MEM_BREACHES = 2, PRESSURE_CRITICAL = 4;
export const DEFAULT_TERMINAL_MEMORY_MAX = "3G", DEFAULT_TERMINALS_MEMORY_MAX = "85%";

/** Bytes, 0 for off. perTerminal / total: the two limits. */
export interface MemLimits { perTerminal: number; total: number }

const UNITS: Record<string, number> = { "": 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 };
/** A size (digits with K, M, G or T, an optional B), a percentage of totalmem, or 0 / off / infinity, to bytes (0 is off); null for anything else. */
export function parseSize(v: unknown, totalmem: number): number | null {
  const s = String(v == null ? "" : v).trim().toUpperCase();
  if (s === "0" || s === "OFF" || s === "INFINITY") return 0;
  let m = /^(\d{1,3}(?:\.\d{1,2})?)%$/.exec(s); if (m) { const p = Number(m[1]); return p > 0 && p <= 100 && totalmem > 0 ? Math.floor((totalmem * p) / 100) : null; }
  m = /^(\d{1,9}(?:\.\d{1,3})?)([KMGT]?)I?B?$/.exec(s); if (m) { const n = Math.floor(Number(m[1]) * UNITS[m[2]!]!); return n > 0 ? n : null; }
  return null;
}

/** The limits from the environment (BYX_WATCHDOG_RSS_MAX, BYX_WATCHDOG_TOTAL_RSS_MAX; never the systemd variables). server: the server profile. platform: the defaults are
 *  macOS's only. slice: the Linux systemd slice and the agents' own scopes hold the terminals, so the watchdog is off whatever is set. A value that does not parse is the default. */
export function readMemLimits(env: Env, o: { server: boolean; totalmem: number; slice?: boolean; platform?: string }): MemLimits {
  if (o.slice) return { perTerminal: 0, total: 0 };
  const mac = (o.platform || process.platform) === "darwin";
  const per = parseSize(env.BYX_WATCHDOG_RSS_MAX, o.totalmem), all = parseSize(env.BYX_WATCHDOG_TOTAL_RSS_MAX, o.totalmem);
  const perTerminal = per != null ? per : mac && o.server ? parseSize(DEFAULT_TERMINAL_MEMORY_MAX, o.totalmem)! : 0;
  const total = all != null ? all : mac ? parseSize(DEFAULT_TERMINALS_MEMORY_MAX, o.totalmem) || 0 : 0;
  return { perTerminal, total };
}

/** One running terminal's resident memory now, in bytes. */
export interface MemSample { t: Term; rss: number }
/** What carries over from one sample to the next: how many samples in a row each terminal, and all of them together, were over their limit. */
export interface MemState { over: Map<string, number>; totalOver: number }
export const memState = (): MemState => ({ over: new Map(), totalOver: 0 });
export interface MemVerdict {
  /** at 80 % of the per-terminal limit or more (and not stopped now): a banner and an audit line */
  warn: string[];
  /** to stop now. terminal: over its own limit for the second sample in a row (whatever it is doing: a hard limit). total: all together over theirs for the second
   *  sample in a row, so the biggest one that may give way (keepReason) goes, one per sample. */
  stop: { id: string; why: "terminal" | "total"; rss: number }[];
  /** the kernel's pressure is critical: new chats are refused until it is not */
  refuseNew: boolean;
  /** critical pressure: the terminals that may give way and nobody has looked at in the last 5 minutes are closed, by the idle rules (not counting how long they were idle) */
  close: string[];
  state: MemState;
}

/** The watchdog's decision for one sample. Pure: the samples, the limits, the kernel's pressure level (null where there is none) and the last state in, the decision out. */
export function memoryVerdict(samples: MemSample[], limits: MemLimits, pressure: number | null, o: { prev?: MemState; queued?: (id: string) => boolean; now?: number } = {}): MemVerdict {
  const prev = o.prev || memState(), queued = o.queued || (() => false), now = o.now != null ? o.now : Date.now();
  const state: MemState = { over: new Map(), totalOver: 0 }, warn: string[] = [], stop: MemVerdict["stop"] = [], gone = new Set<string>();
  for (const s of samples) {
    if (!(limits.perTerminal > 0)) break;
    if (s.rss > limits.perTerminal) {
      const n = (prev.over.get(s.t.id) || 0) + 1; state.over.set(s.t.id, n);
      if (n >= MEM_BREACHES) { stop.push({ id: s.t.id, why: "terminal", rss: s.rss }); gone.add(s.t.id); continue; }
    }
    if (s.rss >= limits.perTerminal * MEM_WARN) warn.push(s.t.id);
  }
  const sum = samples.reduce((a, s) => a + (gone.has(s.t.id) ? 0 : s.rss), 0);
  if (limits.total > 0 && sum > limits.total) {
    state.totalOver = prev.totalOver + 1;
    if (state.totalOver >= MEM_BREACHES) {
      let big: MemSample | null = null;
      for (const s of samples) if (!gone.has(s.t.id) && keepReason(s.t, queued, now, true) === null && (!big || s.rss > big.rss)) big = s;
      if (big) { stop.push({ id: big.t.id, why: "total", rss: big.rss }); gone.add(big.t.id); }
    }
  }
  const refuseNew = pressure != null && pressure >= PRESSURE_CRITICAL, close: string[] = [];
  if (refuseNew) for (const s of samples) if (!gone.has(s.t.id) && keepReason(s.t, queued, now, true) === null && !recentlyViewed(s.t, now)) close.push(s.t.id);
  return { warn: warn.filter((id) => !gone.has(id)), stop, refuseNew, close, state };
}

const GB = 1024 ** 3, MB = 1024 ** 2;
/** "2.5 GB", "700 MB": a size for a person to read. */
export const sizeText = (b: number): string => (b >= GB ? (Math.round((b / GB) * 10) / 10) + " GB" : Math.max(1, Math.round(b / MB)) + " MB");
/** The refusal while the kernel's memory pressure is critical. */
export const pressureMessage = (): string =>
  "this machine is critically short of memory, so no new terminal is started now. Stop a chat you do not need or wait a moment, then try again";

/** The refusal when all slots are taken and none can give way. */
export const fullMessage = (running: number, max: number): string =>
  "too many running terminals: " + running + " of " + max + " running, and none can be closed now (each is busy, waiting on you, starting or has a message queued). Stop one or wait, then try again";
