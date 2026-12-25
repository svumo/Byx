"use strict";
// Attach model for the v2 console: which skills, memory, projects and credentials apply where.
//
// Stored as one JSON object  { "<scope>": [ { type, id, mode } ] }  where
//   scope = "everywhere" | "project:<project name>" | "chat:<session file path, or the live id until the file is known>"
//   type  = "skill" | "memory" | "project" | "credential"      (credential: a Library > Credentials entry by name, credentials.js; references only; addType below)
//   mode  = "on" | "off"      ("off" excludes something a broader scope switched on)
// The CLOSEST scope wins: chat > project > everywhere. Everything in here is pure except the Store (one small file, written atomically).
const fs = require("fs"), path = require("path");

const TYPES = ["skill", "memory", "project", "credential"];
const LABELS = { skill: "skills", memory: "memory", project: "projects", credential: "credentials" };      // how a new chat's preamble names each kind
const MODES = ["on", "off"];
const SCOPE_RE = /^(everywhere|project:[^\x00-\x1f]{1,80}|chat:[^\x00-\x1f]{1,300})$/;
const ID_RE = /^[^\x00-\x1f]{1,120}$/;
const MAX_ITEMS = 500, MAX_SCOPES = 2000;

const levelOf = (scope) => (scope === "everywhere" ? "everywhere" : scope.slice(0, scope.indexOf(":")));
const validScope = (s) => typeof s === "string" && SCOPE_RE.test(s);
const validItem = (i) => !!i && typeof i === "object" && TYPES.includes(i.type) && typeof i.id === "string" && ID_RE.test(i.id) && MODES.includes(i.mode);
const clean = (i) => ({ type: i.type, id: i.id, mode: i.mode });

// A build with a kind of attachment of its own adds it here, before any store reads its file: a kind that is not listed is dropped on read (public Byx adds none).
// `after` places it in the order; `label` is how the preamble names it.
function addType(type, label = "other items", after) {
  if (typeof type !== "string" || !/^[a-z]{1,24}$/.test(type)) throw new Error("bad type");
  if (TYPES.includes(type)) return;
  const i = TYPES.indexOf(after);
  TYPES.splice(i < 0 ? TYPES.length : i + 1, 0, type);
  LABELS[type] = label;
}

// Keep only well-formed scopes and items; the result never contains prototype keys because every scope must match SCOPE_RE.
function sanitize(raw) {
  const out = Object.create(null);
  if (!raw || typeof raw !== "object") return out;
  let n = 0;
  for (const [scope, items] of Object.entries(raw)) {
    if (!validScope(scope) || !Array.isArray(items) || ++n > MAX_SCOPES) continue;
    const seen = new Set(), list = [];
    for (const i of items) {
      if (!validItem(i)) continue;
      const k = i.type + "\0" + i.id; if (seen.has(k)) continue; seen.add(k);
      list.push(clean(i)); if (list.length >= MAX_ITEMS) break;
    }
    if (list.length) out[scope] = list;
  }
  return out;
}
const clone = (data) => sanitize(JSON.parse(JSON.stringify(data)));

function entries(data, scope) {                  // Map "type\0id" -> {type,id,mode}
  const m = new Map();
  for (const i of (data && data[scope]) || []) m.set(i.type + "\0" + i.id, i);
  return m;
}

// Resolve what applies to a view. `project` is a project name (or null), `chats` the aliases of one chat in order of preference
// (usually [session file, live id]); with chats given the view is that chat, else the project, else "everywhere".
// state: ticked (switched on AT this level) | inherited (on, from a broader scope) | excluded (switched off here or above).
function resolve(data, { project = null, chats = [] } = {}) {
  const chain = [];
  const chatKeys = (chats || []).filter(Boolean);
  if (chatKeys.length) chain.push({ level: "chat", maps: chatKeys.map((k) => ({ scope: "chat:" + k, map: entries(data, "chat:" + k) })) });
  if (project) chain.push({ level: "project", maps: [{ scope: "project:" + project, map: entries(data, "project:" + project) }] });
  chain.push({ level: "everywhere", maps: [{ scope: "everywhere", map: entries(data, "everywhere") }] });
  const viewed = chain[0].level;
  const keys = new Map();
  for (const c of chain) for (const { map } of c.maps) for (const [k, i] of map) if (!keys.has(k)) keys.set(k, { type: i.type, id: i.id });
  const out = [];
  for (const [k, { type, id }] of keys) {
    let hit = null;
    for (const c of chain) {                       // closest level first; inside one level the first alias that has an entry wins
      for (const { scope, map } of c.maps) { const e = map.get(k); if (e) { hit = { e, scope, level: c.level }; break; } }
      if (hit) break;
    }
    if (!hit) continue;
    out.push({ type, id, state: hit.e.mode === "off" ? "excluded" : hit.level === viewed ? "ticked" : "inherited", source: hit.scope });
  }
  return out.sort((a, b) => TYPES.indexOf(a.type) - TYPES.indexOf(b.type) || a.id.localeCompare(b.id));
}

// The same for a PARENT scope shown in the Library: adds "partial" when the scope itself does not have the item on but only some
// of its children do. `children` = child scope names to look at (default for "everywhere": every other scope in the data).
function summarize(data, scope, { children, above } = {}) {
  if (!validScope(scope)) return [];
  const kids = children || (scope === "everywhere" ? Object.keys(data).filter((s) => s !== "everywhere") : []);
  const broader = (above || (levelOf(scope) === "everywhere" ? [] : ["everywhere"])).filter(validScope);   // scopes above this one, closest first
  const own = entries(data, scope), up = broader.map((s) => entries(data, s));
  const kidMaps = kids.map((s) => entries(data, s));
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

// What is switched on for a view, as a Set of "type\0id" (ticked and inherited).
const effectiveSet = (data, view) => new Set(resolve(data, view).filter((r) => r.state !== "excluded").map((r) => r.type + "\0" + r.id));

// Note to send to an agent when its set changes: "Attached skill ui-check; detached memory Byx notes".
function diffNotes(before, after, { max = 8 } = {}) {
  const split = (k) => { const i = k.indexOf("\0"); return { type: k.slice(0, i), id: k.slice(i + 1) }; };
  const changes = [];
  for (const k of after) if (!before.has(k)) changes.push({ op: "attach", ...split(k) });
  for (const k of before) if (!after.has(k)) changes.push({ op: "detach", ...split(k) });
  return { changes, text: noteText(changes, max) };
}
function noteText(changes, max = 8) {
  const parts = changes.slice(0, max).map((c) => (c.op === "attach" ? "attached " : "detached ") + c.type + " " + c.id);
  if (changes.length > max) parts.push("and " + (changes.length - max) + " more");
  const text = parts.join("; ");
  return text ? text[0].toUpperCase() + text.slice(1) : "";
}

// What a Read only device is sent. A memory folder is named after the folder its notes are about, so its id is left out: the changes of a note say "(not shown)", once per kind of change,
// and the ticks say "Memory folder 1", 2 and so on, the same folder the same number everywhere, so what applies where still comes out right. A chat kept under its session file is left out
// whole: that path lies in a login folder.
function withoutMemory(changes) {
  if (!Array.isArray(changes) || !changes.some((c) => c.type === "memory")) return changes;
  const ops = new Set();
  return changes.filter((c) => c.type !== "memory" || (!ops.has(c.op) && ops.add(c.op))).map((c) => (c.type === "memory" ? { ...c, id: "(not shown)" } : c));
}
function reducedData(data, hiddenProjects = new Set()) {
  const out = {}, folders = new Map();
  const id = (real) => { if (!folders.has(real)) folders.set(real, "Memory folder " + (folders.size + 1)); return folders.get(real); };
  for (const [scope, items] of Object.entries(data)) if (!/^chat:.*[\\/]/.test(scope) && !(scope.startsWith("project:") && hiddenProjects.has(scope.slice(8)))) out[scope] = items.map((i) => (i.type === "memory" ? { ...i, id: id(i.id) } : i));
  return out;
}

// The message a running agent gets when its set changes (d = a diffNotes result). One wording for an earlier chat and a terminal chat.
const noteMessage = (d) => "[Byx note] " + d.text + ". Treat this as current from now on; no reply needed.";

// Short preamble for a NEW chat's first prompt. `catalog` may map "type\0id" to a display name.
function preamble(resolved, catalog = {}) {
  const on = resolved.filter((r) => r.state !== "excluded");
  if (!on.length) return "";
  const by = {};
  for (const r of on) (by[r.type] = by[r.type] || []).push(catalog[r.type + "\0" + r.id] || r.id);
  const bits = TYPES.filter((t) => by[t]).map((t) => LABELS[t] + ": " + by[t].join(", "));
  return ("[Byx] Attached to this chat. " + bits.join("; ") + ". Use the attached skills when they fit the task.").slice(0, 700);
}

// One small JSON file, replaced atomically. Every mutator returns { before, after } clones so callers can work out who is affected.
function createStore({ file, log = () => {} }) {
  let data = Object.create(null);
  try { data = sanitize(JSON.parse(fs.readFileSync(file, "utf8"))); } catch (e) { if (e.code !== "ENOENT") log("attachments: could not read " + file + ": " + e.message); }
  const save = () => {
    const tmp = file + "." + process.pid + ".tmp";
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2)); fs.renameSync(tmp, file);
  };
  const get = () => clone(data);
  function mutate(fn) {
    const before = clone(data), next = clone(data); fn(next);
    data = sanitize(next); save();
    return { before, after: clone(data) };
  }
  function setItem(scope, type, id, mode) {       // mode null/undefined removes the entry
    if (!validScope(scope)) throw new Error("bad scope");
    if (!TYPES.includes(type)) throw new Error("bad type");
    if (typeof id !== "string" || !ID_RE.test(id)) throw new Error("bad id");
    if (mode != null && !MODES.includes(mode)) throw new Error("bad mode");
    return mutate((d) => {
      const list = (d[scope] || []).filter((i) => !(i.type === type && i.id === id));
      if (mode != null) list.push({ type, id, mode });
      if (list.length) d[scope] = list; else delete d[scope];
    });
  }
  function replaceScope(scope, items) {
    if (!validScope(scope)) throw new Error("bad scope");
    if (!Array.isArray(items)) throw new Error("items must be a list");
    if (items.some((i) => !validItem(i))) throw new Error("bad item");
    return mutate((d) => { if (items.length) d[scope] = items.map(clean); else delete d[scope]; });
  }
  // A chat first lives under its live id; once it has a session file it moves to that (ids restart with the server).
  function renameScope(from, to) {
    if (!validScope(from) || !validScope(to) || from === to || !data[from]) return null;
    return mutate((d) => { d[to] = [...(d[to] || []), ...(d[from] || [])]; delete d[from]; });
  }
  return { get, setItem, replaceScope, renameScope };
}

/**
 * GET /api/v2/attachments?project=&chat= (the ticks, and what applies there) and POST (one tick, or a scope's whole list).
 * chatOf(id): that live chat or null; projectOf(chat): its project's name or null; changed(before, after): tells the chats, -> how many were told.
 */
function attachmentRoutes({ store, chatOf, projectOf, changed, hiddenProjects = () => new Set() }) {
  return (api) => {
    const answer = (c, data) => {
      const q = c.url.searchParams, project = q.get("project") || null, chat = q.get("chat") || null;
      const s = chat ? chatOf(chat) : null, out = { ok: true, data };
      if (project || chat) out.resolved = resolve(data, { project: project || (s && projectOf(s)) || null, chats: chat ? [chat] : [] });
      return c.send(200, out);
    };
    api.get("/api/v2/attachments", { readOnly: (c) => answer(c, reducedData(store.get(), hiddenProjects())) }, (c) => answer(c, store.get()));
    api.post("/api/v2/attachments", async (c) => {
      const m = await c.body(), scope = m.scope;
      const r = Array.isArray(m.items) ? store.replaceScope(scope, m.items) : store.setItem(scope, m.type, m.id, m.mode === undefined ? null : m.mode);
      return c.send(200, { ok: true, scope, items: r.after[scope] || [], notified: changed(r.before, r.after) });
    });
  };
}

module.exports = { TYPES, MODES, addType, validScope, validItem, sanitize, resolve, summarize, effectiveSet, diffNotes, noteText, withoutMemory, noteMessage, preamble, createStore, attachmentRoutes };
