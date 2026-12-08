// The environment every terminal's program starts from. Each agent (agents/*.ts) takes this and drops what its own CLI must not see.
import childEnv from "../../server/child-env.js";
import type { Env } from "../platform/types.ts";

const { scrubEnv } = childEnv;

// What Claude Code must NOT inherit: markers from a parent Claude session (they switch off transcripts) and anything that would
// move billing off the subscription login (an API key silently turns a "Pro" terminal into pay-per-token).
// It also drops Byx's own settings and secrets (BYX_*, tailscale and second-factor names: child-env.js), so `printenv` in a terminal does not show them.
export function cleanEnv(base: Env): Record<string, string> {
  const e: Record<string, string> = {};
  for (const [k, v] of Object.entries(scrubEnv(base) as Env)) {
    if (/^(NO_COLOR|FORCE_COLOR)$/i.test(k)) continue;      // with NO_COLOR set (a Claude Code tool shell adds it) Claude Code's folder-trust dialog ignores the arrow key and every new terminal sticks on "starting"
    if (/^CLAUDE_CODE_/i.test(k) || /^CLAUDECODE$/i.test(k) || /^ANTHROPIC_/i.test(k) || /^CLAUDE_API_KEY$/i.test(k) || /^CLAUDE_CONFIG_DIR$/i.test(k)) continue;
    if (v != null) e[k] = String(v);
  }
  return e;
}
