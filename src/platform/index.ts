// The platform layer: everything Byx does differently per operating system, behind one small interface (types.ts).
//   win32.ts   Windows            linux.ts   Linux            darwin.ts   macOS            posix.ts   what every Unix-like shares
//
// How the CommonJS code loads it (Node 24, no flags, no build step):
//   const PLAT = require("./src/platform/index.ts");          // from the repo root; "../src/platform/index.ts" from v2/
//   - the .ts extension must be in the specifier: Node does not add it.
//   - src/package.json says "type": "module", so every .ts under src/ is an ES module. Node strips the types and require() loads
//     the ES module synchronously (require(esm)); the result is the module namespace, so destructuring the named exports works.
//     (A .ts file under the CommonJS root would be read as CommonJS and could not use import/export.)
//   - only erasable TypeScript (no enum, namespace or parameter properties): tsconfig.json's erasableSyntaxOnly enforces it.
//   - imports inside src/ name the .ts file ("./types.ts"); a CommonJS module of the root is imported by its default export.
//   - no top-level await: require() refuses an ES module that has one.
//   - a builtin is imported as a whole (import cp from "node:child_process") and called as cp.execFile(...), so a test that replaces
//     cp.execFile still sees the call.
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import type { Env, Platform, PlatformApi, PlatformName, ProcRow } from "./types.ts";
import type { SysReader } from "../sysstats/types.ts";
import win32 from "./win32.ts";
import linux from "./linux.ts";
import darwin from "./darwin.ts";
import posix from "./posix.ts";
import { resolveDirs } from "./dirs.ts";

export type { Env, Platform, PlatformApi, PlatformName, Dirs, OwnPaths, StartTimeReader, ExecFileAsync, ProcRow } from "./types.ts";
export { OTHER_USER } from "./types.ts";
export { resolveDirs, stateHome, ownPaths } from "./dirs.ts";

const ROOT = path.join(import.meta.dirname, "..", "..");

function withHelpers(p: Platform): PlatformApi {
  const envOf = (env?: Env): Env => env || process.env;
  return {
    ...p,
    // PATH (or Path) first, then the extra folders. On PATH a name must be a file; an extra folder is tried for the first name only.
    findBinary(name, o = {}) {
      const env = envOf(o.env), names = p.binaryNames(name, { shims: !!o.shims });
      for (const d of String(env.PATH || env.Path || "").split(path.delimiter).filter(Boolean)) for (const n of names) { const f = path.join(d, n); try { if (fs.statSync(f).isFile()) return f; } catch { /* not here */ } }
      for (const d of o.extraDirs || []) { const f = path.join(d, names[0]!); if (fs.existsSync(f)) return f; }
      return null;
    },
    defaultDirs(env, o = {}) {
      const e = envOf(env);
      return resolveDirs({ name: p.name, env: e, home: p.homeDir(e) || os.homedir(), root: o.root || ROOT, chromeBase: p.chromeProfileBase(e) });      // dirs.ts: the rules, per platform
    },
    // macOS: APFS ignores Unicode normalisation but keeps it (and HFS+ stored NFD), so one folder can arrive in either form: compare the NFC one.
    pathKey: (s) => { const n = p.name === "darwin" ? s.normalize("NFC") : s; return p.foldsCase ? n.toLowerCase() : n; },
    // macOS reports "mac-mini.local": the authenticator entry and the setup page show "mac-mini".
    hostname: () => { const h = os.hostname(); return p.name === "darwin" ? h.replace(/\.local$/i, "") : h; },
  };
}

const ALL: Record<string, Platform> = { win32, linux, darwin };
const cache = new Map<string, PlatformApi>();
/** The platform layer for an operating system by its process.platform name (a test or start.js's injected platform); an unknown name gets the shared Unix one. */
export function forPlatform(name: string = process.platform): PlatformApi {
  let api = cache.get(name);
  if (!api) { api = withHelpers(ALL[name] || posix); cache.set(name, api); }
  return api;
}

/** This machine's. */
export const current: PlatformApi = forPlatform();
export const { name, foldsCase, canOpenUrl, eol, dirLinkType, procStartTime, killTree, killPtyGroup, killPtyGroupSync, conptyMode, binaryNames, findBinary, openUrl, chromeCandidates, chromeArgs, chromeUserDataDir, chromeProfileBase, killProfileHolders, homeDir, defaultDirs, pathKey, hostname, tailscaleBin, sshBin } = current;
/** Optional members (absent on Windows): the process table and the kernel's memory-pressure level, for the memory watchdog (terminals/index.ts). */
export const processTable: (() => ProcRow[]) | undefined = current.processTable;
export const memoryPressure: (() => number | null) | undefined = current.memoryPressure;
/** Optional (Linux only for now): the Server usage view's reader (src/sysstats). */
export const systemReader: (() => SysReader) | undefined = current.systemReader;
