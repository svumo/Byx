// The per-launch secret of Byx Desktop's engine (BYX_LAUNCH_SECRET). The desktop shell makes it fresh at every launch and hands it to the engine in the environment;
// the engine reads it ONCE and deletes it from the environment straight away, so nothing started later (a chat's PTY, the live browser, an MCP server) can inherit it.
// child-env.js already drops every BYX_* variable from children; deleting it here is the second net. It is never written to disk and never logged.
// The value is kept per environment object (a test passes its own), so a second call returns what the first one read even though the variable is gone.
import type { Env } from "./platform/types.ts";

const seen = new WeakMap<Env, string>();

/** The launch secret ("" when there is none). Reads BYX_LAUNCH_SECRET the first time it is called for this environment, then deletes it from that environment. */
export function readLaunchSecret(env: Env = process.env): string {
  let v = seen.get(env);
  if (v === undefined) { v = env.BYX_LAUNCH_SECRET || ""; seen.set(env, v); }
  delete env.BYX_LAUNCH_SECRET;
  return v;
}
