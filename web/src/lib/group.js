// Pure helpers that turn the server's flat lists (sessions from /ws, projects from /api/projects, usage sections)
// into what the sidebar and headers show. No DOM, so they are unit-tested in node.

// The account table comes from the server (lib/accounts.js); these are re-exported because every screen already imports them from here.
export { accountList, accountIds, accountColor, accountOrDefault, accountKind, modelKind, accountLabel, defaultAccountId, isKnownAccount } from "./accounts.js";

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
  if (s.cstatus) return { running: "running", needs_you: "needs", failed: "failed", stopped: "stopped" }[s.cstatus] || "idle";   // a Claude terminal row (see lib/termData.js)
  if (s.alive === false) return "stopped";
  return s.running ? "running" : "idle";
}

export const sessionTitle = (s) => (s && (s.name || baseName(s.cwd))) || "Chat";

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
 * Sessions grouped under their project. Groups with live sessions come first (most recently active first), then
 * folders that are not projects ("Other folders", grouped by folder name). Projects with no session are returned
 * separately so the sidebar can still offer "+" on them.
 */
export function groupSessions(sessions, projects) {
  const byKey = new Map(), other = new Map();
  for (const s of sessions || []) {
    const p = sessionProject(s, projects);
    const bucket = p ? byKey : other, key = p ? norm(p.path) : norm(s.cwd) || "~";
    if (!bucket.has(key)) bucket.set(key, { key, name: p ? p.name : baseName(s.cwd) || "Home", path: p ? p.path : s.cwd || "", project: !!p, branch: p ? p.branch : "", sessions: [] });
    bucket.get(key).sessions.push(s);
  }
  const recency = (g) => Math.max(0, ...g.sessions.map((x) => x.lastAt || x.started || 0));
  const sortG = (a, b) => recency(b) - recency(a);
  const groups = [...byKey.values()].sort(sortG), others = [...other.values()].sort(sortG);
  for (const g of [...groups, ...others]) g.sessions.sort((a, b) => (b.lastAt || b.started || 0) - (a.lastAt || a.started || 0));
  const used = new Set(groups.map((g) => g.key));
  const empty = (projects || []).filter((p) => !used.has(norm(p.path)));
  return { groups, others, empty };
}

/** Project heads in sidebar order: chats-first groups, then projects with no chat yet, each as { key, name, path, project, sessions }. */
export function projectItems(model) {
  return [...model.groups, ...model.empty.map((p) => ({ key: norm(p.path), name: p.name, path: p.path, project: true, sessions: [] }))];
}

/** Puts items in the person's saved order. Keys the list does not mention keep their default order, after the ones it does. */
export function applyOrder(items, order) {
  const idx = new Map((order || []).map((k, i) => [k, i]));
  return [...items.filter((i) => idx.has(i.key)).sort((a, b) => idx.get(a.key) - idx.get(b.key)), ...items.filter((i) => !idx.has(i.key))];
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

/** account name -> { pct, resetAt } from the usage sections the server sends ("claude-<name>", "glm..."). */
export function accountUsage(sections) {
  const out = {};
  for (const sec of sections || []) {
    const m = ((sec && sec.meters) || []).filter((x) => x.label !== "MCP")[0];
    if (!m) continue;
    const name = String(sec.id || "").startsWith("claude-") ? sec.id.slice(7) : String(sec.id || "").startsWith("glm") ? "glm" : null;
    if (name) out[name] = { pct: Math.round(m.percent), resetAt: m.resetAt || 0 };
  }
  return out;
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

export function duration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000)), m = Math.floor(s / 60);
  return m >= 60 ? Math.floor(m / 60) + "h " + (m % 60) + "m" : m + "m " + String(s % 60).padStart(2, "0") + "s";
}

/** "#/sessions/12", "#/new?project=C%3A%5Cx", "#/fleet" -> { dest, id, project } */
export function parseRoute(hash) {
  const raw = String(hash || "").replace(/^#\/?/, ""), [pathPart, query = ""] = raw.split("?");
  const parts = pathPart.split("/").filter(Boolean), q = new URLSearchParams(query);
  const first = parts[0] || "sessions";
  if (first === "new") return { dest: "sessions", id: null, draft: true, project: q.get("project") || "" };
  const dests = ["sessions", "earlier", "workflows", "fleet", "library", "memory", "security", "settings", "changelog", "tasks", "needs", "newtask", "project"];
  const dest = dests.includes(first) ? first : "sessions";
  if (dest === "project") return { dest, id: parts[1] ? decodeURIComponent(parts[1]) : null, draft: false, project: "" };   // project names can have spaces
  if (dest === "earlier") { let id = null; try { id = parts[1] ? decodeURIComponent(parts[1]) : null; } catch { /* a bad escape: no chat */ } return { dest, id, draft: false, project: "" }; }   // an earlier pi chat (read-only)
  return { dest, id: (dest === "sessions" || dest === "tasks") && parts[1] ? parts[1] : null, draft: false, project: "" };
}
export const routeHash = (r) => (r.draft ? "#/new" + (r.project ? "?project=" + encodeURIComponent(r.project) : "") : "#/" + r.dest + (r.id ? "/" + r.id : ""));

// ---- v2 server data (usage_all, per-chat account, workflow project ids)

/** Same rule the server applies to a workflow's projectId. Folders with spaces or odd characters cannot be one. */
export const PROJECT_ID = /^[\w.-]{1,64}$/;
export const workflowProjectId = (name) => (typeof name === "string" && PROJECT_ID.test(name) ? name : null);

/**
 * usage_all accounts -> { spare: { pct, resetAt, pct7d, error, at, stale, staleReason, source, signedOut } } (accounts with no 5h number are left out).
 * at / stale / staleReason / source / signedOut are the server's own words about how far to trust the numbers (usage.js).
 */
export function usageFromAccounts(accounts) {
  const out = {};
  for (const a of accounts || []) {
    if (!a || !a.id || (a.pct5h == null && a.pct7d == null)) continue;
    // An account with only a 7-day number is kept: pct is then that number and win says "7d", so the labels do not call it the 5-hour limit.
    const only7 = a.pct5h == null;
    out[a.id] = { pct: Math.round(only7 ? a.pct7d : a.pct5h), win: only7 ? "7d" : "5h", resetAt: (only7 ? a.resetAt7d : a.resetAt) || 0, pct7d: a.pct7d == null ? null : Math.round(a.pct7d), error: a.error || null, at: a.at || 0, stale: !!a.stale, staleReason: a.staleReason || "", source: a.source || null, signedOut: !!a.signedOut };
  }
  return out;
}

/** The usage the UI shows: the server's pushed usage_all when we have it, else the per-chat usage sections. */
export function usageMap(st) { return st.usageAll && st.usageAll.length ? usageFromAccounts(st.usageAll) : accountUsage(st.usageSections || []); }

