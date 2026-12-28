// Sub-agents, background jobs and monitors by name (the summary's `work`), and one sub-agent's conversation, read only (docs/adr/0010-sub-agents.md).
// What is read: the chat's activity ledger (activity.ts) and, beside its session file, <session>/subagents/agent-<id>.jsonl and agent-<id>.meta.json
// (description, agentType, toolUseId, enclosingToolUseId, parentAgentId, finished). workflows/ under it is not read: a workflow is one job.
// An agent id from a page is only ever matched against the listing of that chat's own folder, never joined into a path.
import fs from "node:fs";
import path from "node:path";
import MASK from "../../../server/credential-mask.js";
import { dirChangeCount, SLOW_MS } from "../../lib/file-changes.ts";
import { createActivity, START_BYTES, type ActivityLedger, type Call } from "./activity.ts";
import { readTail, type TailState } from "./transcript-tail.ts";

type Any = any;
export const WORK_MAX = 40, DONE_MAX = 100, NOW_MAX = 20;
export const AGENT_FIRST_BYTES = 4 << 20, TASK_BYTES = 1 << 20;
const ID = /^[A-Za-z0-9_-]{1,80}$/;
const FILE = /^agent-([A-Za-z0-9_-]{1,80})\.jsonl$/;

export interface WorkEntry { id: string; use: string; kind: "agent" | "job" | "monitor"; name: string; state: "running"; startedAt: number; parent?: string; step?: string; canOpen: boolean }
export interface AgentEntry extends Omit<WorkEntry, "state"> { state: "running" | "finished" | "failed" | "stopped"; endedAt?: number; now?: string }
interface Disk { id: string; file: string; meta: Any; start: number }
export interface AgentScan { dir: string; count: number | null; at: number; list: Disk[]; metas: Map<string, { key: string; meta: Any }>; starts: Map<string, number> }

const clean = (s: unknown, max = 80) => MASK.mask(String(s || "")).slice(0, max);      // masked before the cut: a value lying across it would no longer be recognised
const folderOf = (transcript: string) => path.join(path.dirname(transcript), path.basename(transcript, ".jsonl"), "subagents");

/** The folder's real path must be the session's own, and the file a regular file (not a link). */
function safeFolder(transcript: string): string | null {
  const dir = folderOf(transcript);
  try { return fs.realpathSync(dir) === path.join(fs.realpathSync(path.dirname(transcript)), path.basename(transcript, ".jsonl"), "subagents") ? dir : null; } catch { return null; }
}
const regular = (file: string) => { try { return fs.lstatSync(file).isFile(); } catch { return false; } };

function readPart(file: string, pos: number, len: number): string {
  let fd: number; try { fd = fs.openSync(file, "r"); } catch { return ""; }
  try { const b = Buffer.alloc(len); return b.subarray(0, fs.readSync(fd, b, 0, len, pos)).toString("utf8"); } catch { return ""; } finally { fs.closeSync(fd); }
}

/** The agents of one session's folder, read again only when something in it changed. */
export function scanAgents(cache: AgentScan | null, transcript: string | null): AgentScan {
  const dir = transcript ? folderOf(transcript) : "";
  const c: AgentScan = cache && cache.dir === dir ? cache : { dir, count: null, at: 0, list: [], metas: new Map(), starts: new Map() };
  if (!transcript) return c;
  const count = dirChangeCount(dir), now = Date.now();
  if (c.at && count !== null && count === c.count && now - c.at < SLOW_MS) return c;
  c.count = count; c.at = now; c.list = [];
  if (!safeFolder(transcript)) return c;
  let entries: fs.Dirent[]; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return c; }
  const names = new Set(entries.filter((e) => e.isFile()).map((e) => e.name));
  for (const n of names) {
    const m = FILE.exec(n); if (!m) continue;
    const id = m[1]!, file = path.join(dir, n), info = "agent-" + id + ".meta.json";
    let had = c.metas.get(id);
    if (names.has(info) && !(had && had.meta.finished === true)) {
      try { const st = fs.statSync(path.join(dir, info)), key = st.mtimeMs + ":" + st.size; if (!had || had.key !== key) { had = { key, meta: JSON.parse(fs.readFileSync(path.join(dir, info), "utf8")) || {} }; c.metas.set(id, had); } } catch { /* half written: the next look */ }
    }
    let start = c.starts.get(id) || 0;
    if (!start) {
      start = Date.parse((/"timestamp":"([^"]{10,40})"/.exec(readPart(file, 0, 64 << 10)) || [])[1] || "") || 0;
      if (start) c.starts.set(id, start); else { try { start = fs.statSync(file).mtimeMs; } catch { /* gone */ } }
    }
    c.list.push({ id, file, meta: (had && had.meta) || {}, start });
  }
  return c;
}

const stepOf = (use: string, meta: Any): string => {
  const u = String((meta && meta.toolUseId) || use || "");
  return u.startsWith("repl_") && meta && meta.enclosingToolUseId ? String(meta.enclosingToolUseId) : u;
};
function entryOf(c: Call | null, d: Disk | null): WorkEntry {
  const meta = (d && d.meta) || {}, kind = c ? c.kind : "agent", id = (c && c.id) || (d && d.id) || (c ? c.use : ""), use = (c && c.use) || String(meta.toolUseId || "");
  const name = kind === "agent" ? meta.description || (c && c.name) || meta.agentType || "Sub-agent" : (c && c.name) || (kind === "job" ? "Background job" : "Monitor");
  const step = stepOf(use, meta);
  return { id, use, kind, name: clean(name), state: "running", startedAt: (c && c.at) || (d && d.start) || 0, ...(meta.parentAgentId ? { parent: String(meta.parentAgentId) } : {}), ...(step ? { step } : {}), canOpen: kind === "agent" && !!d };
}
/** The folder's agent a call started. */
const diskFor = (c: Call, disk: Disk[]) => (c.kind !== "agent" ? null : disk.find((d) => d.id === c.id) || disk.find((d) => !!d.meta.toolUseId && d.meta.toolUseId === c.use) || null);

/** What runs now, oldest first. An agent the ledger does not know yet (its launch line is not written) counts only while the turn it started in runs. */
export function buildWork(act: ActivityLedger | null, disk: Disk[], o: { now: number; since: number; turnStart: number; mainRunning: boolean }): WorkEntry[] {
  const out: WorkEntry[] = [], used = new Set<string>(), ids = new Set<string>();
  const add = (e: WorkEntry) => { out.push(e); ids.add(e.id); };
  for (const c of act ? act.running({ now: o.now, since: o.since }) : []) { const d = diskFor(c, disk); if (d) used.add(d.id); add(entryOf(c, d)); }
  let rest = disk.filter((d) => !used.has(d.id) && d.meta.finished !== true && !(act && (act.outcome(d.id) || (d.meta.toolUseId && act.outcome(String(d.meta.toolUseId))))));
  for (const d of rest) if (!d.meta.parentAgentId && o.mainRunning && d.start >= o.turnStart) add(entryOf(null, d));
  for (let more = true; more;) { more = false; rest = rest.filter((d) => !ids.has(d.id)); for (const d of rest) if (d.meta.parentAgentId && ids.has(String(d.meta.parentAgentId)) && !ids.has(d.id)) { add(entryOf(null, d)); more = true; } }
  return out.sort((a, b) => a.startedAt - b.startedAt).slice(0, WORK_MAX);
}

/** Running work first, then the newest finished. */
export function listEntries(act: ActivityLedger | null, disk: Disk[], work: WorkEntry[]): AgentEntry[] {
  const running = new Set(work.map((w) => w.id)), done: AgentEntry[] = [], seen = new Set<string>();
  const finished = (e: WorkEntry, d: Disk | null) => {
    if (running.has(e.id) || seen.has(e.id)) return;
    seen.add(e.id);
    const out = act && (act.outcome(e.id) || (e.use ? act.outcome(e.use) : undefined));
    const state = out ? (out.outcome === "completed" ? "finished" : out.outcome) : d && d.meta.finished === true ? "finished" : "stopped";
    let endedAt = (out && out.at) || 0; if (!endedAt && d) { try { endedAt = fs.statSync(d.file).mtimeMs; } catch { /* gone */ } }
    done.push({ ...e, state, ...(endedAt ? { endedAt } : {}) });
  };
  const used = new Set<string>();
  for (const c of act ? act.calls() : []) { const d = diskFor(c, disk); if (d) used.add(d.id); if (d || c.id) finished(entryOf(c, d), d); }
  for (const d of disk) if (!used.has(d.id)) finished(entryOf(null, d), d);
  done.sort((a, b) => (b.endedAt || b.startedAt) - (a.endedAt || a.startedAt));
  return [...work, ...done.slice(0, DONE_MAX)];
}

/** One line of what an agent does now, from the last 64 KB of its file. */
export function nowLine(file: string): string {
  let size = 0; try { size = fs.statSync(file).size; } catch { return ""; }
  const lines = readPart(file, Math.max(0, size - (64 << 10)), Math.min(size, 64 << 10)).split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    let e: Any; try { e = JSON.parse(lines[i]!); } catch { continue; }
    if (!e || e.type !== "assistant" || !e.message || !Array.isArray(e.message.content)) continue;
    for (let k = e.message.content.length - 1; k >= 0; k--) {
      const b = e.message.content[k];
      if (b && b.type === "tool_use") { const p = b.input || {}, what = p.description || p.command || p.file_path || p.pattern || ""; return clean((b.name + (what ? ": " + String(what) : "")).split("\n")[0]); }
      if (b && b.type === "text" && String(b.text || "").trim()) return clean(String(b.text).trim().split("\n")[0]);
    }
  }
  return "";
}

/** The task an agent was given: the first user line of its file (read from at most its first MB). */
export function taskOf(file: string): { id: string; text: string } {
  for (const l of readPart(file, 0, TASK_BYTES).split("\n")) {
    let e: Any; try { e = JSON.parse(l); } catch { continue; }
    if (!e || e.type !== "user" || !e.message) continue;
    const c = e.message.content, text = typeof c === "string" ? c : Array.isArray(c) ? c.filter((b: Any) => b && b.type === "text").map((b: Any) => b.text).join("\n") : "";
    return { id: String(e.uuid || ""), text: clean(text, 20000) };
  }
  return { id: "", text: "" };
}

/** What the ledger of a chat with no process says, from the newest part of its session file. */
function ledgerOfFile(file: string): ActivityLedger {
  const act = createActivity(); let size = 0; try { size = fs.statSync(file).size; } catch { return act; }
  act.push(readPart(file, Math.max(0, size - START_BYTES), Math.min(size, START_BYTES)) + "\n");
  return act;
}

interface View extends TailState { id: string; name: string; file: string; subs: Set<(m: Any) => unknown>; task: { id: string; text: string }; info: string }

/**
 * The bridge's side. look(id): the chat's watcher and terminal (throws when there is none). Watchers carry act, work and agentScan.
 * One reader per agent, shared by every socket that views it; it goes with the last one.
 */
export function createAgentViews(d: { look: (id: string) => { w: Any; t: Any }; bad: (msg: string, code?: string) => Error; image: (id: string) => TailState["image"]; snapshot: <T>(items: T[], limit: number) => { items: T[]; truncatedBefore: number } }) {
  const views = new Map<string, View>();
  const none = () => d.bad("no such sub-agent", "no_such_agent");
  const listOf = (w: Any, t: Any): AgentEntry[] => {
    if (w.cli || !t.transcript) return [];
    w.agentScan = scanAgents(w.agentScan || null, t.transcript);
    return listEntries(t.p ? w.act : ledgerOfFile(t.transcript), w.agentScan.list, w.work || []);
  };
  /** The file of an agent of this chat, or not found. */
  function fileOf(id: string, agent: unknown): string {
    const { w, t } = d.look(id);
    if (w.cli || typeof agent !== "string" || !ID.test(agent) || !t.transcript) throw none();
    const dir = safeFolder(t.transcript); if (!dir) throw none();
    let names: fs.Dirent[]; try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { throw none(); }
    const hit = names.find((e) => e.isFile() && e.name === "agent-" + agent + ".jsonl");
    if (!hit) throw none();
    return path.join(dir, hit.name);
  }
  function make(id: string, name: string, file: string): View {
    const { w } = d.look(id);
    return { id, name, file, subs: new Set(), task: taskOf(file), info: "", agent: w.agent, image: d.image(id), norm: null, trFile: null, trOff: 0, partialRead: false, title: null, titleAt: 0, titleKey: "" };
  }
  const infoOf = (v: View) => {
    const { w, t } = d.look(v.id), e = listOf(w, t).find((x) => x.id === v.name);
    return e ? { name: e.name, state: e.state, startedAt: e.startedAt, ...(e.endedAt ? { endedAt: e.endedAt } : {}) } : null;
  };
  const notTask = (v: View, items: Any[]) => items.filter((i) => !(i && i.id === v.task.id && i.role === "user"));
  function snapshotOf(v: View, limit: number) {
    readTail(v, v.file, AGENT_FIRST_BYTES);
    const all = notTask(v, (v.norm ? v.norm.items() : []) as Any[]), s = d.snapshot(all, limit), info = infoOf(v);
    return { agent: v.name, items: MASK.maskDeep(s.items) as Any[], truncatedBefore: s.truncatedBefore, partial: v.partialRead, task: v.task.text, info };
  }
  return {
    list(id: string): AgentEntry[] {
      const { w, t } = d.look(id); let now = 0;
      return listOf(w, t).map((e) => (e.state === "running" && e.canOpen && now++ < NOW_MAX ? { ...e, now: nowLine(path.join(folderOf(t.transcript), "agent-" + e.id + ".jsonl")) } : e));
    },
    fileOf,
    snapshot(id: string, agent: unknown, limit = 300) {
      const file = fileOf(id, agent);
      return snapshotOf(views.get(id + " " + agent) || make(id, String(agent), file), limit);
    },
    open(id: string, agent: unknown, reply: (m: Any) => unknown, limit?: number) {
      const file = fileOf(id, agent), key = id + " " + agent, v = views.get(key) || make(id, String(agent), file);
      const snap = snapshotOf(v, limit || 300);
      v.info = JSON.stringify(snap.info); v.subs.add(reply); views.set(key, v);
      return snap;
    },
    close(id: string, agent: unknown, reply: (m: Any) => unknown) { const key = id + " " + agent, v = views.get(key); if (v) { v.subs.delete(reply); if (!v.subs.size) views.delete(key); } },
    drop(reply: (m: Any) => unknown) { for (const [k, v] of views) { v.subs.delete(reply); if (!v.subs.size) views.delete(k); } },
    remove(id: string) { for (const [k, v] of views) if (v.id === id) views.delete(k); },
    /** New lines and a changed state, to whoever views an agent of this chat. */
    update(id: string) {
      for (const [key, v] of views) {
        if (v.id !== id) continue;
        const tell = (m: Any) => { for (const fn of [...v.subs]) if (fn(m) === false) v.subs.delete(fn); };
        const r = regular(v.file) ? readTail(v, v.file, AGENT_FIRST_BYTES) : null;
        if (!r) { tell({ type: "v2_term_error", id, op: "agent_open", error: "no such sub-agent", code: "no_such_agent" }); views.delete(key); continue; }
        const info = infoOf(v), json = JSON.stringify(info), moved = json !== v.info; v.info = json;
        if (r.reset) tell({ type: "v2_term_agent_snapshot", id, ...snapshotOf(v, 300) });
        else if (r.changed.length || moved) tell({ type: "v2_term_agent_items", id, agent: v.name, upserts: notTask(v, r.changed as Any[]), info });
        if (!v.subs.size) views.delete(key);
      }
    },
    readers: () => views.size,
  };
}
