// Fleet and Library data shaping. Pure and DOM-free (unit-tested in node).
// Agents are the Claude Code terminals from GET /api/terminals (every chat is one). Nothing here is invented: where the server does not report something (CPU, memory, browsers) the
// screens say so instead of showing a number.
import { groupSessions, baseName, accountColor, accountIds, usageMap } from "./group.js";
import { summarizeScope, find } from "./ticks.js";

/** Claude Code terminal status (from terminals.js) -> the status language used everywhere. */
export function terminalStatus(t) {
  if (!t) return "stopped";
  if (t.needsInput) return "needs";
  if (t.outside && !t.live) return "running";          // the conversation is open in a Claude Code terminal outside pi-web: it is running, just not here
  if (t.status === "busy") return "running";
  if (t.status === "starting") return "running";
  if (t.status === "stopped" || t.live === false) return t.exitCode && t.exitCode !== 0 ? "failed" : "stopped";
  return "idle";
}

export const STATUS_LABEL = { running: "Running", idle: "Idle", needs: "Needs you", failed: "Failed", stopped: "Stopped" };
export const STATUS_ORDER = { needs: 0, failed: 1, running: 2, idle: 3, stopped: 4 };

/**
 * One list of agents for the Agents tab: a Claude Code terminal each (kind "claude"), plus the sessions running outside pi-web that have no terminal row
 * (source "outside"). `live` is one question for both: is a claude process running this conversation right now? A terminal row whose conversation is open outside
 * pi-web also carries outsideInfo (its status says running, but pi-web cannot stop it and will not resume it).
 */
export function buildAgents({ terminals, outside }) {
  const out = [];
  for (const t of terminals || []) {
    out.push({
      key: "t" + t.id, kind: "claude", source: "terminal", id: t.id, title: t.name || baseName(t.cwd) || "claude", cwd: t.cwd || "",
      status: terminalStatus(t), model: t.model || "default", pid: t.pid || (t.outside && t.outside.pid) || null, account: t.account || "", accountKnown: !!t.account, mode: t.permissionMode || "default",
      started: t.createdAt || 0, lastAt: t.lastActiveAt || t.createdAt || 0, file: null, terminal: t, needsInput: t.needsInput || null, turns: t.turns || 0, error: t.error || null,
      live: !!t.live || !!t.outside, outsideInfo: t.outside || null,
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

/** Usage strip: every account in the table with a 5h number from usage_all (or the per-chat sections). */
export function accountStrip(st) {
  const u = usageMap(st), ids = accountIds(), raw = Object.fromEntries(((st && st.usageAll) || []).filter((a) => a && a.id).map((a) => [a.id, a]));
  // `row` is the server's own usage_all row (freshness: at, source, stale, staleReason, signedOut, error), kept even when the account has no numbers, so a signed-out or
  // never-answered account can still say so out loud.
  return ids.map((id) => ({ id, color: accountColor(id), pct: u[id] ? u[id].pct : null, win: u[id] && u[id].win === "7d" ? "7d" : "5h", pct7d: u[id] ? u[id].pct7d ?? null : null, resetAt: u[id] ? u[id].resetAt : 0, resetAt7d: raw[id] ? raw[id].resetAt7d || 0 : 0, error: u[id] ? u[id].error : raw[id] ? raw[id].error || null : null, known: !!u[id], row: raw[id] || null }));
}

/** Terminal accounts rows (GET /api/terminals accountStatus) joined with usage. */
export function accountRows(termInfo, st) {
  const strip = Object.fromEntries(accountStrip(st).map((a) => [a.id, a]));
  const seen = new Set(), rows = [];
  for (const a of (termInfo && termInfo.accountStatus) || []) {
    seen.add(a.name);
    rows.push({ id: a.name, color: accountColor(a.name), loggedIn: a.loggedIn, email: a.email || "", expiresAt: a.expiresAt || null, error: a.error || null, usage: strip[a.name] || null, terminals: 0 });
  }
  for (const id of accountIds()) if (!seen.has(id) && strip[id] && (strip[id].known || strip[id].row)) rows.push({ id, color: accountColor(id), loggedIn: null, email: "", expiresAt: null, error: null, usage: strip[id], terminals: 0 });
  return rows;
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
