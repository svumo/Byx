// Where Byx keeps its things: the home folder, the projects root, the data folder and the terminals folder. A pure function of the environment and of which folders exist,
// so a test can ask for any operating system's answer (index.ts's defaultDirs passes this machine's file system).
//   data       BYX_DATA when set. Else <repo>/data when that folder exists (every install so far: nothing moves). Else, on Linux, $XDG_STATE_HOME/byx (~/.local/state/byx when
//              XDG_STATE_HOME is unset or not absolute, as the XDG spec says); on macOS ~/Library/Application Support/byx (a space in it, on purpose); on Windows <repo>/data as before.
//   terminals  BYX_TERMINALS_DIR when set, else <data>/terminals. One exception keeps an older install's chats: BYX_DATA is set, <data>/terminals does not exist yet and
//              <repo>/data/terminals/terminals.json does (before this, the terminals folder ignored BYX_DATA): that older folder is used.
//   projects   BYX_PROJECTS when set. Linux: the first of ~/projects, ~/src, ~/Documents/github that is a folder, else the home folder. macOS: the first of ~/Developer,
//              ~/projects, ~/src, ~/code, ~/github, ~/Documents/github, else the home folder. Windows ~/Documents/github.
import fs from "node:fs";
import path from "node:path";
import type { Dirs, Env, PlatformName } from "./types.ts";

export interface DirsInput {
  name: PlatformName;
  env: Env;
  home: string;
  /** the folder that holds server.js */
  root: string;
  /** is this a folder? (a test passes its own) */
  isDir?: (p: string) => boolean;
  /** is this a file? */
  isFile?: (p: string) => boolean;
}

// The projects roots looked for, in order, under the home folder. macOS puts ~/Documents/github last: Documents is TCC-protected, so a launchd-run node is
// refused there or has to ask (docs/macos.md).
const PROJECT_ROOTS: Partial<Record<PlatformName, string[]>> = {
  linux: ["projects", "src", path.join("Documents", "github")],
  darwin: ["Developer", "projects", "src", "code", "github", path.join("Documents", "github")],
};

const statIs = (p: string, dir: boolean): boolean => { try { const s = fs.statSync(p); return dir ? s.isDirectory() : s.isFile(); } catch { return false; } };

/** $XDG_STATE_HOME, or ~/.local/state when it is unset, empty or relative. */
export function stateHome(env: Env, home: string): string {
  const x = String(env.XDG_STATE_HOME || "");
  return x && path.isAbsolute(x) ? x : path.join(home, ".local", "state");
}

export function resolveDirs(i: DirsInput): Dirs {
  const { env, home, root, name } = i;
  const isDir = i.isDir || ((p: string) => statIs(p, true)), isFile = i.isFile || ((p: string) => statIs(p, false));
  const repoData = path.join(root, "data");
  const own = (): string => (name === "linux" ? path.join(stateHome(env, home), "byx") : path.join(home, "Library", "Application Support", "byx"));
  const data = env.BYX_DATA ? env.BYX_DATA : (name !== "linux" && name !== "darwin") || isDir(repoData) ? repoData : own();
  const ownTerms = path.join(data, "terminals"), legacy = path.join(repoData, "terminals");
  const keepLegacy = !!env.BYX_DATA && path.resolve(data) !== path.resolve(repoData) && !isDir(ownTerms) && isFile(path.join(legacy, "terminals.json"));
  const terminals = env.BYX_TERMINALS_DIR || (keepLegacy ? legacy : ownTerms);
  const roots = PROJECT_ROOTS[name];
  const projects = env.BYX_PROJECTS || (roots
    ? roots.map((n) => path.join(home, n)).find((p) => isDir(p)) || home
    : path.join(home, "Documents/github"));
  return { home, projects, data, terminals };
}
