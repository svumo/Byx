// How many terminals may run at once, and which one gives way. Pure (records and a clock in, a choice out), so the rules can be tested with a fake clock.
//   BYX_MAX_TERMINALS   (default 4) agent processes running at once, idle ones included. A new chat that needs a slot when all are taken recycles the terminal that has been
//                       idle longest: its process is closed, its row stays and it can be resumed (--resume). Never one that is busy, waiting on the person (a permission
//                       prompt or a question), starting, or that has text queued to type. If none can give way, the new chat is refused.
//   BYX_IDLE_CLOSE_MIN  (default 30, 0 = off) a terminal idle that long is closed by the same rules, unless someone had it open in a browser in the last 5 minutes.
import type { Env } from "../platform/types.ts";
import type { Term } from "./types.ts";

export const DEFAULT_MAX = 4, DEFAULT_IDLE_CLOSE_MIN = 30, VIEWED_MS = 5 * 60000, MAX_MAX = 64;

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

/** Why this running terminal may not be closed to free its slot, or null when it may. queued: the bridge has text waiting to be typed into it. */
export function keepReason(t: Term, queued: (id: string) => boolean): string | null {
  if (!counts(t)) return "not running";
  if (t.status === "busy") return "busy";
  if (t.status === "starting" || !t.sessionStarted) return "starting";
  if (t.needsInput || t.permReq) return "waiting on you";
  if (t.changing || (t.typing || 0) > 0 || queued(t.id)) return "has a message queued";
  if (t.status !== "idle") return t.status;
  return null;
}

/** Since when it has been idle (ms). */
export const idleSince = (t: Term): number => t.idleSince || t.lastActiveAt || t.launchedAt || 0;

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
  for (const t of list) if (keepReason(t, o.queued) === null && o.now - idleSince(t) >= o.idleCloseMs && !recentlyViewed(t, o.now)) out.push(t);
  return out;
}

/** The refusal when all slots are taken and none can give way. */
export const fullMessage = (running: number, max: number): string =>
  "too many running terminals: " + running + " of " + max + " running, and none can be closed now (each is busy, waiting on you, starting or has a message queued). Stop one or wait, then try again";
