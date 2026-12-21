// Fleet and Library data shaping. Pure and DOM-free (unit-tested in node).
// Agents are the Claude Code terminals from GET /api/terminals (every chat is one). Nothing here is invented: where the server does not report something (CPU, memory, browsers) the
// screens say so instead of showing a number.
import { groupSessions, baseName, ago } from "./group.js";
import { remoteRows, statusText } from "./machines.js";
import { activityOf, runningText } from "./activity.js";
import { summarizeScope, find, EXTRA_KINDS } from "./ticks.js";

/** A terminal row of GET /api/terminals with the background work the live summaries (st.v2terms) say it has: the list itself does not carry it. */
export function withActivity(terminals, summaries) {
  const by = new Map((summaries || []).filter((s) => s && s.id && s.activity).map((s) => [s.id, s.activity]));
  return by.size ? (terminals || []).map((t) => (t && by.has(t.id) ? { ...t, activity: by.get(t.id) } : t)) : terminals || [];
}

/** Claude Code terminal status (from terminals.js) -> the status language used everywhere. */
export function terminalStatus(t) {
  if (!t) return "stopped";
  if (t.needsInput || t.status === "needs_you") return "needs";      // needs_you, running, failed: the terminal bridge's words (src/terminals/bridge/status.ts), accepted too
  if (t.status === "failed") return "failed";
  if (t.status === "running") return "running";
  if (t.status === "idle" && activityOf(t)) return "running";      // the main turn ended, a sub-agent, background job or monitor still runs (lib/activity.js)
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
      live: !!t.live || !!t.outside, outsideInfo: t.outside || null, closedNote: closedIdleText(t), memNote: memWarnText(t), activity: activityOf(t),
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
 * The Linked Server chats as agents (source "linked", the shape buildAgents makes), in the order of the sidebar's rows: connected Servers' chats with their real state,
 * a chat on a Server that is not connected as stopped with the note "not connected" (a last copy, so it is never counted). href opens the chat, as its sidebar row does.
 * @param {import("./machines.js").Machine[]} machines
 */
export function remoteAgents(machines) {
  return remoteRows(machines || []).map((r) => {
    const reach = !!(r.loc && r.loc.reach);
    return {
      key: "r" + r.id, kind: "claude", source: "linked", id: r.id, title: r.name || "Claude terminal", cwd: r.cwd || "", project: r.project || "",
      status: terminalStatus({ status: r.cstatus }), model: "", pid: null, account: r.acc || "", accountKnown: !!r.acc, mode: "",
      started: r.started || 0, lastAt: r.lastAt || r.started || 0, file: null, terminal: null, needsInput: null, turns: 0, error: null,
      live: reach && r.cstatus !== "stopped", outsideInfo: null, closedNote: "", memNote: "", note: reach ? "" : "not connected",
      machine: { id: r.loc.id, name: r.loc.name }, href: "#/sessions/" + encodeURIComponent(r.id),
    };
  });
}

/**
 * What Stop does for one agent, or null when it has nothing live to stop. A terminal this console runs is stopped by its id; a conversation open in a Claude Code terminal started elsewhere
 * (an outside agent with no row, or a stopped row whose conversation is open outside) is closed by its conversation id: the server only ever closes the process it reports for that id.
 */
export function stopTarget(a) {
  if (!a || !a.live || a.source === "linked") return null;      // a Linked Server's chat is that Server's: Stop all never touches it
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

// ---- the redesigned Fleet page (spec 6.6): pure shaping for ui/fleet.js, unit-tested in test/v2-redesign-fleet.test.js

/** Marks the agents that finished while nobody was looking (lib/seen.js isReady), so the counts and the pills can say "Ready". Returns new objects. */
export function markReady(agents, isReady) {
  return (agents || []).map((a) => ({ ...a, ready: a.status === "idle" && (!!a.terminal || a.source === "linked") && typeof isReady === "function" && !!isReady(a.id) }));
}

/** The state an agent's pill shows: needs, running, ready, idle, failed or stopped (ready only for an idle chat that finished unseen). */
export const pillState = (a) => (a && a.ready ? "ready" : (a && a.status) || "stopped");
export const PILL_LABEL = { needs: "Needs you", running: "Working", ready: "Ready", idle: "Idle", failed: "Failed", stopped: "Stopped" };

const STATE_GROUPS = ["needs", "running", "ready", "idle", "failed", "stopped"];
const byRecent = (a, b) => (b.lastAt || 0) - (a.lastAt || 0);
const byState = (a, b) => (STATE_GROUPS.indexOf(pillState(a)) - STATE_GROUPS.indexOf(pillState(b))) || byRecent(a, b);

/**
 * The Agents list in one of the three groupings: "state" (Needs you first, then Working, Ready, Idle, Failed, Stopped), "project" (the project of the folder,
 * busiest first) or "account". Every group: { key, label, agents }, its agents sorted by state and then by the latest activity. An unknown grouping means "state".
 */
export function groupFleet(agents, by, projects) {
  const list = (agents || []).slice();
  if (by === "project") {
    const g = groupAgents(list, projects || []);
    return [...g.groups, ...g.others].map((x) => ({ key: "p:" + (x.key || x.name), label: x.name, path: x.path || "", project: !!x.project, agents: x.agents.slice().sort(byState) }))
      .sort((a, b) => (STATE_GROUPS.indexOf(pillState(a.agents[0])) - STATE_GROUPS.indexOf(pillState(b.agents[0]))) || b.agents.length - a.agents.length);
  }
  if (by === "account") {
    const m = new Map();
    for (const a of list) { const k = a.account || "default"; if (!m.has(k)) m.set(k, []); m.get(k).push(a); }
    return [...m].map(([k, v]) => ({ key: "a:" + k, label: k, account: k, agents: v.sort(byState) })).sort((a, b) => b.agents.length - a.agents.length || a.label.localeCompare(b.label));
  }
  const m = new Map();
  for (const a of list.sort(byState)) { const k = pillState(a); if (!m.has(k)) m.set(k, []); m.get(k).push(a); }
  return STATE_GROUPS.filter((k) => m.has(k)).map((k) => ({ key: "s:" + k, label: PILL_LABEL[k], agents: m.get(k) }));
}
export const GROUPINGS = [["state", "By state"], ["project", "By project"], ["account", "By account"]];

/** What an agent is doing now, from what the server reports (nothing is made up): the question it asks, where it runs, why it closed, or its state. */
export function nowText(a, now = Date.now()) {
  if (!a) return "";
  if (a.source === "linked" && a.note) return a.note;      // a chat on a Server that is not connected
  if (a.needsInput) return "Asks: " + (a.needsInput.message || "a permission prompt is open");
  if (a.status === "needs") return "Waiting for you";
  if (a.status === "failed") return a.error ? "Failed: " + String(a.error).slice(0, 120) : "Failed";
  if (a.source === "outside" || (a.outsideInfo && !(a.terminal && a.terminal.live))) return "Running in its own terminal, started outside";
  if (a.closedNote) return a.closedNote;
  if (a.status === "running" && a.activity) return runningText(a.activity);      // "Running · 1 monitor": what still runs (lib/activity.js)
  if (a.status === "running") return "Working" + (a.turns ? " · turn " + a.turns : "");
  if (a.ready) return "Finished, not looked at yet";
  if (a.status === "idle") return "Waiting for your next message";
  return a.lastAt ? "Stopped " + ago(a.lastAt, now) : "Stopped";
}

/** The Claude Code processes running outside Byx that "Kill outside terminals" would end (each closed by its conversation id). */
export const outsideOf = (agents) => liveSet(agents).outside;

/** One line for what "Kill outside terminals" did, from one answer per process ({ ok, error }). */
export function killOutsideMessage(results) {
  const list = results || [], ok = list.filter((r) => r && r.ok).length, bad = list.length - ok;
  if (!list.length) return "Nothing was running outside.";
  return (ok ? "Killed " + ok + " process" + (ok === 1 ? "" : "es") + "." : "") + (bad ? (ok ? " " : "") + bad + " could not be killed" + (list.find((r) => r && !r.ok && r.error) ? ": " + list.find((r) => r && !r.ok && r.error).error : "") + "." : "");
}

/**
 * The Fleet state filters. "live": the chat's process is running now. The Live list includes connected Linked Servers' chats, while the sidebar badge and the
 * "This computer · N live" chip count this computer only, so the numbers can differ.
 */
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

/** "3 skills · 2 memory shared" for a project header, from the project's own scope (an added kind, lib/ticks.js, is counted after the skills). */
export function sharedSummary(data, projectName) {
  const items = ((data || {})["project:" + projectName] || []).filter((i) => i.mode === "on");
  const n = (t) => items.filter((i) => i.type === t).length, bits = [];
  if (n("skill")) bits.push(n("skill") + " skill" + (n("skill") === 1 ? "" : "s"));
  for (const k of EXTRA_KINDS) if (n(k.type)) bits.push(n(k.type) + " " + k.one + (n(k.type) === 1 ? "" : "s"));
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

// ---- the Fleet page (ui/fleet.js, ui/fleetTree.js): machines grouped and in words, the header pill, the tab counts and the account pills. Unit-tested in test/v2-fleet-page.test.js.
// A machine is one of ui/fleetTree.js machinesOf: { key, kind: "home" | "ssh" | "server" | "rssh" | "device", name, s (GET /api/servers row), m (a Linked Server), d (a paired device),
// conn, mode }. Nothing here is guessed: an SSH host's system is known only after a check that reached it (status.os), and Byx sees no chats on an SSH host.

const OS_NAME = { linux: "Linux", macos: "macOS", windows: "Windows" };
const plural = (n, one, many = one + "s") => n + " " + (n === 1 ? one : many);

/** The agents a machine runs: this computer's own (terminals and the sessions outside Byx), or a Linked Server's chats. */
export const agentMachineKey = (a) => (a && a.source === "linked" && a.machine ? "srv:" + a.machine.id : "home");

/**
 * One machine in words. state: up | down | unknown | retry | off. dot: the components.css dot class. pill and note: the state as the detail and the row say it.
 * sub: the row's second line ("ssh · Linux · 3m ago"); kindLine: the detail's line under the name; checked: "Live", "Checked 3m ago" or "Never checked";
 * error: why it could not be reached (shown in red), or "". live: how many of its chats run now (Linked Servers: their own count; SSH hosts: none known).
 * @param {any} mc @param {{ agents?: any[], now?: number }} [o]
 */
export function machineView(mc, { agents = [], now = Date.now() } = {}) {
  const live = (agents || []).filter((a) => a.live && agentMachineKey(a) === mc.key).length;
  const needs = (agents || []).filter((a) => a.status === "needs" && agentMachineKey(a) === mc.key).length;
  const runNote = (fallback) => (needs ? plural(needs, "needs you", "need you") : live ? live + " running" : fallback);
  if (mc.kind === "home") {
    const up = mc.conn !== "closed" && mc.conn !== "lost";
    const kind = mc.mode === "desktop" ? "Desktop app" : "Server";
    return { state: up ? "up" : "down", dot: up ? "dot--live" : "dot--failed", pill: up ? "Up" : "Not connected", note: up ? runNote("Idle") : "Not connected", tone: needs ? "warn" : live ? "run" : up ? "dim" : "err",
      sub: kind + " · where this page comes from", kindLine: mc.mode === "desktop" ? "The desktop app this page runs in" : "The server this page comes from", checked: up ? "Live" : "Connection lost", error: up ? "" : "This page lost its connection. It tries again by itself.", live, needs };
  }
  if (mc.kind === "ssh") {
    const st = (mc.s && mc.s.status) || null, os = st && OS_NAME[st.os] ? OS_NAME[st.os] : "", at = st && st.at ? ago(st.at, now) : "";
    const sub = ["ssh", os, at].filter(Boolean).join(" · "), kindLine = "SSH host" + (os ? " · " + os : "") + (st && st.claude ? st.claude.installed ? " · Claude Code " + st.claude.version : " · Claude Code not installed" : "");
    if (!st) return { state: "unknown", dot: "dot--stopped", pill: "Not checked", note: "Not checked", tone: "dim", sub: "ssh · never checked", kindLine: "SSH host", checked: "Never checked", error: "", live: 0, needs: 0 };
    if (st.state === "online") return { state: "up", dot: "dot--live", pill: "Up", note: "Reachable", tone: "dim", sub, kindLine, checked: "Checked " + at, error: "", live: 0, needs: 0 };
    const why = st.error ? String(st.error) : "";
    return { state: "down", dot: "dot--failed", pill: st.state === "error" ? "Check failed" : "Not reached", note: st.state === "error" ? "Check failed" : "Not reached", tone: "err", sub, kindLine, checked: at ? "Checked " + at : "Checked",
      error: (st.state === "error" ? "ssh got in, but the check failed" : "Could not reach it on the last check") + (why ? ": " + why.replace(/[.\s]+$/, "") + "." : ". It may be off, or the network may be down.") + (st.lastOk ? " Last worked " + ago(st.lastOk, now) + "." : ""), live: 0, needs: 0 };
  }
  if (mc.kind === "server") {
    const m = mc.m || {}, ok = m.status === "connected", retry = m.status === "reconnecting";
    const seen = m.lastSeen ? ago(m.lastSeen, now) : "";
    return { state: ok ? "up" : retry ? "retry" : "down", dot: ok ? "dot--live" : retry ? "dot--needs" : "dot--failed", pill: ok ? "Up" : retry ? "Retrying" : m.status === "revoked" ? "Not paired" : "Offline",
      note: ok ? runNote("Connected") : retry ? "Retrying" : "Offline", tone: ok ? (needs ? "warn" : live ? "run" : "dim") : retry ? "warn" : "err",
      sub: ["Linked Server", m.version ? "version " + m.version : "", !ok && seen ? "seen " + seen : ""].filter(Boolean).join(" · "), kindLine: "Linked Server" + (m.version ? " · version " + m.version : ""),
      checked: ok ? "Live" : seen ? "Last seen " + seen : "Never connected", error: ok || retry ? "" : statusText(m, now) + (m.problem ? ". " + m.problem : "") + ".", live, needs };
  }
  if (mc.kind === "rssh") {
    const ok = !!(mc.m && mc.m.status === "connected"), via = mc.m ? mc.m.name : "";
    return { state: ok ? "unknown" : "down", dot: ok ? "dot--stopped" : "dot--failed", pill: ok ? "Through " + via : "Server offline", note: "Through " + via, tone: ok ? "dim" : "err",
      sub: "ssh · through " + via, kindLine: "SSH host that " + via + " reaches", checked: ok ? "Not checked from here" : "Its Server is offline", error: ok ? "" : via + " is offline, so this host cannot be reached through it.", live: 0, needs: 0 };
  }
  // a desktop app paired with this Server (its synced records)
  const d = mc.d || {}, recs = d.records || 0;
  return { state: d.paired ? "up" : "off", dot: d.paired ? "dot--live" : "dot--stopped", pill: d.paired ? "Paired" : "Removed", note: d.paired ? plural(recs, "record") : "Removed", tone: "dim",
    sub: ["Desktop app", d.lastSync ? "synced " + ago(d.lastSync, now) : "never synced"].join(" · "), kindLine: "Desktop app paired with this Server", checked: d.lastSync ? "Synced " + ago(d.lastSync, now) : "Never synced", error: "", live: 0, needs: 0 };
}

/**
 * The Machines list in groups: "Here" (this machine) first, then the person's folders (a nested one is named by its path, "Lab › Windows"), each Linked Server at the top
 * with its hosts, and the machines left at the top as "Machines". top: lib/fleetTree.js buildTree. Rows keep the tree's order. hidden: the keys the person removed (Remove)
 * (left out unless showHidden). Each group: { key, name, folder (the folder node, for its menu), server (a Server's key), rows: [node] }.
 * @param {any[]} top @param {{ hidden?: Set<string>, showHidden?: boolean, hereName?: string }} [o]
 */
export function machineGroups(top, { hidden = new Set(), showHidden = false, hereName = "Here" } = {}) {
  const here = { key: "here", name: hereName, rows: [] }, groups = [here];
  let loose = null;
  const keep = (n) => showHidden || !hidden.has(n.key);
  const walk = (list, g, path) => {
    for (const n of list || []) {
      if (n.kind === "folder") { const f = { key: "f:" + n.id, name: path ? path + " › " + n.name : n.name, folder: n, rows: [] }; groups.push(f); walk(n.children, f, f.name); continue; }
      if (n.key === "home") { here.rows.push(n); continue; }
      let into = g;
      if (!into) {
        if (/^srv:[^/]+$/.test(n.key)) { into = { key: n.key, name: n.m.label || n.m.name, server: n.key, rows: [] }; groups.push(into); }
        else { if (!loose) { loose = { key: "top", name: "Machines", rows: [] }; groups.push(loose); } into = loose; }
      }
      if (keep(n)) into.rows.push(n);
      walk(n.children, into, path);
    }
  };
  walk(top, null, "");
  return groups.filter((g) => g.rows.length || g.folder);
}

/** "x of y up" for a group's header: views maps a machine key to its machineView. */
export const upText = (rows, views) => { const up = rows.filter((n) => (views.get(n.key) || {}).state === "up").length; return up + " of " + rows.length + " up"; };

/** The header pill: "4 running · 7 of 10 machines up" (running: chats whose process runs now, here and on connected Linked Servers). */
export function fleetPill(agents, views) {
  const running = (agents || []).filter((a) => a.live).length, list = [...(views || new Map()).values()];
  return running + " running · " + list.filter((v) => v.state === "up").length + " of " + plural(list.length, "machine") + " up";
}

/** The four tabs' counts: machines shown, live agents (and how many need you), terminals Byx runs plus the ones outside it, and running chats (each has its browser). */
export function fleetTabCounts(agents, nMachines) {
  const list = agents || [];
  return { machines: nMachines, agents: list.filter((a) => a.live).length, needs: list.filter((a) => a.status === "needs").length,
    terminals: list.filter((a) => a.source === "terminal").length + liveSet(list).outside.filter((a) => a.source === "outside").length, browsers: list.filter((a) => a.terminal && a.terminal.live).length };
}
export const FLEET_TABS = [["machines", "Machines"], ["agents", "Agents"], ["terminals", "Terminals"], ["browsers", "Browsers"]];

/** The Agents list's groups that start folded: Stopped (thousands of old chats) until the person opens it. */
export const FOLDED_BY_DEFAULT = ["s:stopped"];
export const isFolded = (folds, key) => (folds && key in folds ? !!folds[key] : FOLDED_BY_DEFAULT.includes(key));
