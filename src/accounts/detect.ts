// The account folders of Claude Code, OpenAI Codex and GitHub Copilot on this machine, and which login each one holds. Read only: nothing here creates, copies,
// moves or changes a file in a tool's folder, and no token or credential is ever read.
//   scanFolders(home)                    every folder in the home folder named like a tool's own (.claude, .claude-<name>, .codex, .codex-<name>, .copilot, .copilot-<name>)
//                                        that really is that tool's config folder (looksLike), with the name after the dash as a suggested label
//   looksLike(kind, dir)                 whether a folder is one the tool made: only file names are looked at (no file is opened)
//   identityOf(kind, dir, o)             { signedIn, who, org, key }: which login the folder holds, read from the tool's own settings file, keeping only the email or user name,
//                                        the organisation's name and the ids that tell two logins apart (key). Claude: oauthAccount in .claude.json (no token is kept there; any
//                                        other field of that file is dropped at once). Copilot: the GitHub user name in config.json. Codex keeps its login only in auth.json,
//                                        which holds the tokens themselves, so it is never opened: signed in is "auth.json is there", and who it is stays unknown.
//   sameLogin(rows)                      for rows [{ id, key }], id -> the other ids that hold the same login (an empty key never matches)
//   routeOf(dir, o)                      { provider, host, models, keySet } when a Claude folder's settings.json points Claude Code at another endpoint (env.ANTHROPIC_BASE_URL on a
//                                        host that is not Anthropic's: Z.ai's GLM models, say), else null. Such a "routed" folder is not a Claude login at all, even when its
//                                        .claude.json still carries an oauthAccount copied from the main folder (owner, Windows, ~/.claude-zai, 2026-11-30): identityOf then
//                                        gives no email and no key, so it is never shown as "same login" as the folder it was copied from. Only the endpoint's host, the model
//                                        names and whether a key is there are kept: the token itself (ANTHROPIC_AUTH_TOKEN / ANTHROPIC_API_KEY) is dropped the moment the file is read.
// Windows paths work the same (path.join, the home folder from the caller).
import fs from "node:fs";
import path from "node:path";

export type LoginKind = "claude" | "codex" | "copilot";
export const LOGIN_KINDS: readonly LoginKind[] = ["claude", "codex", "copilot"];
/** The folder name each tool uses by itself, and the prefix of the further ones people make by hand (CLAUDE_CONFIG_DIR, CODEX_HOME, COPILOT_HOME). */
export const PREFIX: Readonly<Record<LoginKind, string>> = { claude: ".claude", codex: ".codex", copilot: ".copilot" };
const NAME = /^\.(claude|codex|copilot)(?:-([A-Za-z0-9][A-Za-z0-9_.-]{0,39}))?$/;
const MAX_JSON = 64 << 20;      // .claude.json keeps every project's history: it can be large, never this large

export interface Found { kind: LoginKind; dir: string; name: string; suffix: string }
export interface Identity { signedIn: boolean | null; who: string; org: string; key: string }
export const UNKNOWN: Identity = Object.freeze({ signedIn: null, who: "", org: "", key: "" });

const isDir = (p: string): boolean => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const isFile = (p: string): boolean => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const has = (dir: string, n: string): boolean => fs.existsSync(path.join(dir, n));

/** Whether a folder is one the tool itself made (by the names of what is in it). A folder that only shares the name (a plugin's own folder, say) is not. */
export function looksLike(kind: LoginKind, dir: string): boolean {
  if (!isDir(dir)) return false;
  if (kind === "claude") return has(dir, ".claude.json") || has(dir, ".credentials.json") || (has(dir, "settings.json") && isDir(path.join(dir, "projects")));
  if (kind === "codex") return has(dir, "auth.json") || has(dir, "config.toml") || isDir(path.join(dir, "sessions"));
  return has(dir, "config.json") || isDir(path.join(dir, "session-state")) || has(dir, "settings.json");
}

/** Every tool folder in the home folder, sorted by kind then name. The name after the dash is the suggested label ("" for the tool's own folder). */
export function scanFolders(home: string): Found[] {
  let names: string[] = []; try { names = fs.readdirSync(home); } catch { return []; }
  const out: Found[] = [];
  for (const n of names) {
    const m = NAME.exec(n); if (!m) continue;
    const kind = m[1] as LoginKind, dir = path.join(home, n);
    if (looksLike(kind, dir)) out.push({ kind, dir, name: n, suffix: m[2] || "" });
  }
  return out.sort((a, b) => LOGIN_KINDS.indexOf(a.kind) - LOGIN_KINDS.indexOf(b.kind) || a.name.localeCompare(b.name));
}

// One read per settings file while it does not change (size and time): the account list is asked for often, and .claude.json can be megabytes.
const cache = new Map<string, { size: number; mtime: number; v: Identity }>();
function cached(file: string, read: () => Identity): Identity {
  let st: fs.Stats; try { st = fs.statSync(file); } catch { cache.delete(file); return { ...UNKNOWN, signedIn: false }; }
  const hit = cache.get(file); if (hit && hit.size === st.size && hit.mtime === st.mtimeMs) return hit.v;
  let v: Identity; try { v = st.isFile() && st.size <= MAX_JSON ? read() : UNKNOWN; } catch { v = UNKNOWN; }
  cache.set(file, { size: st.size, mtime: st.mtimeMs, v }); return v;
}
const str = (v: unknown, n = 200): string => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, n) : "");

/** Claude Code's settings file for a folder. With no folder (the default login with CLAUDE_CONFIG_DIR unset) Claude Code uses ~/.claude.json. */
export const claudeFile = (dir: string | null, home: string): string => (dir ? path.join(dir, ".claude.json") : path.join(home, ".claude.json"));

export interface Route { provider: string; host: string; models: string[]; keySet: boolean }

// The routed folders, read once per settings.json while it does not change (like cached above, its own map: a different file and a different answer).
const routes = new Map<string, { size: number; mtime: number; v: Route | null }>();
const access = new Map<string, { size: number; mtime: number; v: boolean }>();      // ownAccessOf, per settings.json
const envOn = (x: unknown): boolean => x === true || x === 1 || /^(1|true|yes|on)$/i.test(str(x, 10));      // an on/off switch in settings.json env
const MODEL = /^[\w.:/@\-]{1,100}$/;                                     // the same model names a provider terminal accepts (v2/term-ops.js API_MODEL)
const isAnthropic = (host: string): boolean => host === "anthropic.com" || host.endsWith(".anthropic.com");
/** The name to show for an endpoint's host: Z.ai's GLM (z.ai, and bigmodel.cn, its address in mainland China), else "Custom endpoint <host>". */
export function providerName(host: string): string {
  const h = String(host || "").toLowerCase();
  if (/(^|\.)z\.ai$/.test(h) || /(^|\.)bigmodel\.cn$/.test(h)) return "Z.ai GLM";
  return h ? "Custom endpoint " + h : "Custom endpoint";
}
// The model names a settings.json lists: "model", then modelPicker and availableModels (a list of names, or of { model | id | value | name }), then the alias models in env.
function modelsOf(j: Record<string, unknown>, env: Record<string, unknown>): string[] {
  const out: string[] = [];
  const add = (v: unknown): void => {
    if (Array.isArray(v)) { for (const x of v.slice(0, 100)) add(x); return; }
    if (v && typeof v === "object") { const o = v as Record<string, unknown>; if (Array.isArray(o.models) || Array.isArray(o.options)) { add(o.models); add(o.options); return; } add(o.model ?? o.id ?? o.value ?? o.name); return; }
    const m = str(v, 101); if (m && MODEL.test(m) && !out.includes(m)) out.push(m);
  };
  add(j.model); add(j.modelPicker); add(j.availableModels);
  for (const k of ["ANTHROPIC_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_SMALL_FAST_MODEL"]) add(env[k]);
  return out.slice(0, 50);
}
/**
 * Whether a Claude folder sends Claude Code to another endpoint (see the top of the file). dir null: the default login, whose settings are in ~/.claude/settings.json.
 * Claude Code itself applies that env when it starts in the folder, so a chat on it keeps working without Byx passing anything: this only tells the page what it is.
 */
export function routeOf(dir: string | null, { home = "" }: { home?: string } = {}): Route | null {
  const base = dir || (home ? path.join(home, ".claude") : ""); if (!base) return null;
  const f = path.join(base, "settings.json");
  let st: fs.Stats; try { st = fs.statSync(f); } catch { routes.delete(f); return null; }
  const hit = routes.get(f); if (hit && hit.size === st.size && hit.mtime === st.mtimeMs) return hit.v;
  let v: Route | null = null;
  try {
    if (st.isFile() && st.size <= MAX_JSON) {
      const j = JSON.parse(fs.readFileSync(f, "utf8").replace(/^\uFEFF/, "")), env = j && typeof j === "object" && j.env && typeof j.env === "object" ? j.env : null;
      const url = env ? str(env.ANTHROPIC_BASE_URL, 300) : "";
      if (url) {
        let host = ""; try { const u = new URL(url); if (/^https?:$/.test(u.protocol)) host = u.hostname.toLowerCase(); } catch { /* not a URL: still not Anthropic's own */ }
        if (!isAnthropic(host)) v = { provider: providerName(host), host, models: modelsOf(j, env), keySet: !!(str(env.ANTHROPIC_AUTH_TOKEN) || str(env.ANTHROPIC_API_KEY) || str(j.apiKeyHelper)) };
      }
    }
  } catch { v = null; }
  routes.set(f, { size: st.size, mtime: st.mtimeMs, v }); return v;
}

/**
 * Whether a Claude folder's own settings.json gives Claude Code a way in that is not a Claude login: an apiKeyHelper, an API key or auth token in its env, or Bedrock or
 * Vertex switched on there. Such a folder works with no oauthAccount, so it is not "not signed in". Only yes or no: the key itself is never returned, kept or logged.
 * dir null: the default login (~/.claude/settings.json).
 */
export function ownAccessOf(dir: string | null, { home = "" }: { home?: string } = {}): boolean {
  const base = dir || (home ? path.join(home, ".claude") : ""); if (!base) return false;
  const f = path.join(base, "settings.json");
  let st: fs.Stats; try { st = fs.statSync(f); } catch { access.delete(f); return false; }
  const hit = access.get(f); if (hit && hit.size === st.size && hit.mtime === st.mtimeMs) return hit.v;
  let v = false;
  try {
    if (st.isFile() && st.size <= MAX_JSON) {
      const j = JSON.parse(fs.readFileSync(f, "utf8").replace(/^\uFEFF/, "")), env = j && typeof j === "object" && j.env && typeof j.env === "object" ? j.env : {};
      v = !!(j && typeof j === "object") && (!!str(j.apiKeyHelper) || !!str(env.ANTHROPIC_API_KEY) || !!str(env.ANTHROPIC_AUTH_TOKEN) || envOn(env.CLAUDE_CODE_USE_BEDROCK) || envOn(env.CLAUDE_CODE_USE_VERTEX));
    }
  } catch { v = false; }
  access.set(f, { size: st.size, mtime: st.mtimeMs, v }); return v;
}

/**
 * Whether a Claude folder has a key or another service of its own, so that Find Chrome browsers (chrome-browsers.ts) does not ask it: apiKeyHelper, a key or token, or
 * Bedrock, Vertex or Foundry switched on in env of settings.json, or primaryApiKey in .claude.json. Only yes or no: no value is returned, kept or logged. A file that is there but cannot be read or
 * parsed counts as yes. dir null: the default login.
 */
export function ownKey(dir: string | null, { home = "" }: { home?: string } = {}): boolean {
  const base = dir || (home ? path.join(home, ".claude") : ""); if (!base) return true;
  const read = (file: string): Record<string, any> | null => {      // {} when there is no file, null when it cannot be read
    try {
      if (fs.statSync(file).size > MAX_JSON) return null;
      const j = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
      return j && typeof j === "object" ? j : null;
    } catch (e) { return (e as NodeJS.ErrnoException).code === "ENOENT" ? {} : null; }
  };
  const settings = read(path.join(base, "settings.json")), claude = read(claudeFile(dir, home));
  if (!settings || !claude) return true;
  const env = settings.env && typeof settings.env === "object" ? settings.env : {};
  return !!settings.apiKeyHelper || !!claude.primaryApiKey || ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"].some((k) => !!env[k])
    || ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"].some((k) => envOn(env[k]));
}

/** The organisation id of a Claude login, for naming its model catalogue file (v2/model-sources.js). Server only: it never goes into an API answer. */
export function orgIdOf(dir: string | null, { home = "" }: { home?: string } = {}): string {
  try {
    const f = claudeFile(dir, home); if (fs.statSync(f).size > MAX_JSON) return "";
    const j = JSON.parse(fs.readFileSync(f, "utf8").replace(/^\uFEFF/, ""));
    return str(j && j.oauthAccount && j.oauthAccount.organizationUuid, 80);
  } catch { return ""; }
}

/** Which login a folder holds (see the top of the file). dir null: the tool's default with no folder set (Claude: ~/.claude.json). */
export function identityOf(kind: LoginKind, dir: string | null, { home = "" }: { home?: string } = {}): Identity {
  if (kind === "claude") {
    // A routed folder (routeOf) holds an API key for another endpoint, not a Claude login: no email and no key, so it never matches another folder as "same login".
    const r = routeOf(dir, { home }); if (r) return { signedIn: r.keySet ? true : null, who: "", org: "", key: "" };
    const f = claudeFile(dir, home);
    return cached(f, () => {
      const j = JSON.parse(fs.readFileSync(f, "utf8").replace(/^\uFEFF/, "")), o = j && typeof j === "object" ? j.oauthAccount : null;
      if (!o || typeof o !== "object") return { ...UNKNOWN, signedIn: false };
      const who = str(o.emailAddress), acc = str(o.accountUuid, 80), org = str(o.organizationUuid, 80);
      if (!who && !acc) return { ...UNKNOWN, signedIn: false };
      return { signedIn: true, who, org: str(o.organizationName, 80), key: "claude:" + (acc ? acc + "/" + org : who.toLowerCase()) };
    });
  }
  if (!dir) return UNKNOWN;
  if (kind === "codex") return isFile(path.join(dir, "auth.json")) ? { ...UNKNOWN, signedIn: true } : { ...UNKNOWN, signedIn: false };
  // Copilot: the user it last signed in as, from its config.json (its token lives in the system's credential store, or in a field of that file that is dropped here)
  const f = path.join(dir, "config.json");
  if (!isFile(f)) return UNKNOWN;
  return cached(f, () => {
    const j = JSON.parse(fs.readFileSync(f, "utf8").replace(/^\uFEFF/, "")), u = j && typeof j === "object" ? j.last_logged_in_user || (Array.isArray(j.logged_in_users) ? j.logged_in_users[0] : null) : null;
    const login = u && typeof u === "object" ? str(u.login, 80) : "", host = u && typeof u === "object" ? str(u.host, 120) : "";
    if (!login) return UNKNOWN;
    const gh = !host || /^https?:\/\/github\.com\/?$/i.test(host);
    return { signedIn: true, who: gh ? login : login + " (" + host.replace(/^https?:\/\//i, "") + ")", org: "", key: "copilot:" + (host || "github.com").toLowerCase() + "/" + login.toLowerCase() };
  });
}

/** id -> the other ids whose key is the same (only rows with a key). */
export function sameLogin(rows: readonly { id: string; key: string }[]): Map<string, string[]> {
  const by = new Map<string, string[]>();
  for (const r of rows) if (r.key) by.set(r.key, [...(by.get(r.key) || []), r.id]);
  const out = new Map<string, string[]>();
  for (const r of rows) { const g = r.key ? by.get(r.key)! : []; out.set(r.id, g.filter((x) => x !== r.id)); }
  return out;
}

/** Tests: forget the cached reads. */
export const _forget = (): void => { cache.clear(); routes.clear(); access.clear(); };
