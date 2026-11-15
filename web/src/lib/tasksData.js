// Tasks: the pure rules behind the Tasks, New task, Needs you and Project settings screens, plus the small loader that keeps
// the task list in the app store from the real API (GET /api/v2/tasks, ws v2_tasks_sync -> tasks_all, task_update, load).
// Contract: v2/tasks/README.md. Everything above `createTasksFeed` is DOM-free and unit-tested in node.
import { getJson, postJson } from "./socket.js";

// ---- states

/** A task's state as the status language shows it: running green, idle grey, needs-you amber, failed red. */
export function kindOf(t) {
  if (!t) return "idle";
  switch (t.state) {
    case "running": return "running";
    case "queued": return "running";
    case "needs_you": return "needs";
    case "failed": return "failed";
    case "review": return "review";
    case "done": return "done";
    default: return "stopped";
  }
}
export const STATE_LABEL = { queued: "Starting", running: "Running", needs_you: "Needs you", review: "Ready to review", done: "Done", failed: "Failed", stopped: "Stopped" };
export const stateLabel = (t) => (t ? (t.state === "queued" && t.reason === "routing" ? "Routing" : t.state === "stopped" && t.reason === "paused" ? "Paused" : STATE_LABEL[t.state] || t.state) : "");

export const pct = (c) => (typeof c === "number" && Number.isFinite(c) ? Math.round(c * 100) : null);
export const pctText = (c) => (pct(c) == null ? "" : pct(c) + "%");

// ---- filters and groups

export const FILTERS = [
  { id: "all", label: "All" },
  { id: "needs", label: "Needs you" },
  { id: "running", label: "Running" },
  { id: "review", label: "Review" },
  { id: "done", label: "Done" },
];
export function matchesFilter(t, f) {
  if (f === "needs") return t.state === "needs_you" || t.state === "failed";
  if (f === "running") return t.state === "running" || t.state === "queued";
  if (f === "review") return t.state === "review";
  if (f === "done") return t.state === "done" || t.state === "stopped";
  return true;
}
export function tabCounts(tasks) {
  const out = {};
  for (const f of FILTERS) out[f.id] = (tasks || []).filter((t) => matchesFilter(t, f.id)).length;
  return out;
}
export const FILTER_IDS = FILTERS.map((f) => f.id);
export const asFilter = (v) => (FILTER_IDS.includes(v) ? v : "all");

/** project / server filters. project "" = all, "!" = unrouted. */
export function applyScope(tasks, { project = "", server = "" } = {}) {
  return (tasks || []).filter((t) => (!project || (project === "!" ? !t.projectId : t.projectId === project)) && (!server || t.machine === server));
}

const GROUPS = [
  { key: "needs", title: "Needs you", color: "var(--warn)", has: (t) => t.state === "needs_you" || t.state === "failed" },
  { key: "running", title: "Running", color: "var(--live)", has: (t) => t.state === "running" || t.state === "queued" },
  { key: "review", title: "Review", color: "var(--accl)", has: (t) => t.state === "review" },
  { key: "stopped", title: "Stopped", color: "var(--tx3)", has: (t) => t.state === "stopped" },
  { key: "done", title: "Done", color: "var(--tx3)", has: (t) => t.state === "done" },
];
/** Tasks in the order the screen shows them: groups, newest activity first inside each. Empty groups are left out. */
export function groupTasks(tasks, filter = "all", doneLimit = 30) {
  const list = (tasks || []).filter((t) => matchesFilter(t, filter));
  const out = [];
  for (const g of GROUPS) {
    let rows = list.filter(g.has).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    const count = rows.length;
    if (!count) continue;
    if (g.key === "done") rows = rows.slice(0, doneLimit);
    out.push({ key: g.key, title: g.title, color: g.color, count, rows });
  }
  return out;
}

// ---- row text

/** The grey line after the project: why the task is where it is. */
export function rowNote(t) {
  if (!t) return "";
  const q = t.question;
  if (t.state === "needs_you" && q) {
    if (q.kind === "router") {
      const o = (q.options || []).filter((x) => x.project && x.confidence != null).slice(0, 2).map((x) => x.project + " " + pctText(x.confidence));
      return q.error ? "Routing failed, pick a project" : o.length ? o.join(", ") : "pick a project";
    }
    if (q.kind === "permission") return "waiting for permission";
    if (q.kind === "approval") return "waiting for approval";
  }
  if (t.state === "failed") return String(t.reason || "failed").split(/\r?\n/)[0];
  if (t.state === "review") { const d = t.result && t.result.diff; return d ? "diff +" + d.insertions + " −" + d.deletions + " ready" : "ready to look at"; }
  if (t.state === "queued") return t.reason === "routing" ? "working out the project" : t.reason || "starting";
  if (t.state === "stopped") return t.reason || "stopped";
  if (t.state === "done") { const d = t.result && t.result.diff; return d ? "+" + d.insertions + " −" + d.deletions + " in " + d.files + " file" + (d.files === 1 ? "" : "s") : ""; }
  return t.attempt > 1 ? "attempt " + t.attempt : "";
}

/** "3m", "2h", "5d"; clock text for the timeline is clockText. */
export function shortAgo(ms, now = Date.now()) {
  if (!ms) return "";
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return "now";
  const m = Math.round(s / 60); if (m < 60) return m + "m";
  const hr = Math.round(m / 60); if (hr < 24) return hr + "h";
  return Math.round(hr / 24) + "d";
}
export function longAgo(ms, now = Date.now()) {
  const s = shortAgo(ms, now);
  if (!s) return "";
  if (s === "now") return "just now";
  const unit = s.endsWith("m") ? "min" : s.endsWith("h") ? "hour" : "day", n = parseInt(s, 10);
  return n + " " + unit + (unit === "min" || n === 1 ? "" : "s") + " ago";
}
export function clockText(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
}

export function diffText(result) {
  const d = result && result.diff;
  if (!d) return null;
  return { plus: "+" + d.insertions, minus: "−" + d.deletions, files: d.files + " file" + (d.files === 1 ? "" : "s"), untracked: d.untracked || 0 };
}

// ---- router

/** What the router thought, for the router card. null until the router has run. */
export function routerView(t) {
  const r = t && t.router;
  if (!r) return null;
  return { project: r.project || null, confidence: typeof r.confidence === "number" ? r.confidence : 0, percent: pct(r.confidence) || 0, reasons: Array.isArray(r.reasons) ? r.reasons : [], alternatives: Array.isArray(r.alternatives) ? r.alternatives : [], error: r.error || null };
}

/**
 * Where a freshly created task is, for the New task card:
 *  routing   no answer from the router yet
 *  started   routed above the project's threshold, the server started it by itself
 *  ask       routed below it (or the router failed): waiting for the person in Needs you
 *  chosen    the person picked the project (or pinned it up front)
 *  failed / stopped / done / review as they happen
 */
export function intakePhase(t) {
  if (!t) return "none";
  if (t.state === "failed") return "failed";
  if (t.state === "stopped") return "stopped";
  if (t.state === "done") return "done";
  if (t.state === "needs_you" && t.question && t.question.kind === "router") return "ask";
  if (t.pinned && t.pinned.project) return "chosen";
  if (!t.router) return t.projectId ? "started" : "routing";
  if (t.router.project && t.projectId && t.projectId === t.router.project) return "started";
  if (t.projectId) return "chosen";
  return "routing";
}

/** The footer line under the router card; threshold is the matched project's autostartThreshold (0 to 1) or null. */
export function intakeLine(t, threshold) {
  const phase = intakePhase(t), r = routerView(t), th = threshold == null ? null : Math.round(threshold * 100);
  switch (phase) {
    case "routing": return "Pi is reading it and working out which project it belongs to.";
    case "started": return r && th != null ? "Started by itself, because " + r.percent + "% is at or above this project's " + th + "% threshold." : "Started.";
    case "ask": return r && r.error ? "The router could not decide (" + r.error + "), so nothing started." : r && r.project && th != null ? "Only " + r.percent + "% sure, under " + r.project + "'s " + th + "% threshold, so nothing started. Pick a project." : "No project matched, so nothing started. Pick a project.";
    case "chosen": return "You chose the project, so it started without asking.";
    case "failed": return t.reason || "The task failed.";
    case "stopped": return t.reason ? "Stopped: " + t.reason : "Stopped.";
    case "done": return "Finished.";
    default: return "";
  }
}

// ---- what the person can do with a task

/** Buttons for the detail panel, in order. kind: the action id the UI maps to a POST. */
export function actionsFor(t) {
  if (!t) return [];
  const a = [];
  const term = !!(t.links && t.links.terminalId), run = !!(t.links && t.links.runId);
  switch (t.state) {
    case "running": if (term && !run) a.push({ id: "pause", label: "Pause" }); a.push({ id: "stop", label: "Stop", danger: true }); break;
    case "queued": a.push({ id: "stop", label: "Stop", danger: true }); break;
    case "needs_you": case "review": a.push({ id: "stop", label: "Stop", danger: true }); break;
    case "stopped": if (!(run && !term)) a.push({ id: "resume", label: "Resume", primary: true }); a.push({ id: "retry", label: "Retry" }); break;
    case "failed": a.push({ id: "retry", label: "Try once more", primary: true }); a.push({ id: "stop", label: "Discard", danger: true }); break;
    default: break;
  }
  return a;
}

/** Where "Open chat" / "Terminal" go. Workflow tasks use the task id as their chat id, so they have no pi chat to open. */
export function linksFor(t) {
  const l = (t && t.links) || {};
  return { terminal: l.terminalId ? "#/sessions/" + encodeURIComponent(l.terminalId) : null, chat: l.chatId && !l.runId ? "#/sessions/" + encodeURIComponent(l.chatId) : null, runId: l.runId || null, worktree: l.worktree || null, branch: l.branch || null };
}

/** The Needs you item for a task that is waiting on the person (the same shape GET /api/v2/needs-you returns), or null. */
export function itemFromTask(t) {
  if (!t) return null;
  const base = { taskId: t.id, project: t.projectId || null, at: t.updatedAt, title: t.title, detail: t.reason || "", question: t.question || null };
  if (t.state === "needs_you" && t.question) return { ...base, id: t.id + ":" + t.question.kind, group: "needs", kind: t.question.kind };
  if (t.state === "failed") return { ...base, id: t.id + ":failed", group: "needs", kind: "failed", question: null, error: t.reason || null };
  if (t.state === "review") return { ...base, id: t.id + ":review", group: "review", kind: "review", question: t.question || { kind: "review" }, detail: (() => { const d = t.result && t.result.diff; return d ? d.files + " files, +" + d.insertions + " −" + d.deletions : "Finished, ready to look at"; })() };
  return null;
}
const FROM = { "new-task": "your New task box", "project-plus": "a project's +", "quick-change": "Quick change", schedule: "a schedule", webhook: "a webhook" };
export const fromText = (t) => FROM[t && t.createdFrom] || "somewhere else";

// ---- answers (the exact bodies POST /api/v2/tasks/<id>/answer expects)
export const answerRouter = (project) => ({ kind: "router", project });
export const answerRouterChoice = (choice) => ({ kind: "router", choice });           // "new-project" | "chat"
export const answerPermission = (decision) => ({ kind: "permission", decision });     // allow-once | allow-task | deny
export const answerApproval = (approved, note) => ({ kind: "approval", approved: !!approved, ...(note ? { note } : {}) });
export const answerReview = (decision, text) => (decision === "accept" ? { kind: "review", decision: "accept" } : { kind: "review", decision: "changes", text: String(text || "") });

/** A readable message for a failed POST. 501 means "not available yet" and the card stays as it is. */
export function failText(r) {
  if (!r) return "The server did not answer.";
  if (r.code === "unsupported") return (r.error || "This is not available yet.") + " The card stays so you can try again later.";
  if (r.code === "bad_state") return "The task moved on in the meantime. " + (r.error || "");
  return r.error || "That did not work.";
}

// ---- list upkeep (reducers)

/** Insert or replace one task, newest activity first. Returns a new array. */
export function upsertTask(list, task) {
  if (!task || !task.id) return list;
  const rest = (list || []).filter((t) => t.id !== task.id);
  rest.push(task);
  rest.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return rest;
}
const num = (c) => ({ needs: (c && c.needs) | 0, review: (c && c.review) | 0 });
export function applyFeed(state, m) {
  if (!m) return null;
  if (m.type === "tasks_all") return { tasks: [...(m.tasks || [])].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)), taskCounts: num(m.counts), taskLoad: m.load || state.taskLoad || null, tasksReady: true };
  if (m.type === "task_update") return { tasks: upsertTask(state.tasks, m.task), taskCounts: num(m.counts), tasksReady: true };
  if (m.type === "load") return { taskLoad: m.load || null };
  return null;
}
/** Merge one event into a task's timeline (events have a unique seq). */
export function addEvent(events, ev) {
  if (!ev || ev.seq == null) return events || [];
  if ((events || []).some((e) => e.seq === ev.seq)) return events;
  return [...(events || []), ev].sort((a, b) => a.seq - b.seq);
}
/** Timeline newest first, as the panel shows it; a dot colour per kind of event. */
export function timeline(events) {
  return [...(events || [])].sort((a, b) => b.seq - a.seq).map((e) => {
    let dot = "var(--tx3)", tone = "var(--tx2)";
    if (e.type === "routed") dot = "var(--accl)";
    else if (e.type === "question") { dot = "var(--warn)"; tone = "var(--tx)"; }
    else if (e.type === "state") {
      if (e.to === "running") { dot = "var(--live)"; tone = "var(--tx)"; }
      else if (e.to === "failed") { dot = "var(--err)"; tone = "var(--err)"; }
      else if (e.to === "needs_you") dot = "var(--warn)";
      else if (e.to === "review") dot = "var(--accl)";
      else if (e.to === "done") dot = "var(--live)";
    }
    return { seq: e.seq, at: e.at, text: e.text || e.type, dot, tone };
  });
}

// ---- new task

/** Body for POST /api/v2/tasks. Only the things the person set are sent; everything else is left to the router. */
export function newTaskBody({ text, images, project, account, machine, mode }) {
  const b = { text: String(text || "").trim(), createdFrom: "new-task" };
  if (images && images.length) b.images = images.slice(0, 4).map((i) => ({ mimeType: i.mimeType, data: i.data }));
  if (project) b.project = project;
  if (account) b.account = account;
  if (machine) b.machine = machine;
  if (mode === "plan" || mode === "agent") b.mode = mode;
  return b;
}

// ---- project settings

export const MERGE_CHOICES = [["squash", "Squash-merge to main"], ["merge", "Merge commit to main"], ["rebase", "Rebase onto main"], ["pr-only", "Open a PR and stop"]];
export const normKeyword = (s) => String(s || "").trim().toLowerCase().replace(/\s+/g, " ").slice(0, 40);
export function addKeyword(list, s) {
  const k = normKeyword(s);
  if (!k || /[\r\n]/.test(k) || (list || []).includes(k) || (list || []).length >= 40) return list || [];
  return [...(list || []), k];
}
export const thresholdToSlider = (t) => Math.round(Math.min(1, Math.max(0.5, +t || 0.85)) * 100);
export const sliderToThreshold = (v) => Math.round(Math.min(100, Math.max(50, +v || 85))) / 100;
/** Toggle one name in a list, keeping order; "first" stays the primary server. */
export const toggleIn = (list, name) => ((list || []).includes(name) ? list.filter((x) => x !== name) : [...(list || []), name]);
export const makePrimary = (list, name) => [name, ...(list || []).filter((x) => x !== name)];

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** Only the fields that differ from what the server last saved: the POST is partial and strict. */
export function configPatch(saved, draft) {
  const out = {};
  for (const k of ["description", "keywords", "servers", "accounts", "defaultWorkflow", "autostartThreshold"]) if (!same(saved[k], draft[k])) out[k] = draft[k];
  const d = {};
  for (const k of ["merge", "deploy", "previewCommand"]) if (!same((saved.delivery || {})[k], (draft.delivery || {})[k])) d[k] = draft.delivery[k];
  if (Object.keys(d).length) out.delivery = { ...(saved.delivery || {}), ...d };
  return out;
}
export const copyConfig = (p) => JSON.parse(JSON.stringify({ description: p.description || "", keywords: p.keywords || [], servers: p.servers || [], accounts: p.accounts || [], defaultWorkflow: p.defaultWorkflow || null, autostartThreshold: p.autostartThreshold == null ? 0.85 : p.autostartThreshold, delivery: { merge: "squash", deploy: false, previewCommand: "", ...(p.delivery || {}) } }));

/** "Every account" when none is ticked, otherwise the ticked ones. */
export const accountsText = (list) => (list && list.length ? list.join(", ") : "every account");

// ---- loaders (real endpoints only; each returns plain data or null)

export const loadTasks = async () => { const j = await getJson("/api/v2/tasks?limit=500"); return j && j.ok ? j : null; };
export const loadTask = async (id) => { const j = await getJson("/api/v2/tasks/" + encodeURIComponent(id)); return j && j.ok ? j : null; };
export const loadNeeds = async () => { const j = await getJson("/api/v2/needs-you"); return j && j.ok ? j : null; };
export const loadProjectConfig = async () => { const j = await getJson("/api/v2/project-config"); return j && j.ok ? j : null; };
export const saveProjectConfig = (name, patch) => postJson("/api/v2/project-config/" + encodeURIComponent(name), patch);
/** Loads GET /api/v2/project-config into the store as `projectCfg` ({ projects, servers, accounts }); false when the server did not answer. */
export async function refreshProjectCfg(setState) {
  const j = await loadProjectConfig();
  if (!j) return false;
  setState({ projectCfg: { projects: j.projects || [], servers: j.servers || [], accounts: j.accounts || [] } });
  return true;
}
export const createTask =(body) => postJson("/api/v2/tasks", body);
export const answerTask = (id, body) => postJson("/api/v2/tasks/" + encodeURIComponent(id) + "/answer", body);
export const taskAction = (id, action) => postJson("/api/v2/tasks/" + encodeURIComponent(id) + "/" + action, {});
export async function loadWorkflowsFor(ws, project) {
  const r = await ws.call({ type: "wf_for_project", project: project || null });
  return r && r.ok ? { own: r.own || [], general: r.general || [] } : null;
}
export async function loadWorkflowNames(ws) {
  const r = await ws.call({ type: "wf_overview" });
  if (!r || !r.ok) return null;
  const out = {}; for (const w of r.workflows || []) out[w.id] = w.name || w.id;
  return out;
}

/**
 * Keeps tasks, taskCounts and taskLoad in the app store. handle(m) takes a /ws message and returns true when it was one of ours.
 * sync() asks the server for everything; it runs when the socket opens, and a slow poll over plain HTTP covers a dropped socket.
 */
export function createTasksFeed({ store, ws }) {
  const apply = (patch) => { if (patch) store.set(patch); };
  async function refresh() {
    const j = await loadTasks();
    if (j) apply(applyFeed(store.get(), { type: "tasks_all", tasks: j.tasks, counts: j.counts, load: j.load }));
  }
  return {
    handle(m) {
      if (m.type !== "tasks_all" && m.type !== "task_update" && m.type !== "load") return false;
      apply(applyFeed(store.get(), m));
      return true;
    },
    sync() { ws.send({ type: "v2_tasks_sync" }); },
    refresh,
    start() { refresh(); return setInterval(() => { if (document.visibilityState !== "hidden") refresh(); }, 30000); },
  };
}
