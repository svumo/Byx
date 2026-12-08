// The Linux server profile: the text of Byx's systemd user unit and of its environment file. Pure functions (no file system, no programs run), so a test can read the exact text.
// install.ts writes them (through secure-file.js), start.js --install-service calls it. Nothing here ever runs sudo or systemctl.
import path from "node:path";
import type { Env } from "../platform/types.ts";

export const UNIT_NAME = "byx.service";
/** The slice the terminals' tmux server runs in (src/terminals/tmux.ts): outside byx.service, so a restart of the service leaves the terminals running. */
export const SLICE_NAME = "byx-terminals.slice";

export interface ServicePaths {
  /** ~/.config/systemd/user (or $XDG_CONFIG_HOME/systemd/user) */
  unitDir: string;
  /** <unitDir>/byx.service */
  unit: string;
  /** ~/.config/byx */
  configDir: string;
  /** ~/.config/byx/env: the server's settings, owner-only */
  envFile: string;
}

/** $XDG_CONFIG_HOME when it is set and absolute, else ~/.config (where systemd --user looks for units). */
export function configHome(env: Env, home: string): string {
  const x = String(env.XDG_CONFIG_HOME || "");
  return x && path.posix.isAbsolute(x) ? x : path.posix.join(home, ".config");
}

/** <unitDir>/byx-terminals.slice */
export const slicePath = (p: ServicePaths): string => path.posix.join(p.unitDir, SLICE_NAME);

export function servicePaths(env: Env, home: string): ServicePaths {
  const c = configHome(env, home), unitDir = path.posix.join(c, "systemd", "user"), configDir = path.posix.join(c, "byx");
  return { unitDir, unit: path.posix.join(unitDir, UNIT_NAME), configDir, envFile: path.posix.join(configDir, "env") };
}

/** The PATH the service runs with: ~/.local/bin (the claude installer), the npm global bin (npm i -g), the folder node is in, then the system folders. No duplicates, nothing empty. */
export function servicePath(o: { home: string; nodeDir: string; npmBin?: string | null }): string {
  const dirs = [path.posix.join(o.home, ".local", "bin"), o.npmBin || "", o.nodeDir, "/usr/local/sbin", "/usr/local/bin", "/usr/sbin", "/usr/bin", "/sbin", "/bin"];
  return [...new Set(dirs.filter(Boolean))].join(":");
}

const noBreak = (what: string, v: string): string => {
  if (/[\r\n\0]/.test(v)) throw new Error(what + " has a line break in it, so it cannot go in a systemd file");
  return v;
};
// systemd expands %x specifiers in most settings: a literal % is written %%.
const pct = (v: string): string => v.replace(/%/g, "%%");
// One word of a command line (ExecStart=): quoted when it holds anything but plain path characters; $ is written $$ so it is never read as a variable.
export function execWord(v: string): string {
  noBreak("a path", v);
  const s = pct(v).replace(/\$/g, "$$$$");
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : '"' + s.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
}
// One Environment= assignment, always quoted.
const envAssign = (k: string, v: string): string => '"' + k + "=" + pct(noBreak(k, v)).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';

export interface UnitInput {
  /** process.execPath: the node that runs Byx */
  node: string;
  /** the checkout folder (server/ is in it) */
  root: string;
  /** the environment file (servicePaths().envFile) */
  envFile: string;
  /** servicePath() */
  path: string;
  /** node arguments before server.js (prestrip.js engineArgs(): the V8 size flags, --require server/ts-hook.js); none when unset */
  nodeArgs?: string[];
}

/** The unit: server.js under node, restarted always (2 s apart, at most 10 starts a minute), owner-only files (UMask), the whole control group stopped together, 65536 open files,
 *  TERM/COLORTERM/LANG for the terminals. The home folder stays writable: the agents work in it. */
export function unitText(i: UnitInput): string {
  for (const k of ["node", "root", "envFile"] as const) if (!i[k] || !path.isAbsolute(i[k])) throw new Error("the unit needs an absolute " + k);
  if (!i.path) throw new Error("the unit needs a PATH");
  return [
    "# Byx: written by  npm run install-service. Run that again after changing the settings; npm run uninstall-service removes it.",
    "[Unit]",
    "Description=Byx (a web remote control for your own Claude Code terminals)",
    "After=network-online.target",
    "StartLimitIntervalSec=60",
    "StartLimitBurst=10",
    "",
    "[Service]",
    "Type=simple",
    "WorkingDirectory=" + pct(noBreak("the repo folder", i.root)),
    "ExecStart=" + [i.node, ...(i.nodeArgs || []), path.posix.join(i.root, "server", "server.js")].map(execWord).join(" "),
    "EnvironmentFile=" + pct(noBreak("the environment file", i.envFile)),
    "Environment=" + envAssign("PATH", i.path),
    "Environment=" + envAssign("LANG", "C.UTF-8"),
    "Environment=" + envAssign("TERM", "xterm-256color"),      // what the terminals' programs see: colours, and the same answers on every start
    "Environment=" + envAssign("COLORTERM", "truecolor"),
    "Environment=" + envAssign("BYX_PROFILE", "server"),      // the server profile: terminals run under tmux (when tmux 3.2+ is there), in byx-terminals.slice
    "Restart=always",
    "RestartSec=2",
    "UMask=0077",
    "KillMode=control-group",
    "TimeoutStopSec=15",
    "LimitNOFILE=65536",      // many terminals, each with its CLI, MCP servers and watchers: the default 1024 open files runs out
    "NoNewPrivileges=yes",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

/** The slice of the terminals: the tmux server Byx starts (systemd-run --user --scope --slice=byx-terminals.slice) and every agent in it. Its memory is capped together
 *  (MemoryHigh slows it down and reclaims first, MemoryMax is the hard stop), so a runaway agent cannot take the whole machine; byx.service itself is not in it. */
export function sliceText(o: { memoryHigh?: string; memoryMax?: string } = {}): string {
  const size = (v: string | undefined, d: string) => { const s = String(v || "").trim(); return /^(?:\d{1,3}%|\d{1,6}[KMGT]?|infinity)$/.test(s) ? s : d; };
  return [
    "# Byx terminals: written by  npm run install-service. The tmux server Byx starts for its terminals runs here, outside byx.service,",
    "# so  systemctl --user restart byx  leaves them running. BYX_TERMINALS_MEMORY_HIGH / _MAX change the limits (then run --install-service again).",
    "[Unit]",
    "Description=Byx terminals (the agents Byx runs, in tmux)",
    "",
    "[Slice]",
    "MemoryAccounting=yes",
    "MemoryHigh=" + size(o.memoryHigh, "75%"),
    "MemoryMax=" + size(o.memoryMax, "85%"),
    "TasksAccounting=yes",
    "",
  ].join("\n");
}

/** The environment file (KEY="value" lines). Only names Byx reads, never a secret: the allowed login(s), the port, the data folder and the optional settings. */
export function envFileText(vars: Record<string, string | undefined>): string {
  const lines = ["# Byx's settings for the systemd service (npm run install-service writes this file, owner-only). No secret is kept here."];
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined || v === "") continue;
    if (!/^[A-Z][A-Z0-9_]*$/.test(k)) throw new Error("not a variable name: " + k.slice(0, 40));
    lines.push(k + '="' + noBreak(k, v).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\$/g, "\\$") + '"');
  }
  return lines.join("\n") + "\n";
}

// A word for the person's shell: as it is when it is plain, else in single quotes.
export const shellWord = (v: string): string => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(v) ? v : "'" + v.replace(/'/g, "'\\''") + "'");

/** What the person runs next, in order. Byx never runs sudo itself. */
export function nextSteps(o: { port: number; httpsPort: number; root: string }): string[] {
  return [
    "systemctl --user daemon-reload",
    "systemctl --user enable --now byx",
    "sudo loginctl enable-linger $USER          # keeps Byx running after you log out, and starts it at boot",
    "journalctl --user -u byx -f                 # the log; look for the SETUP REQUIRED line",
    "node " + shellWord(path.posix.join(o.root, "server", "start.js")) + " --enrol   # set up the authenticator from this terminal (no browser needed)",
    "sudo tailscale set --operator=$USER         # lets Byx (running as you) ask tailscale who is connecting",
    "tailscale serve --bg --https=" + o.httpsPort + " http://127.0.0.1:" + o.port,
  ];
}
