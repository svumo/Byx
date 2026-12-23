// The adapter every CLI implements (claude.ts, copilot.ts, codex.ts). index.ts never asks which CLI a terminal runs: it asks the terminal's adapter.
import type { Env } from "../../platform/types.ts";
import type { AgentKind, Core, Lazy, Term } from "../types.ts";

/** Tokens a turn (or a whole session) used, and the last reply's text, read from the CLI's own session file. */
export interface Stats { input: number; output: number; cacheWrite: number; cacheRead: number; tokens: number; text: string }

/** One launch, as the core prepares it: whether it resumes, and the account's own folder (null: the default login). */
export interface Launch { resume: boolean; dir: string | null; resumeFile?: string | null; browserEnv?: Record<string, string> | null; model?: string; remote?: boolean }

export interface Agent {
  readonly kind: AgentKind;
  /** the program's name, as messages say it */
  readonly label: string;
  /** where the program is (BYX_<NAME>_BIN first), or null */
  find(env: Env): string | null;
  /** the error when find() gives nothing */
  readonly notFound: string;
  /** a hook event's session_id becomes the terminal's own (Copilot's ids are its own and are not taken from the events) */
  readonly adoptsSid: boolean;
  /** the key that stops a running turn */
  readonly interruptKey: string;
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
}

// Claude Code's own model aliases. They mean nothing to Copilot or Codex, so a chat that carries one (a stale screen, a carried-on chat) starts on that tool's default instead of failing.
export const CLAUDE_ONLY_MODEL = /^(sonnet|opus|haiku|fable|opusplan|default)(\[1m\])?$/i;

export const emptyStats = (): Stats => ({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0, tokens: 0, text: "" });
