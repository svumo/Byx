// node start.js --install-service / --uninstall-service (Linux and macOS): writes or removes Byx's service files, then says what to run next.
//   Linux: the systemd user unit and its environment file (systemd.ts). macOS: the launchd user agent ~/Library/LaunchAgents/com.byx.server.plist and its log folder (launchd.ts).
// It runs no sudo, ever, and install runs no systemctl or launchctl either: the person starts the service themselves (the steps are printed). Uninstall stops it first
// (systemctl --user disable --now, or launchctl bootout gui/<uid>/com.byx.server, as this user) so no orphan keeps running, and leaves the data folder and the authenticator alone.
// Files go through secure-file.js (passed in as deps.secure): the environment file, the unit, the plist and the log are owner-only, and so are ~/.config/byx and ~/Library/Logs/byx.
import fs from "node:fs";
import path from "node:path";
import type { Env } from "../platform/types.ts";
import { envFileText, nextSteps, servicePath, servicePaths, slicePath, sliceText, unitText, UNIT_NAME } from "./systemd.ts";
import { agentPaths, LABEL, maxFiles, nextStepsDarwin, plistText, servicePathDarwin } from "./launchd.ts";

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
  secure: { writeSecretFile(file: string, data: string, o?: unknown): void; lockDownDir(dir: string, o?: unknown): void; createLockedFile?(file: string, o?: unknown): boolean; lockDownFile?(file: string, o?: unknown): void };
  secureOpts?: unknown;
  /** the platform layer's name ("linux", "darwin", ...): which service manager. Unset: linux, as before */
  platform?: string;
  /** macOS: the login shell for the agent (os.userInfo().shell); /bin/zsh when unset */
  loginShell?: string;
  /** node arguments before server.js in the unit / plist (start.js: prestrip.js engineArgs() from BYX_PRESTRIP and BYX_SIZE_FLAGS) */
  nodeArgs?: string[];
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

const isDarwin = (d: ServiceDeps): boolean => d.platform === "darwin";

/** Writes the service files (Linux: the unit and the environment file; macOS: the plist and the log). Returns the exit code. */
export async function installService(d: ServiceDeps, i: InstallInput): Promise<number> {
  if (d.uid === 0) { d.err("Refusing to install Byx as root: run this as the user whose Claude Code logins and projects Byx should use (a user service, no sudo)."); return 1; }
  if (!String(i.vars.BYX_ALLOWED || "").trim()) { d.err("No allowed login: set BYX_ALLOWED=you@example.com (your Tailscale login), or run  npm start -- --reconfigure  first, then run this again."); return 1; }
  if (isDarwin(d)) return installDarwin(d, i);
  const p = servicePaths(d.env, d.home), npmBin = await npmGlobalBin(d);
  const unit = unitText({ node: d.nodePath, root: d.root, envFile: p.envFile, path: servicePath({ home: d.home, nodeDir: path.posix.dirname(d.nodePath), npmBin }), nodeArgs: d.nodeArgs });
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

/** Stops and disables the service, removes the unit and the environment file (macOS: unloads the agent, removes the plist). The data folder and the authenticator stay. Returns the exit code. */
export async function uninstallService(d: ServiceDeps): Promise<number> {
  if (isDarwin(d)) return uninstallDarwin(d);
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

// ---- macOS: the launchd user agent (launchd.ts)

/** min(65536, kern.maxfilesperproc), asked of sysctl; its fallback when sysctl does not answer. */
async function openFilesLimit(d: Pick<ServiceDeps, "execFile">): Promise<number> {
  try { return maxFiles((await d.execFile("/usr/sbin/sysctl", ["-n", "kern.maxfilesperproc"])).stdout); } catch { return maxFiles(null); }
}

// Install runs no launchctl at all (not even print): the steps say to boot out an older copy first when a plist was already there.
async function installDarwin(d: ServiceDeps, i: InstallInput): Promise<number> {
  const s = d.secure;
  if (!s.createLockedFile || !s.lockDownFile) { d.err("Could not write the service files: the owner-only file helper is incomplete"); return 1; }
  const p = agentPaths(d.home), [npmBin, files] = await Promise.all([npmGlobalBin(d), openFilesLimit(d)]);
  let text: string;
  try {
    text = plistText({ node: d.nodePath, root: d.root, home: d.home, loginShell: d.loginShell || "/bin/zsh", path: servicePathDarwin({ home: d.home, nodeDir: path.posix.dirname(d.nodePath), npmBin }), log: p.log, maxFiles: files, vars: i.vars, nodeArgs: d.nodeArgs });
  } catch (e) { d.err("Could not write the service files: " + firstLine(e)); return 1; }
  const had = fs.existsSync(p.plist);
  try {
    // The log is owner-only before launchd ever opens it (launchd opens an existing file in append mode and keeps its mode): the SETUP REQUIRED line carries the one-time token (SG-2).
    fs.mkdirSync(p.logDir, { recursive: true }); s.lockDownDir(p.logDir, d.secureOpts);
    if (!s.createLockedFile(p.log, d.secureOpts)) s.lockDownFile(p.log, d.secureOpts);
    fs.mkdirSync(p.agentDir, { recursive: true }); s.writeSecretFile(p.plist, text, d.secureOpts);      // 600: launchd refuses a group- or world-writable plist, and a user agent may be owner-only
    const data = i.vars.BYX_DATA; if (data) { fs.mkdirSync(data, { recursive: true }); s.lockDownDir(data, d.secureOpts); }      // owner-only from the start (the server does it again at every start)
  } catch (e) { d.err("Could not write the service files: " + firstLine(e)); return 1; }
  d.out((had ? "Updated " : "Wrote ") + p.plist + " (owner-only; the allowed login(s), the port and the data folder" + (i.vars.BYX_DATA ? ": " + i.vars.BYX_DATA : "") + ", open files " + files + ")");
  d.out("Log: " + p.log + " (owner-only; Byx rotates it past 20 MB)");
  d.out("");
  d.out("Next, in this order (Byx never runs launchctl bootstrap or sudo for you):");
  for (const step of nextStepsDarwin({ port: i.port, httpsPort: i.httpsPort, root: d.root, loaded: had })) d.out("    " + step);
  d.out("");
  d.out("The agent runs in your GUI login session (gui/<uid>): Claude Code keeps its login in the login Keychain, which only a logged-in console session has. On a Mac used as a server,");
  d.out("turn on automatic login, or log in and lock the screen. macOS may show \"Background item added\"; keep it allowed in System Settings, General, Login Items.");
  d.out("Changed a setting later (npm start -- --reconfigure, or BYX_* variables)? Run  node start.js --install-service  again, then  launchctl bootout gui/$(id -u)/" + LABEL + "  and  launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/" + LABEL + ".plist  (kickstart -k keeps the settings launchd already loaded).");
  d.out("Update Byx: git pull && npm ci && launchctl kickstart -k gui/$(id -u)/" + LABEL + ".   Remove the service: node start.js --uninstall-service.");
  return 0;
}

async function uninstallDarwin(d: ServiceDeps): Promise<number> {
  const p = agentPaths(d.home);
  if (!fs.existsSync(p.plist)) { d.out("The Byx service is not installed (no " + p.plist + "). Nothing to do."); return 0; }
  if (d.uid === null) d.err("No user id, so the agent was not unloaded; removing the plist anyway. If Byx still runs:  launchctl bootout gui/$(id -u)/" + LABEL);
  else {
    try { await d.execFile("/bin/launchctl", ["bootout", "gui/" + d.uid + "/" + LABEL]); d.out("Stopped and unloaded " + LABEL + "."); }
    catch (e) {      // not loaded (launchctl says "No such process") is fine: there is nothing to stop
      const why = firstLine(e);
      if (/no such process|could not find|not find service/i.test(why)) d.out(LABEL + " was not loaded.");
      else d.err("launchctl bootout gui/" + d.uid + "/" + LABEL + " did not work (" + why + "); removing the plist anyway. If Byx still runs:  launchctl bootout gui/$(id -u)/" + LABEL);
    }
  }
  try { fs.unlinkSync(p.plist); d.out("Removed " + p.plist); } catch (e) { d.err("Could not remove " + p.plist + ": " + firstLine(e)); return 1; }
  d.out("Your data folder, your authenticator and the log folder (" + p.logDir + ") are kept.");
  return 0;
}
