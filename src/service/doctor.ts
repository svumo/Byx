// node start.js --doctor on Linux: the checks for the server profile. It only reads and asks; it changes nothing (no file is written, nothing is started or enabled).
//   tailscale whois works as this user (Byx asks it who every request comes from; on Linux that needs  sudo tailscale set --operator=$USER)
//   claude / copilot / codex are found, on this shell's PATH and on the PATH the service runs with
//   the data folder belongs to this user and nobody else can read it
//   lingering is on (loginctl), so the user service runs without a login session and starts at boot
//   the unit is installed (and whether it is running)
//   the acl tools are there (setfacl: secure-file.js gives the data folder an owner-only default ACL with it)
//   the inotify limits are high enough for many CLIs and watchers (fs.inotify.max_user_instances >= 1024, max_user_watches >= 1048576; docs/linux.md has the sysctl file)
//   tmux 3.2 or newer is installed (the terminals run in it on the server profile, so a restart of Byx leaves them running)
//   systemd delegates the cpu, memory and pids controllers to this user's manager (needed later for per-terminal limits)
//
// node start.js --doctor on macOS (darwinChecks): the checks for the launchd agent. It also only reads and asks. Every program is run by its absolute path with an argument array
// (start.js's execFile: no shell, a scrubbed environment). It never runs sudo, never touches the Keychain (no  security  command: COMPLIANCE, "never opens credential stores"),
// never reads TCC.db (that needs Full Disk Access), and never reads a file inside a project. A fix that needs a command prints it for the person to run.
//   whois            the same check as Linux; the fix is the Tailscale app's sign-in, or  tailscale set --operator  for Homebrew's tailscaled
//   tailscale-path   which tailscale: the app (/Applications/Tailscale.app) or another one, and whether that one is new enough for  tailscale serve --bg
//   agent-*          claude / copilot / codex on the agent's PATH (launchd.ts servicePathDarwin)
//   agent-loaded     the plist exists, launchctl print gui/<uid>/com.byx.server says running, and the label is not disabled (launchctl print-disabled; Login Items)
//   gui-session      launchctl print gui/<uid> works: you are logged in at the console (the agent and Claude's Keychain login need it); when it does not,
//                    /usr/bin/stat -f %Su /dev/console names whoever else holds the console
//   tmux             tmux 3.2 or newer on the agent's PATH (Homebrew or MacPorts); without it terminals run directly
//   maxfiles         the plist's NumberOfFiles against kern.maxfilesperproc, and launchd's own default (launchctl limit maxfiles)
//   data             owner-only (as Linux), and no ACL allow entries (/bin/ls -led): an ACL allow entry bypasses the mode bits
//   log              ~/Library/Logs/byx is 700 and byx.log is 600 (the SETUP REQUIRED line carries the one-time token)
//   tcc              the projects root under ~/Documents, ~/Desktop, ~/Downloads, iCloud Drive or /Volumes (a warning without reading the folder), and the server's own
//                    result in <data>/startup-checks.json (written by server.js under the agent: what the launchd-run node could list)
//   node-pty         the darwin prebuild is there, spawn-helper is executable, and neither it nor pty.node carries the quarantine flag (/usr/bin/xattr -p)
//   rosetta          an x64 node running translated on Apple Silicon (sysctl.proc_translated)
//   sleep            pmset -g: the Mac sleeps, and Byx goes offline with it
import fs from "node:fs";
import path from "node:path";
import type { Env } from "../platform/types.ts";
import { servicePath, servicePaths, UNIT_NAME } from "./systemd.ts";
import { npmGlobalBin } from "./install.ts";
import { agentPaths, LABEL, maxFiles, servicePathDarwin } from "./launchd.ts";
import { STARTUP_CHECKS } from "./profile.ts";
import { MIN_VERSION, parseVersion, versionOk } from "../terminals/tmux.ts";

export interface Check { id: string; status: "ok" | "warn" | "fail"; text: string }

export interface DoctorDeps {
  env: Env;
  home: string;
  root: string;
  nodePath: string;
  dataDir: string;
  user: string;
  uid: number | null;
  execFile(file: string, args: string[]): Promise<{ stdout: string; stderr: string }>;
  /** the server's own lookup of each program (terminals.js), so "found here" means "found there" */
  findAgent(name: "claude" | "copilot" | "codex", env: Env): string | null;
  /** reads a small system file (/proc, /sys), or null; a test passes its own */
  readText?: (p: string) => string | null;
  /** is this a file? */
  isFile?: (p: string) => boolean;
  /** macOS: a file's mode and kind, or null when it is not there; a test passes its own (default fs.statSync) */
  stat?: (p: string) => FileInfo | null;
  /** macOS: the projects root the server uses (BYX_PROJECTS, config.json, else the platform default) */
  projects?: string;
  /** macOS: process.arch (which node-pty prebuild) */
  arch?: string;
}
export interface FileInfo { mode: number; dir: boolean; file: boolean }
const readText = (d: DoctorDeps, p: string): string | null => { if (d.readText) return d.readText(p); try { return fs.readFileSync(p, "utf8"); } catch { return null; } };
const isFile = (d: DoctorDeps, p: string): boolean => { if (d.isFile) return d.isFile(p); try { return fs.statSync(p).isFile(); } catch { return false; } };

export const INOTIFY_MIN = { max_user_instances: 1024, max_user_watches: 1048576 } as const;

function aclTools(d: DoctorDeps): Check {
  if (["/usr/bin/setfacl", "/bin/setfacl"].some((f) => isFile(d, f))) return { id: "acl", status: "ok", text: "acl tools installed (the data folder gets an owner-only default ACL)" };
  return { id: "acl", status: "warn", text: "The acl tools are not installed, so the data folder gets no owner-only default ACL (Byx's own files are still owner-only).  Fix:  sudo apt install acl" };
}

function inotify(d: DoctorDeps): Check {
  const low: string[] = [];
  for (const [k, min] of Object.entries(INOTIFY_MIN)) {
    const v = Number(String(readText(d, "/proc/sys/fs/inotify/" + k) || "").trim());
    if (!(v >= min)) low.push("fs.inotify." + k + " is " + (Number.isFinite(v) && v > 0 ? v : "unreadable") + " (want " + min + ")");
  }
  return low.length ? { id: "inotify", status: "warn", text: low.join(", ") + ". Many CLIs and watchers run out of these.  Fix: install /etc/sysctl.d/90-byx.conf from docs/linux.md, then  sudo sysctl --system" }
    : { id: "inotify", status: "ok", text: "inotify limits are high enough for many terminals" };
}

// The Server usage view's Pressure section reads /proc/pressure/{cpu,memory,io}. Kernels built without CONFIG_PSI, or booted with psi=0
// (some distributions switch it off by default), have no such files; the rest of the view works without them.
function psi(d: DoctorDeps): Check {
  if (readText(d, "/proc/pressure/cpu") !== null) return { id: "psi", status: "ok", text: "Pressure stall information is on (Server usage shows the Pressure section)" };
  return { id: "psi", status: "warn", text: "Pressure stall information is off (/proc/pressure/cpu cannot be read), so Server usage has no Pressure section; the rest of it works.  Fix: add psi=1 to the kernel command line and reboot (the kernel needs CONFIG_PSI). In a container the host decides" };
}

function cgroups(d: DoctorDeps): Check {
  if (d.uid === null) return { id: "cgroup", status: "warn", text: "cgroup delegation: not checked (no user id)" };
  const f = "/sys/fs/cgroup/user.slice/user-" + d.uid + ".slice/user@" + d.uid + ".service/cgroup.controllers", t = readText(d, f);
  if (t === null) return { id: "cgroup", status: "warn", text: "cgroup delegation: " + f + " cannot be read (no cgroup v2, or the user manager is not running; in a container this can be its limit)" };
  const have = t.trim().split(/\s+/), miss = ["cpu", "memory", "pids"].filter((c) => !have.includes(c));
  return miss.length ? { id: "cgroup", status: "warn", text: "systemd does not delegate " + miss.join(", ") + " to your user manager (it has: " + (have.join(" ") || "none") + "), so per-terminal limits will not work. See docs/linux.md (Delegate=)" }
    : { id: "cgroup", status: "ok", text: "cgroup delegation includes cpu, memory and pids" };
}
/** what start.js's tailscale check found */
export interface TailscaleSeen { state?: string; bin?: string; ip?: string }

const firstLine = (e: unknown): string => { const x = e as { stderr?: string; stdout?: string; message?: string; code?: string } | null; return String((x && (x.stderr || x.message || x.code)) || e).trim().split("\n")[0]!.slice(0, 140); };

async function whois(d: DoctorDeps, ts: TailscaleSeen, fixText?: string): Promise<Check> {
  const fix = fixText ?? "  Fix:  sudo tailscale set --operator=" + (d.user || "$USER");
  if (ts.state !== "ok" || !ts.bin) return { id: "whois", status: "warn", text: "tailscale whois: not checked (tailscale is not running and signed in, see above)" };
  if (!ts.ip) return { id: "whois", status: "warn", text: "tailscale whois: not checked (tailscale gave no address for this machine)" };
  try {
    const j = JSON.parse(String((await d.execFile(ts.bin, ["whois", "--json", ts.ip])).stdout)) as { UserProfile?: { LoginName?: string } } | null;
    if (j && j.UserProfile) return { id: "whois", status: "ok", text: "tailscale whois works as " + (d.user || "this user") + " (Byx can tell who is connecting)" };
    return { id: "whois", status: "warn", text: "tailscale whois gave no user for this machine, so Byx would refuse everyone." + fix };
  } catch (e) {
    return { id: "whois", status: "warn", text: "tailscale whois does not work as " + (d.user || "this user") + " (" + firstLine(e) + "), so Byx would refuse everyone." + fix };
  }
}

type PathFor = (o: { home: string; nodeDir: string; npmBin?: string | null }) => string;
// setIn: where a BYX_<NAME>_BIN would be read from; null on macOS (the plist holds only the settings install writes, so the hint is the link in ~/.local/bin)
async function agents(d: DoctorDeps, pathFor: PathFor = servicePath, setIn: string | null = "in ~/.config/byx/env"): Promise<Check[]> {
  const svcEnv: Env = { ...d.env, PATH: pathFor({ home: d.home, nodeDir: path.posix.dirname(d.nodePath), npmBin: await npmGlobalBin(d) }) };
  return (["claude", "copilot", "codex"] as const).map((name): Check => {
    const mine = d.findAgent(name, d.env), svc = d.findAgent(name, svcEnv), optional = name !== "claude" ? " (optional)" : "";
    if (svc) return { id: "agent-" + name, status: "ok", text: name + ": " + svc + " (the service finds it too)" };
    if (mine) return { id: "agent-" + name, status: "warn", text: name + ": " + mine + " is on your PATH but not on the service's (" + svcEnv.PATH + "). Put a link to it in ~/.local/bin" + (setIn ? ", or set BYX_" + name.toUpperCase() + "_BIN " + setIn : "") + "." };
    return { id: "agent-" + name, status: name === "claude" ? "warn" : "ok", text: name + ": not found" + optional };
  });
}

function dataDir(d: DoctorDeps): Check {
  let st: fs.Stats; try { st = fs.statSync(d.dataDir); } catch { return { id: "data", status: "warn", text: "Data folder " + d.dataDir + " does not exist yet (the server makes it, owner-only, when it starts)" }; }
  if (!st.isDirectory()) return { id: "data", status: "warn", text: "Data folder " + d.dataDir + " is not a folder" };
  if (d.uid !== null && st.uid !== d.uid) return { id: "data", status: "warn", text: "Data folder " + d.dataDir + " belongs to another user (uid " + st.uid + "), not to " + (d.user || "you") };
  const open = st.mode & 0o077;
  if (open) return { id: "data", status: "warn", text: "Data folder " + d.dataDir + " can be read by others (" + (st.mode & 0o777).toString(8) + "). Byx makes it owner-only when it starts; restart it." };
  return { id: "data", status: "ok", text: "Data folder " + d.dataDir + " is owner-only" };
}

async function linger(d: DoctorDeps): Promise<Check> {
  const fix = "  Fix:  sudo loginctl enable-linger " + (d.user || "$USER");
  if (!d.user) return { id: "linger", status: "warn", text: "Lingering: not checked (no user name)" };
  try {
    const out = String((await d.execFile("loginctl", ["show-user", d.user, "--property=Linger"])).stdout).trim();
    if (/^Linger=yes$/m.test(out)) return { id: "linger", status: "ok", text: "Lingering is on (the service runs without a login and starts at boot)" };
    return { id: "linger", status: "warn", text: "Lingering is off: the service stops when you log out and does not start at boot." + fix };
  } catch (e) { return { id: "linger", status: "warn", text: "Lingering: loginctl did not answer (" + firstLine(e) + ")." + fix }; }
}

async function unit(d: DoctorDeps): Promise<Check> {
  const p = servicePaths(d.env, d.home);
  if (!fs.existsSync(p.unit)) return { id: "unit", status: "warn", text: "The systemd unit is not installed (" + p.unit + "). Run  node start.js --install-service" };
  let state = "";
  try { state = String((await d.execFile("systemctl", ["--user", "is-active", UNIT_NAME])).stdout).trim(); }
  catch (e) { state = String((e as { stdout?: string }).stdout || "").trim() || "unknown"; }      // is-active exits non-zero when it is not running, and still prints the state
  return state === "active" ? { id: "unit", status: "ok", text: "The unit is installed and running (" + p.unit + ")" }
    : { id: "unit", status: "warn", text: "The unit is installed but not running (" + state.slice(0, 30) + "). Start it:  systemctl --user enable --now byx   then see why:  journalctl --user -u byx -e" };
}

async function tmuxCheck(d: DoctorDeps, bin: string | null = d.env.BYX_TMUX_BIN || "tmux", fix = "  Fix:  sudo apt install tmux"): Promise<Check> {
  if (String(d.env.BYX_TMUX || "") === "0") return { id: "tmux", status: "ok", text: "tmux: off (BYX_TMUX=0): terminals stop when Byx restarts" };
  if (!bin) return { id: "tmux", status: "warn", text: "tmux is not installed on the service's PATH, so terminals stop whenever Byx restarts." + fix };
  let out = "";
  try { out = String((await d.execFile(bin, ["-V"])).stdout); } catch (e) { return { id: "tmux", status: "warn", text: "tmux is not installed (" + firstLine(e) + "), so terminals stop whenever Byx restarts." + fix }; }
  const v = parseVersion(out);
  if (!v) return { id: "tmux", status: "warn", text: "tmux did not say its version (" + (out.trim().slice(0, 40) || "no answer") + "), so Byx will not use it." + fix };
  if (!versionOk(v)) return { id: "tmux", status: "warn", text: "tmux " + v.join(".") + " is older than " + MIN_VERSION.join(".") + ", so Byx will not use it and terminals stop whenever Byx restarts. Install a newer tmux" };
  return { id: "tmux", status: "ok", text: "tmux " + v.join(".") + " (terminals keep running when Byx restarts)" };
}

export async function linuxChecks(d: DoctorDeps, ts: TailscaleSeen): Promise<Check[]> {
  const [w, a, l, u, tx] = await Promise.all([whois(d, ts), agents(d), linger(d), unit(d), tmuxCheck(d)]);
  return [w, ...a, dataDir(d), aclTools(d), l, u, tx, inotify(d), cgroups(d), psi(d)];
}

// ---- macOS (the launchd agent). Programs by absolute path only.
export const MAC = { launchctl: "/bin/launchctl", sysctl: "/usr/sbin/sysctl", xattr: "/usr/bin/xattr", pmset: "/usr/bin/pmset", ls: "/bin/ls", stat: "/usr/bin/stat" } as const;
export const TAILSCALE_APP = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
/** The first tailscale release with the current  tailscale serve --bg --https=<port>  syntax. */
export const SERVE_MIN: readonly [number, number] = [1, 52];

const statOf = (d: DoctorDeps, p: string): FileInfo | null => {
  if (d.stat) return d.stat(p);
  try { const s = fs.statSync(p); return { mode: s.mode, dir: s.isDirectory(), file: s.isFile() }; } catch { return null; }
};
const out = async (d: DoctorDeps, file: string, args: string[]): Promise<{ ok: boolean; stdout: string; err?: unknown }> => {
  try { return { ok: true, stdout: String((await d.execFile(file, args)).stdout) }; }
  catch (e) { return { ok: false, stdout: String((e as { stdout?: string } | null)?.stdout || ""), err: e }; }
};
const darwinPath = async (d: DoctorDeps): Promise<string> => servicePathDarwin({ home: d.home, nodeDir: path.posix.dirname(d.nodePath), npmBin: await npmGlobalBin(d) });
const uidOf = (d: DoctorDeps): string | null => (d.uid === null ? null : String(d.uid));

/** "1.76.1-t…" → [1, 76]; null when it is not a version line. */
export function tailscaleVersion(s: string): [number, number] | null {
  const m = /^\s*(\d+)\.(\d+)(?:\.\d+)?\b/.exec(String(s || "")); return m ? [Number(m[1]), Number(m[2])] : null;
}

function whoisDarwin(d: DoctorDeps, ts: TailscaleSeen): Promise<Check> {
  const app = !!ts.bin && ts.bin === TAILSCALE_APP;
  return whois(d, ts, app ? "  Fix: open Tailscale.app and sign in (the app's CLI runs as you)"
    : "  Fix: open Tailscale.app and sign in; for Homebrew's tailscaled run  sudo tailscale set --operator=" + (d.user || "$USER"));
}

async function tailscalePath(d: DoctorDeps, ts: TailscaleSeen): Promise<Check> {
  if (!ts.bin || ts.state === "missing") return { id: "tailscale-path", status: "warn", text: "tailscale: not found. Install the Tailscale app (https://tailscale.com/download/mac) and sign in, or set TAILSCALE_BIN to its full path" };
  const appThere = isFile(d, TAILSCALE_APP);
  if (ts.bin === TAILSCALE_APP) return { id: "tailscale-path", status: "ok", text: "tailscale: the app's CLI (" + ts.bin + ")" };
  const v = tailscaleVersion((await out(d, ts.bin, ["version"])).stdout);
  const hint = appThere ? " The app is installed: set TAILSCALE_BIN=" + TAILSCALE_APP + " to use its CLI." : "";
  if (!v) return { id: "tailscale-path", status: "warn", text: "tailscale: " + ts.bin + " did not say its version, so Byx cannot tell whether  tailscale serve --bg  works with it." + hint };
  if (v[0] < SERVE_MIN[0] || (v[0] === SERVE_MIN[0] && v[1] < SERVE_MIN[1])) return { id: "tailscale-path", status: "warn", text: "tailscale: " + ts.bin + " is " + v.join(".") + ", older than " + SERVE_MIN.join(".") + ", which  tailscale serve --bg --https=...  needs. Update it (brew upgrade tailscale) or use the app." + hint };
  return { id: "tailscale-path", status: "ok", text: "tailscale: " + ts.bin + " (" + v.join(".") + ")" + (appThere ? "; the app is installed too" : "") };
}

async function agentLoaded(d: DoctorDeps): Promise<Check> {
  const p = agentPaths(d.home), uid = uidOf(d);
  if (!isFile(d, p.plist)) return { id: "agent-loaded", status: "warn", text: "The launchd agent is not installed (" + p.plist + "). Run  node start.js --install-service" };
  if (uid === null) return { id: "agent-loaded", status: "warn", text: "The agent is installed (" + p.plist + "); whether it runs was not checked (no user id)" };
  const dis = await out(d, MAC.launchctl, ["print-disabled", "gui/" + uid]);
  const esc = LABEL.replace(/\./g, "\\.");
  if (dis.ok && new RegExp('"' + esc + '"\\s*=>\\s*(disabled|true)\\b').test(dis.stdout))
    return { id: "agent-loaded", status: "warn", text: "The agent " + LABEL + " is turned off (launchctl print-disabled). Turn it on in System Settings, General, Login Items (Allow in the Background), then  launchctl bootstrap gui/$(id -u) " + p.plist };
  const pr = await out(d, MAC.launchctl, ["print", "gui/" + uid + "/" + LABEL]);
  if (!pr.ok) return { id: "agent-loaded", status: "warn", text: "The agent is installed but not loaded (" + firstLine(pr.err) + "). Load it:  launchctl bootstrap gui/$(id -u) " + p.plist + "  (and check System Settings, General, Login Items)" };
  const state = (/^\s*state = (\S+)/m.exec(pr.stdout) || [])[1] || "unknown", pid = (/^\s*pid = (\d+)/m.exec(pr.stdout) || [])[1];
  if (state === "running") return { id: "agent-loaded", status: "ok", text: "The agent is loaded and running" + (pid ? " (pid " + pid + ")" : "") };
  return { id: "agent-loaded", status: "warn", text: "The agent is loaded but not running (state = " + state.slice(0, 30) + "). See why:  tail -n 50 " + p.log + "   then  launchctl kickstart -k gui/$(id -u)/" + LABEL };
}

async function guiSession(d: DoctorDeps): Promise<Check> {
  const uid = uidOf(d);
  if (uid === null) return { id: "gui-session", status: "warn", text: "GUI login session: not checked (no user id)" };
  const r = await out(d, MAC.launchctl, ["print", "gui/" + uid]);
  if (r.ok) return { id: "gui-session", status: "ok", text: "A GUI login session is there (gui/" + uid + "): the agent can run and Claude Code can read its Keychain login" };
  const holder = (await out(d, MAC.stat, ["-f", "%Su", "/dev/console"])).stdout.trim().slice(0, 64);      // only reads; "root" or "loginwindow": nobody
  if (d.user && holder && !["root", "loginwindow", d.user].includes(holder)) return { id: "gui-session", status: "warn", text: holder + " is logged in at the console, not " + d.user + ": the agent and Claude's Keychain login need your own GUI session (log in as " + d.user + " with fast user switching, or turn on automatic login for " + d.user + ")" };
  return { id: "gui-session", status: "warn", text: "No one is logged in at the console: the agent and Claude's Keychain login need a GUI session (turn on automatic login, or log in and lock the screen)" };
}

async function tmuxDarwin(d: DoctorDeps): Promise<Check> {
  const svcPath = await darwinPath(d);
  const bin = d.env.BYX_TMUX_BIN || svcPath.split(":").map((dir) => path.posix.join(dir, "tmux")).find((f) => isFile(d, f)) || null;
  return tmuxCheck(d, bin, "  Fix:  brew install tmux  (or MacPorts:  sudo port install tmux); without it terminals run directly, outside tmux.");
}

async function maxfilesCheck(d: DoctorDeps): Promise<Check> {
  const p = agentPaths(d.home), [lim, sys] = await Promise.all([out(d, MAC.launchctl, ["limit", "maxfiles"]), out(d, MAC.sysctl, ["-n", "kern.maxfilesperproc"])]);
  const def = /maxfiles\s+(\S+)\s+(\S+)/.exec(lim.stdout), defText = def ? "launchd's default is " + def[1] + " (soft) / " + def[2] + " (hard)" : "launchd's default was not readable";
  const perProc = /^\s*\d+\s*$/.test(sys.stdout) ? Number(sys.stdout.trim()) : null;
  const plist = readText(d, p.plist);
  if (plist === null) return { id: "maxfiles", status: "ok", text: "Open files: the agent is not installed yet (" + defText + "; --install-service sets a higher limit)" };
  const m = /<key>NumberOfFiles<\/key><integer>(\d+)<\/integer>/.exec(plist), n = m ? Number(m[1]) : null, fix = "  Fix: run  node start.js --install-service  again, then  launchctl bootout gui/$(id -u)/" + LABEL + "  and  launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/" + LABEL + ".plist  (kickstart -k keeps the settings launchd already loaded)";
  if (n === null) return { id: "maxfiles", status: "warn", text: "Open files: the plist sets no NumberOfFiles, so the agent gets " + defText.replace(/^launchd's default is /, "launchd's default ") + "." + fix };
  if (perProc !== null && n > perProc) return { id: "maxfiles", status: "warn", text: "Open files: the plist asks for " + n + ", more than kern.maxfilesperproc (" + perProc + "), so launchd cannot set it." + fix };
  if (perProc !== null && n < maxFiles(String(perProc))) return { id: "maxfiles", status: "warn", text: "Open files: the plist sets " + n + ", lower than this Mac allows (" + maxFiles(String(perProc)) + ")." + fix };
  return { id: "maxfiles", status: "ok", text: "Open files: the plist sets " + n + (perProc !== null ? " (kern.maxfilesperproc " + perProc + ")" : "") + "; " + defText };
}

async function dataDarwin(d: DoctorDeps): Promise<Check> {
  const base = dataDir(d);
  if (base.status !== "ok") return base;
  const r = await out(d, MAC.ls, ["-led", d.dataDir]);
  if (!r.ok) return { ...base, text: base.text + " (its ACL could not be read: " + firstLine(r.err) + ")" };
  // the owner's own allow entry is secure-file.js's (it comes with an everyone-deny entry after it, so files made there later are owner-only): not a problem
  const mine = (l: string) => !!d.user && new RegExp("^\\s*\\d+:\\s+user:" + d.user.replace(/[.]/g, "\\.") + " (inherited )?allow ").test(l);
  const allow = r.stdout.split("\n").filter((l) => /^\s*\d+:\s.*\sallow\s/.test(l) && !mine(l));
  if (allow.length) return { id: "data", status: "warn", text: "Data folder " + d.dataDir + " has ACL allow entries (" + allow[0]!.trim().slice(0, 80) + (allow.length > 1 ? ", and " + (allow.length - 1) + " more" : "") + "), which let others in whatever the mode says. Restart Byx: it removes them (secure-file.js)" };
  return { ...base, text: base.text + ", with no ACL allow entries" };
}

function logCheck(d: DoctorDeps): Check {
  const p = agentPaths(d.home), dir = statOf(d, p.logDir), fix = "  Fix: run  node start.js --install-service  again (it makes them owner-only)";
  if (!dir) return { id: "log", status: "ok", text: "Log folder " + p.logDir + ": not there yet (--install-service makes it, owner-only)" };
  const bad: string[] = [];
  if (!dir.dir) bad.push(p.logDir + " is not a folder");
  else if ((dir.mode & 0o777) !== 0o700) bad.push(p.logDir + " is " + (dir.mode & 0o777).toString(8) + " (want 700)");
  const log = statOf(d, p.log);
  if (log && (log.mode & 0o777) !== 0o600) bad.push(p.log + " is " + (log.mode & 0o777).toString(8) + " (want 600: it holds the one-time setup address)");
  if (bad.length) return { id: "log", status: "warn", text: "Log: " + bad.join("; ") + "." + fix };
  return { id: "log", status: "ok", text: "Log: " + p.logDir + " is 700" + (log ? " and byx.log is 600" : " (no byx.log yet)") };
}

/** The folders macOS's privacy rules (TCC) protect from a launchd-run node: a prompt with a GUI session, a plain EPERM without one. */
export const tccProtected = (home: string): string[] => [...["Documents", "Desktop", "Downloads", path.posix.join("Library", "Mobile Documents")].map((n) => path.posix.join(home, n)), "/Volumes"];
const under = (p: string, dir: string): boolean => { const a = path.posix.normalize(p).replace(/\/+$/, "").toLowerCase(), b = dir.replace(/\/+$/, "").toLowerCase(); return a === b || a.startsWith(b + "/"); };

function tcc(d: DoctorDeps): Check {
  const root = d.projects || "", fix = " Move the repos to a folder such as ~/Developer and set BYX_PROJECTS, or grant only Files and Folders (Documents) to the node binary in System Settings, Privacy and Security. Never give node Full Disk Access.";
  const prot = root ? tccProtected(d.home).find((dir) => under(root, dir)) : undefined;
  const notes: string[] = []; let warn = false;
  if (prot) { warn = true; notes.push("The projects folder " + root + " is under " + prot + ", which macOS protects: the agent's node may be refused it (EPERM) or a prompt may wait at the console."); }
  type Seen = { ok?: boolean; code?: string; root?: string; at?: number };
  const raw = readText(d, path.join(d.dataDir, STARTUP_CHECKS));
  const seen = ((): Seen | null => { if (raw === null) return null; try { const j = JSON.parse(raw) as { projects?: Seen } | null; return j && j.projects && typeof j.projects === "object" ? j.projects : null; } catch { return null; } })();
  if (seen) {
    const when = typeof seen.at === "number" ? " (" + new Date(seen.at).toISOString().slice(0, 16).replace("T", " ") + " UTC)" : "", what = String(seen.root || "the projects folder").slice(0, 200);
    if (seen.ok === false) { warn = true; notes.push("At its last start" + when + " the agent could not list " + what + " (" + String(seen.code || "error").slice(0, 20) + ")" + (seen.code === "EPERM" ? ": macOS privacy settings deny it to the agent's node." : ".")); }
    else if (seen.ok === true) notes.push("At its last start" + when + " the agent could list " + what + ".");
  }
  if (warn) return { id: "tcc", status: "warn", text: notes.join(" ") + fix };
  return { id: "tcc", status: "ok", text: (root ? "The projects folder " + root + " is not in a folder macOS protects." : "No projects folder set.") + (notes.length ? " " + notes.join(" ") : "") };
}

async function nodePty(d: DoctorDeps): Promise<Check> {
  const arch = d.arch || process.arch, pkg = path.posix.join(d.root, "node_modules", "@lydell", "node-pty-darwin-" + arch), dir = path.posix.join(pkg, "prebuilds", "darwin-" + arch);
  const pty = path.posix.join(dir, "pty.node"), helper = path.posix.join(dir, "spawn-helper");
  if (!statOf(d, pkg)) return { id: "node-pty", status: "warn", text: "node-pty: the macOS prebuild @lydell/node-pty-darwin-" + arch + " is not installed, so terminals cannot start. Run  npm ci  in " + d.root };
  const h = statOf(d, helper), problems: string[] = [], fixes: string[] = [];
  if (!statOf(d, pty)) problems.push("pty.node is missing");
  if (!h) problems.push("spawn-helper is missing");
  else if (!(h.mode & 0o111)) { problems.push("spawn-helper is not executable"); fixes.push("chmod +x '" + helper + "'"); }
  const flagged: string[] = [];
  for (const f of [pty, helper]) {
    if (!statOf(d, f)) continue;
    const r = await out(d, MAC.xattr, ["-p", "com.apple.quarantine", f]);      // exit 1: no such attribute, which is what we want
    if (r.ok) flagged.push(path.posix.basename(f));
  }
  if (flagged.length) { problems.push(flagged.join(" and ") + (flagged.length > 1 ? " carry" : " carries") + " the quarantine flag (Gatekeeper blocks spawn-helper: \"posix_spawnp failed\")"); fixes.unshift("xattr -dr com.apple.quarantine '" + path.posix.join(d.root, "node_modules") + "'"); }
  if (problems.length) return { id: "node-pty", status: "warn", text: "node-pty: " + problems.join("; ") + "." + (fixes.length ? "  Fix (run these yourself):  " + fixes.join("   ") : "  Fix: run  npm ci  again") + ". Clone Byx with git rather than downloading a zip in a browser." };
  return { id: "node-pty", status: "ok", text: "node-pty: the darwin-" + arch + " prebuild is there, spawn-helper is executable, no quarantine flag" };
}

async function rosetta(d: DoctorDeps): Promise<Check> {
  const r = await out(d, MAC.sysctl, ["-n", "sysctl.proc_translated"]);      // Intel Macs have no such name: an error, which is fine
  if (r.ok && r.stdout.trim() === "1") return { id: "rosetta", status: "warn", text: "This node is an x64 build running under Rosetta on Apple Silicon: it works, but slower. Install the arm64 Node (https://nodejs.org), then  npm ci  again" };
  return { id: "rosetta", status: "ok", text: "node runs natively (" + (d.arch || process.arch) + ")" };
}

async function sleepCheck(d: DoctorDeps): Promise<Check> {
  const r = await out(d, MAC.pmset, ["-g"]);
  if (!r.ok) return { id: "sleep", status: "warn", text: "Sleep settings: pmset did not answer (" + firstLine(r.err) + ")" };
  const m = /^\s*sleep\s+(\d+)/m.exec(r.stdout);
  if (!m) return { id: "sleep", status: "warn", text: "Sleep settings: pmset -g shows no sleep line" };
  if (Number(m[1]) > 0) return { id: "sleep", status: "warn", text: "The Mac sleeps after " + m[1] + " min and Byx goes offline: System Settings, Energy, prevent automatic sleeping" };
  return { id: "sleep", status: "ok", text: "The Mac does not sleep on its own (pmset sleep 0)" };
}

export async function darwinChecks(d: DoctorDeps, ts: TailscaleSeen): Promise<Check[]> {
  const [w, tp, a, al, g, tx, mf, dd, np, ro, sl] = await Promise.all([whoisDarwin(d, ts), tailscalePath(d, ts), agents(d, servicePathDarwin, null), agentLoaded(d), guiSession(d), tmuxDarwin(d),
    maxfilesCheck(d), dataDarwin(d), nodePty(d), rosetta(d), sleepCheck(d)]);
  return [w, tp, ...a, al, g, tx, mf, dd, logCheck(d), tcc(d), np, ro, sl];
}
