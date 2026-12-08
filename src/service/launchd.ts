// The macOS server profile: the text of Byx's launchd user agent (com.byx.server), the counterpart of systemd.ts. Pure functions (no file system, no programs run),
// so a test can read the exact text. install.ts writes the plist (through secure-file.js); nothing here runs launchctl or sudo.
//   - The agent runs in the gui/<uid> domain (~/Library/LaunchAgents): only a GUI login session has the unlocked login Keychain that Claude Code and Copilot keep their logins in.
//   - The settings live in the plist's EnvironmentVariables. launchd has no EnvironmentFile, and a second file would be a second format to get wrong.
//   - AbandonProcessGroup is left out on purpose: when the job stops, launchd signals the job's process group, which holds node and its plain children (headless Chrome,
//     git, ssh, tailscale whois). The tmux server has its own session and group (daemon() calls setsid()), and direct node-pty terminals are sessions of their own (forkpty),
//     so the group kill does not reach them; setting AbandonProcessGroup would only leak Chrome.
import path from "node:path";

export const LABEL = "com.byx.server";

export interface AgentPaths {
  /** ~/Library/LaunchAgents */
  agentDir: string;
  /** ~/Library/LaunchAgents/com.byx.server.plist */
  plist: string;
  /** ~/Library/Logs/byx: owner-only */
  logDir: string;
  /** ~/Library/Logs/byx/byx.log: the server's stdout and stderr, owner-only (the SETUP REQUIRED line carries the one-time token) */
  log: string;
}

export function agentPaths(home: string): AgentPaths {
  const agentDir = path.posix.join(home, "Library", "LaunchAgents"), logDir = path.posix.join(home, "Library", "Logs", "byx");
  return { agentDir, plist: path.posix.join(agentDir, LABEL + ".plist"), logDir, log: path.posix.join(logDir, "byx.log") };
}

/** The PATH the agent runs with: ~/.local/bin (the claude installer), the npm global bin, the folder node is in, both Homebrew prefixes (arm64 and Intel), MacPorts, then the system. */
export function servicePathDarwin(o: { home: string; nodeDir: string; npmBin?: string | null }): string {
  const dirs = [path.posix.join(o.home, ".local", "bin"), o.npmBin || "", o.nodeDir, "/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin", "/opt/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
  return [...new Set(dirs.filter(Boolean))].join(":");
}

/** The open-files limit for the plist: min(65536, kern.maxfilesperproc). A value above maxfilesperproc makes setrlimit fail, and launchd's own default soft limit is 256.
 *  No readable answer from sysctl: 10240 (macOS's OPEN_MAX, under every default maxfilesperproc). */
export const MAX_FILES = 65536, MAX_FILES_FALLBACK = 10240;
export function maxFiles(sysctlOut: string | null | undefined): number {
  const s = String(sysctlOut ?? "").trim(), n = /^\d{1,10}$/.test(s) ? Number(s) : NaN;
  return Number.isSafeInteger(n) && n >= 256 ? Math.min(MAX_FILES, n) : MAX_FILES_FALLBACK;
}

// Every string in the plist: control characters other than tab are refused (the counterpart of systemd.ts's noBreak), then XML-escaped.
const clean = (what: string, v: string): string => {
  if (/[\x00-\x08\x0a-\x1f\x7f]/.test(v)) throw new Error(what + " has a line break or a control character in it, so it cannot go in the launchd plist");
  return v;
};
export const xmlEscape = (v: string): string => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
const str = (what: string, v: string): string => "<string>" + xmlEscape(clean(what, v)) + "</string>";
const key = (k: string): string => "<key>" + xmlEscape(k) + "</key>";

export interface PlistInput {
  /** process.execPath: the node that runs Byx */
  node: string;
  /** the checkout folder (server/ is in it) */
  root: string;
  /** the home folder (HOME for the agent) */
  home: string;
  /** the login shell (os.userInfo().shell, normally /bin/zsh) */
  loginShell: string;
  /** servicePathDarwin() */
  path: string;
  /** the log file (agentPaths().log) */
  log: string;
  /** maxFiles() */
  maxFiles: number;
  /** BYX_ALLOWED, PORT, BYX_DATA and the optional settings (empty ones are left out). Never a secret. */
  vars: Record<string, string | undefined>;
  /** node arguments before server.js (prestrip.js engineArgs()); none when unset */
  nodeArgs?: string[];
}

/** The plist: server.js under node, started at load and kept alive (5 s apart), owner-only files (Umask 077), not throttled as a background job, 15 s to stop,
 *  the open-files limit, TERM/COLORTERM/LANG for the terminals, and stdout and stderr in the owner-only log. */
export function plistText(i: PlistInput): string {
  for (const k of ["node", "root", "home", "loginShell", "log"] as const) if (!i[k] || !path.isAbsolute(i[k])) throw new Error("the plist needs an absolute " + k);
  if (!i.path) throw new Error("the plist needs a PATH");
  if (!Number.isSafeInteger(i.maxFiles) || i.maxFiles < 1) throw new Error("the plist needs a whole number of open files");
  const env: [string, string][] = [["PATH", i.path], ["HOME", i.home], ["SHELL", i.loginShell], ["LANG", "en_US.UTF-8"], ["TERM", "xterm-256color"], ["COLORTERM", "truecolor"], ["BYX_PROFILE", "server"]];
  for (const [k, v] of Object.entries(i.vars)) {
    if (v === undefined || v === "") continue;
    if (!/^[A-Z][A-Z0-9_]*$/.test(k)) throw new Error("not a variable name: " + k.slice(0, 40));
    if (env.some(([n]) => n === k)) throw new Error(k + " is set by the plist itself");
    env.push([k, v]);
  }
  const limit = (name: string) => ["  " + key(name), "  <dict>", "    " + key("NumberOfFiles") + "<integer>" + i.maxFiles + "</integer>", "  </dict>"];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    "<!-- Byx: written by npm run install-service. Run that again after changing a setting, then launchctl bootout gui/UID/" + LABEL + " and launchctl bootstrap gui/UID with this file (launchd reads it only then). npm run uninstall-service removes it. -->",
    '<plist version="1.0">',
    "<dict>",
    "  " + key("Label") + str("the label", LABEL),
    "  " + key("ProgramArguments"),
    "  <array>",
    "    " + str("the node path", i.node),
    ...(i.nodeArgs || []).map((a) => "    " + str("a node argument", a)),
    "    " + str("the repo folder", path.posix.join(i.root, "server", "server.js")),
    "  </array>",
    "  " + key("WorkingDirectory") + str("the repo folder", i.root),
    "  " + key("EnvironmentVariables"),
    "  <dict>",
    ...env.map(([k, v]) => "    " + key(k) + str(k, v)),
    "  </dict>",
    "  " + key("RunAtLoad") + "<true/>",
    "  " + key("KeepAlive") + "<true/>",
    "  " + key("ThrottleInterval") + "<integer>5</integer>",
    "  " + key("ProcessType") + "<string>Interactive</string>",      // no App Nap and no background throttling of CPU and I/O: the terminals are interactive
    "  " + key("Umask") + "<integer>63</integer>",                    // 077, the counterpart of UMask=0077: a child forked before server.js sets its own umask is owner-only too
    "  " + key("ExitTimeOut") + "<integer>15</integer>",              // TimeoutStopSec=15
    ...limit("SoftResourceLimits"),
    ...limit("HardResourceLimits"),
    "  " + key("StandardOutPath") + str("the log file", i.log),
    "  " + key("StandardErrorPath") + str("the log file", i.log),
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

/** What the person runs next, in order. Byx never runs launchctl bootstrap or sudo itself. */
export function nextStepsDarwin(o: { port: number; httpsPort: number; root: string; loaded: boolean }): string[] {
  const word = (v: string): string => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(v) ? v : "'" + v.replace(/'/g, "'\\''") + "'");
  return [
    ...(o.loaded ? ["launchctl bootout gui/$(id -u)/" + LABEL + "      # only when updating an install that is loaded: unload the older copy first"] : []),
    "launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/" + LABEL + ".plist",
    "launchctl print gui/$(id -u)/" + LABEL + "        # look for  state = running",
    "tail -f ~/Library/Logs/byx/byx.log                 # the log; look for the SETUP REQUIRED line",
    "node " + word(path.posix.join(o.root, "server", "start.js")) + " --enrol   # set up the authenticator from this terminal (no browser needed)",
    "tailscale serve --bg --https=" + o.httpsPort + " http://127.0.0.1:" + o.port,
  ];
}
