// The shapes the terminal core passes around. One record per terminal (Term); the modules of src/terminals each own a part of it:
//   session-store.ts  who exists (the persisted fields, terminals.json)       pty-runner.ts  the process (p, pid, buf, screen, the output counters)
//   status.ts         idle / busy / starting / needs-you and the held permission request                          agents/*.ts    each CLI's own state (cop, cdx)
// Other modules (the bridge) never assign to it: they call the verbs index.ts returns.
import type { Env } from "../platform/types.ts";

export type Status = "starting" | "idle" | "busy" | "stopped" | "exited";
export type AgentKind = "claude" | "copilot" | "codex";

/** What node-pty's spawn() returns, as far as Byx uses it (a test passes a fake with the same members). */
export interface Pty {
  pid: number;
  onData(cb: (d: string) => void): unknown;
  onExit(cb: (e: { exitCode?: number | null; signal?: number } | undefined) => void): unknown;
  write(d: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
}
export interface PtyLib { spawn(file: string, args: string[], opts: { name: string; cols: number; rows: number; cwd: string; env: Record<string, string>; useConptyDll?: boolean }): Pty }

/** The headless screen emulator (v2/screen.js), or a test's fake. */
export interface Screen { write(d: string): void; lines(): string[]; /** lines() without what is drawn dim: grey hints are not typed text (v2/screen.js) */ typedLines?(): string[]; resize(cols: number, rows: number): void; dispose(): void }

/** jsonl-tail.js */
/** lazy: the timer's read, which may skip a file the OS reported no change to (jsonl-tail.js) */
export interface Lazy { lazy?: boolean }
export interface Tail { file?: string; read(o?: Lazy): { lines: string[]; reset?: boolean } }

/** A held permission request (terminal-perm.js), plus what the screen watch has learned about it. */
export interface PermReq { rid: string; tool?: string; label?: string; at?: number; canAlways?: boolean; /** a size-limited copy of the tool's input (terminal-perm.js), and whether anything was cut from it */ input?: Record<string, unknown>; inputCut?: boolean; /** the folder the hook ran in */ cwd?: string; /** the subagent that asked (Claude Code's agent_id), empty for the main thread */ agent?: string; seen?: boolean; gone?: number; [k: string]: unknown }
export interface PermBroker { prepare(): void; touch(o?: Lazy): void; poll(o?: Lazy): PermReq | null; answer(rid: string, a: { behavior: string; message?: string; always?: boolean }): boolean; releaseAll(): void }

export interface NeedsInput { type: string; message?: string; at?: number; hook?: boolean; [k: string]: unknown }
export type Msg = { type: string; [k: string]: unknown };

/** One hook-style event (terminal-hook.js writes them for Claude Code; copilot-events.js and codex-events.js translate the other CLIs into the same). */
export type HookEvent = Record<string, any>;

export interface Term {
  // ---- persisted (session-store.ts)
  id: string; name: string; cwd: string; sid: string; model: string; permissionMode: string; account: string;
  /** the model that answers, the version the pick ran on, and whether the pick is newer than the last answer (bridge/model.ts); model is the pick. oldPin: the pin was only read from history */
  running?: string; pinned?: string; pickNewer?: boolean; waitLabel?: string; modelAt?: number; oldPin?: boolean; resumeNote?: string;
  /** the last permission question for open_my_chrome (status.ts takeAsked); at 0: used up */
  chromeAsk?: { rid: string; at: number; since: number; agent: string; prompted?: boolean; allowed?: boolean };
  /** the last Stop or interrupt (status.ts). Unlike interruptedAt it is never cleared */
  stoppedAt?: number;
  /** counts the person's Stops: a message asked for before one is not typed after it (input.ts) */
  stops?: number; /** when Up last took Claude Code's queue into its input box (input.ts takeQueue) */ upAt?: number; /** when Byx last typed a message into an idle chat (input.ts notStarted) */ sentAt?: number; /** that message, until its hook has come (input.ts promptTaken) */ starting?: { text: string; at: number } | null; /** messages typed lately that no queue entry stands for, whose line in the session file has not been read (input.ts submit) */ owed?: { text: string; at: number }[];
  allowedTools: string[]; disallowedTools: string[]; addDirs: string[]; source: string; createdAt: number; lastActiveAt: number | null; turns: number;
  /** when a sign-in terminal's login was found and the same chat went on as a normal chat on that account (index.ts loginDone): the web shows "You're set up" over it */
  signedInAt?: number | null;
  // ---- the process (pty-runner.ts)
  p: Pty | null; pid: number | null; buf: string; subs: Set<(m: Msg) => unknown>; launchedAt: number; lastOutAt: number; outTotal?: number; killed: boolean; exitCode: number | null;
  screen?: Screen | null; cols?: number; rows?: number;
  // ---- status (status.ts)
  status: Status; needsInput: NeedsInput | null; sessionStarted: boolean; ready: boolean; idleSince?: number; bgActiveAt?: number; transcriptAt?: number; bgWork?: number; bgEndedAt?: number; turnStart?: number; lastEventAt: number;
  promptId: string | null; lastPrompt: string; lastText: string; lastError: string | null; needsLogin: boolean; needsChk: number; needsChkAt?: number;
  perm?: PermBroker | null; permReq?: PermReq | null; /** when the turn last moved on (Stop, a new prompt, ...): a held request older than this is over (status.ts) */ permMarkAt?: number; interruptedAt?: number; changing?: boolean; lastInputAt?: number;
  /** input.ts. left: text Byx typed whose Enter was held back, whitespace removed (typed: as it is; raw: as the screen shows it; shown: what the box looked like with it; seen: it was in the input box; emptyAt: since when the box is empty
   *  again; prompted: another prompt went in since; restored: a prompt that Esc put back there; cut: Byx has begun to clear it; mid: the message's id, null for a command). lastTyped: the last prompt that went in, the same way.
   *  settled: held-back messages that are no longer in the box (sure: they went in), looked up when the same message is tried again. late: one that never showed and was typed again: it may still arrive. took: ids of messages that went in. unseenAt: since when the input box cannot be read. */
  left?: { mid?: string | null; typed: string; shown?: string; /** shown is only the end of the text: the box was scrolled */ part?: boolean; text: string; raw: string; head: string; seen: boolean; at: number; emptyAt?: number; prompted?: boolean; restored?: boolean; cut?: boolean } | null;
  late?: Term["left"]; took?: string[]; /** how often a turn was cut off (forgetTaken) */ cuts?: number; lastTyped?: { typed: string; text: string; raw: string; head: string; /** when it went in */ at?: number }; settled?: { mid: string; text: string; sure: boolean; at: number }[]; unseenAt?: number;
  /** bridge/create.ts: why the first message of a new chat has not gone in yet, or was not sent (then with its text), for the page */
  firstNote?: { note: string; text?: string } | null;
  // ---- the cap and idle closing (capacity.ts): prompts being typed now, who has it open, and why it was last closed by Byx
  typing?: number; waitingReady?: number; viewers?: number; viewedAt?: number; closedIdle?: { at: number; why: "idle" | "recycled" | "memory" } | null;
  /** re-attached after a restart, but started by a Byx from before the live browser's key file: the browser works again once the chat is restarted (B13) */
  browserRestart?: boolean;
  /** the memory watchdog: it uses 80 % of its limit or more (bytes), while it runs */
  memWarn?: { rss: number; max: number } | null;
  /** Library > Credentials: the credentials that should have been loaded at the last start and were not, one line each (names and why, never a value) */
  credNotes?: string[];
  // ---- files
  eventsFile: string; events: Tail; transcript: string | null;
  // ---- Claude Code's folder-trust dialog (agents/claude.ts)
  trustTaps: number; trustMark?: number;
  // ---- each CLI's own reading state (agents/copilot.ts, agents/codex.ts)
  cop?: { tr: { push(l: string): HookEvent[] }; tail: Tail; loginChk: number };
  cdx?: { tr: { push(l: string): HookEvent[] }; dir: string; found: boolean; nextLook: number; loginChk: number; tail: Tail | null };
}

export type Notify = (t: Term, msg: Msg) => void;

/** What the agents, the status machine and the input helpers need from the core (index.ts builds it once per createTerminals). */
export interface Core {
  T: Map<string, Term>;
  dataDir: string;
  env: () => Env;
  log: (s: string) => void;
  notify: Notify;
  info: (t: Term) => Record<string, unknown>;
  persist: () => void;
  onEvent: (t: Term, ev: HookEvent) => void;
  /** status.ts: the CLI's own screen shows it is at its prompt (a CLI with no hook for it) */
  screenReady: (t: Term) => void;
  /** status.ts: the screen says the CLI is, or is no longer, signed out */
  signedOut: (t: Term, on: boolean, o?: { unstarted?: boolean }) => void;
  modes: () => string[];
  allowBypass: boolean;
}
