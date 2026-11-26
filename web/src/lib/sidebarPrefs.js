// Pure rules for the sidebar's extras (unit-tested in node; ui/sidebar.js draws them). Everything is kept in the sidebar layout as lists of short strings,
// so the server's settings check (v2/settings.js SIDEBAR_KEYS) stays a plain "list of strings":
//   serverOrder   ["alias", ...]          the order the person dragged the servers into (servers not listed follow, as ssh lists them)
//   serverFolders ["name", ...]           the folders in the Servers section, in order
//   serverIn      ["alias=folder", ...]   which folder a server sits in (an ssh alias has no "=")
//   projectColors ["<project path>=#rrggbb"] a project's own colour (its folder icon, chips, the dot of its running chats)

export const FOLDER_MAX = 40;
const splitEq = (s) => { const i = s.indexOf("="); return i < 0 ? null : [s.slice(0, i), s.slice(i + 1)]; };

/** The folders' names, cleaned (no blanks or duplicates, at most 40 chars each). */
export const folderNames = (lay) => [...new Set((lay.serverFolders || []).map((f) => String(f).trim().slice(0, FOLDER_MAX)).filter(Boolean))];

/** alias -> folder name, only for folders that exist. */
export function folderOf(lay) {
  const names = new Set(folderNames(lay)), out = new Map();
  for (const s of lay.serverIn || []) { const p = splitEq(String(s)); if (p && p[0] && names.has(p[1])) out.set(p[0], p[1]); }
  return out;
}

/** The servers in the saved order: listed ones first, in that order, then the rest as they came. */
export function orderServers(servers, order) {
  const at = new Map((order || []).map((a, i) => [a, i]));
  return servers.map((s, i) => ({ s, i })).sort((a, b) => (at.has(a.s.alias) ? at.get(a.s.alias) : 1e6 + a.i) - (at.has(b.s.alias) ? at.get(b.s.alias) : 1e6 + b.i)).map((x) => x.s);
}

/** The Servers section as a tree: { top: [server], folders: [{ name, servers: [server] }] }. Hidden servers are left out (they have their own Hidden folder). */
export function serverTree(servers, lay, hidden = new Set()) {
  const fo = folderOf(lay), list = orderServers(servers.filter((s) => !hidden.has(s.alias)), lay.serverOrder);
  return { top: list.filter((s) => !fo.has(s.alias)), folders: folderNames(lay).map((name) => ({ name, servers: list.filter((s) => fo.get(s.alias) === name) })) };
}

/**
 * A server dragged and dropped: `alias` goes into `folder` ("" = the top level), before the server `beforeAlias` (null = last in that place).
 * all: every alias in screen order. -> the layout patch { serverOrder, serverIn }.
 */
export function dropServer(lay, all, alias, folder, beforeAlias = null) {
  const order = orderServers(all.map((a) => ({ alias: a })), lay.serverOrder).map((s) => s.alias).filter((a) => a !== alias);
  let at = beforeAlias == null ? -1 : order.indexOf(beforeAlias);
  if (at < 0) { const fo = folderOf(lay); let last = -1; order.forEach((a, i) => { if ((fo.get(a) || "") === folder) last = i; }); at = last + 1; if (folder === "" && beforeAlias == null && last < 0) at = 0; }
  order.splice(at, 0, alias);
  const inList = (lay.serverIn || []).filter((s) => { const p = splitEq(String(s)); return p && p[0] !== alias; });
  if (folder) inList.push(alias + "=" + folder);
  return { serverOrder: order, serverIn: inList };
}

/** Add a folder (refused when the name is empty or taken). -> the patch, or { error }. */
export function addFolder(lay, name) {
  const n = String(name || "").trim().slice(0, FOLDER_MAX), names = folderNames(lay);
  if (!n) return { error: "Type a name for the folder." };
  if (n.includes("=")) return { error: "A folder name cannot have = in it." };
  if (names.some((x) => x.toLowerCase() === n.toLowerCase())) return { error: "There is already a folder called " + n + "." };
  return { serverFolders: [...names, n] };
}
/** Remove a folder: its servers go back to the top level. */
export function removeFolder(lay, name) {
  return { serverFolders: folderNames(lay).filter((f) => f !== name), serverIn: (lay.serverIn || []).filter((s) => { const p = splitEq(String(s)); return p && p[1] !== name; }) };
}
/** Move folder `name` so it sits before folder `before` (null = last). */
export function moveFolder(lay, name, before) {
  const names = folderNames(lay).filter((f) => f !== name), at = before == null ? -1 : names.indexOf(before);
  names.splice(at < 0 ? names.length : at, 0, name);
  return { serverFolders: names };
}

// ---- Project colours
export const PROJECT_COLORS = [
  { name: "Teal", hex: "#46d6c8" }, { name: "Green", hex: "#2bd373" }, { name: "Blue", hex: "#5b8def" }, { name: "Violet", hex: "#9b7bf5" },
  { name: "Pink", hex: "#e879c8" }, { name: "Red", hex: "#ef5b5b" }, { name: "Orange", hex: "#f59e3b" }, { name: "Yellow", hex: "#e8c547" }, { name: "Slate", hex: "#8a96ad" },
];
const HEX = /^#[0-9a-fA-F]{6}$/;
// Windows paths ignore case, so only those (a drive letter or backslashes) are lowercased; on Linux and macOS two folders that differ only in case stay two projects.
export const normPath = (p) => { const s = String(p || ""), n = s.replace(/\\/g, "/").replace(/\/+$/, ""); return /^[a-zA-Z]:|\\/.test(s) ? n.toLowerCase() : n; };
/** path (normalised) -> colour. */
export function colorMap(lay) {
  const out = new Map();
  for (const s of lay.projectColors || []) { const i = String(s).lastIndexOf("="); if (i > 0) { const hex = String(s).slice(i + 1); if (HEX.test(hex)) out.set(normPath(String(s).slice(0, i)), hex.toLowerCase()); } }
  return out;
}
/** The custom colours in use (picked with "Custom colour…", not one of PROJECT_COLORS), oldest first, so the menu offers them again. */
export function customColors(lay) {
  const named = new Set(PROJECT_COLORS.map((c) => c.hex));
  return [...new Set(colorMap(lay).values())].filter((c) => !named.has(c));
}
/** Set (hex) or clear (null) a project's colour. */
export function setProjectColor(lay, path, hex) {
  const m = colorMap(lay), k = normPath(path); if (!k) return {};
  if (hex && HEX.test(hex)) m.set(k, hex.toLowerCase()); else m.delete(k);
  return { projectColors: [...m.entries()].map(([p, c]) => p + "=" + c) };
}
/** The colour for a folder path or a project name: the project whose folder holds it (the longest match) or whose name it is; null = the default. projects: [{ name, path }]. */
export function colorFor(map, projects, pathOrName) {
  if (!map.size || !pathOrName) return null;
  const v = String(pathOrName), n = normPath(v);
  if (map.has(n)) return map.get(n);
  let best = null, len = -1;
  for (const [p, c] of map) if (p && (n === p || n.startsWith(p + "/")) && p.length > len) { best = c; len = p.length; }
  if (best) return best;
  const byName = (projects || []).find((p) => p && p.name === v);
  return byName ? map.get(normPath(byName.path)) || null : null;
}
