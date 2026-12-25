// The one interface every operating system implements (win32.ts, posix.ts, linux.ts, darwin.ts). index.ts picks the one for this machine.
// Keep it small: a member belongs here only when the code would otherwise branch on process.platform.

import type { SysReader } from "../sysstats/types.ts";

/** A process environment, as process.env or a test's fake. */
export type Env = Record<string, string | undefined>;

/** Runs a program with an argument array (never a shell) and resolves when it ends. start.js passes its own, so tests can see the call. */
export type ExecFileAsync = (file: string, args: string[]) => Promise<unknown>;

/** What a StartTimeReader answers for a live pid that belongs to another user: it cannot be the session in our own config folder, so the file is stale. */
export const OTHER_USER = "other-user";

/** The creation time of a live process, as the string the Claude Code session file stores in `procStart`, OTHER_USER, or null when it cannot be read. */
export interface StartTimeReader {
  sync(pid: number): string | null;
  async(pid: number): Promise<string | null>;
  /** How far apart two readings of one process may be, in the reader's own units (Windows: FILETIME ticks; Linux: 0, both sides read the same /proc field; macOS: 1 s). */
  readonly tolerance: number;
  /** Turns what Claude Code wrote as `procStart` into the reader's own digits, or null when it cannot (macOS: the `ps -o lstart=` text to epoch seconds).
   *  Absent where the file already holds the reader's digits (Windows, Linux). */
  fromFile?(procStart: string): string | null;
  /** Set where the reader's units are seconds and a time-zone mix-up between the two readings is possible (macOS: 900, a quarter of an hour). Two readings that
   *  differ by a whole multiple of it are not compared; the session's startedAt decides instead (outside-sessions.js sameProcess). */
  readonly tzStep?: number;
}

/** One row of the process table (darwin.ts reads it with one `ps` call, linux.ts from /proc). tty is "" when the process has no controlling terminal
 *  (Linux: the tty_nr number as text, macOS: the name ps prints); compare it only with another row of the same table. */
export interface ProcRow {
  pid: number;
  ppid: number;
  pgid: number;
  uid: number;
  stat: string;
  tty: string;
  /** resident memory in KiB */
  rss: number;
  command: string;
}

export type ConptyMode = "inbox" | "dll";

export type PlatformName = "win32" | "linux" | "darwin" | "posix";

export interface Platform {
  readonly name: PlatformName;
  /** The file system ignores case (Windows, macOS by default): paths are compared lower-cased. */
  readonly foldsCase: boolean;
  /** openUrl can open the default browser here (the setup wizard only offers it then). */
  readonly canOpenUrl: boolean;
  /** The line ending a new text file gets when there is no existing file to copy it from. */
  readonly eol: "\r\n" | "\n";
  /** The kind of link fs.symlinkSync makes for a folder (a junction needs no admin rights on Windows). */
  readonly dirLinkType: "junction" | "dir";
  /** outside-sessions.js: tells a live process from one that reused the pid of a session file. */
  readonly procStartTime: StartTimeReader;
  /** Stop a process and the processes it started. Resolves true when it was signalled. graceMs: how long a polite stop may take before a forced one (where there are two). */
  killTree(pid: number, o?: { env?: Env; graceMs?: number }): Promise<boolean>;
  /** After node-pty's own kill(): stop what is left of one of Byx's terminals (background jobs, MCP servers). Linux: the PTY's session and process group, SIGTERM then SIGKILL;
   *  a no-op where the PTY already takes its whole tree down (Windows' ConPTY). Resolves true when something was signalled. */
  killPtyGroup(pid: number, o?: { graceMs?: number }): Promise<boolean>;
  /** The exit path's group kill: SIGTERM and SIGHUP to the PTY's process group, synchronously, since no promise runs after process.exit (Linux, macOS; false on Windows).
   *  pty-runner's detach() calls it when there is no tmux. True when a signal was delivered. */
  killPtyGroupSync(pid: number): boolean;
  /** Which ConPTY node-pty starts a terminal with (Windows): "inbox", the one built into Windows, or "dll", the conpty.dll node-pty ships (useConptyDll). BYX_CONPTY=inbox|dll
   *  decides; unset or auto, the inbox one from Windows 11 24H2 (build 26100) on, the DLL before that. null where there is no ConPTY (everywhere else). */
  conptyMode(env?: Env): ConptyMode | null;
  /** Every live process of this user, from one read of the process table (Linux from /proc, macOS from one `ps`). Absent where it is not implemented (Windows). */
  processTable?(): ProcRow[];
  /** The kernel's memory-pressure level, where it has one (macOS: kern.memorystatus_vm_pressure_level, 1 normal, 2 warning, 4 critical), else null. Absent elsewhere. */
  memoryPressure?(): number | null;
  /** The Server usage view's reader of CPU, memory, disks, network and processes (src/sysstats). Absent where there is none yet (macOS, Windows). */
  systemReader?(): SysReader;
  /** The file names a program called `name` can have here. shims: also the npm .cmd / .bat wrappers (Windows). */
  binaryNames(name: string, o?: { shims?: boolean }): string[];
  /** Where Chrome or Edge usually lives here, most likely first. */
  chromeCandidates(): string[];
  /** Google Chrome's user data folder (not Edge's or Chromium's), whether it exists or not; null where Byx does not know it. */
  chromeUserDataDir(env?: Env): string | null;
  /** Extra Chrome flags this OS needs (Linux: --disable-dev-shm-usage, since a container's /dev/shm is often too small for it). */
  chromeArgs(): string[];
  /** The folder that holds Byx's fixed Chrome profiles (chrome-profile.js), before BYX_CHROME_DIR. */
  chromeProfileBase(env?: Env): string;
  /** Stop every process whose command line carries this profile folder. */
  killProfileHolders(dir: string): Promise<void>;
  /** The home folder named by the environment, or "" when it names none. */
  homeDir(env?: Env): string;
  /** tailscale: TAILSCALE_BIN, else where it is installed here. */
  tailscaleBin(env?: Env): string;
  /** ssh: BYX_SSH_BIN, else the system one. */
  sshBin(env?: Env): string;
  /** Open an address in the default browser. Resolves false where that is not offered. */
  openUrl(url: string, o: { env?: Env; execFile: ExecFileAsync }): Promise<boolean>;
}

export interface Dirs {
  /** the user's home folder */
  home: string;
  /** the projects root: BYX_PROJECTS, else ~/Documents/github (Linux and macOS: the first of a list that exists, else home). See dirs.ts. */
  projects: string;
  /** Byx's own data folder: BYX_DATA, else <root>/data when it exists, else (Linux) $XDG_STATE_HOME/byx, (macOS) ~/Library/Application Support/byx. See dirs.ts. */
  data: string;
  /** the terminals' state (terminals.json and each terminal's files): BYX_TERMINALS_DIR, else <data>/terminals. See dirs.ts. */
  terminals: string;
  /** Byx's own things outside the data folder: the home folder on a Server, <data> on the Desktop profile. Defaults only: each caller's BYX_* override wins. See dirs.ts. */
  own: OwnPaths;
}

/** The Byx-owned defaults (dirs.ts ownPaths). Server: the old home-folder names. Desktop: all under <data>. */
export interface OwnPaths {
  /** the folder they sit in: home (Server) or <data> (Desktop) */
  dir: string;
  /** the second factor's secret (BYX_TOTP): ~/.byx-totp, <data>/totp; its .pending file sits next to it */
  totp: string;
  /** registered passkeys (BYX_PASSKEYS): ~/.byx-passkeys.json, <data>/passkeys.json */
  passkeys: string;
  /** the earlier chats, read-only (BYX_SESSIONS_DIR): ~/.byx/sessions, <data>/sessions */
  sessions: string;
  /** the MCP servers list (BYX_MCP): ~/.byx/mcp.json, <data>/mcp.json */
  mcp: string;
  /** Share my setup's source folder (BYX_SHARED): ~/.byx/shared, <data>/shared */
  shared: string;
  /** Byx's own worktrees for chats (BYX_WT_ROOT): ~/byx-worktrees, <data>/worktrees */
  worktrees: string;
  /** the fixed Chrome profiles (BYX_CHROME_DIR): the platform's chromeProfileBase, <data>/chrome-profiles */
  chromeProfiles: string;
}

/** A Platform plus the helpers that are the same everywhere but read its answers. */
export interface PlatformApi extends Platform {
  findBinary(name: string, o?: { env?: Env; extraDirs?: string[]; shims?: boolean }): string | null;
  defaultDirs(env?: Env, o?: { root?: string }): Dirs;
  /** The form of a path used to compare it: lower-cased only where the file system ignores case. */
  pathKey(p: string): string;
  hostname(): string;
}
