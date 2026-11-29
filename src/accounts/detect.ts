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

/** Which login a folder holds (see the top of the file). dir null: the tool's default with no folder set (Claude: ~/.claude.json). */
export function identityOf(kind: LoginKind, dir: string | null, { home = "" }: { home?: string } = {}): Identity {
  if (kind === "claude") {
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
export const _forget = (): void => cache.clear();
