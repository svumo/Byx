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
import fs from "node:fs";
import path from "node:path";
import type { Env } from "../platform/types.ts";
import { servicePath, servicePaths, UNIT_NAME } from "./systemd.ts";
import { npmGlobalBin } from "./install.ts";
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
}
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

async function whois(d: DoctorDeps, ts: TailscaleSeen): Promise<Check> {
  const fix = "  Fix:  sudo tailscale set --operator=" + (d.user || "$USER");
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

async function agents(d: DoctorDeps): Promise<Check[]> {
  const svcEnv: Env = { ...d.env, PATH: servicePath({ home: d.home, nodeDir: path.posix.dirname(d.nodePath), npmBin: await npmGlobalBin(d) }) };
  return (["claude", "copilot", "codex"] as const).map((name): Check => {
    const mine = d.findAgent(name, d.env), svc = d.findAgent(name, svcEnv), optional = name !== "claude" ? " (optional)" : "";
    if (svc) return { id: "agent-" + name, status: "ok", text: name + ": " + svc + " (the service finds it too)" };
    if (mine) return { id: "agent-" + name, status: "warn", text: name + ": " + mine + " is on your PATH but not on the service's (" + svcEnv.PATH + "). Put a link to it in ~/.local/bin, or set BYX_" + name.toUpperCase() + "_BIN in ~/.config/byx/env." };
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

async function tmuxCheck(d: DoctorDeps): Promise<Check> {
  const fix = "  Fix:  sudo apt install tmux";
  if (String(d.env.BYX_TMUX || "") === "0") return { id: "tmux", status: "ok", text: "tmux: off (BYX_TMUX=0): terminals stop when Byx restarts" };
  let out = "";
  try { out = String((await d.execFile(d.env.BYX_TMUX_BIN || "tmux", ["-V"])).stdout); } catch (e) { return { id: "tmux", status: "warn", text: "tmux is not installed (" + firstLine(e) + "), so terminals stop whenever Byx restarts." + fix }; }
  const v = parseVersion(out);
  if (!v) return { id: "tmux", status: "warn", text: "tmux did not say its version (" + (out.trim().slice(0, 40) || "no answer") + "), so Byx will not use it." + fix };
  if (!versionOk(v)) return { id: "tmux", status: "warn", text: "tmux " + v.join(".") + " is older than " + MIN_VERSION.join(".") + ", so Byx will not use it and terminals stop whenever Byx restarts. Install a newer tmux" };
  return { id: "tmux", status: "ok", text: "tmux " + v.join(".") + " (terminals keep running when Byx restarts)" };
}

export async function linuxChecks(d: DoctorDeps, ts: TailscaleSeen): Promise<Check[]> {
  const [w, a, l, u, tx] = await Promise.all([whois(d, ts), agents(d), linger(d), unit(d), tmuxCheck(d)]);
  return [w, ...a, dataDir(d), aclTools(d), l, u, tx, inotify(d), cgroups(d)];
}
