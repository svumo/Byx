// Settings > Accounts > Set up Chrome: which of Google Chrome's profiles belongs to which Claude account. Read only when a function here is called (a press).
// What is read: Chrome's own settings file "Local State", of which only the profile folder, name and email are kept, and whether the Claude extension's folder exists in
// a profile (nothing inside it is listed or read). What is saved (<data>/chrome-matches.json, owner-only): account id -> { folder, name }. No email.
import fs from "node:fs";
import path from "node:path";
import secureFile from "../../server/secure-file.js";

const { writeSecretFile } = secureFile;

export const EXTENSION_ID = "fcoeoabgfenejglbffodgkkbkcdhcgfn";
const MAX_BYTES = 8 * 1024 * 1024, MAX_PROFILES = 50;
// 1 to 64 letters, digits, spaces, dots, underscores or dashes; no leading dash, dot or space; no trailing dot or space. The app checks the same rule again.
const FOLDER = /^(?![-. ])[A-Za-z0-9 ._-]{1,64}(?<![. ])$/;
export const validFolder = (f: unknown): f is string => typeof f === "string" && FOLDER.test(f) && !/^(guest|system) profile$/i.test(f);

const clean = (v: unknown, n: number): string => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]/g, "").trim().slice(0, n) : "");

export interface ChromeProfile { folder: string; name: string; email: string; extension: boolean }
export type ProfilesCode = "ok" | "unsupported" | "no_chrome" | "unreadable";
export interface Profiles { code: ProfilesCode; profiles: ChromeProfile[] }
export interface Match { folder: string; name: string }
export interface MatchAccount { id: string; label?: string; sameAs?: { id: string }[]; kind?: string; folder?: string; who?: string; org?: string; signedIn?: boolean | null; route?: unknown; ownAccess?: boolean }
export interface ProfilesOptions {
  /** Google Chrome's user data folder, null where not known (platform chromeUserDataDir) */
  userDataDir: () => string | null;
  /** Byx's own file with the matches */
  file: string;
  accounts: () => MatchAccount[];
  wsl?: boolean;
  platform?: string;
}

export function createChromeProfiles(o: ProfilesOptions) {
  const platform = o.platform || process.platform;
  const none = (code: ProfilesCode): Profiles => ({ code, profiles: [] });

  // a real folder directly inside the data folder, not a link or junction
  function realFolder(base: string, folder: string): boolean {
    try {
      const p = path.join(base, folder), st = fs.lstatSync(p);
      return st.isDirectory() && !st.isSymbolicLink() && path.dirname(fs.realpathSync(p)) === fs.realpathSync(base);
    } catch { return false; }
  }

  function list(): Profiles {
    const base = o.wsl ? null : o.userDataDir();
    if (!base) return none("unsupported");
    const file = path.join(base, "Local State");
    let text: string;
    try {
      const st = fs.statSync(file);
      if (!st.isFile() || st.size > MAX_BYTES) return none("unreadable");
      text = fs.readFileSync(file, "utf8");
    } catch (e) {
      // on Linux a missing folder is as likely a Snap, Flatpak or Chromium as no browser at all
      return none((e as NodeJS.ErrnoException).code === "ENOENT" ? (platform === "linux" ? "unsupported" : "no_chrome") : "unreadable");
    }
    let cache: unknown;
    try { cache = JSON.parse(text)?.profile?.info_cache; } catch { return none("unreadable"); }
    if (!cache || typeof cache !== "object") return none("unreadable");
    const profiles: ChromeProfile[] = [];
    for (const [folder, v] of Object.entries(cache as Record<string, { name?: unknown; user_name?: unknown }>)) {
      if (profiles.length >= MAX_PROFILES) break;
      if (!validFolder(folder) || !v || typeof v !== "object" || !realFolder(base, folder)) continue;
      profiles.push({ folder, name: clean(v.name, 80) || folder, email: clean(v.user_name, 120), extension: fs.existsSync(path.join(base, folder, "Extensions", EXTENSION_ID)) });
    }
    profiles.sort((a, b) => Number(b.extension) - Number(a.extension) || a.name.localeCompare(b.name));
    return { code: "ok", profiles };
  }

  /** The saved matches, for a change to them. A file that is there but cannot be read just now throws: written back as empty, every other account would lose its match. */
  function saved(): Record<string, Match> {
    const out: Record<string, Match> = Object.create(null);
    let text: string, j: any;
    try { text = fs.readFileSync(o.file, "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return out; throw e; }
    try { j = JSON.parse(text); } catch { return out; }      // damaged: nothing is matched
    for (const [id, m] of Object.entries(j?.matches || {}) as [string, Match][]) if (m && validFolder(m.folder)) out[id] = { folder: m.folder, name: clean(m.name, 80) || m.folder };
    return out;
  }
  /** The same to look at: nothing is matched while the file cannot be read. */
  const matches = (): Record<string, Match> => { try { return saved(); } catch { return Object.create(null); } };
  const store = (m: Record<string, Match>): void => writeSecretFile(o.file, JSON.stringify({ matches: m }) + "\n");
  const match = (id: string): Match | null => matches()[id] || null;

  /** The account that already uses this folder and holds another login than `id`, or null. */
  function takenBy(id: string, folder: string, all = matches()): MatchAccount | null {
    const rows = o.accounts(), me = rows.find((r) => r.id === id);
    const same = new Set((me?.sameAs || []).map((x) => x.id));
    return rows.find((r) => r.id !== id && all[r.id]?.folder === folder && !same.has(r.id)) || null;
  }

  /** What the account is right now, to notice it being removed, moved or signed in as someone else. */
  const account = (id: string): string => {
    const r = o.accounts().find((x) => x.id === id);
    return JSON.stringify(r ? [r.kind, r.folder, r.who, r.org, r.signedIn, !!r.route, !!r.ownAccess] : null);
  };

  return {
    list, match, takenBy, account,
    /** Saves only a folder from a list read just now. Throws when the matches cannot be read or written, as forget and prune do. */
    save(id: string, folder: unknown): { ok: true; match: Match } | { ok: false; code: ProfilesCode | "profile_gone" | "shared"; by?: string } {
      const found = list();
      if (found.code !== "ok") return { ok: false, code: found.code };
      const p = found.profiles.find((x) => x.folder === folder);
      if (!p) return { ok: false, code: "profile_gone" };
      const m = saved(), other = takenBy(id, p.folder, m);
      if (other) return { ok: false, code: "shared", by: other.label || other.id };
      m[id] = { folder: p.folder, name: p.name }; store(m);
      return { ok: true, match: m[id]! };
    },
    forget(id: string): void { const m = saved(); if (m[id]) { delete m[id]; store(m); } },
    /** Drops the matches of accounts that are gone. */
    prune(): void {
      const m = saved(), ids = new Set(o.accounts().map((a) => a.id)), gone = Object.keys(m).filter((id) => !ids.has(id));
      if (gone.length) { for (const id of gone) delete m[id]; store(m); }
    },
  };
}
export type ChromeProfiles = ReturnType<typeof createChromeProfiles>;
