// Archive: put chats and Library skills away without deleting them. The lists live in the per-login sidebar settings
// (sidebar.archived for chats, sidebar.archivedSkills for skills), so phone and desktop agree. Pure helpers, no DOM, unit-tested in node.

export const DAY = 86400000;
export const OLD_DAYS = 14;

/** A chat's key in the archive list: "t:<id>" for a Claude terminal chat, "p:<id>" for an earlier chat. */
export const termKey = (id) => "t:" + id;
export const earlierKey = (id) => "p:" + id;

const MAX = 3000;                                        // the server refuses a longer list (v2/settings.js)

export const has = (list, key) => (list || []).includes(key);

/** The list with the keys added (or removed when `on` is false). Order is kept, duplicates are dropped, and the newest keys win when it is full. */
export function setArchived(list, keys, on) {
  const ks = new Set(keys);
  const base = (list || []).filter((k) => !ks.has(k));
  return on ? [...base, ...ks].slice(-MAX) : base;
}

/** A terminal chat row (termRows) that the sidebar must keep on screen even when archived: something is waiting on the person. */
export const mustShow = (row) => !!row && (row.cstatus === "needs_you" || row.cstatus === "needs" || row.running === true);

/** Terminal chat rows minus the archived ones. A chat that is running or waiting for you is never hidden. */
export function visibleChats(rows, archived) {
  return (rows || []).filter((r) => !has(archived, termKey(r.id)) || mustShow(r));
}
export const archivedChats = (rows, archived) => (rows || []).filter((r) => has(archived, termKey(r.id)) && !mustShow(r));

/** Earlier earlier chats minus the archived ones. */
export const visibleEarlier = (list, archived) => (list || []).filter((c) => !has(archived, earlierKey(c.id)));
export const archivedEarlier = (list, archived) => (list || []).filter((c) => has(archived, earlierKey(c.id)));

/**
 * Keys of the chats that are safe to sweep away in one go: stopped (not alive, not running) and untouched for `days` days.
 * Terminal rows use lastAt, earlier chats use at. A row with no time is skipped (we cannot say it is old). A Linked Server's chat (loc) is never swept: it is not
 * this computer's to archive, and its Server being offline only makes it read as stopped.
 */
export function staleTermKeys(rows, archived, { now = Date.now(), days = OLD_DAYS } = {}) {
  const cut = now - days * DAY;
  return (rows || []).filter((r) => !r.loc && r.alive === false && !r.running && (r.lastAt || r.started) && (r.lastAt || r.started) < cut && !has(archived, termKey(r.id))).map((r) => termKey(r.id));
}
export function staleEarlierKeys(list, archived, { now = Date.now(), days = OLD_DAYS } = {}) {
  const cut = now - days * DAY;
  return (list || []).filter((c) => c.at && c.at < cut && !has(archived, earlierKey(c.id))).map((c) => earlierKey(c.id));
}

/** Skills minus the archived ones (or only them). `archived` is the list of skill ids. */
export const visibleSkills = (skills, archived) => (skills || []).filter((s) => !has(archived, s.id));
export const archivedSkillRows = (skills, archived) => (skills || []).filter((s) => has(archived, s.id));

/** Where a skill lives, in words: "All projects" for one in a Claude profile (shared by everything), else the project it sits in. */
export const EVERYWHERE = "All projects";
export function skillGroup(item) {
  const src = (item && item.sources) || [];
  const proj = src.find((s) => s && s.kind === "project");
  return proj ? proj.root : EVERYWHERE;
}

/** Skills as [{ label, items }]: "All projects" first, then each project A to Z. Order inside a group is kept. */
export function groupSkills(list) {
  const by = new Map();
  for (const i of list || []) { const g = skillGroup(i); if (!by.has(g)) by.set(g, []); by.get(g).push(i); }
  return [...by.entries()].sort(([a], [b]) => (a === EVERYWHERE ? -1 : b === EVERYWHERE ? 1 : a.localeCompare(b, undefined, { sensitivity: "base" }))).map(([label, items]) => ({ label, items }));
}

/** The archive rules in plain words, shown next to the buttons so nobody has to guess what a click will hide. */
export const RULES = {
  chats: "Archive hides a chat, it never deletes it. A chat that is running or waiting for you always stays visible. “Old” means stopped with nothing new for " + OLD_DAYS + " days.",
  skills: "Archive hides a skill from this list, it never deletes it or changes where it is attached. Restore brings it back.",
};
