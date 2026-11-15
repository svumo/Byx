"use strict";
// The one list of accounts pi-web knows about. Everything that used to carry its own copy of ["spare", "work", "personal"]
// (config folders, Crosstalk profile names, Chrome folders, colours, validation messages) reads this table instead.
//
//   kind "claude": a Claude Code login. It has a config folder (CLAUDE_CONFIG_DIR, under the home folder), the profile name Crosstalk
//                  uses for its usage files, and a Chrome user-data folder for Claude in Chrome.
//   kind "glm":    a non-Claude provider. It only has a name and a colour: nothing here can run a terminal or open a Chrome for it.
//
// Every lookup by id returns null for an id that is not in the table. Callers treat null one way: they refuse the request
// (the old copies silently ran with no CLAUDE_CONFIG_DIR, which means "whatever account the process is signed in to").
const path = require("path");

const FALLBACK_COLOR = "#8a8e9c";

// chrome: "system" = the normal Chrome (its Default profile, under %LOCALAPPDATA%); otherwise a folder under the home folder.
const ROWS = Object.freeze([
  { id: "spare", kind: "claude", configDir: ".claude", profile: "default", chrome: "system", color: "#8b7bff", default: true },
  { id: "work", kind: "claude", configDir: ".claude-work", profile: "work", chrome: ".chrome-profiles/work", color: "#5db8ff", default: false },
  { id: "personal", kind: "claude", configDir: ".claude-personal", profile: "personal", chrome: ".chrome-profiles/personal", color: "#ff8fb1", default: false },
  { id: "glm", kind: "glm", configDir: null, profile: null, chrome: null, color: "#ff9d5c", default: false },
].map((r) => Object.freeze({ ...r })));

const BY_ID = new Map(ROWS.map((r) => [r.id, r]));

/** The row for an id, or null when the id is not in the table (also for non-strings and for names like "constructor"). */
const get = (id) => (typeof id === "string" ? BY_ID.get(id) || null : null);
const isKnown = (id) => get(id) !== null;
const isClaude = (id) => { const r = get(id); return !!r && r.kind === "claude"; };
const ids = () => ROWS.map((r) => r.id);
const claudeIds = () => ROWS.filter((r) => r.kind === "claude").map((r) => r.id);
/** The account new chats start on when nothing else says. */
const defaultId = () => (ROWS.find((r) => r.default) || ROWS[0]).id;
const color = (id) => { const r = get(id); return r ? r.color : FALLBACK_COLOR; };
const profile = (id) => { const r = get(id); return r && r.profile ? r.profile : null; };

/** Absolute CLAUDE_CONFIG_DIR for a Claude account under `home`, or null (unknown account, one with no Claude config such as glm, or no home folder: never a relative path). */
function configDir(id, home) {
  const r = get(id);
  return r && r.configDir && home ? path.join(String(home), r.configDir) : null;
}

/** Chrome user-data folder for a Claude account, or null (also when the folder it hangs off is empty: never a relative path). `local` is %LOCALAPPDATA%. */
function chromeDir(id, { home = "", local = "" } = {}) {
  const r = get(id);
  if (!r || !r.chrome) return null;
  if (r.chrome === "system") return local ? path.join(String(local), "Google", "Chrome", "User Data") : null;
  return home ? path.join(String(home), ...r.chrome.split("/")) : null;
}

/** What the web client may see: no folders, no profile names. */
const publicList = () => ROWS.map((r) => ({ id: r.id, kind: r.kind, color: r.color, default: r.default }));

/** "spare, work or personal" for validation messages. */
function sentence(list = claudeIds()) {
  return list.length <= 1 ? list.join("") : list.slice(0, -1).join(", ") + " or " + list[list.length - 1];
}

module.exports = { ROWS, FALLBACK_COLOR, get, isKnown, isClaude, ids, claudeIds, defaultId, color, profile, configDir, chromeDir, publicList, sentence };
