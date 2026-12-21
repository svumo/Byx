// Pure rules for the sidebar's extras (unit-tested in node; ui/sidebar.js draws them). Everything is kept in the sidebar layout as lists of short strings,
// so the server's settings check (v2/settings.js SIDEBAR_KEYS) stays a plain "list of strings":
//   serverOrder   ["alias", ...]          the order the person dragged the servers into (servers not listed follow, as ssh lists them). It also holds where
//                                         This computer ("@home") and each folder ("@f=<name>") sit among the top-level rows, so they can go anywhere
//   serverFolders ["name", ...]           the folders in the SSH hosts section, in order
//   serverIn      ["alias=folder", ...]   which folder a server sits in (an ssh alias has no "=")
//   projectColors ["<project path>=#rrggbb"] a project's own colour (its folder icon, chips, the dot of its running chats)
//                                         the key is the project's folder; a Memory hub that is not a project is kept as "memory-hub:<hub id>=#rrggbb" (shown in Memory only)

import { readSpaces } from "./spaces.js";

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

export const HOME = "@home";
export const folderKey = (name) => "@f=" + name;
// The top-level rows' sort keys: a row listed in serverOrder sits at its place there; unlisted ones keep the old default
// (This computer first, then the servers as ssh lists them, then the folders in their own order). Layouts saved before markers existed have none, so they look as before.
function topKeys(lay, topAliases, names) {
  const at = new Map((lay.serverOrder || []).map((a, i) => [String(a), i]));
  const key = (k, dflt) => (at.has(k) ? at.get(k) : dflt);
  return [
    { kind: "home", k: HOME, at: key(HOME, -1) },
    ...topAliases.map((a, i) => ({ kind: "server", k: a, at: key(a, 1e6 + i) })),
    ...names.map((n, i) => ({ kind: "folder", k: folderKey(n), name: n, at: key(folderKey(n), 2e6 + i) })),
  ].map((r, i) => ({ ...r, i })).sort((a, b) => a.at - b.at || a.i - b.i);
}

/**
 * The SSH hosts section as a tree: { top: [server], folders: [{ name, servers }], rows: [{ kind: "home" } | { kind: "server", s } | { kind: "folder", name, servers }] }.
 * rows is the screen order of the top level. Hidden servers are left out.
 */
export function serverTree(servers, lay, hidden = new Set()) {
  const fo = folderOf(lay), list = orderServers(servers.filter((s) => !hidden.has(s.alias)), lay.serverOrder), names = folderNames(lay);
  const top = list.filter((s) => !fo.has(s.alias)), folders = names.map((name) => ({ name, servers: list.filter((s) => fo.get(s.alias) === name) }));
  const byAlias = new Map(top.map((s) => [s.alias, s])), byName = new Map(folders.map((f) => [f.name, f]));
  const rows = topKeys(lay, top.map((s) => s.alias), names).map((r) => (r.kind === "server" ? { kind: "server", s: byAlias.get(r.k) } : r.kind === "folder" ? { kind: "folder", ...byName.get(r.name) } : { kind: "home" }));
  return { top, folders, rows };
}

// Every alias and marker in screen order, written out in full, so a move changes only what moved: the top-level rows in order, each folder's servers right after its marker.
// all: every alias (aliases already in serverOrder count too, so it may be left out).
function fullOrder(lay, all = []) {
  const fo = folderOf(lay), names = folderNames(lay), known = new Set(all);
  const ord = orderServers([...all, ...(lay.serverOrder || []).map(String).filter((a) => !a.startsWith("@") && !known.has(a))].map((a) => ({ alias: a })), lay.serverOrder).map((s) => s.alias);
  const out = [];
  for (const r of topKeys(lay, ord.filter((a) => !fo.has(a)), names)) {
    out.push(r.k);
    if (r.kind === "folder") for (const a of ord) if (fo.get(a) === r.name) out.push(a);
  }
  return out;
}

/**
 * Move a top-level row (This computer HOME, or a folder folderKey(name)) so it sits before `beforeKey` (an alias, HOME or a folder key; null = last).
 * A server inside a folder as beforeKey means before that folder. all: every alias in screen order (optional). -> { serverOrder }, or {} when nothing moves.
 */
export function moveTop(lay, key, beforeKey = null, all = []) {
  const order = fullOrder(lay, all);
  if (!order.includes(key) || key === beforeKey) return {};
  const fo = folderOf(lay), rest = order.filter((k) => k !== key);
  let at = beforeKey == null ? -1 : rest.indexOf(beforeKey);
  if (at >= 0 && fo.has(beforeKey)) at = rest.indexOf(folderKey(fo.get(beforeKey)));
  rest.splice(at < 0 ? rest.length : at, 0, key);
  return { serverOrder: rest };
}

/**
 * A server dragged and dropped: `alias` goes into `folder` ("" = the top level), before `beforeAlias` (a server, or HOME for just above This computer; null = last in that place).
 * all: every alias in screen order. -> the layout patch { serverOrder, serverIn }.
 */
export function dropServer(lay, all, alias, folder, beforeAlias = null) {
  const fo = folderOf(lay), order = fullOrder(lay, all).filter((a) => a !== alias);
  let at = beforeAlias == null ? -1 : order.indexOf(beforeAlias);
  if (at < 0) {
    // last in that place: after the folder's last server (or right after its marker when empty); at the top level, after the last top-level row
    if (folder) { at = order.indexOf(folderKey(folder)) + 1; order.forEach((a, i) => { if (fo.get(a) === folder) at = i + 1; }); }
    else at = order.length;
  }
  order.splice(at, 0, alias);
  const inList = (lay.serverIn || []).filter((s) => { const p = splitEq(String(s)); return p && p[0] !== alias; });
  if (folder) inList.push(alias + "=" + folder);
  return { serverOrder: order, serverIn: inList };
}

/** The first folder among the top-level rows (its key), or null when there are none: "Top" in the move menu files a server just above it. */
export function firstFolderKey(lay, all = []) { return fullOrder(lay, all).find((k) => String(k).startsWith("@f=")) || null; }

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
  return { serverFolders: folderNames(lay).filter((f) => f !== name), serverIn: (lay.serverIn || []).filter((s) => { const p = splitEq(String(s)); return p && p[1] !== name; }), serverOrder: (lay.serverOrder || []).filter((k) => k !== folderKey(name)) };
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
/** The custom colours in use by projects, then by spaces (picked with "Custom colour…", not one of PROJECT_COLORS), oldest first, so the menu offers them again. */
export function customColors(lay) {
  const named = new Set(PROJECT_COLORS.map((c) => c.hex));
  const spaceColors = readSpaces(lay.spaces).spaces.map((s) => s.color).filter(Boolean);
  return [...new Set([...colorMap(lay).values(), ...spaceColors])].filter((c) => !named.has(c));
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

// ---- The redesign's sidebar rules (spec 6.1, 5.6.1): fold per section, the Link card, the search shortcut, the Machines home row.

/** Which sections start folded when the person has not chosen: Earlier chats and Archived are folded until opened, the rest open. */
export const FOLD_DEFAULT = Object.freeze({ servers: false, recent: false, spaces: false, projects: false, earlier: true, archive: true });
/**
 * The folded sections, from what this browser kept (CLOSED_KEY). Today's value is a map { id: true | false } of the person's choices; the older one was a list of
 * folded ids (SSH hosts, Projects). legacyEarlierOpen: the old "byx.v2.earlierOpen" flag ("1" = open), used when Earlier chats has no choice in the map.
 * @param {string | null | undefined} raw  @param {string | null | undefined} [legacyEarlierOpen]  @returns {Set<string>}
 */
export function readFolds(raw, legacyEarlierOpen) {
  let v = null; try { v = JSON.parse(raw || "null"); } catch { v = null; }
  const pick = Array.isArray(v) ? Object.fromEntries(v.filter((k) => k === "servers" || k === "projects").map((k) => [k, true])) : v && typeof v === "object" ? v : {};
  if (!("earlier" in pick) && legacyEarlierOpen === "1") pick.earlier = false;
  const out = new Set();
  for (const id of Object.keys(FOLD_DEFAULT)) if (typeof pick[id] === "boolean" ? pick[id] : FOLD_DEFAULT[id]) out.add(id);
  return out;
}
/** The value to keep for a set of folded sections: every section's state, so a default can change later without flipping a person's choice. */
export const saveFolds = (folded) => JSON.stringify(Object.fromEntries(Object.keys(FOLD_DEFAULT).map((id) => [id, folded.has(id)])));

/** The dashed "Link your Server" card: Byx Desktop only, while no Server is linked and the person has not dismissed it (spec 2, 6.1). */
export const LINK_HIDE_KEY = "byx.v2.sidebar.linkHidden";
export const showLinkCard = ({ mode, linked, dismissed } = {}) => mode === "desktop" && !linked && !dismissed;
/** One dismissal for both places the card shows (the sidebar and Settings): the same key, and an event on window so the other place hides it at once. */
export const LINK_HIDE_EVENT = "byx:link-hidden";
export const linkDismissed = (storage = globalThis.localStorage) => { try { return !!storage && storage.getItem(LINK_HIDE_KEY) === "1"; } catch { return false; } };
export function dismissLink(storage = globalThis.localStorage, win = globalThis) {
  try { if (storage) storage.setItem(LINK_HIDE_KEY, "1"); } catch { /* no storage: hidden until the next start */ }
  try { if (win && win.dispatchEvent && typeof Event === "function") win.dispatchEvent(new Event(LINK_HIDE_EVENT)); } catch { /* no window events */ }
}
/** The card's words (both places): why to link, and where it lives once hidden. */
export const LINK_COPY = {
  title: "Link your Server",
  text: "Bring your Server's chats into this app and start new chats on it from here, next to the ones on this computer. It takes about a minute.",
  later: "Hide this and you can still link one any time in Settings \u203a Connections \u203a Servers.",
};

/** The search box's shortcut as shown in its kbd: "⌘K" on macOS and iOS, "Ctrl K" elsewhere. */
export const searchKeyLabel = (platform) => (/mac|iphone|ipad/i.test(String(platform || "")) ? "\u2318K" : "Ctrl K");
/** Ctrl+K or ⌘K (no Shift or Alt): focus the sidebar search from anywhere. */
export const isSearchKey = (e) => !!(e && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && String(e.key || "").toLowerCase() === "k");

/** The first row of Machines: "This computer" on Byx Desktop, "This machine" on a Server's Web console (spec 2). */
export const homeLabel = (mode) => (mode === "desktop" ? "This computer" : "This machine");
