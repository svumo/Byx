// Pure helpers that turn the server's flat lists (sessions from /ws, projects from /api/projects)
// into what the sidebar and headers show. No DOM, so they are unit-tested in node.

import { seen } from "./seen.js";

// The account table comes from the server (lib/accounts.js); these are re-exported because every screen already imports them from here.
export { accountList, startableAccounts, accountIds, accountColor, accountOrDefault, accountKind, modelKind, accountLabel, defaultAccountId, isKnownAccount } from "./accounts.js";

export const norm = (p) => String(p || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
export const baseName = (p) => String(p || "").split(/[\\/]/).filter(Boolean).pop() || "";

/** The project a folder belongs to: the project whose path equals it or contains it (longest match wins). */
export function projectOf(cwd, projects) {
  const c = norm(cwd); if (!c) return null;
  let best = null;
  for (const p of projects || []) {
    const pp = norm(p.path);
    if (pp && (c === pp || c.startsWith(pp + "/")) && (!best || pp.length > norm(best.path).length)) best = p;
  }
  return best;
}

/** running = green, idle = grey, stopped = hollow grey. (needs-you and failed arrive with the approvals phase.) */
export function statusOf(s) {
  if (!s) return "stopped";
  if (s.cstatus) { const st = { running: "running", needs_you: "needs", failed: "failed", stopped: "stopped" }[s.cstatus] || "idle"; return st === "idle" && seen.isReady(s.id) ? "ready" : st; }   // a Claude terminal row (see lib/termData.js); ready: finished while you were not looking (lib/seen.js)
  if (s.alive === false) return "stopped";
  return s.running ? "running" : "idle";
}

// Names the person gave chats (Rename in a chat's menu): sidebar.names, "id\tname" each, kept per login on the engine (app.js setChatNames on every change).
let chatNames = new Map();
/** The saved names -> the lookup sessionTitle and the chat headers use. */
export function setChatNames(list) { const m = new Map(); for (const e of Array.isArray(list) ? list : []) { const i = typeof e === "string" ? e.indexOf("\t") : -1; if (i > 0) m.set(e.slice(0, i), e.slice(i + 1)); } chatNames = m; }
/** The name the person gave chat `id`, or "". */
export const chatName = (id) => chatNames.get(id) || "";
/** The saved names with chat `id` named `name` ("" = back to its own name). */
export function renameChat(list, id, name) { const rest = (Array.isArray(list) ? list : []).filter((e) => typeof e === "string" && !e.startsWith(id + "\t")); const v = String(name || "").trim().slice(0, 120); return (v ? [...rest, id + "\t" + v] : rest).slice(-500); }
export const sessionTitle = (s) => (s && (chatNames.get(s.id) || s.name || baseName(s.cwd))) || "Chat";

/**
 * The project of a chat: the one the server recorded for a terminal chat (`session.project`, a name: a chat made in a git worktree runs in a folder that is not
 * inside its project), else the project that contains its folder. -> a project ({ name, path, ... }) or null.
 */
export function sessionProject(session, projects) {
  if (!session) return null;
  if (session.project) return (projects || []).find((p) => p.name === session.project) || { name: session.project, path: "" };
  return projectOf(session.cwd, projects);
}

/**
 * Live = the chat's process is up (running, waiting on you, or resting at its prompt): the same test behind the sidebar's "N live" badge and Fleet's
 * "This computer · N live" chip. A stopped chat (alive === false) is not live. The badge and the chip count this computer's chats only, while Fleet's Live list
 * includes connected Linked Servers' chats too, so the numbers can differ.
 */
export const isLive = (s) => !!s && s.alive !== false;

/**
 * Sessions grouped under their project, live first. Project groups: a group with any live chat comes before one with none, then the most recently
 * active first. Inside a group: live chats first, then the most recently active. "Other folders" (folders that are not projects, grouped by folder
 * name) are ordered the same way but come after the projects. Projects with no chat are returned separately (`empty`) so the sidebar can still offer "+" on them.
 * When nothing is live this is plain recency, as before. (A person's saved drag order in the sidebar still wins over the default order.)
 */
export function groupSessions(sessions, projects) {
  const byKey = new Map(), other = new Map();
  for (const s of sessions || []) {
    const p = sessionProject(s, projects);
    const bucket = p ? byKey : other, key = p ? norm(p.path) || "project:" + p.name : norm(s.cwd) || "~";      // a project with no folder here (one only a Linked Server has) goes by its name
    if (!bucket.has(key)) bucket.set(key, { key, name: p ? p.name : baseName(s.cwd) || "Home", path: p ? p.path : s.cwd || "", project: !!p, branch: p ? p.branch : "", sessions: [] });
    bucket.get(key).sessions.push(s);
  }
  const at = (x) => x.lastAt || x.started || 0;
  const recency = (g) => Math.max(0, ...g.sessions.map(at));
  const sortG = (a, b) => (b.sessions.some(isLive) - a.sessions.some(isLive)) || recency(b) - recency(a);
  const groups = [...byKey.values()].sort(sortG), others = [...other.values()].sort(sortG);
  for (const g of [...groups, ...others]) g.sessions.sort((a, b) => (isLive(b) - isLive(a)) || at(b) - at(a));
  const used = new Set(groups.map((g) => g.key));
  const empty = (projects || []).filter((p) => !used.has(norm(p.path)));
  return { groups, others, empty };
}

/** A group's "+ New chat" starts a chat in the project's folder on this computer, so it is offered only on a project with a folder here (not on one only Linked Servers' chats name). */
export const startsHere = (g) => !!g && !!g.project && !!g.path;

/** How many chats a project shows before the rest fold away, and how recent a chat must be to stay out of the fold. */
export const FOLD_MAX = 3, FOLD_RECENT_MS = 15 * 60 * 1000;

/**
 * The chats of ONE project that the sidebar draws. `sessions` is in sidebar order (groupSessions sorts them: live first, then newest).
 * Shown: the first FOLD_MAX, plus any chat that is running or waiting on the person, any that was last active within
 * FOLD_RECENT_MS (just finished, just went idle or stopped), and the chat that is open right now. -> { shown, hidden } (shown keeps the order; hidden is a count).
 */
export function foldChats(sessions, { now = Date.now(), max = FOLD_MAX, recentMs = FOLD_RECENT_MS, openId = "", openIds = [] } = {}) {
  const list = sessions || [], open = new Set([openId, ...openIds].filter(Boolean));      // the chat on screen, and every chat open in a split window
  const keep = (s, i) => i < max || open.has(s.id) || statusOf(s) === "running" || statusOf(s) === "needs" || statusOf(s) === "ready" || now - (s.lastAt || s.started || 0) < recentMs;
  const shown = list.filter(keep);
  return { shown, hidden: list.length - shown.length };
}

/** The sidebar's cut-offs (spec 6.1): the Chats section shows the 8 newest, each project its first 3, the rest behind one "Show N more" / "N more" button. */
export const RECENT_MAX = 8, PROJECT_MAX = 3;
const WORDS = { running: ["running", "run"], needs: ["needs you", "needs"], ready: ["ready", "ready"], failed: ["failed", "failed"] };
/** The status word on a chat row's right side (spec 5.6.2): "running" (green), "needs you" (amber), "ready" (blue), "failed" (red), else null and the row shows its time. */
export function statusWord(status) { const w = WORDS[status]; return w ? { word: w[0], cls: w[1] } : null; }
const lastOf = (s) => (s && (s.lastAt || s.started)) || 0;
const termNo = (s) => { const m = /t(\d+)$/.exec(String((s && s.id) || "")); return m ? +m[1] : 0; };      // "t12", or a Linked Server's "<machine>~t12"
/** Chats by recent: newest activity first (a tie: the one made later first, the same on the Server and in its group on Byx Desktop); shown = the first `max`, more = how many are past it. */
export function recentChats(sessions, max = RECENT_MAX) {
  const all = [...(sessions || [])].sort((a, b) => lastOf(b) - lastOf(a) || termNo(b) - termNo(a));
  return { all, shown: all.slice(0, max), more: Math.max(0, all.length - max) };
}
/**
 * The Chats section's Server groups (the desktop app with Linked Servers): one group per Linked Server, in the order the Servers are listed, each with that Server's
 * chats by recent (shown = the first `max`, more = the rest), the same rule as this computer's Chats. The rows are that Server's own Chats: lib/machines.js remoteRows
 * leaves out what its console archived (lib/archive.js visibleChats), and each row's recency is its lastActiveAt there, so the group lists what that Server's Chats lists, in its order. Rows carry loc.id (lib/machines.js remoteRows).
 * @param {any[]} sessions the chat rows (this computer's and the Servers') @param {{ id: string, name: string }[]} machines @param {number} [max]
 * @returns {{ id: string, name: string, all: any[], shown: any[], more: number }[]}
 */
export function serverChatGroups(sessions, machines, max = RECENT_MAX) {
  const by = new Map(); for (const s of sessions || []) if (s && s.loc && s.loc.id) { if (!by.has(s.loc.id)) by.set(s.loc.id, []); by.get(s.loc.id).push(s); }
  return (machines || []).filter((m) => m && m.id).map((m) => ({ id: m.id, name: String(m.name || ""), ...recentChats(by.get(m.id) || [], max) }));
}
/** A project's rows: its first `max` chats, plus any chat further down that is open on screen or needs you (those never hide). hidden = the rest. */
export function projectCut(sessions, { max = PROJECT_MAX, openIds = [] } = {}) {
  const list = sessions || [], open = new Set(openIds.filter(Boolean));
  const shown = list.filter((s, i) => i < max || open.has(s.id) || statusOf(s) === "needs");
  return { shown, hidden: list.length - shown.length };
}

/** Project heads in sidebar order: chats-first groups, then projects with no chat yet, each as { key, name, path, project, sessions }. */
export function projectItems(model) {
  return [...model.groups, ...model.empty.map((p) => ({ key: norm(p.path), name: p.name, path: p.path, project: true, sessions: [] }))];
}

/**
 * Puts items in the person's saved order. With no saved order the default order stays. Keys a saved order does not mention are new since the person last
 * moved something (a project folder made on the Server, a repo cloned under the projects root): they go on top in their default order, where they are seen,
 * not at the bottom where the empty ones fold away.
 */
export function applyOrder(items, order) {
  const idx = new Map((order || []).map((k, i) => [k, i]));
  return [...items.filter((i) => !idx.has(i.key)), ...items.filter((i) => idx.has(i.key)).sort((a, b) => idx.get(a.key) - idx.get(b.key))];
}

/** keys is the order on screen. Moves `key` one step (delta -1 up, +1 down); returns a new list, or the same keys when it cannot move. */
export function shiftKey(keys, key, delta) {
  const i = keys.indexOf(key), j = i + delta;
  if (i < 0 || j < 0 || j >= keys.length) return keys.slice();
  const out = keys.slice(); out.splice(i, 1); out.splice(j, 0, key); return out;
}

/** Drag and drop: moves `key` so it sits directly before `beforeKey` (or last when beforeKey is null). */
export function moveBefore(keys, key, beforeKey) {
  if (key === beforeKey || !keys.includes(key)) return keys.slice();
  const out = keys.filter((k) => k !== key), at = beforeKey == null ? out.length : out.indexOf(beforeKey);
  out.splice(at < 0 ? out.length : at, 0, key); return out;
}

/** Drag and drop by pointer (lib/pointerDrag.js): moves `key` next to `target`, after it when `after`, else before it. Same keys back when either is unknown. */
export function placeKey(keys, key, target, after) {
  if (key === target || !keys.includes(key) || !keys.includes(target)) return keys.slice();
  const out = keys.filter((k) => k !== key), at = out.indexOf(target) + (after ? 1 : 0);
  out.splice(at, 0, key); return out;
}

/** "Live only": keeps the live chats and the groups that still have one. Projects with no chat are dropped (they have nothing live). */
export function filterLive(model) {
  const keep = (g) => { const s = g.sessions.filter(isLive); return s.length ? { ...g, sessions: s } : null; };
  return { groups: model.groups.map(keep).filter(Boolean), others: model.others.map(keep).filter(Boolean), empty: [] };
}

/** Case-insensitive filter by chat title or project name; keeps a group when its own name matches. */
export function filterGroups(model, q) {
  q = String(q || "").trim().toLowerCase();
  if (!q) return model;
  const keep = (g) => {
    if (g.name.toLowerCase().includes(q)) return g;
    const s = g.sessions.filter((x) => sessionTitle(x).toLowerCase().includes(q));
    return s.length ? { ...g, sessions: s } : null;
  };
  return { groups: model.groups.map(keep).filter(Boolean), others: model.others.map(keep).filter(Boolean), empty: model.empty.filter((p) => p.name.toLowerCase().includes(q)) };
}

/** Bars stay grey until they matter: amber from 75%, red from 90%. */
export function meterLevel(pct) { return pct >= 90 ? "hot" : pct >= 75 ? "warn" : "ok"; }

export function relTime(ms, now = Date.now()) {
  if (!ms) return "";
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return "now";
  const m = Math.round(s / 60); if (m < 60) return m + "m";
  const hr = Math.round(m / 60); if (hr < 24) return hr + "h";
  return Math.round(hr / 24) + "d";
}

/** "just now" or "<rel> ago", "" with no time (relTime says "now" for the first minute, which read "now ago" after an " ago" was added). */
export function ago(ms, now = Date.now()) {
  const r = relTime(ms, now);
  return r === "now" ? "just now" : r ? r + " ago" : "";
}

export function duration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000)), m = Math.floor(s / 60);
  return m >= 60 ? Math.floor(m / 60) + "h " + (m % 60) + "m" : m + "m " + String(s % 60).padStart(2, "0") + "s";
}

/** The sections under Settings that have a route of their own, "#/settings/<sec>" (lib/settingsNav.js SECTIONS). */
export const SETTINGS_SUBS = ["general", "accounts", "projects", "shared", "crosstalk", "providers", "flows", "notify", "voice", "servers", "usage", "security", "approvals", "updates"];
/** Old destinations that moved into Settings (lib/settingsNav.js MOVED): the route is answered with that section and a redirect, so the address bar is replaced. */
const MOVED_TO_SETTINGS = { security: "approvals" };

/** "#/sessions/12", "#/new?project=C%3A%5Cx", "#/fleet", "#/settings/usage" -> { dest, id, project } (and sub for a Settings sub-page) */
export function parseRoute(hash) {
  const raw = String(hash || "").replace(/^#\/?/, ""), [pathPart, query = ""] = raw.split("?");
  const parts = pathPart.split("/").filter(Boolean), q = new URLSearchParams(query);
  const first = parts[0] || "sessions";
  if (first === "new") return { dest: "sessions", id: null, draft: true, project: q.get("project") || "", ...(q.get("fresh") ? { fresh: q.get("fresh") } : {}), ...(q.get("on") ? { on: q.get("on") } : {}), ...(q.get("space") ? { space: q.get("space") } : {}), ...(q.get("tab") === "term" ? { tab: "term" } : {}) };      // space: a Space the new chat goes into once it starts; on: start it on that machine (Fleet's New chat here); tab: open it on its Terminal tab (New terminal here)
  const sub = Object.prototype.hasOwnProperty.call(MOVED_TO_SETTINGS, first) ? /** @type {Record<string, string>} */ (MOVED_TO_SETTINGS)[first] : "";
  if (sub) { return { dest: "settings", id: null, draft: false, project: "", sub, redirect: "#/settings/" + sub }; }      // #/security: Approvals and audit (spec 6.9)
  if (first === "srv") {      // a Linked Server's own page in Byx Desktop (lib/serverPages.js): #/srv/<machine>/<page>, ?to=<that page's route> for its badge's target
    let id = null, sub = ""; try { id = parts[1] ? decodeURIComponent(parts[1]) : null; sub = parts[2] ? decodeURIComponent(parts[2]) : ""; } catch { /* a bad escape: no page */ }
    return { dest: "srv", id, draft: false, project: "", sub, ...(q.get("to") ? { to: String(q.get("to")) } : {}) };
  }
  if (first === "flows") return { dest: "flows", id: parts[2] || null, draft: false, project: "", sub: parts[1] || "" };      // #/flows, #/flows/edit/<id>, #/flows/run/<id>
  const dests = ["sessions", "earlier", "synced", "fleet", "library", "memory", "settings", "changelog"];
  const dest = dests.includes(first) ? first : "sessions";
  if (dest === "earlier" || dest === "synced") { let id = null; try { id = parts[1] ? decodeURIComponent(parts[1]) : null; } catch { /* a bad escape: no chat */ } return { dest, id, draft: false, project: "" }; }   // an earlier chat, or a record a Byx Desktop synced (both read-only)
  if (dest === "settings" && SETTINGS_SUBS.includes(parts[1])) return { dest, id: null, draft: false, project: "", sub: parts[1] };      // a section of Settings (or the Server usage page); an unknown one is plain Settings
  return { dest, id: (dest === "sessions" || dest === "fleet" || dest === "library") && parts[1] ? parts[1] : null, draft: false, project: "", ...(dest === "sessions" && parts[1] && q.get("tab") === "term" ? { tab: "term" } : {}), ...(dest === "sessions" && parts[1] && /^[A-Za-z0-9_-]{1,80}$/.test(q.get("agent") || "") ? { agent: String(q.get("agent")) } : {}) };      // tab: "term" opens a chat on its Terminal tab (the sign-in chat of Settings > Accounts)
}
export const routeHash = (r) => (r.draft ? "#/new" + [r.project ? "project=" + encodeURIComponent(r.project) : "", r.space ? "space=" + encodeURIComponent(r.space) : ""].filter(Boolean).map((p, i) => (i ? "&" : "?") + p).join("") : "#/" + r.dest + (r.dest === "flows" && r.sub && r.id ? "/" + r.sub + "/" + r.id : r.id ? "/" + r.id + (r.dest === "sessions" && r.agent ? "?agent=" + encodeURIComponent(r.agent) : "") : r.sub ? "/" + r.sub : ""));
/**
 * The link of a New chat: in that folder (projectPath), else a fresh one in the default folder (fresh is what makes each press a new route). space: a Space
 * the chat goes into once it has started (ui/newChat.js). on: a Linked Server's id, the chat starts there and projectPath is that Server's own project name.
 */
export const newChatHash = (projectPath, { space = "", fresh = "", on = "" } = {}) => "#/new" + (projectPath ? "?project=" + encodeURIComponent(projectPath) : "?fresh=" + (fresh || Date.now().toString(36))) + (on ? "&on=" + encodeURIComponent(on) : "") + (space ? "&space=" + encodeURIComponent(space) : "");
