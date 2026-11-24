// node start.js --doctor on Linux: the checks for the server profile. It only reads and asks; it changes nothing (no file is written, nothing is started or enabled).
//   tailscale whois works as this user (Byx asks it who every request comes from; on Linux that needs  sudo tailscale set --operator=$USER)
//   claude / copilot / codex are found, on this shell's PATH and on the PATH the service runs with
//   the data folder belongs to this user and nobody else can read it
//   lingering is on (loginctl), so the user service runs without a login session and starts at boot
//   the unit is installed (and whether it is running)
import fs from "node:fs";
import path from "node:path";
import type { Env } from "../platform/types.ts";
import { servicePath, servicePaths, UNIT_NAME } from "./systemd.ts";
import { npmGlobalBin } from "./install.ts";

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

export async function linuxChecks(d: DoctorDeps, ts: TailscaleSeen): Promise<Check[]> {
  const [w, a, l, u] = await Promise.all([whois(d, ts), agents(d), linger(d), unit(d)]);
  return [w, ...a, dataDir(d), l, u];
}
