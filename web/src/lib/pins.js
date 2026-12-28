// Pinned chats (sidebar.pinned, per login, v2/settings.js): a list of chatKey() values (lib/spaces.js), the last pinned first. Pure, no DOM, unit-tested in
// test/v2-pins.test.js. A pin whose chat is not in the list is kept: its Server may only be offline.
export const PINS_MAX = 500;      // the server's limit for a sidebar list; past it the oldest pins drop off

export const isPinned = (/** @type {string[] | null | undefined} */ list, /** @type {string} */ key) => (list || []).includes(key);

/** The list with `key` pinned (first) or unpinned. @param {string[] | null | undefined} list @param {string} key @param {boolean} on */
export function setPinned(list, key, on) {
  const rest = (list || []).filter((k) => k !== key);
  return on ? [key, ...rest].slice(0, PINS_MAX) : rest;
}
