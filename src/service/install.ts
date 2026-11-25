// node start.js --install-service / --uninstall-service (Linux only): writes or removes Byx's systemd user unit and its environment file, then says what to run next.
// It runs no sudo, ever, and install runs no systemctl either: the person starts the service themselves (the steps are printed). Uninstall stops and disables it first
// (systemctl --user, as this user) so no orphan keeps running, and leaves the data folder and the authenticator alone.
// Files go through secure-file.js (passed in as deps.secure): the environment file and the unit are owner-only, and so is ~/.config/byx.
import fs from "node:fs";
import path from "node:path";
import type { Env } from "../platform/types.ts";
import { envFileText, nextSteps, servicePath, servicePaths, slicePath, sliceText, unitText, UNIT_NAME } from "./systemd.ts";

export interface ServiceDeps {
  env: Env;
  home: string;
  /** the folder that holds server.js */
  root: string;
  /** process.execPath */
  nodePath: string;
  /** process.getuid(), or null where there is none */
  uid: number | null;
  out(s: string): void;
  err(s: string): void;
  /** runs a program with an argument array, never a shell (start.js's, with a scrubbed environment) */
  execFile(file: string, args: string[]): Promise<{ stdout: string; stderr: string }>;
  secure: { writeSecretFile(file: string, data: string, o?: unknown): void; lockDownDir(dir: string, o?: unknown): void };
  secureOpts?: unknown;
}

const firstLine = (e: unknown): string => { const x = e as { stderr?: string; message?: string; code?: string } | null; return String((x && (x.stderr || x.message || x.code)) || e).split("\n")[0]!.slice(0, 160); };

/** npm's global bin folder (npm prefix -g, then /bin), or null when npm does not answer. */
export async function npmGlobalBin(d: Pick<ServiceDeps, "execFile">): Promise<string | null> {
  try { const p = String((await d.execFile("npm", ["prefix", "-g"])).stdout).trim(); return p && path.posix.isAbsolute(p) ? path.posix.join(p, "bin") : null; } catch { return null; }
}

export interface InstallInput {
  /** what goes in the environment file: BYX_ALLOWED, PORT, BYX_DATA and the optional settings (empty ones are left out) */
  vars: Record<string, string | undefined>;
  port: number;
  httpsPort: number;
}

/** Writes the unit and the environment file. Returns the exit code. */
export async function installService(d: ServiceDeps, i: InstallInput): Promise<number> {
  if (d.uid === 0) { d.err("Refusing to install Byx as root: run this as the user whose Claude Code logins and projects Byx should use (a user service, no sudo)."); return 1; }
  if (!String(i.vars.BYX_ALLOWED || "").trim()) { d.err("No allowed login: set BYX_ALLOWED=you@example.com (your Tailscale login), or run  npm start -- --reconfigure  first, then run this again."); return 1; }
  const p = servicePaths(d.env, d.home), npmBin = await npmGlobalBin(d);
  const unit = unitText({ node: d.nodePath, root: d.root, envFile: p.envFile, path: servicePath({ home: d.home, nodeDir: path.posix.dirname(d.nodePath), npmBin }) });
  const envText = envFileText(i.vars), had = fs.existsSync(p.unit);
  try {
    fs.mkdirSync(p.configDir, { recursive: true }); d.secure.lockDownDir(p.configDir, d.secureOpts);
    d.secure.writeSecretFile(p.envFile, envText, d.secureOpts);
    fs.mkdirSync(p.unitDir, { recursive: true }); d.secure.writeSecretFile(p.unit, unit, d.secureOpts);
    fs.writeFileSync(slicePath(p), sliceText({ memoryHigh: d.env.BYX_TERMINALS_MEMORY_HIGH, memoryMax: d.env.BYX_TERMINALS_MEMORY_MAX }));      // (no secret in it: memory limits only)
    const data = i.vars.BYX_DATA; if (data) { fs.mkdirSync(data, { recursive: true }); d.secure.lockDownDir(data, d.secureOpts); }      // owner-only from the start (the server does it again at every start)
  } catch (e) { d.err("Could not write the service files: " + firstLine(e)); return 1; }
  d.out((had ? "Updated " : "Wrote ") + p.unit);
  d.out("Wrote " + slicePath(p) + " (the terminals' tmux server runs in it, outside the service, with a memory limit)");
  d.out("Wrote " + p.envFile + " (owner-only; the allowed login(s), the port and the data folder" + (i.vars.BYX_DATA ? ": " + i.vars.BYX_DATA : "") + ")");
  d.out("");
  d.out("Next, in this order (Byx never runs sudo for you):");
  for (const s of nextSteps({ port: i.port, httpsPort: i.httpsPort, root: d.root })) d.out("    " + s);
  d.out("");
  d.out("Changed a setting later (npm start -- --reconfigure, or BYX_* variables)? Run  node start.js --install-service  again, then  systemctl --user restart byx.");
  d.out("Update Byx: git pull && npm ci && systemctl --user restart byx.   Remove the service: node start.js --uninstall-service.");
  return 0;
}

/** Stops and disables the service, removes the unit and the environment file. The data folder and the authenticator stay. Returns the exit code. */
export async function uninstallService(d: ServiceDeps): Promise<number> {
  const p = servicePaths(d.env, d.home), there = [p.unit, p.envFile].filter((f) => fs.existsSync(f));
  if (!there.length) { d.out("The Byx service is not installed (no " + p.unit + "). Nothing to do."); return 0; }
  try { await d.execFile("systemctl", ["--user", "disable", "--now", UNIT_NAME]); d.out("Stopped and disabled " + UNIT_NAME + "."); }
  catch (e) { d.err("systemctl --user disable --now " + UNIT_NAME + " did not work (" + firstLine(e) + "); removing the files anyway. If it still runs, stop it with  systemctl --user stop byx."); }
  let code = 0;
  for (const f of there) { try { fs.unlinkSync(f); d.out("Removed " + f); } catch (e) { d.err("Could not remove " + f + ": " + firstLine(e)); code = 1; } }
  if (fs.existsSync(slicePath(p))) { try { fs.unlinkSync(slicePath(p)); d.out("Removed " + slicePath(p)); } catch (e) { d.err("Could not remove " + slicePath(p) + ": " + firstLine(e)); code = 1; } }
  try { if (!fs.readdirSync(p.configDir).length) fs.rmdirSync(p.configDir); } catch { /* not there, or not empty */ }
  try { await d.execFile("systemctl", ["--user", "daemon-reload"]); } catch { /* systemd forgets the unit at the next reload anyway */ }
  d.out("Your data folder and your authenticator are kept. If nothing else needs it:  sudo loginctl disable-linger $USER");
  return code;
}
