// The CLIs Byx runs, and the one place an account becomes one of them. Everything that is true of one CLI only (how it is launched, its modes and model rules, how its
// screen and its session file are read) is in its adapter (claude.ts, copilot.ts, codex.ts; the interface is types.ts), and callers ask the adapter, never the kind.
import ACC from "../../../server/accounts.js";
import { CLAUDE, createClaude } from "./claude.ts";
import type { ClaudeDeps } from "./claude.ts";
import { CODEX, createCodex } from "./codex.ts";
import type { CodexDeps } from "./codex.ts";
import { COPILOT, createCopilot } from "./copilot.ts";
import type { CopilotDeps } from "./copilot.ts";
import type { Agent, Cli } from "./types.ts";
import type { AgentKind } from "../types.ts";

/** The CLI an account's terminals run: its kind in the account table (server/accounts.js). No account, an unknown one, a provider added in Settings: Claude Code. */
const kindFor = (account: string | null | undefined): AgentKind => (account && ACC.isCodex(account) ? "codex" : account && ACC.isCopilot(account) ? "copilot" : "claude");

const CLIS: Record<AgentKind, Cli> = { claude: CLAUDE, copilot: COPILOT, codex: CODEX };

/** What is known about the CLI of this account with nothing started: for the chips' rules (v2/term-ops.js) and the bridge, which start nothing themselves. */
export const cliFor = (account: string | null | undefined): Cli => CLIS[kindFor(account)];

/** The adapters of one core (src/terminals/index.ts), made once with its settings. of(account): the one that starts and reads that account's terminals. */
export function createAgents(d: ClaudeDeps & CopilotDeps & CodexDeps): { of(account: string | null | undefined): Agent } {
  const agents: Record<AgentKind, Agent> = { claude: createClaude(d), copilot: createCopilot(d), codex: createCodex(d) };
  return { of: (account) => agents[kindFor(account)] };
}
