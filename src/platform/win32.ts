// Windows. Every program is started with execFile and an argument array (no shell), with a scrubbed environment (child-env.js).
import cp from "node:child_process";
import path from "node:path";
import os from "node:os";
import childEnv from "../../server/child-env.js";
import type { ConptyMode, Env, Platform, StartTimeReader } from "./types.ts";

const { scrubEnv } = childEnv;
const envOf = (env?: Env): Env => env || process.env;

// Process creation time as a FILETIME string (100 ns ticks since 1601), or null when it cannot be read (no access, the process is gone).
const PS_ARGS = (pid: number): string[] => ["-NoProfile", "-NonInteractive", "-Command", "try { [Console]::Out.Write([System.Diagnostics.Process]::GetProcessById(" + (pid | 0) + ").StartTime.ToFileTimeUtc()) } catch { }"];
const filetime = (s: unknown): string | null => { const v = String(s || "").trim(); return /^\d{15,20}$/.test(v) ? v : null; };
/** timeoutMs: how long one PowerShell read may take (the app's is 8 s; a test that checks the reader itself, not its speed, gives more). */
export const startTimeReader = (timeoutMs = 8000): StartTimeReader => ({
  sync(pid) { try { return filetime(cp.execFileSync("powershell.exe", PS_ARGS(pid), { encoding: "utf8", windowsHide: true, timeout: timeoutMs, env: scrubEnv(process.env) })); } catch { return null; } },
  async(pid) { return new Promise((resolve) => { try { cp.execFile("powershell.exe", PS_ARGS(pid), { encoding: "utf8", windowsHide: true, timeout: timeoutMs, env: scrubEnv(process.env) }, (err, out) => resolve(err ? null : filetime(out))); } catch { resolve(null); } }); },
  tolerance: 20000000,      // 2 s of 100 ns ticks: the same process, whatever rounding sits between Claude Code's reader and this one
});
const procStartTime = startTimeReader();

// taskkill /T /F: the process and every process it started. The full path, so a planted taskkill.exe on PATH is never the one run.
function killTree(pid: number, o: { env?: Env } = {}): Promise<boolean> {
  return new Promise((resolve) => {
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return resolve(false);
    cp.execFile(path.join(envOf(o.env).SystemRoot || "C:\\Windows", "System32", "taskkill.exe"), ["/PID", String(pid), "/T", "/F"], { windowsHide: true, env: scrubEnv(process.env) }, (err) => resolve(!err));
  });
}

// The profile folder is passed through the environment (QPROF), never put into the command.
function killProfileHolders(dir: string): Promise<void> {
  return new Promise((resolve) => {
    const env = { ...scrubEnv(process.env), QPROF: dir };
    cp.execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:QPROF) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"], { env, windowsHide: true, timeout: 15000 }, () => resolve());
  });
}

// The inbox ConPTY passes Shift/Ctrl/Alt+Enter through byte for byte on build 26300 (.scratch B4); older Windows 11 builds have an older one, so the gate is 24H2
// (build 26100), not "Windows 11" (build choice). Before it: the conpty.dll node-pty ships, whose 3 s start-up wait pty-runner.ts cuts short (conpty.ts).
// An os.release() that cannot be read gets the DLL: it works on every build.
export const INBOX_CONPTY_BUILD = 26100;
export function conptyFor(setting: string | undefined, release: string): ConptyMode {
  const v = String(setting || "").trim().toLowerCase();
  if (v === "inbox" || v === "dll") return v;
  const m = /^10\.0\.(\d+)/.exec(String(release || ""));
  return m && Number(m[1]) >= INBOX_CONPTY_BUILD ? "inbox" : "dll";
}

const win32: Platform = {
  name: "win32",
  foldsCase: true,
  canOpenUrl: true,
  eol: "\r\n",
  dirLinkType: "junction",
  procStartTime,
  killTree,
  killPtyGroup: () => Promise.resolve(false),      // ConPTY closes the whole tree of a terminal itself
  killPtyGroupSync: () => false,
  conptyMode: (env) => conptyFor(envOf(env).BYX_CONPTY, os.release()),
  binaryNames: (name, o = {}) => (o.shims ? [name + ".exe", name + ".cmd", name + ".bat"] : [name + ".exe"]),
  chromeCandidates: () => ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"],
  chromeArgs: () => [],
  chromeUserDataDir: (env) => { const e = envOf(env); return e.LOCALAPPDATA ? path.join(e.LOCALAPPDATA, "Google", "Chrome", "User Data") : null; },
  chromeProfileBase: (env) => { const e = envOf(env); return e.LOCALAPPDATA ? path.join(e.LOCALAPPDATA, "byx", "chrome-profiles") : path.join(os.homedir(), ".byx", "chrome-profiles"); },
  killProfileHolders,
  homeDir: (env) => { const e = envOf(env); return e.USERPROFILE || e.HOME || ""; },
  tailscaleBin: (env) => envOf(env).TAILSCALE_BIN || "C:\\Program Files\\Tailscale\\tailscale.exe",
  sshBin: (env) => envOf(env).BYX_SSH_BIN || "C:\\Windows\\System32\\OpenSSH\\ssh.exe",
  async openUrl(url, o) {
    try { await o.execFile(path.join(envOf(o.env).SystemRoot || "C:\\Windows", "explorer.exe"), [url]); } catch { /* explorer reports 1 even on success */ }
    return true;
  },
};

export default win32;
