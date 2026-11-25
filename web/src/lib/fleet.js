// Fleet and Library data shaping. Pure and DOM-free (unit-tested in node).
// Agents are the Claude Code terminals from GET /api/terminals (every chat is one). Nothing here is invented: where the server does not report something (CPU, memory, browsers) the
// screens say so instead of showing a number.
import { groupSessions, baseName } from "./group.js";
import { summarizeScope, find } from "./ticks.js";

/** Claude Code terminal status (from terminals.js) -> the status language used everywhere. */
export function terminalStatus(t) {
  if (!t) return "stopped";
  if (t.needsInput) return "needs";
  if (t.outside && !t.live) return "running";          // the conversation is open in a Claude Code terminal outside Byx: it is running, just not here
  if (t.status === "busy") return "running";
  if (t.status === "starting") return "running";
  if (t.status === "stopped" || t.live === false) return t.exitCode && t.exitCode !== 0 ? "failed" : "stopped";
  return "idle";
}

export const STATUS_LABEL = { running: "Running", idle: "Idle", needs: "Needs you", failed: "Failed", stopped: "Stopped" };

/** "2 of 4 running": how many terminals run now, of how many may (the server's BYX_MAX_TERMINALS). Empty when the server does not say. */
export function capacityText(cap) {
  if (!cap || !Number.isFinite(cap.running) || !Number.isFinite(cap.max) || cap.max < 1) return "";
  return cap.running + " of " + cap.max + " running";
}
/** The note on a row Byx closed by itself (idle too long, or to make room for a new chat), or "" for any other row. Only while it is stopped. */
export function closedIdleText(t) {
  if (!t || !t.closedIdle || t.live) return "";
  if (t.closedIdle.why === "memory") return "closed (memory limit), resume to continue";
  return t.closedIdle.why === "recycled" ? "closed (idle, to make room), resume to continue" : "closed (idle), resume to continue";
}
/** Why a row was closed by Byx, for the Fleet drawer under "Closed by Byx". */
export function closedWhy(t) {
  const why = t && t.closedIdle ? t.closedIdle.why : "";
  return why === "memory" ? "It used too much memory, or the machine ran short of it" : why === "recycled" ? "It was idle, and a new chat needed its place" : "It was idle, and closing it saves memory";
}
/** "2.5 GB", "700 MB" (the same rounding as the server's capacity.ts sizeText). */
export function memText(b) {
  if (!Number.isFinite(b) || b < 0) return "";
  return b >= 1024 ** 3 ? Math.round((b / 1024 ** 3) * 10) / 10 + " GB" : Math.max(1, Math.round(b / 1024 ** 2)) + " MB";
}
/** The memory watchdog's warning for a running terminal at 80% of its limit or more, or "" (not running, no warning, or nonsense). */
export function memWarnText(t) {
  const w = t && t.memWarn;
  if (!w || !t.live || !(w.max > 0) || !(w.rss >= 0)) return "";
  return "Uses " + memText(w.rss) + " of its " + memText(w.max) + " memory limit. It is closed if it stays over the limit (Resume carries it on).";
}
export const STATUS_ORDER = { needs: 0, failed: 1, running: 2, idle: 3, stopped: 4 };

/**
 * One list of agents for the Agents tab: a Claude Code terminal each (kind "claude"), plus the sessions running outside this console that have no terminal row
 * (source "outside"). `live` is one question for both: is a claude process running this conversation right now? A terminal row whose conversation is open outside
 * The console also carries outsideInfo (its status says running, but the console cannot stop it and will not resume it).
 */
export function buildAgents({ terminals, outside }) {
  const out = [];
  for (const t of terminals || []) {
    out.push({
      key: "t" + t.id, kind: "claude", source: "terminal", id: t.id, title: t.name || baseName(t.cwd) || "claude", cwd: t.cwd || "",
      status: terminalStatus(t), model: t.model || "default", pid: t.pid || (t.outside && t.outside.pid) || null, account: t.account || "", accountKnown: !!t.account, mode: t.permissionMode || "default",
      started: t.createdAt || 0, lastAt: t.lastActiveAt || t.createdAt || 0, file: null, terminal: t, needsInput: t.needsInput || null, turns: t.turns || 0, error: t.error || null,
      live: !!t.live || !!t.outside, outsideInfo: t.outside || null, closedNote: closedIdleText(t), memNote: memWarnText(t),
    });
  }
  for (const x of outside || []) {
    if (!x || !x.sid) continue;
    out.push({
      key: "o" + x.sid, kind: "claude", source: "outside", id: x.sid, title: x.name || baseName(x.cwd) || "claude", cwd: x.cwd || "",
      status: "running", model: "", pid: x.pid || null, account: x.account || "", accountKnown: !!x.account, mode: "",
      started: x.startedAt || 0, lastAt: x.startedAt || 0, file: null, terminal: null, needsInput: null, turns: 0, error: null,
      live: true, outsideInfo: { pid: x.pid || null, account: x.account || "", since: x.startedAt || 0 },
    });
  }
  return out;
}

/**
 * What Stop does for one agent, or null when it has nothing live to stop. A terminal this console runs is stopped by its id; a conversation open in a Claude Code terminal started elsewhere
 * (an outside agent with no row, or a stopped row whose conversation is open outside) is closed by its conversation id: the server only ever closes the process it reports for that id.
 */
export function stopTarget(a) {
  if (!a || !a.live) return null;
  if (a.terminal && a.terminal.live) return { kind: "terminal", id: a.id };
  if (a.source === "outside" && a.id) return { kind: "outside", sid: a.id };
  if (a.outsideInfo && a.terminal && a.terminal.sid) return { kind: "outside", sid: a.terminal.sid };
  return null;
}

/** The live agents Stop all would close: { terminals: [agent], outside: [agent], total }. A live agent with no way to stop it is left out. */
export function liveSet(agents) {
  const terminals = [], outside = [];
  for (const a of agents || []) { const t = stopTarget(a); if (t) (t.kind === "outside" ? outside : terminals).push(a); }
  return { terminals, outside, total: terminals.length + outside.length };
}

/** One line for what a Stop all request did, from the server's { stopped, closed, failed } answer (or its error). */
export function stopAllMessage(r) {
  if (!r || r.ok === false) return (r && r.error) || "Could not stop the live agents.";
  const n = (v, w) => v + " " + w + (v === 1 ? "" : "s"), bits = [];
  if (r.stopped) bits.push("stopped " + n(r.stopped, "terminal"));
  if (r.closed) bits.push("closed " + n(r.closed, "outside session"));
  const fails = Array.isArray(r.failed) ? r.failed : [];
  let text = bits.length ? bits[0][0].toUpperCase() + bits.join(" and ").slice(1) + "." : "Nothing was live.";
  if (fails.length) text += " " + fails.length + " could not be stopped: " + fails.slice(0, 3).map((f) => (f.name || f.id || (f.sid || "").slice(0, 8)) + " (" + f.error + ")").join("; ") + (fails.length > 3 ? "; and " + (fails.length - 3) + " more" : "") + ".";
  return text;
}

/** Agents grouped under their project (groupSessions only needs cwd and lastAt/started, which every agent has). */
export function groupAgents(agents, projects) {
  const m = groupSessions(agents, projects);          // it only reads cwd, lastAt and started, and keeps the objects as they are in .sessions
  const rename = (g) => ({ ...g, agents: g.sessions.slice().sort((a, b) => (STATUS_ORDER[a.status] - STATUS_ORDER[b.status]) || ((b.lastAt || 0) - (a.lastAt || 0))) });
  return { groups: m.groups.map(rename), others: m.others.map(rename) };
}

export function fleetCounts(agents) {
  const c = { all: agents.length, running: 0, needs: 0, idle: 0, stopped: 0, failed: 0, claude: 0 };
  for (const a of agents) { c[a.status] = (c[a.status] || 0) + 1; c[a.kind]++; }
  return c;
}

/** The Fleet state filters. "live" means the same as the "This computer · N live" chip: the terminal's process is running now. */
export const FLEET_STATES = [["all", "All"], ["live", "Live"], ["needs", "Needs you"], ["stopped", "Stopped"]];
const inState = (a, state) => { const live = !!a.live; return state === "live" ? live : state === "needs" ? a.status === "needs" : state === "stopped" ? !live : true; };
const inAccount = (a, account) => !account || account === "all" || (a.account || "unknown") === account;

/** The agents that pass the state and account filters. An unknown value filters nothing, so an old saved choice cannot empty the page. */
export function filterAgents(agents, { state = "all", account = "all" } = {}) {
  const st = FLEET_STATES.some(([id]) => id === state) ? state : "all";
  return (agents || []).filter((a) => inState(a, st) && inAccount(a, account));
}

/**
 * The Fleet filters as they are saved in localStorage right now. Other screens set them before sending the person here (the sidebar's "N live" badge sets the state to "live"), and the
 * Fleet page is built once, so it re-reads them every time it is shown. `read(key)` gives the saved text, or null when nothing is saved or storage is unavailable (then the current
 * choice stays). An unknown state means "all", like at start-up; the account is checked against the agents when they are drawn.
 */
export function syncFleetFilters(read, cur = {}) {
  const s = read("byx.v2.fleet.state"), a = read("byx.v2.fleet.account");
  return { state: s == null ? cur.state || "all" : FLEET_STATES.some(([id]) => id === s) ? s : "all", account: a == null || a === "" ? cur.account || "all" : String(a) };
}

/** Counts for the filter buttons. Each row's numbers respect the other row's choice, so a number is what a click will show. */
export function filterCounts(agents, { state = "all", account = "all" } = {}) {
  const list = agents || [], states = {}, accounts = { all: filterAgents(list, { state }).length };
  for (const [id] of FLEET_STATES) states[id] = filterAgents(list, { state: id, account }).length;
  for (const a of filterAgents(list, { state })) { const k = a.account || "unknown"; accounts[k] = (accounts[k] || 0) + 1; }
  for (const a of list) { const k = a.account || "unknown"; if (!(k in accounts)) accounts[k] = 0; }
  return { states, accounts };
}

/** "3 skills · 2 workflows shared" for a project header, from the project's own scope. */
export function sharedSummary(data, projectName) {
  const items = ((data || {})["project:" + projectName] || []).filter((i) => i.mode === "on");
  const n = (t) => items.filter((i) => i.type === t).length, bits = [];
  if (n("skill")) bits.push(n("skill") + " skill" + (n("skill") === 1 ? "" : "s"));
  if (n("workflow")) bits.push(n("workflow") + " workflow" + (n("workflow") === 1 ? "" : "s"));
  if (n("memory")) bits.push(n("memory") + " memory");
  return bits.length ? bits.join(" · ") + " shared" : "";
}

/** Library: how many items a tab holds and the filter chips (All / Active / Not attached) over the attach data. */
export function filterSkills(skills, data, { q = "", chip = "all" } = {}) {
  q = String(q || "").trim().toLowerCase();
  return (skills || []).filter((s) => {
    if (q && !(s.name + " " + (s.description || "")).toLowerCase().includes(q)) return false;
    const sum = find(summarizeScope(data, "everywhere"), "skill", s.id);
    const anyOn = Object.values(data || {}).some((items) => (items || []).some((i) => i.type === "skill" && i.id === s.id && i.mode === "on"));
    if (chip === "active") return anyOn || !!sum;
    if (chip === "off") return !anyOn && !sum;
    return true;
  });
}
