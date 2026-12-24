// The adapter every CLI implements (claude.ts, copilot.ts, codex.ts). Nothing asks which CLI a terminal runs: it asks the terminal's adapter. Which adapter an account
// gets is decided in one place (index.ts here: cliFor). An adapter has two parts: what is known about the CLI with nothing started (Cli: the rules the chips, the
// bridge and the core ask about), and what a core needs to start and read one (Agent, made with that core's own settings).
import type { Env } from "../../platform/types.ts";
import type { Normalizer, ReaderOptions } from "../transcript/base.ts";
import type { AgentKind, Core, Lazy, Term } from "../types.ts";

/** Tokens a turn (or a whole session) used, and the last reply's text, read from the CLI's own session file. */
export interface Stats { input: number; output: number; cacheWrite: number; cacheRead: number; tokens: number; text: string }

/** One launch, as the core prepares it: whether it resumes, and the account's own folder (null: the default login). */
export interface Launch { resume: boolean; dir: string | null; resumeFile?: string | null; browserEnv?: Record<string, string> | null; model?: string; remote?: boolean }

export interface Cli {
  readonly kind: AgentKind;
  /** the program's name, as messages say it */
  readonly label: string;
  /** who is working or waiting, as a sentence says it ("Codex is working") */
  readonly name: string;
  /** the tool's full name, where a chat is handed from one tool to another ("OpenAI Codex") */
  readonly product: string;
  /** where the program is (BYX_<NAME>_BIN first), or null */
  find(env: Env): string | null;
  /** the error when find() gives nothing */
  readonly notFound: string;
  /** a hook event's session_id becomes the terminal's own (Copilot's ids are its own and are not taken from the events) */
  readonly adoptsSid: boolean;
  /** the key that stops a running turn */
  readonly interruptKey: string;
  /** Byx reads this CLI's input box off the screen (Claude Code's, between its two rules): what is typed in it, a prompt that Esc put back there, and an input line
   *  aimed at a background agent. false: the box is not read, only the words on the screen are looked at (input.ts). */
  readonly readsBox: boolean;
  /** the conversation a tmux session's lock is compared with when no start time can be read (tmux.ts lockMatches), or null: Codex picks its id itself, so the
   *  terminal's own may not be the conversation's yet */
  lockSid(t: Pick<Term, "sid">): string | null;
  /** the permission modes the mode chip may offer on this CLI, of the ones the chip knows (v2/term-ops.js); null: all of them. args() is what gives each its flags. */
  readonly modes: readonly string[] | null;
  /** a model change is a launch flag, so it restarts the terminal; false: it is typed into the running TUI as /model */
  readonly modelIsFlag: boolean;
  /** a model name that args() leaves out, so the chat starts on the tool's own default (Claude Code's aliases mean nothing to Copilot or Codex) */
  ignoresModel(model: string): boolean;
  /** the id a model name has in the account's list (Claude Code: without its "[1m]") */
  modelId(name: string): string;
  /** why a terminal of this CLI does not take the model name, or "". listed: the account's list has it. open: that list can lack models (the built-in or a
   *  bundled one), so it refuses none by name. */
  refusesModel(name: string, listed: boolean, open: boolean): string;
  /** the reader of this CLI's session file (src/terminals/transcript/*) */
  reader(o: ReaderOptions): Normalizer;
}

export interface Agent extends Cli {
  /** what the person must do when the CLI says it is not signed in */
  notLoggedMsg(t: Term): string;
  /** before the arguments: anything the arguments depend on (Codex: is there a session file to resume?). May throw. */
  begin?(t: Term, l: Launch): void;
  /** the program's arguments */
  args(t: Term, l: Launch): string[];
  /** the arguments of the CLI's own sign-in command, for a sign-in terminal (source "login"): it runs in the account's folder and exits when the sign-in is done.
   *  l.remote: the person is not at this machine (a Server), so a sign-in that waits for a browser on this machine's own loopback address cannot finish: the device code one is used. */
  loginArgs(l: Launch): string[];
  /** the environment from the core's cleaned one: what this CLI must not see is dropped */
  env(base: Record<string, string>): Record<string, string>;
  /** after the environment: the account's folder for the CLI, the CLI's own reading state. May throw. */
  finish(t: Term, env: Record<string, string>, l: Launch): void;
  /** a running terminal picked up again after a restart (tmux): what finish() sets up, without starting anything. Default: finish() with resume. */
  reattach?(t: Term, l: Launch): void;
  /** read what the CLI wrote since the last look and feed it to the status machine (core.onEvent) */
  poll(t: Term, core: Core, o?: Lazy): void;
  /** on every tick while it runs: what the screen says that the events do not (Claude Code's "Not logged in") */
  watch?(t: Term, core: Core): void;
  /** Claude Code's one-time folder-trust dialog: one step of getting past it (agents/claude.ts) */
  trust?(t: Term, core: Core): Promise<boolean>;
  /** tokens used, from the transcript: since (ms) and from (a byte offset), 0 for the whole session */
  stats(t: Term, since: number, from: number): Stats;
  /** the CLI's first-run setup has a sign-in screen (Claude Code's "Select login method"): signed out, but a startup question a message waits on (input.ts) */
  readonly signInScreen?: boolean;
  /** a row's session file when it can be found without its hook events, or null. dir: the account's own folder (null: the CLI's default one). */
  sessionFile?(t: Term, dir: string | null): string | null;
  /** before a resume: a chat saved by an earlier Byx has no record of the model it ran, so it is read from the end of its session file */
  recallModel?(t: Term, dir: string | null): void;
}

/** Copilot and Codex have no hook that says "ready" or "signed out": both are read off the screen, and the status machine is told (status.ts keeps the record).
 *  c: the adapter's own mark of the output it last looked at. ready: looked for until the session has started, with stillMs only once the screen has been still that
 *  long. signedOut: looked for once per output. unstarts: asked when the sign-in screen shows, true when the session was only thought to have started. */
export function watchScreen(t: Term, core: Core, c: { loginChk: number }, o: { ready(rows: string[]): boolean; signedOut(rows: string[]): boolean; stillMs?: number; unstarts?: () => boolean }): void {
  if (!t.screen) return;
  if (!t.sessionStarted && (!o.stillMs || Date.now() - (t.lastOutAt || 0) >= o.stillMs) && o.ready(t.screen.lines())) core.screenReady(t);
  if (t.lastOutAt !== c.loginChk) { c.loginChk = t.lastOutAt; const now = o.signedOut(t.screen.lines()); core.signedOut(t, now, { unstarted: now && !!o.unstarts && o.unstarts() }); }
}

// Claude Code's own model aliases. They mean nothing to Copilot or Codex, so a chat that carries one (a stale screen, a carried-on chat) starts on that tool's default instead of failing.
export const CLAUDE_ONLY_MODEL = /^(sonnet|opus|haiku|fable|opusplan|default)(\[1m\])?$/i;

export const emptyStats = (): Stats => ({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0, tokens: 0, text: "" });
