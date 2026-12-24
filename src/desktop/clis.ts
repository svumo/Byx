// The CLIs Byx Desktop's first run looks for (spec 9): claude, codex and copilot, each found on PATH (the same lookup a new chat uses, src/terminals/agents) or not, and the
// version it reports. Only looking: nothing is installed, downloaded or signed in to, and no login folder or credential is opened.
//   createCliCheck(o).status({ fresh })  -> { clis: [{ kind, found, version }] } in the order of KINDS. Kept for CACHE_MS when all were found, only FRESH_GAP_MS while one is
//                                           missing (so a CLI installed meanwhile shows by itself); fresh (the card's "Check again") looks again, at most once every
//                                           FRESH_GAP_MS, and callers that arrive while a look is running share it. No path leaves the engine.
//   versionOf(bin, o)                    the version of the CLI at bin: from its npm package.json when it is an npm install (a .cmd shim on Windows cannot be run without a
//                                           shell, so it is never run), else `<bin> --version` without a shell, in a scrubbed environment (child-env.js), 5 s at most. null if unknown.
//   parseVersion(text)                   the first x.y.z in a --version answer ("2.1.3 (Claude Code)", "codex-cli 0.46.0"), else null
// Registered on the desktop profile only (server.js); a Server has its own Settings > Accounts check.
import fs from "node:fs";
import path from "node:path";
import cp from "node:child_process";
import childEnv from "../../server/child-env.js";
import { findClaude } from "../terminals/agents/claude.ts";
import { findCodex } from "../terminals/agents/codex.ts";
import { findCopilot } from "../terminals/agents/copilot.ts";
import type { Env } from "../platform/types.ts";

export type CliKind = "claude" | "codex" | "copilot";
export const KINDS: readonly CliKind[] = ["claude", "codex", "copilot"];
/** The npm package each CLI ships as (its package.json holds the version). */
export const PACKAGES: Readonly<Record<CliKind, string>> = { claude: "@anthropic-ai/claude-code", codex: "@openai/codex", copilot: "@github/copilot" };
export const CACHE_MS = 60_000;
export const FRESH_GAP_MS = 2_000;
export const VERSION_TIMEOUT_MS = 5_000;
const FINDERS: Readonly<Record<CliKind, (env: Env) => string | null>> = { claude: findClaude, codex: findCodex, copilot: findCopilot };

export interface CliState { kind: CliKind; found: boolean; version: string | null }
type ExecFile = (file: string, args: string[], o: { timeout: number; maxBuffer: number; windowsHide: boolean; env: Env; shell: false }) => Promise<string>;

const VERSION_RE = /\b(\d{1,4}\.\d{1,4}\.\d{1,6}(?:-[0-9A-Za-z]{1,20}(?:\.[0-9A-Za-z]{1,20}){0,3})?)/;
export function parseVersion(text: unknown): string | null {
  const m = VERSION_RE.exec(String(text == null ? "" : text).slice(0, 4096));
  return m ? m[1]! : null;
}

const readPkg = (f: string): { name?: unknown; version?: unknown } | null => {
  try { const st = fs.statSync(f); if (!st.isFile() || st.size > 1_000_000) return null; return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; }
};

/** The version in the npm package.json that owns bin (a symlink into the package, or a shim next to node_modules), when its name is pkg. */
export function npmVersion(bin: string, pkg: string): string | null {
  const dirs: string[] = [];
  let real = bin; try { real = fs.realpathSync.native(bin); } catch { /* compared as written */ }
  for (let d = path.dirname(real), i = 0; i < 6; i++) { dirs.push(d); const up = path.dirname(d); if (up === d) break; d = up; }
  const near = path.dirname(bin);
  const files = [...dirs.map((d) => path.join(d, "package.json")), path.join(near, "node_modules", pkg, "package.json"), path.join(near, "..", "lib", "node_modules", pkg, "package.json")];
  for (const f of files) {
    const j = readPkg(f);
    if (j && j.name === pkg) return parseVersion(j.version);
  }
  return null;
}

const runFile: ExecFile = (file, args, o) => new Promise((resolve, reject) => {
  cp.execFile(file, args, { ...o, encoding: "utf8" }, (e, out) => (e ? reject(e) : resolve(String(out))));
});

export async function versionOf(bin: string, kind: CliKind, { env = process.env, execFile = runFile }: { env?: Env; execFile?: ExecFile } = {}): Promise<string | null> {
  const fromNpm = npmVersion(bin, PACKAGES[kind]);
  if (fromNpm) return fromNpm;
  if (/\.(cmd|bat)$/i.test(bin)) return null;      // a batch shim needs a shell to run: never
  try { return parseVersion(await execFile(bin, ["--version"], { timeout: VERSION_TIMEOUT_MS, maxBuffer: 65536, windowsHide: true, env: childEnv.scrubEnv(env), shell: false })); }
  catch { return null; }
}

export function createCliCheck({ env = process.env, find = FINDERS, version = (bin: string, kind: CliKind) => versionOf(bin, kind, { env }), now = Date.now }: {
  env?: Env; find?: Readonly<Record<CliKind, (env: Env) => string | null>>; version?: (bin: string, kind: CliKind) => Promise<string | null>; now?: () => number;
} = {}) {
  let last: { at: number; clis: CliState[] } | null = null, running: Promise<CliState[]> | null = null;
  async function look(): Promise<CliState[]> {
    return Promise.all(KINDS.map(async (kind): Promise<CliState> => {
      let bin: string | null = null; try { bin = find[kind](env); } catch { bin = null; }
      if (!bin) return { kind, found: false, version: null };
      let v: string | null = null; try { v = await version(bin, kind); } catch { v = null; }
      return { kind, found: true, version: v };
    }));
  }
  async function status({ fresh = false }: { fresh?: boolean } = {}): Promise<{ clis: CliState[] }> {
    const t = now();
    const keep = last && last.clis.some((c) => !c.found) ? FRESH_GAP_MS : CACHE_MS;
    const stale = !last || t - last.at >= keep || (fresh && t - last.at >= FRESH_GAP_MS);
    if (stale && !running) {
      running = look().then((clis) => { last = { at: now(), clis }; return clis; }).finally(() => { running = null; });
    }
    const clis = running ? await running : last!.clis;
    return { clis: clis.map((c) => ({ ...c })) };
  }
  return { status };
}

/** The engine's OS family, for the install command of a missing CLI: the machine the CLI runs on, not the browser's. */
export const ENGINE_OS = process.platform === "win32" ? "win" : "unix";
/**
 * GET /api/v2/clis over a createCliCheck() object: which of claude, codex and copilot are on this engine's PATH and their versions (Byx Desktop's first run, and the short
 * "CLIs on this Server" list under a Server's New chat). ?fresh=1 looks again ("Check again"). Found or not, a version and the OS family: no path, no login folder, nothing installed.
 */
export const cliRoutes = (clis: { status: (o: { fresh: boolean }) => Promise<{ clis: CliState[] }> }) => (api: any) => {
  api.get("/api/v2/clis", { readOnly: "same" }, async (c: any) => c.send(200, { ok: true, os: ENGINE_OS, ...(await clis.status({ fresh: c.url.searchParams.get("fresh") === "1" })) }));
};
