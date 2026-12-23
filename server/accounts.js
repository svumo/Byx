"use strict";
// The accounts a terminal can be started on. Nothing here picks one for you: a new terminal starts on the default one unless the person chooses another,
// and a terminal stays on the account it was started with (no automatic switching, pooling or moving a chat between accounts).
//
//   kind "claude":  a Claude Code login: its own config folder (CLAUDE_CONFIG_DIR). The list comes from, in this order:
//                     1. the environment variable BYX_ACCOUNTS, "id:Label:configDir,id2:Label2:configDir2"  (Label may be empty; a Windows folder may contain a colon)
//                     2. the data file data/accounts.json  ({ "accounts": [{ "id", "label", "configDir" }] }, or a bare array); BYX_ACCOUNTS_FILE moves it.
//                      Settings > Accounts (v2/account-store.js) writes this file. Both are read and added together; an id in both is the environment variable's.
//                   With neither there is ONE account, id "default", labelled "Claude", on the normal Claude folder (CLAUDE_CONFIG_DIR as the server has it, else ~/.claude).
//                   An entry whose id is "default" only relabels it (and may point it at another folder).
//   kind "copilot": GitHub Copilot CLI, a chat-only terminal that uses the login the copilot program already has on this machine (COPILOT_HOME, ~/.copilot).
//   kind "codex":   OpenAI Codex CLI, the same idea: the login the codex program already has (CODEX_HOME, ~/.codex).
//                   More than one Copilot or Codex login of your own: list each one with a folder and a kind ("kind": "codex" in the data file, or a "codex=" / "copilot=" prefix in BYX_ACCOUNTS,
//                   "codex=work:Codex work:D:\\codex-work"); the folder is that login's COPILOT_HOME / CODEX_HOME.
//   kind "api":     a provider added in Settings (v2/custom-providers.js): a Claude Code terminal pointed at another endpoint.
//
// The table itself is one immutable snapshot in src/accounts/store.ts: configure and setExtra build a whole new list and swap it in (checked first, so a bad
// list leaves the old table), and subscribe(fn) hears about each swap. Nothing outside holds a copy that has to be patched in place.
//
// Colours come from the id (a hash), never from a list of people. Every lookup by id returns null for an id that is not in the table;
// callers treat null one way: they refuse the request.
const fs = require("fs"), path = require("path");

const FALLBACK_COLOR = "#8a8e9c";
const ID = /^[A-Za-z0-9_-]{1,20}$/;
const { ACCOUNT_RESERVED: RESERVED } = require("../src/lib/reserved.ts");   // the shared names plus "codex"; "default" is the one built-in Claude id
const { createStore } = require("../src/accounts/store.ts");
const DETECT = require("../src/accounts/detect.ts");
const PLAT_HOME = () => require("../src/platform/index.ts").homeDir(process.env);

/** A colour for an id: FNV-1a hash -> hue, fixed saturation and lightness, as #rrggbb. The same id always gets the same colour (web/src/lib/accounts.js has the same function). */
function colorFor(id) {
  let hsh = 2166136261;
  for (const ch of String(id)) { hsh ^= ch.codePointAt(0); hsh = Math.imul(hsh, 16777619) >>> 0; }
  const hue = hsh % 360, s = 0.62, l = 0.64, a = s * Math.min(l, 1 - l);
  const f = (n) => { const k = (n + hue / 30) % 12, c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); return Math.round(255 * c).toString(16).padStart(2, "0"); };
  return "#" + f(0) + f(8) + f(4);
}

const KINDS = ["claude", "copilot", "codex"];
const KIND_LABEL = { claude: "Claude", copilot: "GitHub Copilot", codex: "OpenAI Codex" };
const cleanEntry = (x) => {
  if (!x || typeof x !== "object") return null;
  const id = String(x.id || "").trim(), label = String(x.label || "").trim().slice(0, 40), dir = String(x.configDir || x.dir || "").trim();
  const kind = x.kind == null || x.kind === "" ? "claude" : String(x.kind).trim().toLowerCase();
  if (!KINDS.includes(kind)) return null;
  if (!ID.test(id) || RESERVED.has(id.toLowerCase())) return null;
  if (kind !== "claude" && id === "default") return null;
  if (id !== "default" && !dir) return null;
  return { id, kind, label: label || (id === "default" ? "Claude" : id), dir: dir || null };
};
const dedupe = (list) => { const seen = new Set(); return list.filter((x) => x && !seen.has(x.id) && seen.add(x.id)); };

/** "id:Label:configDir,id2:Label2:configDir2" -> [{ id, kind, label, dir }]. An entry may start with "codex=" or "copilot=" to say which program the folder belongs to
 *  (no prefix = a Claude config folder). A bad entry is skipped, never guessed at. */
function parseAccounts(text) {
  const out = [];
  for (const raw of String(text || "").split(",")) {
    const k = /^\s*([A-Za-z]+)=/.exec(raw), part = k ? raw.slice(k[0].length) : raw;
    const a = part.indexOf(":"); if (a < 1) continue;
    const b = part.indexOf(":", a + 1); if (b < 0) continue;
    const e = cleanEntry({ id: part.slice(0, a), kind: k ? k[1] : "claude", label: part.slice(a + 1, b), configDir: part.slice(b + 1) });
    if (e) out.push(e);
  }
  return dedupe(out);
}
/** The data file's text -> [{ id, label, dir }] ([] when it is not valid). */
function parseFile(text) {
  let j; try { j = JSON.parse(String(text || "").replace(/^\uFEFF/, "")); } catch { return []; }
  const arr = Array.isArray(j) ? j : j && Array.isArray(j.accounts) ? j.accounts : [];
  return dedupe(arr.map(cleanEntry));
}
const REPO = path.join(__dirname, "..");      // the checkout folder, where data/ is
const defaultFile = (env = process.env) => env.BYX_ACCOUNTS_FILE || (require("../src/profile.ts").profileOrExit(env), path.join(require("../src/platform/index.ts").defaultDirs(env, { root: REPO }).data, "accounts.json"));      // the server's own data folder (src/platform/dirs.ts); an unknown BYX_PROFILE is one line and exit 1, never a raw throw (or a silent "no file yet" in load)
/** Both places are read and added together: the environment variable first, then the data file (Settings writes it). An id in both is the environment variable's. */
function load(env = process.env) {
  const fromEnv = typeof env.BYX_ACCOUNTS === "string" && env.BYX_ACCOUNTS.trim() ? parseAccounts(env.BYX_ACCOUNTS) : [];
  let fromFile = []; try { fromFile = parseFile(fs.readFileSync(defaultFile(env), "utf8")); } catch { /* no file yet */ }
  return dedupe([...fromEnv, ...fromFile]);
}

const COPILOT = Object.freeze({ id: "copilot", kind: "copilot", label: "GitHub Copilot", dir: null, color: colorFor("copilot"), default: false, terminal: Object.freeze({ cli: "copilot", dir: ".copilot" }) });
const CODEX = Object.freeze({ id: "codex", kind: "codex", label: "OpenAI Codex", dir: null, color: colorFor("codex"), default: false, terminal: Object.freeze({ cli: "codex", dir: ".codex" }) });
/** The logins part of the table (everything but the providers), from the parsed entries: the default Claude login first, the other Claude logins,
 *  Copilot and Codex, then the further Copilot / Codex logins listed by the person. */
function loginRows(entries) {
  const claude = entries.filter((e) => e.kind === "claude");
  const own = claude.find((e) => e.id === "default");
  const rows = [{ id: "default", kind: "claude", label: own ? own.label : "Claude", dir: own ? own.dir : null, default: true }, ...claude.filter((e) => e.id !== "default").map((e) => ({ id: e.id, kind: "claude", label: e.label, dir: e.dir, default: false }))];
  const clis = entries.filter((e) => e.kind !== "claude").map((e) => Object.freeze({ id: e.id, kind: e.kind, label: e.label, dir: e.dir, default: false, color: colorFor(e.id), terminal: Object.freeze({ cli: e.kind, dir: e.kind === "codex" ? ".codex" : ".copilot" }) }));
  return [...rows.map((r) => Object.freeze({ ...r, color: colorFor(r.id) })), COPILOT, CODEX, ...clis];
}
/** The providers of a list, minus any whose id the logins already use (a provider can never take a login's id). */
function providerRows(logins, rows) {
  const taken = new Set(logins.map((r) => r.id)), out = [];
  for (const r of Array.isArray(rows) ? rows : []) { if (r && typeof r.id === "string" && !taken.has(r.id) && r.terminal) { taken.add(r.id); out.push(Object.freeze({ ...r })); } }
  return out;
}
const specEntries = (spec) => (Array.isArray(spec) ? dedupe(spec.map(cleanEntry)) : typeof spec === "string" ? parseAccounts(spec) : load());

const STORE = createStore(loginRows(specEntries(undefined)));
const snap = () => STORE.get();
const all = () => snap().rows;
const providers = () => all().filter((r) => r.kind === "api");

/** (Re)build the table. `spec` is the BYX_ACCOUNTS text (or a parsed list); left out, the environment and the data file are read. Called once at start-up; tests call it with their own.
 *  The providers added in Settings are kept (one whose id is now a login's is dropped). */
function configure(spec) {
  const logins = loginRows(specEntries(spec));
  STORE.replace([...logins, ...providerRows(logins, providers())]);
}

/** Providers added from Settings: rows of kind "api" kept apart from the built-in table. setExtra replaces the whole set; a row whose id is already taken is ignored. */
function setExtra(rows) {
  const logins = all().filter((r) => r.kind !== "api");
  STORE.replace([...logins, ...providerRows(logins, rows)]);
}
/** The current table, frozen (src/accounts/store.ts): rows, byId, ids, claudeIds, terminalIds, defaultId, version. */
const snapshot = () => snap();
/** fn(next, prev) after every change of the table (Settings > Accounts, a provider saved or removed, configure). Returns the function that unsubscribes. */
const subscribe = (fn) => STORE.subscribe(fn);
/** Ids that may not be used for a new provider. */
const isTaken = (id) => snap().byId.has(String(id)) || RESERVED.has(String(id).toLowerCase());

/** The row for an id, or null when the id is not in the table (also for non-strings and for names like "constructor"). */
const get = (id) => (typeof id === "string" ? snap().byId.get(id) || null : null);
const isKnown = (id) => get(id) !== null;
const isClaude = (id) => { const r = get(id); return !!r && r.kind === "claude"; };
const isCopilot = (id) => { const r = get(id); return !!r && r.kind === "copilot"; };
const isCodex = (id) => { const r = get(id); return !!r && r.kind === "codex"; };
/** "claude" | "copilot" | "codex" | "api" for a known account, else "". */
const kindOf = (id) => { const r = get(id); return r ? r.kind : ""; };
// The lists are fresh arrays each call (a caller may keep or change its copy); snapshot() has the frozen ones.
const ids = () => [...snap().ids];
const claudeIds = () => [...snap().claudeIds];
/** Accounts a terminal can run Claude Code on: the Claude ones and the providers added in Settings. */
const terminalIds = () => [...snap().terminalIds];
/** Accounts a New chat can start on: every account (Claude, Copilot, Codex, further Copilot / Codex logins, providers). */
const chatIds = () => [...snap().ids];
/** The account new chats start on when nothing else says. */
const defaultId = () => snap().defaultId;
const color = (id) => { const r = get(id); return r ? r.color : FALLBACK_COLOR; };
const label = (id) => { const r = get(id); return r ? r.label || r.id : ""; };

/** The folder a terminal on this account should export as CLAUDE_CONFIG_DIR, or null when claude should be left on its own default (the "default" account with no folder set). */
function terminalDir(id, home, env = process.env) {
  const r = get(id);
  if (!r) return null;
  if (r.kind === "claude") {
    if (r.dir) return path.resolve(String(r.dir));
    return env.CLAUDE_CONFIG_DIR ? path.resolve(String(env.CLAUDE_CONFIG_DIR)) : null;
  }
  if (r.kind === "codex" || r.kind === "copilot") {
    if (r.dir) return path.resolve(String(r.dir));                                                    // a login of their own, listed with its own folder
    if (r.kind === "codex" && env.CODEX_HOME) return path.resolve(String(env.CODEX_HOME));           // the folder codex itself would use
  }
  return r.terminal && home ? path.join(String(home), r.terminal.dir) : null;       // copilot: its COPILOT_HOME; codex: its CODEX_HOME; api: its own Claude config folder
}
/** The folder that holds a Claude account's sessions (sessions/<pid>.json, projects/...): its own folder, else CLAUDE_CONFIG_DIR, else ~/.claude. Null for an unknown or non-Claude account, or no home folder. */
function configDir(id, home, env = process.env) {
  const r = get(id);
  if (!r || r.kind !== "claude") return null;
  const own = terminalDir(id, home, env);
  return own || (home ? path.join(String(home), ".claude") : null);
}

/**
 * Extra environment a terminal on a provider account needs (applied AFTER the usual cleaning, which strips every ANTHROPIC_* variable so a stray API key cannot
 * move a Claude terminal off its subscription). Claude and Copilot accounts need none. A provider: its endpoint, its key, and the alias-to-model map.
 * Returns { env } or { error } when the key is missing; never throws.
 */
function terminalEnv(id) {
  const r = get(id);
  if (!r || r.kind !== "api" || !r.terminal) return { env: {} };
  const t = r.terminal, key = typeof t.getKey === "function" ? t.getKey() : "";
  if (!key) return { error: "the " + (r.label || r.id) + " provider has no key saved: add it in Settings" };
  return { env: {
    ANTHROPIC_BASE_URL: t.baseUrl, ANTHROPIC_AUTH_TOKEN: key.trim(),
    ANTHROPIC_DEFAULT_HAIKU_MODEL: t.models.haiku, ANTHROPIC_DEFAULT_SONNET_MODEL: t.models.sonnet, ANTHROPIC_DEFAULT_OPUS_MODEL: t.models.opus, ANTHROPIC_DEFAULT_FABLE_MODEL: t.models.fable,
    API_TIMEOUT_MS: "3000000", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_TELEMETRY: "1",
  } };
}

/** Which login an account's folder holds (src/accounts/detect.ts): { signedIn, who, org, key }. Only the email or user name and the ids that tell two logins apart are read,
 *  never a token. A provider (kind "api") or an unknown id: nothing known. */
function identity(id, home = PLAT_HOME(), env = process.env) {
  const r = get(id);
  if (!r || r.kind === "api") return DETECT.UNKNOWN;
  return DETECT.identityOf(r.kind, terminalDir(id, home, env), { home });
}

/** Whether a Claude account's folder sends Claude Code to another endpoint (src/accounts/detect.ts routeOf: Z.ai's GLM models, say): { provider, host, models, keySet }, else null.
 *  Never the key: only whether one is set in that folder. Claude Code reads that folder's settings.json itself when a chat starts there, so nothing else changes for the chat. */
function route(id, home = PLAT_HOME(), env = process.env) {
  const r = get(id);
  if (!r || r.kind !== "claude") return null;
  try { return DETECT.routeOf(terminalDir(id, home, env), { home }); } catch { return null; }
}

/** What the web client may see: no folders, no keys. who: the email (Claude) or user name (Copilot) the login is signed in as, when the tool's own settings file says it.
 *  signedIn: true on a login that has no `who` to say it by, a Codex one or a routed Claude folder: the same yes Settings > Accounts gets (identity above); false on a Claude
 *  account whose folder holds no login and no other way in of its own (an API key, a key helper, Bedrock or Vertex in its settings.json); else left out.
 *  route: a Claude account whose folder is routed to another endpoint (route above), with the model names its settings list, so the model chip offers those. */
const publicList = () => all().map((r) => {
  if (r.kind === "api") return { id: r.id, kind: r.kind, label: r.label, color: r.color, default: false, modelList: r.modelList, models: r.models };
  let who = "", via = null, yes = false, no = false; try { const me = identity(r.id); who = me.who; via = route(r.id); yes = me.signedIn === true && (r.kind === "codex" || !!via); no = me.signedIn === false && r.kind === "claude" && !via && !DETECT.ownAccessOf(terminalDir(r.id, PLAT_HOME(), process.env), { home: PLAT_HOME() }); } catch { /* not known */ }
  return { id: r.id, kind: r.kind, label: r.label, color: r.color, default: !!r.default, ...(who ? { who } : {}), ...(yes ? { signedIn: true } : no ? { signedIn: false } : {}), ...(via ? { route: { provider: via.provider, models: via.models } } : {}) };
});

/** "work or play" for validation messages. */
function sentence(list = claudeIds()) {
  return list.length <= 1 ? list.join("") : list.slice(0, -1).join(", ") + " or " + list[list.length - 1];
}

module.exports = { configure, snapshot, subscribe, parseAccounts, parseFile, defaultFile, ID, colorFor, FALLBACK_COLOR, KIND_LABEL, get, isKnown, isClaude, isCopilot, isCodex, kindOf, isTaken, ids, claudeIds, terminalIds, chatIds, defaultId, color, label, terminalDir, configDir, terminalEnv, identity, route, setExtra, publicList, sentence };
