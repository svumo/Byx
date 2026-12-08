// Server usage: the sampler. Two ticks over one reader (types.ts SysReader):
//   - the minute tick, always on while Byx runs: cheap() (a dozen small reads, no process walk), one MinutePoint a minute into a ring of the last hour
//   - the live tick, every liveMs, only while someone has the page open (at least one subscriber): full() with the process walk, mount usage and the
//     terminals; it stops graceMs after the last subscriber leaves (a page reload does not restart it), and its ring is emptied then
// Both timers are unref'd, so they never keep Byx up. Two samples never run at once: each waits for the one before it, and a tick that finds one still running
// is skipped. A machine with no reader (an OS not done yet) is supported=false and nothing runs at all. Everything time-related is injectable for the tests.
import { toMinute, toSnapshot } from "./compute.ts";
import type { SnapState, TermRow } from "./compute.ts";
import { createRing } from "./ring.ts";
import type { Caps, HostInfo, MinutePoint, RawCheap, RawFull, Snapshot, SysReader } from "./types.ts";

export type UsageEvent = { snapshot: Snapshot } | { minute: MinutePoint };
type Timer = unknown;
export interface SysStatsOpts {
  reader?: SysReader | null;
  terminals?: { list(): TermRow[] } | null;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => Timer;
  clearTimer?: (t: Timer) => void;
  liveMs?: number;
  minuteMs?: number;
  graceMs?: number;
  log?: (s: string) => void;
  selfPid?: number;
  hz?: number;
  /** how many points each ring keeps */
  keep?: number;
  /** how often the sample times are logged */
  logEveryMs?: number;
}
export interface SysStats {
  readonly supported: boolean;
  readonly caps: Caps | null;
  subscribe(fn: (e: UsageEvent) => void): () => void;
  snapshot(): Snapshot | null;
  history(): { minute: MinutePoint[]; live: Snapshot[] };
  start(): void;
  stop(): void;
  /** for the tests: the live tick is running */
  readonly live: boolean;
}

const unref = (t: Timer) => { const u = t as { unref?: () => void } | null; if (u && typeof u.unref === "function") u.unref(); return t; };

export function createSysStats(o: SysStatsOpts = {}): SysStats {
  const reader = o.reader || null, now = o.now || Date.now, log = o.log || (() => {});
  const setT = o.setTimer || ((fn: () => void, ms: number) => setTimeout(fn, ms)), clearT = o.clearTimer || ((t: Timer) => clearTimeout(t as ReturnType<typeof setTimeout>));
  const liveMs = o.liveMs ?? 5000, minuteMs = o.minuteMs ?? 60000, graceMs = o.graceMs ?? 10000, keep = o.keep ?? 60, logEvery = o.logEveryMs ?? 300000;
  const selfPid = o.selfPid ?? process.pid;
  const subs = new Set<(e: UsageEvent) => void>();
  const minutes = createRing<MinutePoint>(keep), lives = createRing<Snapshot>(keep);
  let started = false, minuteT: Timer | null = null, liveT: Timer | null = null, graceT: Timer | null = null, liveOn = false;
  let prevCheap: RawCheap | null = null, prevFull: RawFull | null = null, state: SnapState = { procTicks: null, termUsec: null }, host: HostInfo | null = null;
  let queue: Promise<void> = Promise.resolve(), lastLog = 0, cheapMs = 0, fullMs = 0, errs = 0;

  const emit = (e: UsageEvent) => { for (const fn of [...subs]) { try { fn(e); } catch { /* one subscriber's failure is not the others' */ } } };
  const fail = (what: string, e: unknown) => { if (errs++ < 5) log(what + " failed: " + String((e && (e as Error).message) || e).slice(0, 200)); };
  const timed = () => { const t = now(); if (lastLog === 0) lastLog = t; else if (t - lastLog >= logEvery) { lastLog = t; log("sample took " + cheapMs + " ms (minute), " + fullMs + " ms (live" + (liveOn ? "" : ", off") + "), " + subs.size + " watching"); } };
  // One sample at a time: each waits for the one before it to finish. A tick whose own kind is still waiting is dropped, so a slow reader never piles samples up.
  const pending = { minute: false, live: false };
  const serial = (kind: "minute" | "live", fn: () => Promise<void>) => {
    if (pending[kind]) return queue;
    pending[kind] = true; queue = queue.then(fn).catch(() => {}).then(() => { pending[kind] = false; }); return queue;
  };

  async function minuteTick(first: boolean): Promise<void> {
    if (!reader) return;
    const t0 = now();
    try {
      const cur = await reader.cheap();
      if (!started) return;
      if (!first && prevCheap) { const m = toMinute(prevCheap, cur); minutes.push(m); emit({ minute: m }); }
      prevCheap = cur;
    } catch (e) { fail("minute sample", e); }
    cheapMs = now() - t0; timed();
  }
  async function liveTick(): Promise<void> {
    if (!reader || !liveOn) return;
    const t0 = now();
    try {
      if (!host) host = reader.host();
      const cur = await reader.full();
      if (!liveOn) return;                                                   // stopped while it read
      let terms: TermRow[] = []; try { terms = o.terminals ? o.terminals.list() : []; } catch { /* no terminals this time */ }
      const r = toSnapshot(prevFull, cur, state, { host, terminals: terms, selfPid, hz: o.hz });
      prevFull = cur; state = r.state;
      lives.push(r.snapshot); emit({ snapshot: r.snapshot });
    } catch (e) { fail("live sample", e); }
    fullMs = now() - t0; timed();
  }

  const armMinute = () => { minuteT = unref(setT(() => { minuteT = null; serial("minute", () => minuteTick(false)).then(() => { if (started && !minuteT) armMinute(); }); }, minuteMs)); };
  const armLive = () => { liveT = unref(setT(() => { liveT = null; serial("live", liveTick).then(() => { if (liveOn && !liveT) armLive(); }); }, liveMs)); };
  function startLive() {
    if (graceT) { clearT(graceT); graceT = null; }
    if (liveOn || !started || !reader) return;
    liveOn = true; serial("live", liveTick).then(() => { if (liveOn && !liveT) armLive(); });
  }
  function stopLive() {
    if (graceT) { clearT(graceT); graceT = null; }
    if (liveT) { clearT(liveT); liveT = null; }
    liveOn = false; lives.clear(); prevFull = null; state = { procTicks: null, termUsec: null };
  }

  return {
    supported: !!reader,
    caps: reader ? reader.caps : null,
    get live() { return liveOn; },
    subscribe(fn) {
      subs.add(fn); startLive();
      let gone = false;
      return () => {
        if (gone) return; gone = true; subs.delete(fn);
        if (!subs.size && liveOn && !graceT) graceT = unref(setT(() => { graceT = null; if (!subs.size) stopLive(); }, graceMs));
      };
    },
    snapshot: () => lives.last() || null,
    history: () => ({ minute: minutes.list(), live: lives.list() }),
    start() {
      if (started || !reader) return;
      started = true; serial("minute", () => minuteTick(true)).then(() => { if (started && !minuteT) armMinute(); });
      if (subs.size) startLive();
    },
    stop() {
      started = false; stopLive();
      if (minuteT) { clearT(minuteT); minuteT = null; }
      minutes.clear(); prevCheap = null;
    },
  };
}
