#!/usr/bin/env node
// A pass-through "bubblewrap" for tests on a Linux machine without the real one, so Claude Code starts with CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1 and its
// permission behaviour with the scrub on can be checked. It isolates NOTHING: a test that uses it must not claim anything about isolation.
"use strict";
const cp = require("child_process"), fs = require("fs");
const args = process.argv.slice(2);
if (process.env.FAKE_BWRAP_LOG) fs.appendFileSync(process.env.FAKE_BWRAP_LOG, JSON.stringify(args) + "\n");
// how many words follow each bwrap option; "--" or the first word that is not an option starts the command
const TAKES = { "--bind": 2, "--bind-try": 2, "--ro-bind": 2, "--ro-bind-try": 2, "--dev-bind": 2, "--dev-bind-try": 2, "--symlink": 2, "--setenv": 2, "--file": 2, "--bind-data": 2, "--ro-bind-data": 2, "--chmod": 2,
  "--proc": 1, "--dev": 1, "--tmpfs": 1, "--dir": 1, "--mqueue": 1, "--chdir": 1, "--unsetenv": 1, "--uid": 1, "--gid": 1, "--hostname": 1, "--seccomp": 1, "--cap-add": 1, "--cap-drop": 1, "--perms": 1, "--size": 1, "--args": 1, "--lock-file": 1, "--sync-fd": 1, "--info-fd": 1, "--block-fd": 1, "--json-status-fd": 1 };
const env = { ...process.env };
let i = 0;
for (; i < args.length; i++) {
  const a = args[i];
  if (a === "--") { i++; break; }
  if (!a.startsWith("--")) break;
  if (a === "--setenv") env[args[i + 1]] = args[i + 2];
  if (a === "--unsetenv") delete env[args[i + 1]];
  if (a === "--clearenv") for (const k of Object.keys(env)) delete env[k];
  i += TAKES[a] || 0;
}
if (i >= args.length) process.exit(0);
const r = cp.spawnSync(args[i], args.slice(i + 1), { env, stdio: "inherit" });
process.exit(r.status == null ? 1 : r.status);
