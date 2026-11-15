// Fleet and Library data shaping. Pure and DOM-free (unit-tested in node).
// Agents come from two real sources only: the pi sessions in the ws `sessions` list and the Claude Code terminals from
// GET /api/terminals. Nothing here is invented: where the server does not report something (CPU, memory, browsers) the
// screens say so instead of showing a number.
import { groupSessions, statusOf, chatAccount, projectOf, baseName, accountColor, accountIds, usageMap } from "./group.js";
import { resolveView, chatAliases, summarizeScope, find } from "./ticks.js";

/** Claude Code terminal status (from terminals.js) -> the status language used everywhere. */
export function terminalStatus(t) {
  if (!t) return "stopped";
  if (t.needsInput) return "needs";
  if (t.status === "busy") return "running";
  if (t.status === "starting") return "running";
  if (t.status === "stopped" || t.live === false) return t.exitCode && t.exitCode !== 0 ? "failed" : "stopped";
  return "idle";
}

export const STATUS_LABEL = { running: "Running", idle: "Idle", needs: "Needs you", failed: "Failed", stopped: "Stopped" };
export const STATUS_ORDER = { needs: 0, failed: 1, running: 2, idle: 3, stopped: 4 };

/** One list of agents for the Agents tab. kind: "pi" (a pi session) | "claude" (a Claude Code terminal). */
export function buildAgents({ sessions, terminals, chatAcc }) {
  const out = [];
  for (const s of sessions || []) {
    const own = chatAccount(chatAcc || {}, s);
    out.push({
      key: "s" + s.id, kind: s.term ? "claude" : "pi", source: "session", id: s.id, title: s.name || baseName(s.cwd) || "Chat", cwd: s.cwd || "",
      status: statusOf(s), model: s.model || "", pid: s.pid || null, account: own.acc, accountKnown: own.known, mode: s.mode === "plan" ? "Plan" : "Agent",
      started: s.started || 0, lastAt: s.lastAt || s.started || 0, file: s.file || null, session: s,
    });
  }
  for (const t of terminals || []) {
    out.push({
      key: "t" + t.id, kind: "claude", source: "terminal", id: t.id, title: t.name || baseName(t.cwd) || "claude", cwd: t.cwd || "",
      status: terminalStatus(t), model: t.model || "default", pid: t.pid || null, account: t.account || "", accountKnown: !!t.account, mode: t.permissionMode || "default",
      started: t.createdAt || 0, lastAt: t.lastActiveAt || t.createdAt || 0, file: null, terminal: t, needsInput: t.needsInput || null, turns: t.turns || 0, error: t.error || null,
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
  const c = { all: agents.length, running: 0, needs: 0, idle: 0, stopped: 0, failed: 0, pi: 0, claude: 0 };
  for (const a of agents) { c[a.status] = (c[a.status] || 0) + 1; c[a.kind]++; }
  return c;
}

/** What is attached to one agent, for the card chips (workflows first, then skills; memory and projects only count). */
export function agentAttached(data, agent, projects) {
  if (agent.source !== "session") return { workflows: [], skills: [], more: 0, total: 0 };
  const p = projectOf(agent.cwd, projects);
  const rows = resolveView(data, { project: p ? p.name : null, chats: chatAliases(agent.session) }).filter((r) => r.state !== "excluded");
  const wf = rows.filter((r) => r.type === "workflow"), sk = rows.filter((r) => r.type === "skill");
  const shownW = wf.slice(0, 1), shownS = sk.slice(0, 2);
  return { workflows: shownW.map((r) => r.id), skills: shownS.map((r) => r.id), more: rows.length - shownW.length - shownS.length, total: rows.length, rows };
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
  const u = usageMap(st), ids = accountIds();
  return ids.map((id) => ({ id, color: accountColor(id), pct: u[id] ? u[id].pct : null, pct7d: u[id] ? u[id].pct7d ?? null : null, resetAt: u[id] ? u[id].resetAt : 0, error: u[id] ? u[id].error : null, known: !!u[id] }));
}

/** Terminal accounts rows (GET /api/terminals accountStatus) joined with usage. */
export function accountRows(termInfo, st) {
  const strip = Object.fromEntries(accountStrip(st).map((a) => [a.id, a]));
  const seen = new Set(), rows = [];
  for (const a of (termInfo && termInfo.accountStatus) || []) {
    seen.add(a.name);
    rows.push({ id: a.name, color: accountColor(a.name), loggedIn: a.loggedIn, email: a.email || "", expiresAt: a.expiresAt || null, error: a.error || null, usage: strip[a.name] || null, terminals: 0 });
  }
  for (const id of accountIds()) if (!seen.has(id) && strip[id] && strip[id].known) rows.push({ id, color: accountColor(id), loggedIn: null, email: "", expiresAt: null, error: null, usage: strip[id], terminals: 0 });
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
