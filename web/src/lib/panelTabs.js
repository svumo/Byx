// Which panel tabs a chat shows (owner feedback on the Desktop test, 2026-11-29): the tab row of a chat (the details panel's Overview, Files, Browser, Chats,
// and a split window's Chat row) can hide tabs per chat, and Settings › General sets which tabs a new chat shows. Pure: no DOM, unit-tested in node
// (test/v2-panel-tabs-hide.test.js). ui/panelTabsMenu.js draws the menu, ui/settingsPanelTabs.js the Settings card, app.js keeps the value.
//
// The value: { def: [hidden tab ids for new chats], chats: { chat id: [hidden tab ids] } }. A chat with no entry follows def; "Reset to default" removes the entry.
// Chat is never hidden (it is not in HIDEABLE). Saved on the server per login (v2/settings.js panelTabs, the same as the sidebar layout) so a phone and a desktop
// match, with a copy in this browser for the first paint.
//
// Changing def asks once whether existing chats follow it (setDefault): "new" keeps every existing chat as it is (a chat that followed the old default keeps the
// old default as its own entry), "all" puts every chat on the new default, its own choices too (build choice: the question says so).

/** The tabs a chat can hide, in the split window's order (Chat comes first there and is never hideable). */
export const HIDEABLE = Object.freeze([["context", "Overview"], ["web", "Browser"], ["terminals", "Chats"], ["files", "Files"]]);      // the old Process tab is the end of the Overview (a saved "process" is dropped by cleanHidden)
export const HIDEABLE_IDS = Object.freeze(HIDEABLE.map((t) => t[0]));
/** The most chats that keep their own choice (the oldest entries go first): the value is sent whole, and the settings POST takes 64 KB. */
export const CHATS_MAX = 500;
export const CACHE_KEY = "byx.v2.panelTabs";
const ID = /^[A-Za-z0-9_.:+-]{1,80}$/;

/** A list of hidden tab ids made whole: only hideable ids, each once, in the tab order. */
export const cleanHidden = (v) => (Array.isArray(v) ? HIDEABLE_IDS.filter((id) => v.includes(id)) : []);
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Any stored value (the server's, the browser copy as text, nothing) -> { def, chats }. */
export function readPanelTabs(raw) {
  let v = raw;
  if (typeof raw === "string") { try { v = JSON.parse(raw); } catch { v = null; } }
  if (!v || typeof v !== "object" || Array.isArray(v)) v = {};
  const chats = {};
  if (v.chats && typeof v.chats === "object" && !Array.isArray(v.chats)) {
    const keys = Object.keys(v.chats).filter((k) => ID.test(k) && Array.isArray(v.chats[k]));
    for (const k of keys.slice(-CHATS_MAX)) chats[k] = cleanHidden(v.chats[k]);
  }
  return { def: cleanHidden(v.def), chats };
}
export const savePanelTabs = (p) => JSON.stringify({ def: p.def, chats: p.chats });

/** The tabs this chat hides: its own choice, else the default for new chats. */
export const hiddenFor = (p, id) => (p && p.chats && Object.prototype.hasOwnProperty.call(p.chats, id) ? p.chats[id] : (p && p.def) || []);
/** The chat has its own choice (Reset to default would change it back). */
export const hasOwn = (p, id) => !!p && !!p.chats && Object.prototype.hasOwnProperty.call(p.chats, id);
/** The tabs of a row ([[id, label]]) that show, given the hidden ids. Chat always shows. */
export const visibleTabs = (tabs, hidden) => tabs.filter(([id]) => id === "chat" || !hidden.includes(id));
/** The tab to show: the chosen one, or Chat when the chosen one is hidden. */
export const shownTab = (tab, hidden) => (tab && tab !== "chat" && !hidden.includes(tab) ? tab : "chat");

const withChats = (p, chats) => {
  const keys = Object.keys(chats);
  if (keys.length > CHATS_MAX) for (const k of keys.slice(0, keys.length - CHATS_MAX)) delete chats[k];
  return { def: p.def, chats };
};
/** Show (show = true) or hide one tab in one chat; it becomes that chat's own choice. Chat cannot be hidden: the same value comes back. */
export function setChatTab(p, id, tab, show) {
  if (!ID.test(String(id || "")) || !HIDEABLE_IDS.includes(tab)) return p;
  const cur = hiddenFor(p, id), next = cleanHidden(show ? cur.filter((x) => x !== tab) : [...cur, tab]);
  if (hasOwn(p, id) && same(next, cur)) return p;
  const chats = { ...p.chats }; delete chats[id]; chats[id] = next;      // re-added last: the newest choice is the last one dropped
  return withChats(p, chats);
}
/** Every tab shows in this chat (its own choice). */
export function showAll(p, id) {
  if (!ID.test(String(id || ""))) return p;
  const chats = { ...p.chats }; delete chats[id]; chats[id] = [];
  return withChats(p, chats);
}
/** The chat goes back to the default for new chats. */
export function resetChat(p, id) {
  if (!hasOwn(p, id)) return p;
  const chats = { ...p.chats }; delete chats[id];
  return { def: p.def, chats };
}

/**
 * Should Settings ask "Apply to existing chats too?" before saving a new default? Only when the answer changes something: the default really changes and
 * there is a chat that follows it now or has its own choice. existing: the chat ids there are now.
 */
export function askApply(p, def, existing = []) {
  if (same(cleanHidden(def), p.def)) return false;
  return existing.some((id) => ID.test(String(id))) || Object.keys(p.chats).length > 0;
}
/**
 * The new default for new chats. mode "new": the chats there are now keep what they show (those that followed the old default get it as their own entry).
 * mode "all": every chat follows the new default, its own choices too.
 */
export function setDefault(p, def, mode = "new", existing = []) {
  const d = cleanHidden(def);
  if (mode === "all") return { def: d, chats: {} };
  const chats = { ...p.chats };
  if (!same(d, p.def)) for (const id of existing) if (ID.test(String(id)) && !hasOwn(p, id)) chats[id] = p.def.slice();
  return withChats({ def: d }, chats);
}
