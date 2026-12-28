// Background work of a Claude Code chat, read from its session file: sub-agents, background shell jobs and monitors. A chat whose main turn ended
// can still have them going, and Byx shows it as running ("Running · 1 sub-agent") until they end (src/terminals/bridge/status.ts summaryOf, web/src/lib/activity.js).
//
// What the transcript says (Claude Code 2.x):
//   - a sub-agent in the foreground: an Agent (or Task) tool_use with no tool_result yet. One in the background (run_in_background, or one that went async):
//     its tool_result comes at once, with toolUseResult { isAsync, status: "async_launched", agentId }.
//   - a background shell: a Bash or PowerShell call whose result has toolUseResult.backgroundTaskId. That is one started with run_in_background, and also one
//     that ran past its timeout and was moved to the background (timedOutAfterMs; no flag on the call): every Bash / PowerShell call is watched for it.
//   - a Monitor: its tool_result comes at once, with toolUseResult { taskId, timeoutMs, persistent }; it ends by itself after timeoutMs unless persistent.
//   - a Workflow (Claude Code's own tool): its tool_result comes at once, with toolUseResult { status: "async_launched", taskId, taskType: "local_workflow" }. It counts as
//     one background job. The sub-agents it starts write to files of their own, so nothing else in the chat's file says that it runs.
//   - the end of any of them: a <task-notification> with that <task-id> and a <status> (completed, failed, stopped, killed ...), as a user line or a
//     queue-operation line. A monitor's events are task-notifications with no <status>: they do not end it. TaskStop / KillShell on an id ends it too.
//     A workflow paused from /workflows writes a note with no <status> ("Task ... was paused by the user"): it does not run, so it ends too; resumed, it is a new launch.
//     Only notes Claude Code wrote count: a queue-operation, or a user line it marks (origin.kind "task-notification", or isMeta). A person who pastes such a
//     note into a message ends nothing.
//   - an end can come before its launch: an Agent started from a REPL call gets its async_launched result (tool_use_id "repl_...", isVirtual) only when the REPL
//     call settles, which can be after the agent's completed note. The ids that ended are kept, and a launch for one of them opens nothing.
// Work that started before the process did (a resumed chat, a restart) died with the old process: counts() leaves out what is older than `since`.
// footerWork(rows) reads Claude Code's footer (" · 1 background task · ", " · 1 monitor · ", a sub-agent row "◯ general-purpose ..."), only under the prompt box
// itself (a rule, the "❯" prompt line, a rule, then the footer): a dialog with a rule in it is not a footer. The bridge uses it only to clear a count the footer no
// longer shows (an end that wrote no line, such as a kill from the /tasks dialog), never to add one, and only while the chat is idle with nothing asked. followActivity is the
// bridge's side (it reads the file); the rest is pure. test/v2-activity.test.js.

import fs from "node:fs";
import MASK from "../../../server/credential-mask.js";
type Any = any;
export interface Activity { subagents: number; background: number; monitors: number }
type Kind = keyof Activity;
interface Open { kind: Kind; at: number; until: number; use: string }
/** How a piece of work ended, from its end note or its own result. */
export type Outcome = "completed" | "failed" | "stopped";
/** One call that started work: what bridge/agents.ts names it by. id: the task or agent id, "" while a foreground sub-agent has none. name: as written (a command with all its lines), not yet masked or cut: whoever shows it masks first. */
export interface Call { use: string; kind: "agent" | "job" | "monitor"; name: string; at: number; id: string }
const WORK_KIND = { subagents: "agent", background: "job", monitors: "monitor" } as const;
const outcomeOf = (s: string): Outcome => (/^(completed|complete|done|finished|exited)$/i.test(s) ? "completed" : /^(failed|failure|error|errored|timeout|timed[_ ]out)$/i.test(s) ? "failed" : "stopped");
const NAME_KEPT = 64 << 10;      // far longer than any credential
function nameOf(tool: string, inp: Any): string {
  const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  if (tool === "Workflow") return s(inp.name) || (/\bname\s*:\s*['"`]([^'"`]+)/.exec(MASK.mask(s(inp.script))) || [])[1] || "Workflow";      // masked first: the pattern stops at a quote or could cut a value
  if (tool === "Agent" || tool === "Task") return s(inp.description) || s(inp.subagent_type);
  return s(inp.description) || s(inp.command).slice(0, NAME_KEPT);      // no cut at the line end here: a credential of two lines must be masked whole
}

const KIND_OF: Record<string, Kind> = { Agent: "subagents", Task: "subagents", Bash: "background", PowerShell: "background", Monitor: "monitors", Workflow: "background" };
const STOPS = new Set(["TaskStop", "KillShell", "KillBash"]);
const ENDED = /^(completed|complete|done|failed|failure|error|errored|stopped|killed|cancelled|canceled|timeout|timed[_ ]out|finished|exited)$/i;
const NOTE = /<task-notification>([\s\S]*?)(?:<\/task-notification>|$)/g;
const PAUSED = /^Task\b[\s\S]* was paused by the user$/;
const tag = (s: string, k: string) => { const m = new RegExp("<" + k + ">\\s*([^<]*?)\\s*</" + k + ">").exec(s); return m ? m[1] || "" : ""; };
const when = (e: Any) => { const n = Date.parse(e && e.timestamp); return Number.isFinite(n) ? n : 0; };
const textOf = (c: Any): string => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b: Any) => (b && typeof b.text === "string" ? b.text : typeof b === "string" ? b : "")).join("\n") : "");

/** The most tool calls a ledger keeps waiting for their result (the oldest goes first). */
export const PEND_MAX = 2000;
export const ZERO: Activity = Object.freeze({ subagents: 0, background: 0, monitors: 0 }) as Activity;
export const total = (a: Activity | null | undefined): number => (a ? (a.subagents || 0) + (a.background || 0) + (a.monitors || 0) : 0);

/** One chat's ledger. push(text): more of the session file (whole lines; a cut line waits for the rest). counts({ now, since }): what runs now. */
export function createActivity() {
  const pend = new Map<string, { kind: Kind | "stop"; at: number; fg: boolean; target: string; timeout: number; persistent: boolean; flag?: boolean; wf?: boolean }>();      // tool_use id -> a call waiting for its result
  const open = new Map<string, Open>();                                                   // task id -> background work that has not ended
  const gone = new Set<string>();                                                         // task ids and tool_use ids that ended (an end can come before its launch)
  const calls = new Map<string, Call>();                                                  // tool_use id -> what it started
  const outcomes = new Map<string, { outcome: Outcome; at: number }>();                   // task id and tool_use id -> how it ended
  const capped = <V>(m: Map<string, V>, k: string, v: V, max = 4000) => { m.set(k, v); if (m.size > max) m.delete(m.keys().next().value as string); };
  const ended = (k: string, outcome: Outcome, at: number) => { if (k) capped(outcomes, k, { outcome, at }); };
  let rest = "";
  // A call whose result never comes (interrupted, the chat killed mid-call) would stay forever: past PEND_MAX the oldest waiting call goes, like `gone`.
  const wait = (id: string, p: Parameters<typeof pend.set>[1]) => { pend.set(id, p); if (pend.size > PEND_MAX) pend.delete(pend.keys().next().value as string); };
  const forget = (k: string) => { if (!k) return; gone.add(k); if (gone.size > 4000) gone.delete(gone.values().next().value as string); };
  const end = (id: string) => { if (id) { open.delete(id); forget(id); } };
  function notes(text: string, at = 0) {
    if (!text || text.indexOf("<task-notification>") < 0) return;
    NOTE.lastIndex = 0; let m: RegExpExecArray | null;
    while ((m = NOTE.exec(text))) {
      const body = m[1] || "", status = tag(body, "status"), id = tag(body, "task-id"), use = tag(body, "tool-use-id");
      if (!status && PAUSED.test(tag(body, "summary")) && open.get(id)?.kind === "background") { open.delete(id); continue; }      // not `gone`: the same id may be launched again
      if (!status || !ENDED.test(status)) continue;                                        // a monitor's event, or a progress note: still running
      ended(id, outcomeOf(status), at); ended(use || open.get(id)?.use || "", outcomeOf(status), at);
      end(id);
      if (use) { forget(use); for (const [k, o] of open) if (o.use === use) open.delete(k); }
    }
  }
  function launched(p: Any, e: Any, b: Any) {
    const r = e.toolUseResult && typeof e.toolUseResult === "object" ? e.toolUseResult : {}, txt = textOf(b.content), at = when(e) || p.at;
    if (b.is_error) { if (p.kind === "subagents") ended(b.tool_use_id, /interrupted|rejected/i.test(txt) ? "stopped" : "failed", at); return; }
    const call = calls.get(b.tool_use_id);
    const add = (id: string, o: Open) => { if (call) call.id = id; if (!gone.has(id) && !gone.has(b.tool_use_id)) open.set(id, o); };      // ended already (its note came first): nothing opens
    if (p.kind === "subagents") {
      const id = r.agentId && (r.isAsync || r.status === "async_launched") ? String(r.agentId) : (/agentId:\s*([\w-]+)/.exec(txt) && /async|background/i.test(txt) ? /agentId:\s*([\w-]+)/.exec(txt)![1] : "");
      if (id) add(id, { kind: "subagents", at, until: 0, use: b.tool_use_id });
      else { if (call && r.agentId) call.id = String(r.agentId); ended(b.tool_use_id, "completed", at); if (r.agentId) ended(String(r.agentId), "completed", at); }      // a foreground agent: its result is its end
    } else if (p.wf) {
      const id = r.taskId ? String(r.taskId) : (/\bTask ID:\s*([\w-]+)/.exec(txt) || [])[1] || "";
      if (id) add(id, { kind: "background", at, until: 0, use: b.tool_use_id });
    } else if (p.kind === "background") {
      const id = r.backgroundTaskId ? String(r.backgroundTaskId) : p.flag ? ((/running in background with ID:\s*([\w-]+)/i.exec(txt) || [])[1] || "") : "";      // the text alone only for a call that asked for the background
      if (id) add(id, { kind: "background", at, until: 0, use: b.tool_use_id });
    } else if (p.kind === "monitors") {
      const id = r.taskId ? String(r.taskId) : "", ms = Number(r.timeoutMs || p.timeout) || 0, persistent = r.persistent != null ? !!r.persistent : p.persistent;
      if (id) add(id, { kind: "monitors", at, until: !persistent && ms > 0 ? at + ms : 0, use: b.tool_use_id });
    }
  }
  function line(l: string) {
    if (!l || (l.indexOf("tool_use") < 0 && l.indexOf("task-notification") < 0)) return;      // most lines are neither: skip the parse
    let e: Any; try { e = JSON.parse(l); } catch { return; }
    if (!e || e.isSidechain) return;                                                        // a sub-agent's own lines (older files keep them inline)
    if (e.type === "queue-operation") { notes(typeof e.content === "string" ? e.content : "", when(e)); return; }
    const c = e.message && e.message.content;
    if (e.type === "user" && ((e.origin && e.origin.kind === "task-notification") || e.isMeta === true)) notes(textOf(c), when(e));      // Claude Code's own note, not a person's message
    if (!Array.isArray(c)) return;
    for (const b of c) {
      if (!b || typeof b !== "object") continue;
      if (b.type === "tool_use" && e.type === "assistant") {
        const inp = b.input && typeof b.input === "object" ? b.input : {}, kind = KIND_OF[b.name];
        if (kind) capped(calls, b.id, { use: b.id, kind: WORK_KIND[kind], name: nameOf(b.name, inp), at: when(e), id: "" }, PEND_MAX);
        if (STOPS.has(b.name)) wait(b.id, { kind: "stop", at: when(e), fg: false, target: String(inp.task_id || inp.shell_id || inp.bash_id || ""), timeout: 0, persistent: false });
        else if (kind === "subagents") wait(b.id, { kind, at: when(e), fg: !inp.run_in_background, target: "", timeout: 0, persistent: false });
        else if (kind === "background") wait(b.id, { kind, at: when(e), fg: false, target: "", timeout: 0, persistent: false, flag: !!inp.run_in_background, wf: b.name === "Workflow" });      // a foreground call can be moved to the background
        else if (kind === "monitors") wait(b.id, { kind, at: when(e), fg: false, target: "", timeout: Number(inp.timeout_ms) || 0, persistent: !!inp.persistent });
      } else if (b.type === "tool_result" && pend.has(b.tool_use_id)) {
        const p = pend.get(b.tool_use_id)!; pend.delete(b.tool_use_id);
        if (p.kind === "stop") {      // a refused stop says nothing about how the work ended, and one that ended before keeps its own end
          if (!b.is_error && !outcomes.has(p.target)) { ended(p.target, "stopped", when(e)); ended(open.get(p.target)?.use || "", "stopped", when(e)); }
          end(p.target);
        } else launched(p, e, b);
      }
    }
  }
  return {
    push(text: string) {
      const all = rest + text, cut = all.lastIndexOf("\n");
      if (cut < 0) { rest = all.length > (4 << 20) ? "" : all; return; }                      // one line longer than 4 MB is not ours to keep
      rest = all.slice(cut + 1);
      for (const l of all.slice(0, cut).split("\n")) line(l);
    },
    /** now: for monitors that time out; since: the process's start (older work died with an older process). */
    counts({ now = Date.now(), since = 0 }: { now?: number; since?: number } = {}): Activity {
      const out = { subagents: 0, background: 0, monitors: 0 };
      for (const p of pend.values()) if (p.kind === "subagents" && p.fg && p.at >= since) out.subagents++;
      for (const [k, o] of open) {
        if (o.until && now > o.until) { open.delete(k); continue; }
        if (o.at >= since) out[o.kind]++;
      }
      return out;
    },
    /** The same work counts() counts, one entry each. */
    running({ now = Date.now(), since = 0 }: { now?: number; since?: number } = {}): Call[] {
      const out: Call[] = [];
      const of = (use: string, kind: Kind, at: number, id: string): Call => ({ use, kind: WORK_KIND[kind], name: calls.get(use)?.name || "", at, id });
      for (const [use, p] of pend) if (p.kind === "subagents" && p.fg && p.at >= since) out.push(of(use, "subagents", p.at, ""));
      for (const [k, o] of open) if (!(o.until && now > o.until) && o.at >= since) out.push(of(o.use, o.kind, o.at, k));
      return out;
    },
    /** Every call that started work, running or not, and how one ended (by task id or tool_use id). */
    calls: (): Call[] => [...calls.values()],
    outcome: (key: string) => outcomes.get(key),
    /** The ids of the background work that has not ended. */
    ids: (): string[] => [...open.keys()],
    /** Forget these (work only the catch-up read found, and the footer shows none). */
    drop(ids: readonly string[]) { for (const id of ids) open.delete(id); },
    /** The footer says nothing runs in the background: forget the background ones (a foreground sub-agent is part of the turn, not the footer's). */
    clearBackground() { open.clear(); },
    /** The main turn is over: a foreground sub-agent still waiting for its result lost it (interrupted, the result never written); it runs no more. When it stopped is not known (0): the list takes the last write of its file. */
    dropForeground() { for (const [k, p] of pend) if (p.kind === "subagents" && p.fg) { ended(k, "stopped", 0); pend.delete(k); } },
    /** for tests */ get size() { return pend.size + open.size; },
  };
}
export type ActivityLedger = ReturnType<typeof createActivity>;

const WORK = /\b(\d+)\s+(background tasks?|background jobs?|monitors?|shells?|bash(?:es)?|local agents?|agents?|sub-?agents?)\b/i;
const BORDER = /^\s*[\u2500\u2501\u2550-]{12,}\s*$/;
// "◯ general-purpose  17m 20s · ↓ 222.9k tokens": a sub-agent's or a workflow's row under the footer; "❯ ◯ ..." when it is selected, "●" when its chat is shown (then "◯ main", the chat itself, is there too: a statusline may start with ● as well).
const AGENT_ROW = /^\s*(?:\u276F\s*)?\u25EF\s+(?!main(?:\s|$))\S/, MAIN_ROW = /^\s*(?:\u276F\s*)?\u25EF\s+main(?:\s|$)/, SHOWN_ROW = /^\s*(?:\u276F\s*)?\u25CF\s+\S/;
// the footer's own line (in vim mode after "-- INSERT --"): "⏵⏵ bypass permissions on", "⏸ plan mode on", "? for shortcuts". Without it something else is drawn there (a selected row's keys, the ? help)
const MODE_LINE = /(?:^|\s)(?:\u23F5{1,2}|\u23F8|>>)\s|\? for shortcuts/;
const PROMPT = /^\s*[\u276F>](?!\s*\d+\.)(\s|$)/;      // the prompt box's first line; "❯ 1. Yes" is a dialog's choice

/**
 * What Claude Code's footer says about background work: true (it names some), false (a whole footer with none), null (no footer on the screen, or one cut short).
 * The footer is the rows under the prompt box's bottom border.
 */
export function footerWork(rows: readonly unknown[] | null | undefined): boolean | null {
  if (!Array.isArray(rows)) return null;
  let i = rows.length - 1; while (i >= 0 && !String(rows[i] || "").trim()) i--;
  let b = -1; for (let k = i; k >= 0 && k >= i - 12; k--) if (BORDER.test(String(rows[k] || ""))) { b = k; break; }
  if (b < 0) return null;
  // the prompt box: another rule a few rows up with the prompt line ("❯ " or "> ", not a dialog's "❯ 1. Yes") right under it; anything else is not a footer
  let t = -1; for (let k = b - 1; k >= 0 && k >= b - 8; k--) if (BORDER.test(String(rows[k] || ""))) { t = k; break; }
  if (t < 0 || !PROMPT.test(String(rows[t + 1] || ""))) return null;
  const foot = rows.slice(b + 1, i + 1).map((r) => String(r || ""));
  if (!foot.length) return null;
  if (foot.some((r) => WORK.test(r) || AGENT_ROW.test(r)) || (foot.some((r) => MAIN_ROW.test(r)) && foot.some((r) => SHOWN_ROW.test(r)))) return true;
  if (foot.some((r) => /\u2026\s*$/.test(r))) return null;                                   // cut short: the words may be in the part not drawn
  return foot.some((r) => MODE_LINE.test(r)) ? false : null;
}

// ---- the bridge's side: follow one chat's session file from where the last call stopped (a new or shorter file starts over, from its last START_BYTES),
// and the footer guard. A file longer than that is also read from where this process started (startOffset), BACK_BYTES a call, into a second ledger that takes over once
// it has caught up: work launched hours ago is counted again after a Byx restart. Until then the counts are the tail's. w: the bridge's watcher (it keeps the fields below). Returns the counts, or null when nothing runs (or the process is not running).
export const START_BYTES = 4 << 20, READ_MAX = 8 << 20, BACK_BYTES = 2 << 20, FOOTER_QUIET_MS = 4000;
export interface ActState { act?: ActivityLedger | null; actFile?: string | null; actOff?: number; actQuiet?: number; actFootSeen?: boolean; actBack?: { act: ActivityLedger; off: number } | null; actOld?: string[] }

function readAt(file: string, off: number, len: number): Buffer {
  const fd = fs.openSync(file, "r");
  try { const b = Buffer.alloc(len); return b.subarray(0, fs.readSync(fd, b, 0, len, off)); } finally { fs.closeSync(fd); }
}
/** A place in the file at or before its first line written at `since` (ms), found by halving: lines are in time order. Never after it; it can be a few MB before (a probe with no time in it looks earlier). */
export function startOffset(file: string, size: number, since: number): number {
  const PROBE = 256 << 10; let lo = 0, hi = size;
  while (hi - lo > (1 << 20)) {
    const mid = Math.floor((lo + hi) / 2), text = readAt(file, mid, PROBE).toString("latin1");
    let last = 0; for (const m of text.matchAll(/"timestamp":"(\d{4}-[^"]{10,30})"/g)) last = Math.max(last, Date.parse(m[1]!) || 0);
    if (last && last < since) lo = mid; else hi = mid;      // no time there (one long line): look earlier, never later
  }
  return lo;
}
// o.calm: the chat is idle with nothing asked of the person and the screen is not being restarted; only then is the footer trusted. A chat with no process
// (o.live false) is not read at all: its work died with it, and reading every stopped chat's file would hold up the server at start.
export function followActivity(w: ActState, file: string | null, o: { now: number; since: number; live: boolean; calm?: boolean; rows?: readonly unknown[] | null; quietMs?: number; onText?: (text: string, start: boolean) => void }): Activity | null {
  if (!file) { w.act = null; w.actFile = null; w.actOff = 0; w.actBack = null; return null; }
  if (!o.live) { w.actQuiet = 0; return null; }
  let st: fs.Stats; try { st = fs.statSync(file); } catch { w.actBack = null; return null; }      // the file is gone: no catch-up to wait for
  const fresh = !w.act || w.actFile !== file || st.size < (w.actOff || 0);
  if (!w.act || w.actFile !== file || st.size < (w.actOff || 0)) { w.act = createActivity(); w.actFile = file; w.actOff = st.size > START_BYTES ? st.size - START_BYTES : 0; w.actQuiet = 0; w.actBack = null; w.actOld = [];
    if (w.actOff && o.since > 0) { try { const from = startOffset(file, w.actOff, o.since); w.actBack = { act: createActivity(), off: from }; } catch { /* the tail alone */ } }
  }
  if (st.size > (w.actOff || 0)) {
    let fd = -1;
    try { fd = fs.openSync(file, "r"); const len = Math.min(st.size - (w.actOff || 0), READ_MAX), b = Buffer.alloc(len), n = fs.readSync(fd, b, 0, len, w.actOff || 0); w.actOff = (w.actOff || 0) + n; const text = b.slice(0, n).toString("utf8"); w.act.push(text); if (o.onText) o.onText(text, fresh); }
    catch { /* read again next time */ } finally { if (fd >= 0) fs.closeSync(fd); }
  }
  if (w.actBack && !fresh) {
    const k = w.actBack, end = w.actOff || 0;
    try { const b = readAt(file, k.off, Math.min(end - k.off, BACK_BYTES)); k.off += b.length; k.act.push(b.toString("utf8")); if (k.off >= end) { const had = new Set(w.act.ids()); w.actOld = k.act.ids().filter((id) => !had.has(id)); w.act = k.act; w.actBack = null; } }
    catch { w.actBack = null; }
  }
  if (o.calm === true) w.act.dropForeground();      // idle: the main turn ended, and a foreground sub-agent is part of it
  let c = w.act.counts({ now: o.now, since: o.since });
  const foot = o.calm === false ? null : footerWork(o.rows || null);
  if (foot === true) { w.actFootSeen = true; w.actQuiet = 0; }
  else if (foot === false && w.actFootSeen && c.background + c.monitors + c.subagents > 0) {      // this Claude Code shows its background work in the footer, and now shows none
    if (!w.actQuiet) w.actQuiet = o.now;
    else if (o.now - w.actQuiet >= (o.quietMs != null ? o.quietMs : FOOTER_QUIET_MS)) { w.act.clearBackground(); w.act.dropForeground(); w.actQuiet = 0; w.actBack = null; c = w.act.counts({ now: o.now, since: o.since }); }
  } else if (foot === false && w.actOld && w.actOld.length) {      // work only the catch-up read found, which may have ended long ago with no note: a whole footer with none is enough to drop it
    if (!w.actQuiet) w.actQuiet = o.now;
    else if (o.now - w.actQuiet >= (o.quietMs != null ? o.quietMs : FOOTER_QUIET_MS)) { w.act.drop(w.actOld); w.actOld = []; w.actQuiet = 0; c = w.act.counts({ now: o.now, since: o.since }); }
  } else w.actQuiet = 0;
  return total(c) > 0 ? c : null;
}
