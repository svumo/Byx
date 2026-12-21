// Fleet and Library data shaping. Pure and DOM-free (unit-tested in node).
// Agents are the Claude Code terminals from GET /api/terminals (every chat is one). Nothing here is invented: where the server does not report something (CPU, memory, browsers) the
// screens say so instead of showing a number.
import { groupSessions, baseName, ago } from "./group.js";
import { remoteRows } from "./machines.js";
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

/**
 * Cards a build may show in place of "Terminals in use" (the public build adds none): { gate, card(state) -> { key, n, label } | null }. The first one whose
 * lib/features.js capability is on and that has something to say wins.
 * @type {{ gate: string, card: (state: any) => ({ key: string, n: string, label: string } | null) }[]}
 */
export const SUMMARY_CARDS = [];

/**
 * The four count cards at the top of the Agents tab, computed from the agents themselves. The fourth card is "Terminals in use" (the server's cap when it
 * reports one), unless an added card (SUMMARY_CARDS) takes its place: on(gate) says which capabilities are on, state is what the card reads.
 * @returns {{ key: string, n: string, label: string, need?: boolean }[]}
 */
export function fleetSummary(agents, { capacity, on = () => false, state = null } = {}) {
  const list = agents || [];
  const needs = list.filter((a) => a.status === "needs").length, working = list.filter((a) => a.status === "running").length, ready = list.filter((a) => a.ready).length;
  const cards = [{ key: "needs", n: String(needs), label: "Needs you", need: needs > 0 }, { key: "working", n: String(working), label: "Working" }, { key: "ready", n: String(ready), label: "Ready to look at" }];
  let added = null;
  for (const c of SUMMARY_CARDS) if (!added && on(c.gate)) added = c.card(state);
  if (added) cards.push(added);
  else {
    const inUse = list.filter((a) => a.terminal && a.terminal.live).length;
    const ok = capacity && Number.isFinite(capacity.running) && Number.isFinite(capacity.max) && capacity.max > 0;
    cards.push({ key: "terminals", n: ok ? capacity.running + " of " + capacity.max : String(inUse), label: "Terminals in use" });
  }
  return cards;
}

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

const counted = (n, word) => n + " " + word + (n === 1 ? "" : "s");

/** "3 machines · 2 live · 5 agents" for the header: live is what Stop all would close (liveSet), the total keeps the stopped ones. */
export const fleetSub = (machines, agents) => counted(machines, "machine") + " · " + liveSet(agents).total + " live · " + counted((agents || []).length, "agent");

/** The header line's tooltip: what the total counts. */
export const fleetSubTitle = (agents) => counted((agents || []).length, "agent") + " in total, stopped ones included";

/** "3 live" (every chat that is not stopped, idle ones too), plus " · 2 working" when fewer of them are running. */
function liveText(chats) {
  const live = chats.filter((c) => c.status !== "stopped").length, working = chats.filter((c) => c.status === "running").length;
  return live + " live" + (working !== live ? " · " + working + " working" : "");
}

/**
 * The machine cards. This computer (Desktop) or this machine (Web console) first, then the Linked Servers (Desktop with switching on), the paired devices that
 * synced here (Web console), then the SSH hosts that have been checked. SSH hosts never checked are not contacted by themselves, so they are folded into "more":
 * { n, tags } (the first three names), unless showAll. A meter is drawn only where there is a real number (the terminal cap, a device's space): pct null otherwise.
 * @returns {{ cards: { key: string, name: string, kind: string, state: string, tone: string, pct: number | null, facts: string[], alias?: string }[], more: { n: number, tags: string[] } }}
 */
export function machineCards({ mode = "server", conn = "open", capacity, liveCount = 0, servers = [], linked = [], devices = [], showAll = false, now = Date.now() } = {}) {
  const cards = [];
  const cap = capacity && Number.isFinite(capacity.running) && Number.isFinite(capacity.max) && capacity.max > 0 ? capacity : null;
  cards.push({ key: "local", name: mode === "desktop" ? "This computer" : "This machine", kind: "local", state: conn === "open" ? "Online" : "Offline", tone: conn === "open" ? "run" : "idle",
    pct: cap ? Math.round((cap.running / cap.max) * 100) : null, facts: [cap ? cap.running + " of " + cap.max + " terminals" : liveCount + " live", "now"] });
  for (const m of linked || []) {
    const ok = m.status === "connected";
    cards.push({ key: "linked:" + m.id, name: m.name, kind: "linked", state: ok ? "Online" : m.status === "reconnecting" ? "Reconnecting" : "Offline", tone: ok ? "run" : m.status === "reconnecting" ? "need" : "idle", pct: null,
      facts: [ok ? liveText(m.chats || []) : "not connected", m.lastSeen ? ago(m.lastSeen, now) : ""] });
  }
  for (const d of devices || []) {
    const pct = d.limit > 0 && Number.isFinite(d.used) ? Math.min(100, Math.round((d.used / d.limit) * 100)) : null;
    cards.push({ key: "device:" + d.id, name: d.name, kind: "desktop app", state: d.paired ? "Paired" : "Removed", tone: d.paired ? (d.warn ? "need" : "run") : "idle", pct,
      facts: [(d.records || 0) + " record" + (d.records === 1 ? "" : "s"), d.lastSync ? "synced " + ago(d.lastSync, now) : "never synced"] });
  }
  const checked = [], rest = [];
  for (const s of servers || []) (s.status || showAll ? checked : rest).push(s);
  for (const s of checked) {
    const st = s.status, ok = !!st && st.state === "online";
    cards.push({ key: "ssh:" + s.alias, alias: s.alias, name: s.alias, kind: "ssh", state: !st ? "Not checked" : ok ? "Online" : "Unreachable", tone: !st ? "idle" : ok ? "run" : "err", pct: null,
      facts: [!st ? "not checked yet" : ok ? "reachable" : "no answer" + (st.lastOk ? " since " + ago(st.lastOk, now) : ""), st && st.at ? "checked " + ago(st.at, now) : ""] });
  }
  return { cards, more: { n: rest.length, tags: rest.slice(0, 3).map((s) => s.alias) } };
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
