// Whether Byx runs under a service manager: systemd (INVOCATION_ID, which systemd sets for every unit) or Byx's own launchd agent (launchd sets XPC_SERVICE_NAME to the job's label).
// Under a service there is no console window: the log is the journal or ~/Library/Logs/byx/byx.log, and the "no browser here?" hints are shown.
// Also the server's own access check at startup (startup-checks.json): the doctor runs in Terminal, which has its own macOS privacy (TCC) grants, so it cannot see what the
// launchd-run node sees. The server lists the projects root once (a folder listing only, never a file in it) and writes down whether that worked.
import fs from "node:fs";
import path from "node:path";
import type { Env } from "../platform/types.ts";
import { LABEL } from "./launchd.ts";

/** Byx's launchd agent (com.byx.server). */
export const underLaunchd = (env: Env): boolean => env.XPC_SERVICE_NAME === LABEL;
/** systemd (any unit) or Byx's launchd agent. */
export const underService = (env: Env): boolean => !!env.INVOCATION_ID || underLaunchd(env);

export const STARTUP_CHECKS = "startup-checks.json";

export interface StartupCheck { at: number; root: string; ok: boolean; code?: string }

/** Lists the projects root (readdir only) and says whether that worked: { ok: true } or { ok: false, code: "EPERM" | "ENOENT" | ... }. */
export function projectsAccess(root: string, o: { readdir?: (p: string) => unknown; now?: () => number } = {}): StartupCheck {
  const at = (o.now || Date.now)();
  try { (o.readdir || fs.readdirSync)(root); return { at, root, ok: true }; }
  catch (e) { return { at, root, ok: false, code: String((e as { code?: string } | null)?.code || "ERROR").slice(0, 20) }; }
}

/** Writes <data>/startup-checks.json through secure-file (owner-only). Best effort: a failure is returned, never thrown. */
export function writeStartupChecks(o: { dataDir: string; root: string; secure: { writeSecretFile(file: string, data: string): void }; readdir?: (p: string) => unknown; now?: () => number }): { check: StartupCheck; error?: string } {
  const check = projectsAccess(o.root, o);
  try { o.secure.writeSecretFile(path.join(o.dataDir, STARTUP_CHECKS), JSON.stringify({ version: 1, projects: check }, null, 2) + "\n"); return { check }; }
  catch (e) { return { check, error: String((e as Error)?.message || e).slice(0, 160) }; }
}
