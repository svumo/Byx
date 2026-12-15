// Spaces (docs/GLOSSARY.md): local groups of chats on this login, from any folder or none. Kept in sidebar.spaces (v2/settings.js), saved per login
// on this engine only: "s\t<id>\t<name>" for a space, "k\t<id>\t#rrggbb" for a space's colour (one at most), "c\t<chat key>\t<space id>" for a chat placed in one
// (a chat is in one space at most).
const SEP = "\t";
export const SPACE_NAME_MAX = 40;
const ENTRIES_MAX = 3000;      // v2/settings.js SIDEBAR_MAX.spaces (a test keeps the list it accepts)
const HEX = /^#[0-9a-fA-F]{6}$/;
const cleanName = (name) => String(name || "").replace(/[\t\r\n]+/g, " ").trim().slice(0, SPACE_NAME_MAX).trim();

/** The saved entries -> { spaces: [{ id, name, color? }], chatSpace: Map<chat key, space id> }. Malformed entries and chats of unknown spaces are dropped. */
export function readSpaces(entries) {
  const spaces = [], placed = [], ids = new Set(), colours = new Map();
  for (const line of Array.isArray(entries) ? entries : []) {
    const p = typeof line === "string" ? line.split(SEP) : [];
    if (p.length !== 3 || !p[1] || !p[2]) continue;
    if (p[0] === "s") { const name = cleanName(p[2]); if (name && !ids.has(p[1])) { ids.add(p[1]); spaces.push({ id: p[1], name }); } }
    else if (p[0] === "k") { if (HEX.test(p[2])) colours.set(p[1], p[2].toLowerCase()); }
    else if (p[0] === "c") placed.push([p[1], p[2]]);
  }
  for (const s of spaces) if (colours.has(s.id)) s.color = colours.get(s.id);
  return { spaces, chatSpace: new Map(placed.filter(([, id]) => ids.has(id))) };
}

/** The spaces, their colours and their chats as entries (in that order); past the store's limit the chats placed longest ago go first. */
export function writeSpaces({ spaces, chatSpace }) {
  const heads = spaces.map((s) => ["s", s.id, s.name].join(SEP));
  const colours = spaces.filter((s) => s.color).map((s) => ["k", s.id, s.color].join(SEP));
  const chats = [...chatSpace].map(([key, id]) => ["c", key, id].join(SEP));
  return [...heads, ...colours, ...chats.slice(Math.max(0, chats.length - (ENTRIES_MAX - heads.length - colours.length)))];
}

/** A chat's key in a space: its id here; "<Server id>/<chat id>" for a Linked Server's chat (its row id is "<Server id>~<chat id>", lib/machines.js). */
export function chatKey(s) {
  if (!s.loc) return s.id;
  const own = s.loc.id + "~";
  return s.loc.id + "/" + (s.id.startsWith(own) ? s.id.slice(own.length) : s.id);
}

/** A new, empty space. An empty name adds nothing (id ""). */
export function addSpace(entries, name) {
  const n = cleanName(name);
  if (!n) return { entries, id: "" };
  const state = readSpaces(entries);
  let id = "";
  while (!id || state.spaces.some((s) => s.id === id)) id = "s" + Math.random().toString(36).slice(2, 8);
  state.spaces.push({ id, name: n });
  return { entries: writeSpaces(state), id };
}

export function renameSpace(entries, id, name) {
  const n = cleanName(name);
  if (!n) return entries;
  const state = readSpaces(entries);
  return writeSpaces({ ...state, spaces: state.spaces.map((s) => (s.id === id ? { ...s, name: n } : s)) });
}

/** Set (hex, "#rrggbb") or clear (null) a space's colour. An unknown space or a bad hex changes nothing. */
export function setSpaceColor(entries, id, hex) {
  const state = readSpaces(entries);
  if (!state.spaces.some((s) => s.id === id)) return entries;
  if (hex !== null && !HEX.test(String(hex))) return entries;
  return writeSpaces({ ...state, spaces: state.spaces.map((s) => { if (s.id !== id) return s; const { color, ...rest } = s; return hex === null ? rest : { ...rest, color: String(hex).toLowerCase() }; }) });
}

/** Only the space goes, with its own placements: its chats are free again. */
export function deleteSpace(entries, id) {
  const state = readSpaces(entries);
  return writeSpaces({ spaces: state.spaces.filter((s) => s.id !== id), chatSpace: new Map([...state.chatSpace].filter(([, sp]) => sp !== id)) });
}

/** Put a chat in a space ("" takes it out of any). An unknown space changes nothing. */
export function moveChat(entries, key, spaceId) {
  const state = readSpaces(entries);
  if (spaceId && !state.spaces.some((s) => s.id === spaceId)) return entries;
  state.chatSpace.delete(key);      // set again at the end: the newest placement is the last to be dropped
  if (spaceId) state.chatSpace.set(key, spaceId);
  return writeSpaces(state);
}

/** The id of the space a chat is in, or "". */
export const spaceOf = (entries, key) => readSpaces(entries).chatSpace.get(key) || "";

/** The chats of one space; "" or "all" is every chat. */
export function inSpace(sessions, entries, spaceId) {
  if (!spaceId || spaceId === "all") return sessions;
  const { chatSpace } = readSpaces(entries);
  return sessions.filter((s) => chatSpace.get(chatKey(s)) === spaceId);
}
