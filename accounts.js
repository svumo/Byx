"use strict";
// The one list of accounts pi-web knows about. Everything that used to carry its own copy of ["spare", "work", "personal"]
// (config folders, Crosstalk profile names, Chrome folders, colours, validation messages) reads this table instead.
//
//   kind "claude": a Claude Code login. It has a config folder (CLAUDE_CONFIG_DIR, under the home folder), the profile name Crosstalk
//                  uses for its usage files, and a Chrome user-data folder for Claude in Chrome.
//   kind "glm":    a non-Claude provider (Z.ai). It has no Claude login, no usage meter and no Chrome. It CAN run in a Claude Code terminal:
//                  the terminal is a normal `claude` pointed at Z.ai's Anthropic-compatible endpoint (see `terminal` below), with its own config folder.
//                  It is never part of the account-swap pool, the usage guard or an account move: those are about Claude subscriptions.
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
  // terminal: how a Claude Code terminal reaches this provider. keyEnv = the server environment variables that may hold the key (first one set wins);
  // models = what Claude Code's model aliases (haiku/sonnet/opus/fable) mean there (Z.ai docs: docs.z.ai/devpack/tool/claude).
  { id: "glm", kind: "glm", configDir: null, profile: null, chrome: null, color: "#ff9d5c", default: false,
    terminal: { dir: ".claude-glm", baseUrl: "https://api.z.ai/api/anthropic", keyEnv: ["ZAI_API_KEY_1", "ZAI_API_KEY", "GLM_API_KEY"], models: { haiku: "glm-5.3-flash", sonnet: "glm-5.3", opus: "glm-5.3", fable: "glm-5.3" } } },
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

/** Accounts a terminal can run on: the Claude ones, and glm. (Pools, guards and moves still use claudeIds().) */
const terminalIds = () => ROWS.filter((r) => r.kind === "claude" || r.terminal).map((r) => r.id);
const canTerminal = (id) => { const r = get(id); return !!r && (r.kind === "claude" || !!r.terminal); };

/** The config folder a terminal on this account uses (CLAUDE_CONFIG_DIR): the Claude config folder, or glm's own. Null for an unknown account or no home folder. */
function terminalDir(id, home) {
  const r = get(id);
  if (!r || !home) return null;
  if (r.configDir) return path.join(String(home), r.configDir);
  return r.terminal ? path.join(String(home), r.terminal.dir) : null;
}

/**
 * Extra environment a terminal on this account needs (applied AFTER the usual cleaning, which strips every ANTHROPIC_* variable so a stray API key cannot
 * move a Claude terminal off its subscription). Claude accounts need none. glm: Z.ai's endpoint, the key from the first of keyEnv that is set, and the
 * alias-to-model map. Returns { env } or { error } when the key is missing; never throws.
 */
function terminalEnv(id, source = process.env) {
  const r = get(id);
  if (!r || !r.terminal) return { env: {} };
  const t = r.terminal, key = t.keyEnv.map((k) => source[k]).find((v) => typeof v === "string" && v.trim());
  if (!key) return { error: "the " + r.id + " account needs a Z.ai key: set " + t.keyEnv[0] + " in the server's environment" };
  return { env: {
    ANTHROPIC_BASE_URL: t.baseUrl, ANTHROPIC_AUTH_TOKEN: key.trim(),
    ANTHROPIC_DEFAULT_HAIKU_MODEL: t.models.haiku, ANTHROPIC_DEFAULT_SONNET_MODEL: t.models.sonnet, ANTHROPIC_DEFAULT_OPUS_MODEL: t.models.opus, ANTHROPIC_DEFAULT_FABLE_MODEL: t.models.fable,
    API_TIMEOUT_MS: "3000000", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_TELEMETRY: "1",
  } };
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

module.exports = { ROWS, FALLBACK_COLOR, get, isKnown, isClaude, ids, claudeIds, terminalIds, canTerminal, defaultId, color, profile, configDir, terminalDir, terminalEnv, chromeDir, publicList, sentence };
