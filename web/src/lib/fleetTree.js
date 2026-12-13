// Fleet's machine tree (ui/fleetTree.js): every machine Byx knows in one tree of folders the person makes, nests and fills by dragging.
// The machines (leaves) are This computer ("home"), this computer's SSH hosts ("ssh:<alias>"), each Linked Server ("srv:<id>") and the SSH hosts
// each Linked Server reaches ("srv:<id>/ssh:<alias>"). A Linked Server is also a container: its SSH hosts sit under it until they are moved.
// The layout is a flat list of short strings, the shape the settings store keeps (v2/settings.js sidebar.machineTree), in screen order:
//   "f\t<folder id>\t<parent>\t<name>"   a folder
//   "i\t<machine key>\t<parent>"          a machine placed by hand
//   "n\t<machine key>\t<name>"            the name the person gave it (Rename)
//   "h\t<machine key>"                     an SSH host hidden from Byx (Remove: ~/.ssh/config is not touched)
// <parent> is "" (the top), a folder id, or a Linked Server's key. A machine with no entry goes to its default place (a Server's host: under its
// Server; anything else: the top), after the placed ones. Entries for machines that are gone are kept (they come back in place when the machine does).
// Pure: no DOM, no storage.

export const HOME = "home";
const SEP = "\t";
export const sshKey = (alias) => "ssh:" + alias;
export const srvKey = (id) => "srv:" + id;
export const srvSshKey = (id, alias) => "srv:" + id + "/ssh:" + alias;
// The copy kept on a Linked Server is shared by every device linked to it. "home" and "ssh:<alias>" only mean something on the device that wrote them,
// so there they carry that device's tag ("@<tag>/home"); a device reads its own back and leaves the others' alone (they stay in the list, untouched).
const isOwn = (key) => key === HOME || key.startsWith("ssh:");
const mapKeys = (entries, f) => entries.map((e) => (e.kind === "folder" ? e : { ...e, key: f(e.key) }));
/** This device's entries, made ready for the shared copy. @param {Entry[]} entries @param {string} me @returns {Entry[]} */
export const toShared = (entries, me) => mapKeys(entries, (k) => (isOwn(k) ? "@" + me + "/" + k : k));
/** The shared copy, read on this device. @param {Entry[]} entries @param {string} me @returns {Entry[]} */
export const fromShared = (entries, me) => mapKeys(entries, (k) => (k.startsWith("@" + me + "/") ? k.slice(me.length + 2) : k));
const isSrv = (k) => /^srv:[^/]+$/.test(k);

/** @typedef {{ kind: "folder", id: string, parent: string, name: string } | { kind: "item", key: string, parent: string } | { kind: "name", key: string, name: string } | { kind: "hidden", key: string }} Entry */

/** The stored list back to entries; anything malformed is dropped. @param {unknown} list @returns {Entry[]} */
export function readTree(list) {
  const out = [], seen = new Set();
  for (const s of Array.isArray(list) ? list : []) {
    if (typeof s !== "string") continue;
    const p = s.split(SEP);
    if (p[0] === "f" && p.length === 4 && p[1] && p[3]) { const k = "f:" + p[1]; if (!seen.has(k)) { seen.add(k); out.push({ kind: "folder", id: p[1], parent: p[2], name: p[3].slice(0, 80) }); } }
    else if (p[0] === "i" && p.length === 3 && p[1]) { const k = "i:" + p[1]; if (!seen.has(k)) { seen.add(k); out.push({ kind: "item", key: p[1], parent: p[2] }); } }
    else if (p[0] === "n" && p.length === 3 && p[1] && p[2]) { const k = "n:" + p[1]; if (!seen.has(k)) { seen.add(k); out.push({ kind: "name", key: p[1], name: p[2].slice(0, 80) }); } }
    else if (p[0] === "h" && p.length === 2 && p[1]) { const k = "h:" + p[1]; if (!seen.has(k)) { seen.add(k); out.push({ kind: "hidden", key: p[1] }); } }
  }
  return out;
}
/** @param {Entry[]} entries @returns {string[]} */
export const writeTree = (entries) => entries.map((e) => (e.kind === "folder" ? ["f", e.id, e.parent, e.name] : e.kind === "item" ? ["i", e.key, e.parent] : e.kind === "name" ? ["n", e.key, e.name] : ["h", e.key]).join(SEP));
/** The names given by hand, by machine key. @param {Entry[]} entries @returns {Map<string, string>} */
export const labelsOf = (entries) => new Map(entries.filter((e) => e.kind === "name").map((e) => [e.key, /** @type {any} */ (e).name]));
/** The machines hidden from Byx. @param {Entry[]} entries */
export const hiddenOf = (entries) => new Set(entries.filter((e) => e.kind === "hidden").map((e) => e.key));
/** Give a machine a name ("" puts its own name back). @param {Entry[]} entries */
export const setLabel = (entries, key, name) => { const n = String(name || "").trim().slice(0, 80).replace(/\t/g, " "); const rest = entries.filter((e) => !(e.kind === "name" && e.key === key)); return n ? [...rest, { kind: "name", key, name: n }] : rest; };
/** Hide a machine from Byx, or show it again. @param {Entry[]} entries */
export const setHidden = (entries, key, hide) => { const rest = entries.filter((e) => !(e.kind === "hidden" && e.key === key)); return hide ? [...rest, { kind: "hidden", key }] : rest; };

/**
 * The tree the old sidebar folders described (sidebarPrefs serverFolders / serverIn / serverOrder), so a person's folders carry over the first time.
 * @param {{ serverFolders?: string[], serverIn?: string[], serverOrder?: string[] }} layout @returns {Entry[]}
 */
export function fromOldFolders(layout) {
  const folders = Array.isArray(layout && layout.serverFolders) ? layout.serverFolders : [];
  const into = new Map((Array.isArray(layout && layout.serverIn) ? layout.serverIn : []).map((x) => { const i = String(x).indexOf("="); return [String(x).slice(0, i), String(x).slice(i + 1)]; }));
  const ids = new Map(folders.map((n, i) => [n, "o" + i]));
  const out = /** @type {Entry[]} */ ([]);
  for (const k of Array.isArray(layout && layout.serverOrder) ? layout.serverOrder : []) {
    if (k === "@home") out.push({ kind: "item", key: HOME, parent: "" });
    else if (k.startsWith("@f=") && ids.has(k.slice(3))) out.push({ kind: "folder", id: ids.get(k.slice(3)) || "", parent: "", name: k.slice(3) });
    else if (!k.startsWith("@") && !into.has(k)) out.push({ kind: "item", key: sshKey(k), parent: "" });
  }
  for (const n of folders) if (!out.some((e) => e.kind === "folder" && e.name === n)) out.push({ kind: "folder", id: ids.get(n) || "", parent: "", name: n });
  for (const [alias, f] of into) if (ids.has(f)) out.push({ kind: "item", key: sshKey(alias), parent: ids.get(f) || "" });
  return out;
}

/**
 * The tree to draw. machines: [{ key, name, ...anything }] in their natural order (home, local hosts, then each Server followed by its hosts).
 * Returns the top level as nodes: { kind: "folder", id, name, children } | { kind: "machine", key, m, children } (a Server's children are its hosts and anything put in it).
 * @param {{ key: string }[]} machines @param {Entry[]} entries
 */
export function buildTree(machines, entries) {
  const folders = new Map(entries.filter((e) => e.kind === "folder").map((e) => [e.id, /** @type {any} */ ({ kind: "folder", id: e.id, name: e.name, parent: e.parent, children: [] })]));
  const nodes = new Map(machines.map((m) => [m.key, /** @type {any} */ ({ kind: "machine", key: m.key, m, children: [] })]));
  const top = /** @type {any[]} */ ([]);
  const containerOf = (p) => (p === "" ? top : folders.has(p) ? folders.get(p).children : nodes.has(p) && isSrv(p) ? nodes.get(p).children : null);
  // a folder whose parent chain loops, or names something gone, goes to the top
  const loops = (id) => { const seen = new Set(); let p = id; while (folders.has(p)) { if (seen.has(p)) return true; seen.add(p); p = folders.get(p).parent; } return false; };
  const placed = new Set();
  for (const e of entries) {
    if (e.kind === "folder") { const f = folders.get(e.id); (loops(e.id) ? top : containerOf(e.parent) || top).push(f); }
    else if (nodes.has(e.key) && !placed.has(e.key)) {
      let c = e.parent === e.key ? null : containerOf(e.parent);
      if (c && isSrv(e.parent) && isSrv(e.key)) c = null;      // a Server never goes inside another Server
      (c || top).push(nodes.get(e.key)); placed.add(e.key);
    }
  }
  for (const m of machines) {
    if (placed.has(m.key)) continue;
    const owner = /^srv:([^/]+)\/ssh:/.exec(m.key);
    const c = owner && nodes.has(srvKey(owner[1])) ? nodes.get(srvKey(owner[1])).children : top;
    c.push(nodes.get(m.key));
  }
  return top;
}

/** Every machine key under a node (a folder, a Server and its hosts, or one machine), for Fleet's filter and a folder's count. */
export function keysUnder(node) {
  const out = [];
  const walk = (n) => { if (n.kind === "machine") out.push(n.key); for (const c of n.children || []) walk(c); };
  walk(node);
  return out;
}

/** The tree flattened back to entries (every folder and every machine placed by hand), the order on screen. @param {any[]} top */
function flatten(top) {
  const out = /** @type {Entry[]} */ ([]);
  const walk = (list, parent) => { for (const n of list) { if (n.kind === "folder") { out.push({ kind: "folder", id: n.id, parent, name: n.name }); walk(n.children, n.id); } else { out.push({ kind: "item", key: n.key, parent }); if (n.children.length) walk(n.children, n.key); } } };
  walk(top, "");
  return out;
}
/** Find a node and the list holding it. */
function locate(top, pred) {
  const walk = (list) => { for (let i = 0; i < list.length; i++) { const n = list[i]; if (pred(n)) return { list, i, n }; const r = walk(n.children || []); if (r) return r; } return null; };
  return walk(top);
}
const nodeId = (n) => (n.kind === "folder" ? "f:" + n.id : n.key);
/** Keep the entries of machines that are gone (they come back in place). */
// Machines that are gone for now (a Server offline, a host removed) keep their place, their name and their hidden mark, up to GONE_MAX of them, so the list stays
// well under the settings store's 500 strings (v2/settings.js) and keeps saving.
export const GONE_MAX = 120;
const keepGone = (entries, machines, next) => {
  const live = new Set(machines.map((m) => m.key));
  const goneKeys = [...new Set(entries.filter((e) => e.kind !== "folder" && !live.has(e.key)).map((e) => /** @type {any} */ (e).key))].slice(-GONE_MAX), keep = new Set(goneKeys);
  return [...next, ...entries.filter((e) => e.kind !== "folder" && (live.has(e.key) ? e.kind === "name" || e.kind === "hidden" : keep.has(e.key) && (e.kind === "item" || e.kind === "name" || e.kind === "hidden")))];
};

/**
 * Move a node (a machine key, or "f:<folder id>") to `target`: { into: node id or "" (the top), last } or { beside: node id, after: boolean }.
 * Refused (the entries come back unchanged): a node onto itself or into its own subtree, a Server into a Server, anything into a plain machine.
 * @param {{ key: string }[]} machines @param {Entry[]} entries @param {string} id @param {{ into?: string, beside?: string, after?: boolean }} target @returns {Entry[]}
 */
export function moveNode(machines, entries, id, target) {
  const top = buildTree(machines, entries), from = locate(top, (n) => nodeId(n) === id);
  if (!from) return entries;
  const moving = from.n, inside = new Set(); (function walk(n) { inside.add(nodeId(n)); for (const c of n.children || []) walk(c); })(moving);
  let list = null, at = 0;
  if (target.beside) {
    if (inside.has(target.beside)) return entries;
    from.list.splice(from.i, 1);
    const t = locate(top, (n) => nodeId(n) === target.beside); if (!t) return entries;
    if (moving.kind === "machine" && isSrv(moving.key) && t.list !== top && !folderList(top, t.list)) return entries;      // a Server lands beside something only at the top or in a folder
    list = t.list; at = t.i + (target.after ? 1 : 0);
  } else {
    const into = target.into || "";
    if (into && inside.has(into)) return entries;
    const t = into ? locate(top, (n) => nodeId(n) === into) : null;
    if (into && !t) return entries;
    if (t && t.n.kind === "machine" && !isSrv(t.n.key)) return entries;      // only folders and Servers hold things
    if (t && t.n.kind === "machine" && moving.kind === "machine" && isSrv(moving.key)) return entries;
    from.list.splice(from.i, 1);
    list = t ? t.n.children : top; at = list.length;
  }
  list.splice(at, 0, moving);
  return keepGone(entries, machines, flatten(top));
}
/** Whether `list` is a folder's children (somewhere in the tree). */
function folderList(top, list) { const r = locate(top, (n) => n.kind === "folder" && n.children === list); return !!r; }

/** A new folder named `name` at the end of `parent` ("" the top, a folder id): the order on screen is pinned first, so it lands last. Returns { entries, id }.
 *  @param {{ key: string }[]} machines @param {Entry[]} entries */
export function addFolder(machines, entries, name, parent = "") {
  const used = new Set(entries.filter((e) => e.kind === "folder").map((e) => e.id));
  let n = entries.length + 1, id = "f" + n.toString(36); while (used.has(id)) id = "f" + (++n).toString(36);
  const pinned = keepGone(entries, machines, flatten(buildTree(machines, entries)));
  const f = /** @type {Entry} */ ({ kind: "folder", id, parent, name: String(name).trim().slice(0, 80).replace(/\t/g, " ") });
  // last inside its parent: after the parent's own last descendant in the flat list (the top: the very end)
  const top = buildTree(machines, pinned), holder = parent ? locate(top, (x) => x.kind === "folder" && x.id === parent) : null;
  const shown = (e) => e.kind === "folder" || (e.kind === "item" && machines.some((m) => m.key === e.key));
  if (!holder) return { entries: [...pinned.filter(shown), f, ...pinned.filter((e) => !shown(e))], id };
  holder.n.children.push({ kind: "folder", id, name: f.kind === "folder" ? f.name : "", parent, children: [] });
  return { entries: keepGone(entries, machines, flatten(top)), id };
}
/** @param {Entry[]} entries */
export const renameFolder = (entries, id, name) => entries.map((e) => (e.kind === "folder" && e.id === id ? { ...e, name: String(name).trim().slice(0, 80).replace(/\t/g, " ") || e.name } : e));
/** Delete a folder: what it held moves up a level, into the folder's place. @param {{ key: string }[]} machines @param {Entry[]} entries */
export function deleteFolder(machines, entries, id) {
  const top = buildTree(machines, entries), r = locate(top, (n) => n.kind === "folder" && n.id === id);
  if (!r) return entries;
  r.list.splice(r.i, 1, ...r.n.children);
  return keepGone(entries, machines, flatten(top));
}
/** The folders as a flat list with their depth, for "Move to folder". @param {any[]} top */
export function folderList2(top) {
  const out = []; const walk = (list, d) => { for (const n of list) { if (n.kind === "folder") { out.push({ id: n.id, name: n.name, depth: d }); walk(n.children, d + 1); } else if (n.children) walk(n.children, d); } };
  walk(top, 0); return out;
}
/** Every folder id under a node, itself included when it is one (Collapse all inside). */
export function foldersUnder(node) { const out = []; const walk = (n) => { if (n.kind === "folder") out.push(n.id); for (const c of n.children || []) walk(c); }; walk(node); return out; }
