// The glue to outside-sessions.js: Claude Code processes somebody started on these accounts in an ordinary terminal, outside Byx. While one runs a conversation, Byx must
// not start a second process on it (launch asks runningOutside, fresh); a person can close it (closeOutside) or take it over here (takeOver: close it, then resume here).
// outside-sessions.js needs Byx's own processes left out (liveOwn), and Fleet lists the outside sessions that have no row (outside).
import * as PLAT from "../platform/index.ts";
import type { Env } from "../platform/types.ts";
import { fail } from "./text.ts";
import type { Term } from "./types.ts";

/** outside-sessions.js's createOutside() */
export interface OutsideSource {
  get(sid: unknown, opts?: { fresh?: boolean }): { sid: string; pid: number; account?: string; cwd?: string; name?: string; startedAt?: number } | null;
  list(opts?: { fresh?: boolean }): { sid: string; pid: number; account?: string; cwd?: string; name?: string; startedAt?: number }[];
}

export interface OutsideDeps {
  OUT: OutsideSource | null;
  T: Map<string, Term>;
  get: (id: unknown) => Term | null;
  env: () => Env;
  log: (s: string) => void;
  /** tests: their own kill, and a short wait between looks */
  killOutside?: (pid: number) => Promise<unknown>;
  takeOverPollMs?: number;
  launch: (t: Term, o: { resume: boolean }) => void;
  create: (c: Record<string, unknown>) => Term;
}

export function createOutsideGlue(d: OutsideDeps) {
  const { OUT, T, get, log } = d;
  // The same conversation open in a `claude` that Byx did not start (an ordinary terminal). While it runs, Byx must not start a second process on it.
  const runningOutside = (t: Term | null, opts?: { fresh?: boolean }) => { if (!OUT || !t || t.p) return null; try { return OUT.get(t.sid, opts); } catch { return null; } };
  // Take over a conversation that is open in a Claude Code terminal OUTSIDE Byx: close that process, then continue the same conversation here (claude --resume <sid>).
  // The process to close is only ever one outside-sessions.js reports (read fresh, creation time checked) for this conversation; nothing else is killed. What was typed but not
  // sent in the old window is lost, and the old window's claude ends (its shell stays). { id } is a terminal row of ours, { sid } an outside session that has no row yet.
  // Windows: taskkill /T /F (the process and what it started); elsewhere SIGTERM (src/platform killTree).
  const killOutside = d.killOutside || ((pid: number) => {
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return Promise.resolve(false);
    return PLAT.killTree(pid, { env: d.env() });
  });
  // Close the Claude Code process outside Byx that is running ONE conversation. The only process ever closed is the one outside-sessions.js reports right now (session files read
  // fresh, creation time checked against the file, so a reused pid is never touched, and never one of Byx's own terminals). Nothing else is killed: not a pid, a name or a folder.
  // Resolves { sid, pid, account, cwd, name } once the session is gone. Throws code "not_outside" (not open outside Byx, or gone already) and "running_outside" (it would not close).
  async function closeOutside({ sid }: { sid?: unknown } = {}) {
    const s = String(sid || "").toLowerCase();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s)) throw fail("no conversation to close", { noRetry: true, code: "bad_sid" });
    if (!OUT) throw fail("sessions outside Byx are not tracked on this machine", { noRetry: true, code: "not_outside" });
    const ox = OUT.get(s, { fresh: true });
    if (!ox) throw fail("that conversation is not open outside Byx any more", { noRetry: true, code: "not_outside" });
    log("terminals: closing " + s.slice(0, 8) + " outside Byx, pid " + ox.pid);
    await killOutside(ox.pid);
    for (let i = 0; i < 40 && OUT.get(s, { fresh: true }); i++) await new Promise((r) => setTimeout(r, d.takeOverPollMs != null ? d.takeOverPollMs : 250));
    if (OUT.get(s, { fresh: true })) throw fail("could not close the other Claude Code process (pid " + ox.pid + ")", { noRetry: true, code: "running_outside", pid: ox.pid });
    return { sid: s, pid: ox.pid, account: ox.account || "", cwd: ox.cwd || "", name: ox.name || "" };
  }
  async function takeOver({ id, sid }: { id?: unknown; sid?: unknown } = {}): Promise<Term> {
    const row = id ? get(id) : null;
    if (id && !row) throw fail("no such terminal", { noRetry: true });
    const s = String((row && row.sid) || sid || "").toLowerCase();
    if (!/^[0-9a-f-]{36}$/.test(s)) throw fail("no conversation to take over", { noRetry: true });
    if (row && row.p) throw fail("this conversation is already running in Byx", { noRetry: true });
    if (!OUT) throw fail("sessions outside Byx are not tracked on this machine", { noRetry: true });
    const ox = OUT.get(s, { fresh: true });
    if (!ox && !row) throw fail("that conversation is not open outside Byx any more", { noRetry: true });
    if (ox) {
      log("terminals: taking over " + s.slice(0, 8) + " from pid " + ox.pid);
      try { await closeOutside({ sid: s }); }
      catch (e) {
        const x = e as { code?: string; pid?: number } | null;
        if (x && x.code === "running_outside") throw fail("could not close the other Claude Code process (pid " + x.pid + "). Close it there, then resume it here.", { noRetry: true, code: "running_outside", pid: x.pid });
        if (!x || x.code !== "not_outside") throw e;      // gone between the two reads: nothing left to close, carry on
      }
    }
    if (row) { d.launch(row, { resume: true }); return row; }
    return d.create({ cwd: ox!.cwd, account: ox!.account, resumeSid: s, name: ox!.name || undefined, permissionMode: "default" });
  }
  // What outside-sessions.js needs to leave Byx's own claude processes out (they write the same sessions/<pid>.json files).
  const liveOwn = () => { const pids = new Set<number>(), sids = new Set<string>(); for (const t of T.values()) if (t.p) { const pid = t.p.pid > 0 ? t.p.pid : t.pid; if (pid) pids.add(pid); if (t.sid) sids.add(String(t.sid).toLowerCase()); } return { pids, sids }; };
  // Sessions running outside Byx that have no row here. One that has a row shows on that row (info().outside), so each conversation appears once.
  const outside = () => { if (!OUT) return []; const known = new Set([...T.values()].map((t) => String(t.sid || "").toLowerCase())); try { return OUT.list().filter((x) => !known.has(x.sid)); } catch { return []; } };
  return { runningOutside, closeOutside, takeOver, liveOwn, outside };
}
