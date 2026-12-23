"use strict";
// One AI step: the official claude program, run once with -p. This is the only file of Byx that starts it headless (test/stripped.test.js keeps it so).
// The prompt goes in on stdin, the key in the environment of that one process, never on a command line, and no shell is used. No settings file is read at all
// (--setting-sources "" and no hooks, in a config folder that is emptied before every step) and Claude Code is told the endpoint and key are managed by Byx, so
// neither a repository nor something an earlier step or Check wrote can send the key elsewhere or approve a tool. The project's CLAUDE.md still applies.
//
// With CLAUDE_CODE_SUBPROCESS_ENV_SCRUB on (which keeps the key from a step's commands) Claude Code forces its permission mode to "default", so each of Byx's
// modes is given its meaning with explicit tool lists here (and, for Bypass, the runner answering the remaining questions).
const fs = require("fs"), path = require("path"), cp = require("child_process"), crypto = require("crypto");
const { findClaude } = require("../../src/terminals/agents/claude.ts");
const { cleanEnv } = require("../../src/terminals/env.ts");
const MASK = require("../../server/credential-mask");
const { writeSecretFile } = require("../../server/secure-file");
const { dropKeys, dropLocalProxy, dropLoginDirs } = require("./env");
const PROCS = require("./procs");

const NEEDED = ["--setting-sources", "--settings", "--strict-mcp-config", "--max-budget-usd", "--output-format", "--include-partial-messages", "--session-id", "--permission-mode", "--allowedTools", "--disallowedTools"];
const command = (bin, args) => (/\.[cm]?js$/i.test(bin) ? [process.execPath, [bin, ...args]] : [bin, args]);      // BYX_CLAUDE_BIN may name a script (tests)

// What changes files or runs commands.
const WRITERS = ["Edit", "Write", "NotebookEdit", "Bash", "PowerShell", "Monitor", "EnterWorktree", "ExitWorktree"];
// Never offered to a step: they start work later or elsewhere, or reach the person's other sessions.
const NEVER = ["CronCreate", "CronDelete", "CronList", "ScheduleWakeup", "SendMessage", "ListAgents"];
const BYPASS_TOOLS = ["Bash", "PowerShell", "Edit", "Write", "NotebookEdit", "Read", "Glob", "Grep", "WebFetch", "WebSearch", "Task", "Skill", "Monitor", "TaskStop", "ToolSearch", "ReportFindings", "EnterWorktree", "ExitWorktree", "Workflow"];
function toolsFor(mode) {
  if (mode === "acceptEdits") return { allow: ["Edit(./**)"], deny: NEVER };      // edits inside the run's folder; one outside it still asks
  if (mode === "bypassPermissions") return { allow: BYPASS_TOOLS, deny: NEVER };
  if (mode === "plan") return { allow: [], deny: [...WRITERS, ...NEVER] };
  return { allow: [], deny: NEVER };
}

const run = (file, args, options) => new Promise((resolve) => { cp.execFile(file, args, { ...options, encoding: "utf8", windowsHide: true }, (error, stdout, stderr) => resolve({ error, text: String(stdout || "") + String(stderr || "") })); });
const bwrapOn = (env) => String(env.PATH || "").split(path.delimiter).map((d) => d && path.join(d, "bwrap")).find((f) => f && fs.existsSync(f)) || "";

/** On Linux, Claude Code can only keep the key away from a step's commands with a bubblewrap that works; it refuses to start without it. */
async function canScrub(env = process.env) {
  if (process.platform !== "linux") return true;
  const bwrap = bwrapOn(env);
  return !!bwrap && !(await run(bwrap, ["--ro-bind", "/", "/", "--unshare-pid", "--proc", "/proc", "--dev", "/dev", "true"], { env: cleanEnv(env), timeout: 15000 })).error;
}

let checked = null;
/** Is claude there and new enough? Its flags are looked at once per program file. -> { ok, bin } or { ok: false, why } */
async function preflight(env = process.env) {
  const bin = findClaude(env);
  if (!bin) return { ok: false, why: "Claude Code is not installed on this computer (npm i -g @anthropic-ai/claude-code, or set BYX_CLAUDE_BIN)." };
  if (command(bin, [])[0] === bin && !(await canScrub(env))) return { ok: false, why: "On Linux, Workflows need a working bubblewrap, which keeps the API key away from a step's commands. Install it (sudo apt-get install bubblewrap), then try again." };
  let at = bin; try { at = bin + ":" + fs.statSync(bin).mtimeMs; } catch { /* keep the name */ }
  if (checked && checked.at === at) return checked.out;
  const [cmd, args] = command(bin, ["--help"]);
  const { text } = await run(cmd, args, { env: cleanEnv(env), timeout: 30000 });
  const out = NEEDED.every((f) => text.includes(f)) ? { ok: true, bin } : { ok: false, why: "This Claude Code is too old for Workflows. Update it, then try again." };
  checked = { at, out };
  return out;
}

/** The environment of one step: the terminals' cleaned one without any other key or a local proxy, then only this step's key and endpoint. */
function stepEnv({ base = process.env, configDir, apiKey, baseUrl, authToken, models, secrets }) {
  const env = dropLoginDirs(dropLocalProxy(dropKeys(cleanEnv(base), secrets)));
  Object.assign(env, {
    CLAUDE_CONFIG_DIR: configDir,
    CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1",
    CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_TELEMETRY: "1",
    MCP_TOOL_TIMEOUT: "86400000",      // a permission question waits for the person
  });
  if (apiKey) env.ANTHROPIC_API_KEY = apiKey;
  if (authToken) env.ANTHROPIC_AUTH_TOKEN = authToken;
  if (baseUrl) env.ANTHROPIC_BASE_URL = baseUrl;
  if (models) Object.assign(env, { ANTHROPIC_DEFAULT_HAIKU_MODEL: models.haiku, ANTHROPIC_DEFAULT_SONNET_MODEL: models.sonnet, ANTHROPIC_DEFAULT_OPUS_MODEL: models.opus, ANTHROPIC_DEFAULT_FABLE_MODEL: models.fable || models.opus, API_TIMEOUT_MS: "3000000" });
  return env;
}

/** Empty a run's config folder of everything but the transcript of the session about to be resumed. Links are removed, never followed. */
function cleanConfig(dir, sessionId = null) {
  const keep = sessionId ? sessionId + ".jsonl" : null;
  const sweep = (at, depth) => {
    let names = []; try { names = fs.readdirSync(at); } catch { return; }
    for (const name of names) {
      const p = path.join(at, name), st = fs.lstatSync(p);
      // only <dir>/projects/<folder>/<session>.jsonl stays
      if (st.isDirectory() && ((depth === 0 && name === "projects") || depth === 1)) { sweep(p, depth + 1); continue; }
      if (depth === 2 && name === keep && st.isFile()) continue;
      fs.rmSync(p, { recursive: true, force: true });
    }
  };
  if (fs.existsSync(dir) && !fs.lstatSync(dir).isDirectory()) fs.rmSync(dir, { force: true });
  fs.mkdirSync(dir, { recursive: true });
  sweep(dir, 0);
}

// With the scrub on (Linux), Claude Code makes empty stand-ins for these in the folder it runs in and leaves them there. They cannot be told from an empty file
// somebody made (same mode, made during the step), so only a worktree Byx made is cleaned: files only, never a folder, and never one the step's own file tools
// wrote. In a folder of the person's they stay, and the run page names them.
const STAND_INS = [".env", ".env.development", ".env.development.local", ".env.local", ".env.production", ".env.production.local", ".env.test", ".env.test.local", ".gitmodules", ".npmrc", ".yarnrc", ".yarnrc.yml", "bunfig.toml", "package-lock.json", "package.json", "pnpm-lock.yaml", "yarn.lock"];
const exists = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };
const emptyFile = (p) => { try { const st = fs.lstatSync(p); return st.isFile() && st.size === 0; } catch { return false; } };

/** The stand-ins a step may leave: the names that are not there before it. */
const newStandIns = (cwd) => STAND_INS.filter((n) => !exists(path.join(cwd, n)));

/** They are there while the step runs, so a "git add -A" of the step would commit them. Claude Code excludes them in an ordinary repository, not in a linked
 *  worktree. The step's git gets an exclude file of its own, in the run's folder (the person's global excludes first, which it replaces): nothing in the
 *  repository is written. */
function hideFromGit(env, { cwd, tree, names }) {
  let theirs = "";
  try {
    let file = "";
    try { file = cp.execFileSync("git", ["config", "--path", "--get", "core.excludesFile"], { cwd, env, encoding: "utf8", windowsHide: true, timeout: 10000, stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { /* not set */ }
    theirs = fs.readFileSync(file ? path.resolve(cwd, file) : path.join(env.XDG_CONFIG_HOME || path.join(env.HOME || "", ".config"), "git", "ignore"), "utf8");
  } catch { /* they have none */ }
  const below = path.relative(fs.realpathSync(tree), fs.realpathSync(cwd)).split(path.sep).filter(Boolean).map((p) => p.replace(/[*?[\\]/g, "\\$&") + "/").join("");
  const file = path.join(env.CLAUDE_CONFIG_DIR, "git-exclude");
  writeSecretFile(file, theirs + "\n" + names.map((n) => "/" + below + n).join("\n") + "\n");
  const quoted = "'" + ("core.excludesFile=" + file).replace(/'/g, "'\\''") + "'";
  env.GIT_CONFIG_PARAMETERS = [env.GIT_CONFIG_PARAMETERS, quoted].filter(Boolean).join(" ");
}

/** The files a step's own tools wrote, from a line of the stream. */
const writtenBy = (ev) => (ev && ev.type === "assistant" && ev.message && Array.isArray(ev.message.content) ? ev.message.content : [])
  .filter((x) => x.type === "tool_use" && /^(Write|Edit|NotebookEdit)$/.test(x.name) && x.input).map((x) => String(x.input.file_path || x.input.notebook_path || ""));

/** The transcript a session is resumed from, as a hash ("" when there is none). */
function transcriptHash(configDir, sessionId) {
  const root = path.join(configDir, "projects");
  let names = []; try { names = fs.readdirSync(root).sort(); } catch { return ""; }
  for (const name of names) {
    try { return crypto.createHash("sha256").update(fs.readFileSync(path.join(root, name, sessionId + ".jsonl"))).digest("hex"); } catch { /* another folder */ }
  }
  return "";
}

/** Without settings claude does not read the project's CLAUDE.md, so its text goes in by hand: a copy in the run's own folder, from files that
 *  really are inside the project (a link that leads out is not followed). -> the copy's path, or null */
function projectRules(cwd, configDir) {
  const root = fs.realpathSync(cwd);
  const texts = ["CLAUDE.md", path.join(".claude", "CLAUDE.md")].map((name) => {
    try { const at = fs.realpathSync(path.join(root, name)); return at.startsWith(root + path.sep) && fs.statSync(at).size <= 200000 ? fs.readFileSync(at, "utf8") : ""; } catch { return ""; }
  }).filter(Boolean);
  if (!texts.length) return null;
  const file = path.join(configDir, "project-rules.md");
  writeSecretFile(file, "The project's CLAUDE.md follows.\n\n" + texts.join("\n\n"));
  return file;
}

function stepArgs({ sessionId, resume, mode, model, budgetUsd, mcpConfig, rulesFile }) {
  const args = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--setting-sources", "", "--settings", JSON.stringify({ disableAllHooks: true }), "--strict-mcp-config", resume ? "--resume" : "--session-id", sessionId, "--permission-mode", mode];
  const { allow, deny } = toolsFor(mode);
  if (allow.length) args.push("--allowedTools", allow.join(","));
  if (deny.length) args.push("--disallowedTools", deny.join(","));
  if (rulesFile) args.push("--append-system-prompt-file", rulesFile);
  if (model) args.push("--model", model);
  if (budgetUsd != null) args.push("--max-budget-usd", String(Math.max(0.01, Math.round(budgetUsd * 100) / 100)));
  if (mcpConfig) args.push("--mcp-config", mcpConfig, "--permission-prompt-tool", "mcp__byx__ask");
  return args;
}

/** Start one step. tree: the worktree Byx made for the run, if it did. onEvent gets each JSON line of the stream.
 *  -> { pid, since, stop(), done: Promise<{ code, result, stderr, left }> }; left: empty stand-ins that stayed in a folder that is not Byx's. */
function startStep({ bin, cwd, tree = null, env, args, prompt, onEvent = () => {} }) {
  const [cmd, argv] = command(bin, args);
  const names = process.platform === "linux" && env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB === "1" ? newStandIns(cwd) : [];
  if (tree && names.length) hideFromGit(env, { cwd, tree, names });
  const written = new Set();
  const tidy = () => { if (tree) for (const n of names) { const p = path.join(cwd, n); if (!written.has(p) && emptyFile(p)) fs.rmSync(p, { force: true }); } };
  const since = Date.now();
  const child = cp.spawn(cmd, argv, { cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32" });      // detached: its own group, so Stop ends what it started too
  let buf = "", stderr = "", result = null;
  const masker = MASK.streamMasker();
  const line = (s) => {
    let ev; try { ev = JSON.parse(s); } catch { return; }
    ev = MASK.maskDeep(ev);
    if (ev && ev.type === "result") result = ev;
    for (const file of writtenBy(ev)) written.add(path.resolve(cwd, file));
    onEvent(ev);
  };
  child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
  child.stdout.on("data", (d) => { buf += d; let at; while ((at = buf.indexOf("\n")) >= 0) { line(buf.slice(0, at)); buf = buf.slice(at + 1); } });
  child.stderr.on("data", (d) => { stderr = (stderr + masker.push(d)).slice(-4000); });
  child.stdin.on("error", () => { /* it ended before reading the prompt */ });
  child.stdin.end(prompt);
  let failed = "";
  child.on("error", (e) => { failed = String(e.message); });
  const done = PROCS.settled(child, { since }).then((code) => { if (buf) line(buf); tidy(); return { code, result, stderr: MASK.mask(failed || (stderr + masker.flush())), left: tree ? [] : names.filter((n) => emptyFile(path.join(cwd, n))) }; });
  return { pid: child.pid, since, done, stop({ quitting = false } = {}) { if (!child.pid) return; PROCS.killAll(child.pid, { since, quitting, alive: child.exitCode === null && child.signalCode === null }); tidy(); } };
}

module.exports = { canScrub, preflight, stepEnv, cleanConfig, projectRules, toolsFor, stepArgs, startStep, transcriptHash, command, WRITERS };
