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

/** The section keys in the order the page shows them; the last one only shows when the gate allows it. */
export const SECTION_KEYS = Object.freeze(["skills", "mcp", "credentials", "agents", "prompts", "workflows"]);
const ABOUT = {
  skills: "What a chat can be asked to do. Type / or @ in a chat to use one.",
  mcp: "Tools a chat can call. Started with the chat; none of them sees a login.",
  credentials: "Secrets a chat may use, as references into your password manager. Never a value.",
  agents: "Helpers a chat can hand a job to.",
  prompts: "Text a chat can start with: your prompts and the library's commands. Type @ in a chat to paste one.",
  workflows: "Runs on your Server. Attach one to a chat to start it from there.",
};
export const EMPTY = {
  skills: "No skills found on this machine.",
  credentials: "No credentials on this machine yet. Add one: a name and where it lives in your password manager.",
  agents: "No agents in the prompt library.",
  prompts: "The prompt library is empty or not installed.",
  workflows: "Nothing to attach yet.",
};

/**
 * @param {{ skills?: any[] | null, mcp?: any[], library?: { items?: any[], exists?: boolean } | null, prompts?: any[], attach?: object, archived?: string[],
 *           showArchived?: boolean, gated?: { key: string, title: string, ids: string[] } | null, credentials?: any[] | null,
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
  // The private kind (spec 4): the caller passes it only when featureOn() allows it, with the title from lib/ticks.js, so the public build adds no word of its own.
  if (o.gated && o.gated.key) out.push({ key: o.gated.key, title: o.gated.title, about: ABOUT.workflows, rows: (o.gated.ids || []).map((id) => ({ key: o.gated.key + ":" + id, kind: "gated", type: "workflow", id, name: id, desc: "", source: "Server", scope: scopeTags(attach, "workflow", id), attachable: true })) });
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
