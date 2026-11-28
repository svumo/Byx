// Which Byx this process is: a Server (today's Byx: Tailscale identity, second factor, its own install) or a Desktop engine (the sidecar of Byx Desktop, behind a per-launch
// secret on 127.0.0.1). One switch, BYX_PROFILE, read from the environment:
//   unset, "" or "server"   a Server, exactly as before this switch existed (the regression line: a Server with no profile must not change)
//   "desktop"               the Desktop engine: its own data folder (BYX_DATA, required), its own tmux socket (byx-desktop); see src/platform/dirs.ts
//   anything else           refused: server.js will not start, so a typo never runs a half-configured mix of the two
// Not the same question as tmux.ts's serverProfile() (service-managed Server, which drives tmux scopes and memory limits): a plain `npm start` Server is "server" here too.
// Every individual BYX_* override still wins over the defaults a profile picks.
import type { Env } from "./platform/types.ts";

export type Profile = "server" | "desktop";
export const PROFILES: readonly Profile[] = ["server", "desktop"];

/** The profile named by BYX_PROFILE. Throws (code "bad_profile") on a value that is neither unset, "server" nor "desktop". */
export function profileOf(env: Env): Profile {
  const v = env.BYX_PROFILE;
  if (v === undefined || v === "" || v === "server") return "server";
  if (v === "desktop") return "desktop";
  throw Object.assign(new Error("BYX_PROFILE=" + JSON.stringify(String(v).slice(0, 40)) + " is not a profile (use \"server\", \"desktop\" or leave it unset). Refusing to start."), { code: "bad_profile" });
}

/** For a process's own start (server.js, supervise.js, accounts.js's data file): the profile, or, for an unknown BYX_PROFILE, one "byx: ..." line on stderr and exit 1,
 *  never a stack trace. Anything other than a bad profile is thrown on. err and exit are for tests. */
export function profileOrExit(env: Env, o: { err?: (s: string) => void; exit?: (code: number) => never } = {}): Profile {
  try { return profileOf(env); }
  catch (e) {
    if ((e as { code?: string } | null)?.code !== "bad_profile") throw e;
    (o.err || ((s: string) => console.error(s)))("byx: " + (e as Error).message);
    (o.exit || ((c: number) => process.exit(c)))(1);
    throw e;      // an injected exit that returns must still never let a bad profile through
  }
}

/** The Desktop engine's profile. Never throws: an unknown value is not desktop (profileOf refuses it at startup). */
export const isDesktop = (env: Env): boolean => env.BYX_PROFILE === "desktop";
