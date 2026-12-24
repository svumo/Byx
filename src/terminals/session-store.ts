// Who exists: the terminal records (the T map) and terminals.json, which keeps them across a restart. Persistence is who exists, not the screen: a terminal that was running
// when Byx stopped comes back as "stopped" and can be resumed.
import fs from "node:fs";
import path from "node:path";
import jsonlTail from "../../server/jsonl-tail.js";
import type { Term } from "./types.ts";

const { createTail } = jsonlTail;

export interface SessionStore {
  T: Map<string, Term>;
  /** save soon (300 ms, coalesced) */
  persist(): void;
  /** read terminals.json: every row comes back stopped */
  load(): void;
  /** taken: an id with no row that may not be used all the same (a tmux session of that name still runs). */
  nextId(taken?: (id: string) => boolean): string;
  /** a fresh record from a row (persisted fields, the rest at their starting values) */
  blank(r: Partial<Term> & { id: string }): Term;
  get(id: unknown): Term | null;
}

/** transcriptOf: a stopped row's session file when it can be found without its hook events (agents/claude.ts sessionFile: where Claude Code keeps it), or null. */
export function createSessionStore(o: { dataDir: string; stateFile: string; log: (s: string) => void; transcriptOf?: (t: Term) => string | null }): SessionStore {
  const { dataDir, stateFile, log } = o;
  const T = new Map<string, Term>();
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  fs.mkdirSync(dataDir, { recursive: true });

  // The write is asynchronous (off the event loop: on a busy Windows box a synchronous write was seen to block it for 2 s), one at a time; a change meanwhile saves again after it.
  let saving = false, again = false;
  function save(): void {
    if (saving) { again = true; return; }
    try {
      const rows = [...T.values()].map((t) => ({ id: t.id, name: t.name, cwd: t.cwd, sid: t.sid, model: t.model, running: t.running || undefined, pinned: t.pinned || undefined, pickNewer: t.pickNewer || undefined, waitLabel: t.waitLabel || undefined, modelAt: t.modelAt || undefined, oldPin: t.oldPin || undefined, resumeNote: t.resumeNote || undefined, permissionMode: t.permissionMode, account: t.account, allowedTools: t.allowedTools, disallowedTools: t.disallowedTools, addDirs: t.addDirs && t.addDirs.length ? t.addDirs : undefined, source: t.source, createdAt: t.createdAt, turns: t.turns, lastActiveAt: t.lastActiveAt, pid: t.p ? t.pid : null, closedIdle: t.closedIdle || undefined, signedInAt: t.signedInAt || undefined }));      // pid: only while the process is alive (a restart brings every terminal back stopped)
      const text = JSON.stringify({ v: 1, terminals: rows }, null, 1), tmp = stateFile + ".tmp";
      saving = true;
      const done = (e: NodeJS.ErrnoException | null) => { if (e) log("terminals: could not save state: " + e.message); saving = false; if (again) { again = false; save(); } };
      fs.writeFile(tmp, text, (e) => { if (e) return done(e); fs.rename(tmp, stateFile, done); });
    } catch (e) { saving = false; log("terminals: could not save state: " + (e as Error).message); }
  }
  const persist = (): void => { if (saveTimer) return; saveTimer = setTimeout(() => { saveTimer = null; save(); }, 300); };

  function blank(r: Partial<Term> & { id: string }): Term {
    return { id: r.id, name: r.name || "claude", cwd: r.cwd!, sid: r.sid!, model: r.model || "", permissionMode: r.permissionMode || "default", account: r.account || "", allowedTools: r.allowedTools || [], disallowedTools: r.disallowedTools || [], addDirs: r.addDirs || [], source: r.source || "ui",
      createdAt: r.createdAt || Date.now(), lastActiveAt: r.lastActiveAt || null, turns: r.turns || 0, launchedAt: 0, status: r.status || "stopped", needsInput: null, p: null, pid: null, buf: "", subs: new Set(),
      eventsFile: path.join(dataDir, r.id + ".events.jsonl"), events: createTail(path.join(dataDir, r.id + ".events.jsonl")), sessionStarted: false, ready: false, lastOutAt: 0, lastEventAt: 0, transcript: null, promptId: null, lastPrompt: "", lastText: "", killed: false, trustTaps: 0, exitCode: null, lastError: null, needsLogin: false, needsChk: 0, closedIdle: r.closedIdle || null, signedInAt: r.signedInAt || null,
      running: r.running || "", pinned: r.pinned || "", pickNewer: !!r.pickNewer, waitLabel: r.waitLabel || "", modelAt: r.modelAt || 0, oldPin: !!r.oldPin, resumeNote: r.resumeNote || "" };
  }
  function load(): void {
    let j; try { j = JSON.parse(fs.readFileSync(stateFile, "utf8")); } catch { return; }
    for (const r of (j && j.terminals) || []) {
      if (!r || !/^t\d{1,8}$/.test(r.id) || T.has(r.id)) continue;
      const t = blank({ ...r, status: "stopped" });
      if (o.transcriptOf) { try { t.transcript = o.transcriptOf(t); } catch { /* not found: the hook events may still name it */ } }
      T.set(r.id, t);
    }
  }
  const nextId = (taken: (id: string) => boolean = () => false): string => { let n = 1; for (const k of T.keys()) n = Math.max(n, +k.slice(1) + 1); while (taken("t" + n)) n++; return "t" + n; };
  const get = (id: unknown): Term | null => T.get(String(id)) || null;
  return { T, persist, load, nextId, blank, get };
}
