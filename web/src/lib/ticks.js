// Tick logic for the attach model, as the UI shows it. Pure and DOM-free so it is unit-tested in node.
//
// The server (v2/attachments.js) owns the truth: data is { "<scope>": [ { type, id, mode } ] } with scopes "everywhere",
// "project:<name>" and "chat:<session file, or the live id until the file is known>". The closest scope wins: chat, then
// project, then everywhere. resolveView and summarizeScope below follow the same rules as the server so the screens can show
// every level at once from one GET, and the unit tests pin the two together.
import { groupSessions } from "./group.js";
import { featureOn } from "./features.js";

export const TYPES = ["skill", "memory", "project", "credential"];      // credential: Library > Credentials (references only; v2/attachments.js)
export const TYPE_LABEL = { skill: "Skills", memory: "Memory", project: "Projects", credential: "Credentials" };
export const TYPE_ONE = { skill: "skill", memory: "memory", project: "project", credential: "credential" };

/**
 * The kinds of attachment a build adds to the public ones; the public build adds none. A screen draws one only while featureOn(gate) holds there (extraKinds).
 *   type     the attach data's type (the engine must know it too: v2/attachments.js addType)
 *   gate     the lib/features.js capability it needs
 *   section  its Library tab's key
 *   label, one, empty, about   its words: the heading, one of them, the line for an empty list, the Library's line under the heading
 *   list(st) what there is to attach, from the page's state: [{ id, name, description, detail }]
 * @type {{ type: string, gate: string, section: string, label: string, one: string, empty: string, about: string, list: (st: any) => any[] }[]}
 */
export const EXTRA_KINDS = [];
/** Add a kind, placed after `after` in the order. Anything but type and gate may be left to the plain words below. */
export function addKind(kind, after = "skill") {
  if (TYPES.includes(kind.type)) return;
  const k = { section: kind.type, label: "Other items", one: "item", empty: "Nothing here yet.", about: "Attach one to a chat to use it there.", list: () => [], ...kind };
  const i = TYPES.indexOf(after);
  TYPES.splice(i < 0 ? TYPES.length : i + 1, 0, k.type);
  TYPE_LABEL[k.type] = k.label; TYPE_ONE[k.type] = k.one;
  EXTRA_KINDS.push(k);
}
/** The added kinds a screen with this features ctx may show. */
export const extraKinds = (gate) => EXTRA_KINDS.filter((k) => featureOn(k.gate, gate));

export const scopeOf = {
  everywhere: "everywhere",
  project: (name) => "project:" + name,
  chat: (key) => "chat:" + key,
};
export const levelOf = (scope) => (scope === "everywhere" ? "everywhere" : String(scope).slice(0, String(scope).indexOf(":")));
export const keyOf = (type, id) => type + "\0" + id;

function entries(data, scope) {
  const m = new Map();
  for (const i of (data && data[scope]) || []) m.set(keyOf(i.type, i.id), i);
  return m;
}

/**
 * What applies to one view. `project` is a project name (or null); `chats` are the aliases of one chat in order of
 * preference (usually [session file, live id]). With chats given the view is that chat, else the project, else everywhere.
 * state: ticked (on AT this level) | inherited (on, from a broader scope) | excluded (switched off here or above).
 */
export function resolveView(data, { project = null, chats = [] } = {}) {
  const chain = [];
  const chatKeys = (chats || []).filter(Boolean);
  if (chatKeys.length) chain.push({ level: "chat", maps: chatKeys.map((k) => ({ scope: scopeOf.chat(k), map: entries(data, scopeOf.chat(k)) })) });
  if (project) chain.push({ level: "project", maps: [{ scope: scopeOf.project(project), map: entries(data, scopeOf.project(project)) }] });
  chain.push({ level: "everywhere", maps: [{ scope: "everywhere", map: entries(data, "everywhere") }] });
  const viewed = chain[0].level, keys = new Map();
  for (const c of chain) for (const { map } of c.maps) for (const [k, i] of map) if (!keys.has(k)) keys.set(k, { type: i.type, id: i.id });
  const out = [];
  for (const [k, { type, id }] of keys) {
    let hit = null;
    for (const c of chain) {
      for (const { scope, map } of c.maps) { const e = map.get(k); if (e) { hit = { e, scope, level: c.level }; break; } }
      if (hit) break;
    }
    if (!hit) continue;
    out.push({ type, id, state: hit.e.mode === "off" ? "excluded" : hit.level === viewed ? "ticked" : "inherited", source: hit.scope });
  }
  return out.sort((a, b) => TYPES.indexOf(a.type) - TYPES.indexOf(b.type) || a.id.localeCompare(b.id));
}

/** The same for a parent scope (Library tree): adds "partial" when only some children have the item on. */
export function summarizeScope(data, scope, { children, above } = {}) {
  const kids = children || (scope === "everywhere" ? Object.keys(data || {}).filter((s) => s !== "everywhere") : []);
  const broader = above || (levelOf(scope) === "everywhere" ? [] : ["everywhere"]);
  const own = entries(data, scope), up = broader.map((s) => entries(data, s)), kidMaps = kids.map((s) => entries(data, s));
  const keys = new Map();
  for (const m of [own, ...up, ...kidMaps]) for (const [k, i] of m) if (!keys.has(k)) keys.set(k, { type: i.type, id: i.id });
  const out = [];
  for (const [k, { type, id }] of keys) {
    const e = own.get(k);
    if (e) { out.push({ type, id, state: e.mode === "off" ? "excluded" : "ticked", source: scope }); continue; }
    const u = up.map((m, i) => ({ e: m.get(k), s: broader[i] })).find((x) => x.e);
    if (u) { out.push({ type, id, state: u.e.mode === "off" ? "excluded" : "inherited", source: u.s }); continue; }
    const on = kidMaps.filter((m) => { const x = m.get(k); return x && x.mode === "on"; }).length;
    if (!on) continue;
    out.push({ type, id, state: on === kids.length ? "ticked" : "partial", source: on === kids.length ? "children" : scope, children: { on, total: kids.length } });
  }
  return out.sort((a, b) => TYPES.indexOf(a.type) - TYPES.indexOf(b.type) || a.id.localeCompare(b.id));
}

export const find = (rows, type, id) => (rows || []).find((r) => r.type === type && r.id === id) || null;

/** How each state is drawn. "off" = nothing attached at or above this level. */
export const TICK = {
  ticked: { glyph: "✓", cls: "tick--on", label: "Ticked here" },
  inherited: { glyph: "✓", cls: "tick--inh", label: "Inherited from the level above" },
  partial: { glyph: "–", cls: "tick--part", label: "Some chats inside are ticked" },
  excluded: { glyph: "×", cls: "tick--exc", label: "Excluded from this level" },
  off: { glyph: "", cls: "tick--off", label: "Not attached" },
};
export const tickOf = (state) => TICK[state] || TICK.off;

/**
 * What a click on a tick box should save at `level`: "on", "off" (exclude something inherited) or null (remove this
 * level's own entry). A ticked box unticks; an inherited one is excluded (nothing broader than "everywhere" to exclude
 * from, so there it just removes); an excluded one goes back to inheriting; anything else is ticked on.
 */
export function nextMode(state, level) {
  if (state === "ticked") return null;
  if (state === "excluded") return null;
  if (state === "inherited") return level === "everywhere" ? null : "off";
  return "on";
}

/** The chat's own scope key: its session file once it has one, else the live id (the server moves chat:<id> to chat:<file>). */
export const chatKey = (s) => (s && (s.file || s.id)) || "";
export const chatAliases = (s) => [s && s.file, s && s.id].filter(Boolean);

/** Scope names relevant to a chat (file first), in the order the resolver prefers. */
export function viewFor(session, projects, projectOfFn) {
  const p = session ? projectOfFn(session.cwd, projects) : null;
  return { project: p ? p.name : null, chats: chatAliases(session) };
}

/** Where one item applies: an Everywhere row, one row per project with its chats under it (and chats outside any project last). */
export function treeRows({ data, type, id, sessions, projects }) {
  const rows = [];
  const model = groupSessions(sessions || [], projects || []);
  const ev = find(summarizeScope(data, "everywhere"), type, id);
  rows.push({ kind: "g", level: "everywhere", scope: "everywhere", label: "Everywhere", state: ev ? ev.state : "off", pad: 0, meta: ev ? (ev.state === "partial" ? ev.children.on + " of " + ev.children.total + " places" : "all projects and chats") : "all projects and chats" });
  const chatRow = (s, proj, pad) => {
    const r = find(resolveView(data, { project: proj, chats: chatAliases(s) }), type, id);
    const state = r ? r.state : "off";
    const via = r && r.state === "inherited" ? "via " + (r.source === "everywhere" ? "everywhere" : r.source.replace(/^project:/, "")) : "";
    return { kind: "c", level: "chat", scope: scopeOf.chat(chatKey(s)), session: s, label: s.name || "Chat", state, pad, meta: state === "ticked" ? "ticked" : state === "excluded" ? "excluded here" : via };
  };
  const projGroups = [...model.groups.filter((g) => g.project)];
  const empties = (model.empty || []).map((p) => ({ name: p.name, key: p.path, sessions: [], project: true }));
  for (const g of [...projGroups, ...empties]) {
    const kids = g.sessions.map((s) => scopeOf.chat(chatKey(s)));
    const sm = find(summarizeScope(data, scopeOf.project(g.name), { children: kids, above: ["everywhere"] }), type, id);
    const state = sm ? sm.state : "off";
    const n = g.sessions.length;
    const meta = state === "ticked" ? "ticked" + (n ? " · " + n + " chat" + (n === 1 ? "" : "s") : "")
      : state === "partial" ? sm.children.on + " of " + sm.children.total + " chats" : state === "inherited" ? "via everywhere" : state === "excluded" ? "excluded" : "not attached";
    rows.push({ kind: "p", level: "project", scope: scopeOf.project(g.name), label: g.name, state, pad: 0, meta });
    for (const s of g.sessions) rows.push(chatRow(s, g.name, 28));
  }
  const others = model.others || [];
  if (others.length) {
    rows.push({ kind: "h", level: null, label: "Other folders", state: "none", pad: 0, meta: "not projects: chats only" });
    for (const g of others) for (const s of g.sessions) rows.push(chatRow(s, null, 28));
  }
  return rows;
}

/** Short "where it applies" text for a list row: "Everywhere", "2 projects · 1 chat", "Not attached". */
export function scopeSummary(data, type, id) {
  const ev = find(summarizeScope(data, "everywhere"), type, id);
  if (ev && ev.state === "ticked" && ev.source === "everywhere") return { text: "Everywhere", active: true };
  let projects = 0, chats = 0;
  for (const [scope, items] of Object.entries(data || {})) {
    if (!(items || []).some((i) => i.type === type && i.id === id && i.mode === "on")) continue;
    if (scope.startsWith("project:")) projects++; else if (scope.startsWith("chat:")) chats++;
  }
  if (!projects && !chats) return { text: "Not attached", active: false };
  const bits = [];
  if (projects) bits.push(projects + " project" + (projects === 1 ? "" : "s"));
  if (chats) bits.push(chats + " chat" + (chats === 1 ? "" : "s"));
  return { text: bits.join(" · "), active: true };
}

/** Apply a mode to a COPY of the data (optimistic update before the server answers). null removes the entry. */
export function withMode(data, scope, type, id, mode) {
  const next = {}; for (const [k, v] of Object.entries(data || {})) next[k] = v.map((i) => ({ ...i }));
  const list = (next[scope] || []).filter((i) => !(i.type === type && i.id === id));
  if (mode === "on" || mode === "off") list.push({ type, id, mode });
  if (list.length) next[scope] = list; else delete next[scope];
  return next;
}

/** The agents a change would reach: chats whose effective set includes (or just lost) the item right now. */
export function liveHolders(data, type, id, sessions, projects, projectOfFn) {
  const out = [];
  for (const s of sessions || []) {
    if (s.alive === false) continue;
    const p = projectOfFn(s.cwd, projects);
    const r = find(resolveView(data, { project: p ? p.name : null, chats: chatAliases(s) }), type, id);
    if (r && r.state !== "excluded") out.push({ session: s, state: r.state, source: r.source });
  }
  return out;
}

/**
 * Where an item applies, as the tags a Library row shows: [{ kind: "every" }] when it is on everywhere, else one { kind: "proj", name } per project it is
 * ticked in, then { kind: "chats", n } for single chats; [{ kind: "none" }] when it is attached nowhere.
 */
export function scopeTags(data, type, id) {
  const ev = ((data && data.everywhere) || []).find((i) => i.type === type && i.id === id && i.mode === "on");
  if (ev) return [{ kind: "every" }];
  const projects = [], hit = (items) => (items || []).some((i) => i.type === type && i.id === id && i.mode === "on");
  let chats = 0;
  for (const [scope, items] of Object.entries(data || {})) {
    if (!hit(items)) continue;
    if (scope.startsWith("project:")) projects.push(scope.slice(8)); else if (scope.startsWith("chat:")) chats++;
  }
  const out = projects.sort((a, b) => a.localeCompare(b)).map((name) => ({ kind: "proj", name }));
  if (chats) out.push({ kind: "chats", n: chats });
  return out.length ? out : [{ kind: "none" }];
}

/** The tick tree's keys (role=tree): the row to move to from row i of n, or -1 when the key does not move. Arrows move, Home and End jump. */
export function treeMove(key, i, n) {
  if (!n) return -1;
  if (key === "ArrowDown") return Math.min(n - 1, i + 1);
  if (key === "ArrowUp") return Math.max(0, i - 1);
  if (key === "Home") return 0;
  if (key === "End") return n - 1;
  return -1;
}

/** The live chats a change between two attach data sets reaches (their effective state for the item differs), as chat keys. */
export function changedChats(before, after, type, id, sessions, projects, projectOfFn) {
  const out = [];
  for (const s of sessions || []) {
    if (s.alive === false) continue;
    const p = projectOfFn ? projectOfFn(s.cwd, projects) : null, view = { project: p ? p.name : null, chats: chatAliases(s) };
    const on = (d) => { const r = find(resolveView(d, view), type, id); return !!r && r.state !== "excluded"; };
    if (on(before) !== on(after)) out.push(chatKey(s));
  }
  return out;
}
