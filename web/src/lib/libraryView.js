// Library (spec 6.7, concept #library): what the screen shows, shaped from the real lists. Pure and DOM-free (unit-tested in node).
//
//   librarySections(input)   the sections in order: Skills, MCP servers, Credentials, Agents, Prompts and instructions, then the gated one (only when the caller says it is on);
//                            in Byx Desktop each connected Linked Server's credentials follow as a read-only section of their own (group "credentials": no tab of their own)
//   libraryTabs(sections)    All, then one tab per section with its count ("Skills · 5")
//   rootLabel(root)          a Claude profile folder as a short name: ".claude" is "default", ".claude-work" is "work"
//   filterRows(rows, q)      rows whose name or description has the words of q
//   liveNow(...)             each live chat: its short id, its project, what it has, and how many saved changes wait for its next pause
//
// Sources: GET /api/v2/skills (skills in Claude profiles and in projects), GET /api/v2/mcp (the read-only MCP list), GET /api/library (the prompt
// library: commands, agents, skills, MCP definitions and plugins), GET /api/v2/prompts (your own prompts), GET /api/v2/attachments (where each applies).
import { scopeTags, resolveView, chatAliases, chatKey } from "./ticks.js";
import { mcpView } from "./mcpView.js";
import { credentialRows } from "./credentialsView.js";

/** A Claude profile folder as the account name people know it by. */
export function rootLabel(root) {
  const r = String(root || "");
  if (r === ".claude") return "default";
  const m = /^\.claude-(.+)$/.exec(r);
  return m ? m[1] : r;
}

/** Where a found skill comes from: the profiles and projects that hold it, as words for the right-hand column. */
export function skillSource(s) {
  const src = (s && s.sources) || [];
  const users = [...new Set(src.filter((x) => x && x.kind === "user").map((x) => rootLabel(x.root)))];
  const projects = src.filter((x) => x && x.kind === "project").length;
  if (users.length > 1) return users.length + " accounts";
  const bits = [];
  if (users.length) bits.push(users[0]);
  if (projects) bits.push(projects === 1 ? "project" : projects + " projects");
  return bits.join(" · ") || "skill";
}

const LIB_SCOPE = [{ kind: "lib", text: "In the prompt library" }];
const provenance = (i) => { const s = (i && i.sources) || []; return s.length > 1 ? s.length + " places" : s[0] ? String(s[0]) : "library"; };
const firstLine = (t) => (String(t || "").split(/\r?\n/).find((l) => l.trim()) || "").trim().slice(0, 140);

const ABOUT = {
  skills: "What a chat can be asked to do. Type / or @ in a chat to use one.",
  mcp: "Tools a chat can call. Started with the chat; none of them sees a login.",
  credentials: "Secrets a chat may use, as references into your password manager. Never a value.",
  agents: "Helpers a chat can hand a job to.",
  prompts: "Text a chat can start with: your prompts and the library's commands. Type @ in a chat to paste one.",
};
export const EMPTY = {
  skills: "No skills found on this machine.",
  credentials: "No credentials on this machine yet. Add one: a name and where it lives in your password manager.",
  agents: "No agents in the prompt library.",
  prompts: "The prompt library is empty or not installed.",
};

/**
 * @param {{ skills?: any[] | null, mcp?: any[], library?: { items?: any[], exists?: boolean } | null, prompts?: any[], attach?: object, archived?: string[],
 *           showArchived?: boolean, gated?: { key: string, type: string, title: string, about?: string, empty?: string, ids: string[] }[], credentials?: any[] | null,
 *           remoteCredentials?: { id: string, name: string, rows: any[], problem?: string }[] }} input
 */
export function librarySections(input) {
  const o = input || {}, attach = o.attach || {}, archived = new Set(o.archived || []);
  const libItems = (o.library && o.library.items) || [];
  const found = o.skills || [], foundIds = new Set(found.map((s) => s.id));
  const skillRows = found.map((s) => ({ key: "skill:" + s.id, kind: "skill", type: "skill", id: s.id, name: s.name || s.id, desc: s.description || "", source: skillSource(s),
    scope: scopeTags(attach, "skill", s.id), attachable: true, archived: archived.has(s.id), sources: s.sources || [] }));
  // Library skills and plugins (plugins ship skills) that are not already found on this machine: copies, applied nowhere until they are put in a profile or a project.
  for (const i of libItems) if ((i.type === "skill" && !foundIds.has(i.id)) || i.type === "plugin" || i.type === "marketplace")
    skillRows.push({ key: "lib:" + i.type + ":" + i.id, kind: "lib", type: i.type, id: i.id, name: i.name || i.id, desc: i.description || "", source: i.type === "skill" ? provenance(i) : i.type, scope: LIB_SCOPE, attachable: false, archived: false, sources: i.sources || [] });
  const shownSkills = skillRows.filter((r) => (o.showArchived ? r.archived : !r.archived));
  const mcpRows = (o.mcp || []).map((s) => { const v = mcpView(s); return { key: "mcp:" + v.id, kind: "mcp", type: "mcp", id: v.id, name: v.name, desc: v.desc, ready: v.ready, status: v.status, raw: s,
    source: s.transport === "http" ? "HTTP" : "command", scope: v.ready ? [{ kind: "every" }] : [{ kind: "warn", text: v.status }], attachable: false }; });
  for (const i of libItems) if (i.type === "mcp") mcpRows.push({ key: "lib:mcp:" + i.id, kind: "lib", type: "mcp", id: i.id, name: i.name, desc: i.description || "", source: provenance(i), scope: LIB_SCOPE, attachable: false, raw: i.server || null });
  const agentRows = libItems.filter((i) => i.type === "agent").map((i) => ({ key: "lib:agent:" + i.id, kind: "lib", type: "agent", id: i.id, name: i.name || i.id, desc: i.description || "", source: provenance(i), scope: LIB_SCOPE, attachable: false }));
  const promptRows = [
    ...(o.prompts || []).map((p) => ({ key: "my:" + p.id, kind: "mine", type: "prompt", id: p.id, name: p.title, desc: firstLine(p.body), body: p.body, source: "yours", scope: [{ kind: "every" }], attachable: false })),
    ...libItems.filter((i) => i.type === "command").map((i) => ({ key: "lib:command:" + i.id, kind: "lib", type: "command", id: i.id, name: i.name || i.id, desc: i.description || "", source: provenance(i), scope: LIB_SCOPE, attachable: false })),
  ];
  const out = [
    { key: "skills", title: "Skills", about: ABOUT.skills, rows: shownSkills, archivedCount: skillRows.filter((r) => r.archived).length },
    { key: "mcp", title: "MCP servers", about: ABOUT.mcp, rows: mcpRows },
    { key: "credentials", title: "Credentials", about: ABOUT.credentials, rows: credentialRows(o.credentials || [], attach) },
    ...(o.remoteCredentials || []).map((r) => ({ key: "credentials@" + r.id, group: "credentials", title: "Credentials on " + r.name, about: r.problem || "Read only here: chats on " + r.name + " use this list.", rows: r.rows || [] })),
    { key: "agents", title: "Agents", about: ABOUT.agents, rows: agentRows },
    { key: "prompts", title: "Prompts and instructions", about: ABOUT.prompts, rows: promptRows },
  ];
  // Added kinds (lib/ticks.js; public Byx has none): the caller passes one only when featureOn() allows it, with its own words.
  for (const g of o.gated || []) out.push({ key: g.key, title: g.title, about: g.about || "", empty: g.empty || "", rows: (g.ids || []).map((id) => ({ key: g.key + ":" + id, kind: "gated", type: g.type, id, name: id, desc: "", source: "Server", scope: scopeTags(attach, g.type, id), attachable: true })) });
  return out;
}

/** All first, then each section with its count (a grouped section, a Linked Server's credentials, shows under its group's tab). */
export const inTab = (s, tab) => tab === "all" || s.key === tab || s.group === tab;
export function libraryTabs(sections) {
  return [{ value: "all", label: "All" }, ...(sections || []).filter((s) => !s.group).map((s) => ({ value: s.key, label: s.title + " · " + s.rows.length }))];
}

/** Rows whose name or description holds every word of q. */
export function filterRows(rows, q) {
  const words = String(q || "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return rows || [];
  return (rows || []).filter((r) => { const t = (r.name + " " + (r.desc || "")).toLowerCase(); return words.every((w) => t.includes(w)); });
}

/** A terminal id short enough for a tag: the id itself when it is short, else its first 6 characters. */
export const shortId = (id) => { const s = String(id || ""); return s.length <= 8 ? s : s.slice(0, 6); };

/**
 * Live now: every live chat, its project, the skills it has right now (closest level wins), and the saved changes that wait for its next pause.
 * waiting: Map(chat key -> count) of changes saved while that chat was working.
 */
export function liveNow({ data, sessions, projects, projectOf, waiting, max = 4 }) {
  const out = [];
  for (const s of sessions || []) {
    if (s.alive === false) continue;
    const p = projectOf ? projectOf(s.cwd, projects) : null;
    const has = resolveView(data, { project: p ? p.name : null, chats: chatAliases(s) }).filter((r) => r.type === "skill" && r.state !== "excluded").map((r) => r.id);
    const key = chatKey(s), w = (waiting && waiting.get(key)) || 0;
    out.push({ session: s, id: shortId(s.id), project: p ? p.name : null, projectPath: p ? p.path : null, has: has.slice(0, max), more: Math.max(0, has.length - max), waits: s.running ? w : 0 });
  }
  return out;
}

/** What a live chat has, in words: "grilling, ui-check · 1 change waits for its next pause". */
export function liveText(row) {
  const list = row.has.length ? row.has.join(", ") + (row.more ? " +" + row.more : "") : "No skills attached";
  return row.waits ? list + " · " + row.waits + (row.waits === 1 ? " change waits" : " changes wait") + " for its next pause" : list;
}

// ---- the page's shaping (the Fleet / Library page family): in use first, the rest folded, families, the single-chat line and the chat picker

/** An item is in use when it applies somewhere: everywhere, a project or a single chat (an MCP server that can start applies everywhere). */
export const inUse = (r) => (r && r.scope || []).some((t) => t.kind === "every" || t.kind === "proj" || t.kind === "chats");
/** A kind's rows split in two: in use (first, in their order) and the rest (the folded "Not attached" group). */
export function splitAttached(rows) {
  const used = [], rest = [];
  for (const r of rows || []) (inUse(r) ? used : rest).push(r);
  return { used, rest };
}

/** The tab labels: Overview first, then each kind with its count (a Linked Server's credentials count under Credentials). */
const TAB_TITLE = { prompts: "Prompts" };
export function pageTabs(sections) {
  const list = sections || [];
  const count = (s) => list.filter((x) => x.key === s.key || x.group === s.key).reduce((n, x) => n + x.rows.length, 0);
  return [{ value: "all", label: "Overview", n: list.reduce((n, s) => n + s.rows.length, 0) }, ...list.filter((s) => !s.group).map((s) => ({ value: s.key, label: TAB_TITLE[s.key] || s.title, n: count(s) }))];
}

/**
 * The Overview: per kind its heading (title, count, one line) and only the items in use, at most `cap`, then "See all N <kind> (M not attached)".
 * An empty kind is its heading alone. With a search, only matching rows count and a kind with no match is left out.
 */
export function overviewGroups(sections, { cap = 3, q = "" } = {}) {
  const out = [];
  for (const s of (sections || []).filter((x) => !x.group)) {
    const all = (sections || []).filter((x) => x.key === s.key || x.group === s.key).flatMap((x) => x.rows);
    const rows = filterRows(all, q);
    if (q && String(q).trim() && !rows.length) continue;
    const { used, rest } = splitAttached(rows);
    const shown = used.slice(0, cap), hidden = rows.length - shown.length, off = rest.filter((r) => r.attachable).length;
    const t = TAB_TITLE[s.key] || s.title, word = /^[A-Z]{2}/.test(t) ? t : t.toLowerCase();      // "MCP servers" keeps its capitals
    out.push({ key: s.key, title: TAB_TITLE[s.key] || s.title, about: s.about, n: rows.length, rows: shown,
      more: hidden > 0 ? { n: rows.length, unattached: off, text: "See all " + rows.length + " " + word + (off ? " (" + off + " not attached)" : "") } : null });
  }
  return out;
}

const FAMILY_ALIAS = { amazon: "aws" };      // a vendor's two names for one family
const tokens = (name) => String(name || "").toLowerCase().split(/[-_.:\s/]+/).filter(Boolean).map((t) => FAMILY_ALIAS[t] || t);
const familyLabel = (t) => (t.length <= 3 ? t.toUpperCase() : t[0].toUpperCase() + t.slice(1));
/**
 * Families for the Skills tab's chips, inferred from the rows alone: a skill a project holds (or whose name starts with a project's name) is that project's;
 * else a word that starts the names of at least `min` skills is a family (a skill with that word anywhere in its name joins it); the rest are Other.
 * -> { chips: [{ key, label, n }] (biggest first, Other last; none when there would be one chip only), of: Map(row key -> family key) }
 */
export function skillFamilies(rows, projects = [], { min = 3 } = {}) {
  const list = rows || [], names = (projects || []).map((p) => String(p.name || "")).filter(Boolean);
  const projOf = (r) => {
    const src = (r.sources || []).find((s) => s && s.kind === "project");
    if (src) { const hit = names.find((n) => n.toLowerCase() === String(src.root || "").toLowerCase()); return hit || String(src.root || "project"); }
    const n = String(r.name || "").toLowerCase();
    return names.filter((p) => n.startsWith(p.toLowerCase() + "-")).sort((a, b) => b.length - a.length)[0] || null;
  };
  const firsts = new Map();
  for (const r of list) { if (projOf(r)) continue; const t = tokens(r.name)[0]; if (t) firsts.set(t, (firsts.get(t) || 0) + 1); }
  const fams = new Set([...firsts].filter(([, n]) => n >= min).map(([t]) => t));
  const of = new Map(), labels = new Map(), counts = new Map();
  for (const r of list) {
    const p = projOf(r);
    let key, label;
    if (p) { key = "p:" + p; label = p; }
    else { const t = tokens(r.name).find((x) => fams.has(x)); if (t) { key = "t:" + t; label = familyLabel(t); } else { key = "other"; label = "Other"; } }
    of.set(r.key, key); labels.set(key, label); counts.set(key, (counts.get(key) || 0) + 1);
  }
  const chips = [...counts].map(([key, n]) => ({ key, label: labels.get(key), n })).sort((a, b) => (a.key === "other") - (b.key === "other") || b.n - a.n || a.label.localeCompare(b.label));
  return { chips: chips.length > 1 ? chips : [], of };
}

/** The chats a session list knows, by any of their scope keys (session file or live id). */
const chatIndex = (sessions) => { const m = new Map(); for (const s of sessions || []) for (const k of chatAliases(s)) m.set(k, s); return m; };
/**
 * Single chats, in ONE line: how many chats have the item switched on (or off) for themselves, by name when one or two.
 * -> { on: [names], off: number, text }
 */
export function singleChatsLine(data, type, id, sessions) {
  const idx = chatIndex(sessions), on = [];
  let off = 0;
  for (const [scope, items] of Object.entries(data || {})) {
    if (!scope.startsWith("chat:")) continue;
    const e = (items || []).find((i) => i.type === type && i.id === id);
    if (!e) continue;
    if (e.mode === "off") { off++; continue; }
    const s = idx.get(scope.slice(5));
    on.push(s ? s.name || "Chat" : "a chat not listed here");
  }
  const q = (n) => "“" + n + "”";
  let text = !on.length ? "Not on in any single chat" : on.length <= 2 ? "On in " + on.length + " single chat" + (on.length === 1 ? "" : "s") + ": " + on.map(q).join(", ") : "On in " + on.length + " single chats";
  if (off) text += " · off in " + off;
  return { on, off, text };
}

/**
 * The chat picker (a sheet): with no search, only the chats that have their own setting for the item; with a search, every chat whose name or project
 * matches (at most `max`). Each row: its scope, name, project, state (lib/ticks.js resolveView: ticked, inherited, excluded or off) and its own mode.
 */
export function pickerRows({ data, type, id, sessions, projects, projectOf, q = "", max = 60 }) {
  const words = String(q || "").toLowerCase().split(/\s+/).filter(Boolean);
  const out = [];
  let more = 0;
  for (const s of sessions || []) {
    const p = projectOf ? projectOf(s.cwd, projects) : null;
    const own = chatAliases(s).map((k) => ((data || {})["chat:" + k] || []).find((i) => i.type === type && i.id === id)).find(Boolean) || null;
    if (!words.length && !own) continue;
    if (words.length) { const t = ((s.name || "") + " " + (p ? p.name : "")).toLowerCase(); if (!words.every((w) => t.includes(w))) continue; }
    if (out.length >= max) { more++; continue; }
    const r = resolveView(data, { project: p ? p.name : null, chats: chatAliases(s) }).find((x) => x.type === type && x.id === id);
    out.push({ scope: "chat:" + chatKey(s), session: s, name: s.name || "Chat", project: p ? p.name : null, projectPath: p ? p.path : null, state: r ? r.state : "off", own: own ? own.mode : null });
  }
  return { rows: out, more };
}

/**
 * The detail's switches: Everywhere, then each project with its chat count. With Everywhere on the projects are dimmed (they have it through Everywhere);
 * a project's own "off" still shows (the closest level wins). -> [{ scope, level, name, sub, on, dim, state }]
 */
export function scopeSwitches({ data, type, id, sessions, projects, groupSessions }) {
  const mode = (scope) => { const e = ((data || {})[scope] || []).find((i) => i.type === type && i.id === id); return e ? e.mode : null; };
  const every = mode("everywhere") === "on";
  const model = groupSessions ? groupSessions(sessions || [], projects || []) : { groups: [], empty: projects || [] };
  const counts = new Map(model.groups.filter((g) => g.project).map((g) => [g.name, g.sessions]));
  const names = [...new Set([...(projects || []).map((p) => p.name), ...counts.keys()])];
  const out = [{ scope: "everywhere", level: "everywhere", name: "Everywhere", sub: "Every project and chat", on: every, dim: false, state: every ? "ticked" : "off" }];
  for (const name of names) {
    const sess = counts.get(name) || [], own = mode("project:" + name), n = sess.length;
    const ticked = sess.filter((s) => chatAliases(s).some((k) => mode("chat:" + k) === "on")).length;
    const state = own === "on" ? "ticked" : own === "off" ? "excluded" : every ? "inherited" : "off";
    const bits = [n + (n === 1 ? " chat" : " chats")];
    if (state === "excluded") bits.push("off here");
    else if (state === "inherited") bits.push("via Everywhere");
    else if (state === "off" && ticked) bits.push(ticked + " on for themselves");
    out.push({ scope: "project:" + name, level: "project", name, sub: bits.join(" · "), on: state === "ticked" || state === "inherited", dim: every && state !== "excluded", state });
  }
  return out;
}

/** How many live chats have the item right now (closest level wins), for a row's "N live" and the detail's live line. */
export function liveCount(data, type, id, sessions, projects, projectOf) {
  let n = 0;
  for (const s of sessions || []) {
    if (s.alive === false) continue;
    const p = projectOf ? projectOf(s.cwd, projects) : null;
    const r = resolveView(data, { project: p ? p.name : null, chats: chatAliases(s) }).find((x) => x.type === type && x.id === id);
    if (r && r.state !== "excluded") n++;
  }
  return n;
}
