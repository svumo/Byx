// Archive: put chats and Library skills away without deleting them. The lists live in the per-login sidebar settings
// (sidebar.archived for chats, sidebar.archivedSkills for skills), so phone and desktop agree. Pure helpers, no DOM, unit-tested in node.

export const DAY = 86400000;
export const OLD_DAYS = 14;

/** A chat's key in the archive list: "t:<id>" for a Claude terminal chat, "p:<id>" for an earlier chat. */
export const termKey = (/** @type {string} */ id) => "t:" + id;
export const earlierKey = (/** @type {string} */ id) => "p:" + id;

const MAX = 3000;                                        // the server refuses a longer list (v2/settings.js)

/** @param {string[] | null | undefined} list @param {string} key */
export const has = (list, key) => (list || []).includes(key);

/** The list with the keys added (or removed when `on` is false). Order is kept, duplicates are dropped, and the newest keys win when it is full. @param {string[] | null | undefined} list @param {Iterable<string>} keys @param {boolean} on */
export function setArchived(list, keys, on) {
  const ks = new Set(keys);
  const base = (list || []).filter((k) => !ks.has(k));
  return on ? [...base, ...ks].slice(-MAX) : base;
}

/** A terminal chat row (termRows) that the sidebar must keep on screen even when archived: something is waiting on the person. */
export const mustShow = (/** @type {any} */ row) => !!row && (row.cstatus === "needs_you" || row.cstatus === "needs" || row.running === true);

/** Terminal chat rows minus the archived ones. A chat that is running or waiting for you is never hidden. @template {{ id: string }} R @param {R[] | null | undefined} rows @param {string[] | null | undefined} archived @returns {R[]} */
export function visibleChats(rows, archived) {
  return (rows || []).filter((r) => !has(archived, termKey(r.id)) || mustShow(r));
}
/** @param {any[] | null | undefined} rows @param {string[] | null | undefined} archived */
export const archivedChats = (rows, archived) => (rows || []).filter((r) => has(archived, termKey(r.id)) && !mustShow(r));

/** When a chat was last active: lastAt (or started) for a terminal chat row, at for an earlier chat. 0 when unknown. @param {any} c */
export const lastActive = (c) => (c && (c.lastAt || c.started || c.at)) || 0;

/** The list newest first by last activity (a copy; ties keep their order). @template T @param {T[] | null | undefined} list @returns {T[]} */
export const newestFirst = (list) => [...(list || [])].sort((a, b) => lastActive(b) - lastActive(a));

/**
 * The last `n` chats archived, newest archive first, as [{ key, t }] for a terminal row or [{ key, p }] for an earlier chat.
 * setArchived appends new keys at the end, so the archive list is in archive order. Keys that match no row are skipped, and so is a
 * terminal chat that is running or waiting for you (it is still on screen, not in Archived).
 * @param {any[] | null | undefined} rows terminal chat rows @param {any[] | null | undefined} earlier earlier chats @param {string[] | null | undefined} archived @param {number} [n]
 * @returns {{ key: string, t?: any, p?: any }[]}
 */
export function recentlyArchived(rows, earlier, archived, n = 10) {
  const t = new Map((rows || []).map((r) => [termKey(r.id), r])), p = new Map((earlier || []).map((c) => [earlierKey(c.id), c]));
  /** @type {{ key: string, t?: any, p?: any }[]} */ const out = [];
  const list = archived || [];
  for (let i = list.length - 1; i >= 0 && out.length < n; i--) {
    const key = /** @type {string} */ (list[i]), r = t.get(key), c = p.get(key);
    if (r && !mustShow(r)) out.push({ key, t: r });
    else if (!r && c) out.push({ key, p: c });
  }
  return out;
}

/** Earlier earlier chats minus the archived ones. */
/** @param {any[] | null | undefined} list @param {string[] | null | undefined} archived */
export const visibleEarlier = (list, archived) => (list || []).filter((c) => !has(archived, earlierKey(c.id)));
/** @param {any[] | null | undefined} list @param {string[] | null | undefined} archived */
export const archivedEarlier = (list, archived) => (list || []).filter((c) => has(archived, earlierKey(c.id)));

/**
 * Keys of the chats that are safe to sweep away in one go: stopped (not alive, not running) and untouched for `days` days.
 * Terminal rows use lastAt, earlier chats use at. A row with no time is skipped (we cannot say it is old). A Linked Server's chat (loc) is never swept: it is not
 * this computer's to archive, and its Server being offline only makes it read as stopped.
 * @param {any[] | null | undefined} rows @param {string[] | null | undefined} archived @param {{ now?: number, days?: number }} [o]
 */
export function staleTermKeys(rows, archived, { now = Date.now(), days = OLD_DAYS } = {}) {
  const cut = now - days * DAY;
  return (rows || []).filter((r) => !r.loc && r.alive === false && !r.running && (r.lastAt || r.started) && (r.lastAt || r.started) < cut && !has(archived, termKey(r.id))).map((r) => termKey(r.id));
}
/** @param {any[] | null | undefined} list @param {string[] | null | undefined} archived @param {{ now?: number, days?: number }} [o] */
export function staleEarlierKeys(list, archived, { now = Date.now(), days = OLD_DAYS } = {}) {
  const cut = now - days * DAY;
  return (list || []).filter((c) => c.at && c.at < cut && !has(archived, earlierKey(c.id))).map((c) => earlierKey(c.id));
}

/** Skills minus the archived ones (or only them). `archived` is the list of skill ids. */
/** @param {any[] | null | undefined} skills @param {string[] | null | undefined} archived */
export const visibleSkills = (skills, archived) => (skills || []).filter((s) => !has(archived, s.id));
/** @param {any[] | null | undefined} skills @param {string[] | null | undefined} archived */
export const archivedSkillRows = (skills, archived) => (skills || []).filter((s) => has(archived, s.id));

/** Where a skill lives, in words: "All projects" for one in a Claude profile (shared by everything), else the project it sits in. */
export const EVERYWHERE = "All projects";
/** @param {any} item @returns {string} */
export function skillGroup(item) {
  const src = (item && item.sources) || [];
  const proj = src.find((/** @type {any} */ s) => s && s.kind === "project");
  return proj ? proj.root : EVERYWHERE;
}

/** Skills as [{ label, items }]: "All projects" first, then each project A to Z. Order inside a group is kept. @param {any[] | null | undefined} list */
export function groupSkills(list) {
  /** @type {Map<string, any[]>} */ const by = new Map();
  for (const i of list || []) { const g = skillGroup(i); const at = by.get(g); if (at) at.push(i); else by.set(g, [i]); }
  return [...by.entries()].sort(([a], [b]) => (a === EVERYWHERE ? -1 : b === EVERYWHERE ? 1 : a.localeCompare(b, undefined, { sensitivity: "base" }))).map(([label, items]) => ({ label, items }));
}

/** The archive rules in plain words, shown next to the buttons so nobody has to guess what a click will hide. */
export const RULES = {
  chats: "Archive hides a chat, it never deletes it. A chat that is running or waiting for you always stays visible. “Old” means stopped with nothing new for " + OLD_DAYS + " days.",
  skills: "Archive hides a skill from this list, it never deletes it or changes where it is attached. Restore brings it back.",
};
