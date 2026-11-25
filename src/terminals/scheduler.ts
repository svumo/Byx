// One timer for the per-terminal work of the core (index.ts, every 200 ms) and of the chat bridge (v2/terminal-bridge.js, every 500 ms), and the work spread over that period:
// a tick every sliceMs does only the terminals whose slot it is, so no single tick walks every terminal at once (with 30 terminals the bridge's walk was one 15 ms block
// of the event loop every 500 ms; spread over five ticks it is five blocks of a few ms). Each terminal is still visited once per period.
//   const s = createScheduler({ sliceMs: 100 });
//   const off = s.add(500, (slice, slices) => { for (const t of all) if (slotOf(t.id, slices) === slice) visit(t); });      // off() takes it out again
// A job's period is rounded to whole slices (at least one). The timer runs only while there is a job, and never keeps the process alive.
export type Job = (slice: number, slices: number) => void;

export interface Scheduler { readonly sliceMs: number; add(periodMs: number, job: Job): () => void; size(): number }

/** The slot of a terminal id among n: "t12" -> 12 mod n, so consecutive ids land in consecutive slots; any other id by a string hash. */
export function slotOf(id: string, n: number): number {
  if (n <= 1) return 0;
  const m = /^t(\d{1,8})$/.exec(id); if (m) return Number(m[1]) % n;
  let h = 0; for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return Math.abs(h) % n;
}

export function createScheduler({ sliceMs = 100, log = () => {} }: { sliceMs?: number; log?: (s: string) => void } = {}): Scheduler {
  const jobs = new Map<number, { slices: number; job: Job }>();
  let timer: ReturnType<typeof setInterval> | null = null, n = 0, next = 1;
  function tick() {
    const k = n++;
    for (const j of [...jobs.values()]) { try { j.job(k % j.slices, j.slices); } catch (e) { log("scheduler: " + ((e as Error) && (e as Error).message)); } }
  }
  function add(periodMs: number, job: Job): () => void {
    const id = next++; jobs.set(id, { slices: Math.max(1, Math.round(periodMs / sliceMs)), job });
    if (!timer) { timer = setInterval(tick, sliceMs); if (timer.unref) timer.unref(); }
    return () => { jobs.delete(id); if (!jobs.size && timer) { clearInterval(timer); timer = null; } };
  }
  return { sliceMs, add, size: () => jobs.size };
}
