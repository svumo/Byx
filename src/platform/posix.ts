// Linux, macOS and other Unix-likes: what they share. linux.ts adds what only Linux has and darwin.ts what only macOS has; another Unix-like uses this as it is.
import cp from "node:child_process";
import path from "node:path";
import os from "node:os";
import childEnv from "../../server/child-env.js";
import type { Env, Platform, PlatformName, StartTimeReader } from "./types.ts";

const { scrubEnv } = childEnv;
const envOf = (env?: Env): Env => env || process.env;

// No reader of a process creation time: every live pid is taken as the session file's own (the same answer as before this layer existed).
export const noStartTime: StartTimeReader = { sync: () => null, async: () => Promise.resolve(null), tolerance: 0 };

// One SIGTERM to the process itself.
function killTree(pid: number): Promise<boolean> {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return Promise.resolve(false);
  try { process.kill(pid, "SIGTERM"); return Promise.resolve(true); } catch { return Promise.resolve(false); }
}

// pkill -f matches the folder against every command line ("--" so a folder that starts with "-" is not read as an option).
function killProfileHolders(dir: string): Promise<void> {
  return new Promise((resolve) => { cp.execFile("pkill", ["-f", "--", dir], { timeout: 10000, env: scrubEnv(process.env) }, () => resolve()); });
}

export function makePosix(name: PlatformName, over: Partial<Platform> = {}): Platform {
  return {
    name,
    foldsCase: name === "darwin",
    canOpenUrl: false,
    eol: "\n",
    dirLinkType: "dir",
    procStartTime: noStartTime,
    killTree,
    killPtyGroup: () => Promise.resolve(false),      // linux.ts and darwin.ts have their own; another Unix-like keeps node-pty's kill() alone
    killPtyGroupSync: () => false,
    conptyMode: () => null,
    binaryNames: (n) => [n],
    chromeCandidates: () => ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
    chromeArgs: () => [],
    chromeUserDataDir: () => null,
    chromeProfileBase: (env) => { const e = envOf(env); return e.LOCALAPPDATA ? path.join(e.LOCALAPPDATA, "byx", "chrome-profiles") : path.join(os.homedir(), ".byx", "chrome-profiles"); },      // as before this layer: LOCALAPPDATA when set
    killProfileHolders,
    homeDir: (env) => { const e = envOf(env); return e.HOME || e.USERPROFILE || ""; },
    tailscaleBin: (env) => envOf(env).TAILSCALE_BIN || "tailscale",
    sshBin: (env) => envOf(env).BYX_SSH_BIN || "ssh",
    openUrl: () => Promise.resolve(false),
    ...over,
  };
}

export default makePosix("posix");
