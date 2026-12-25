"use strict";
// One AI step: the official claude program, run once with -p. This is the only file of Byx that starts it headless with a prompt (test/stripped.test.js keeps it so).
// The prompt goes in on stdin, never on a command line. The key is in neither the arguments nor the environment: claude asks Byx for it through an apiKeyHelper,
// which answers once (runner.js openGate, key-helper.js), so the commands a step runs do not find it. No settings file is read at all (--setting-sources "" and
// no hooks, in a config folder that is emptied before every step), so neither a repository nor something an earlier step or Check wrote can send the key
// elsewhere or approve a tool. The project's CLAUDE.md still applies. The computer's managed settings are read all the same, which is why managed.js refuses
// a computer whose managed settings choose the sign-in.
//
// Claude Code always runs in its "default" permission mode, and each of Byx's modes is given its meaning with explicit tool lists here (and, for Bypass, the
// runner answering the remaining questions).
const fs = require("fs"), path = require("path"), cp = require("child_process"), crypto = require("crypto");
const { findClaude } = require("../../src/terminals/agents/claude.ts");
const { cleanEnv } = require("../../src/terminals/env.ts");
const MASK = require("../../server/credential-mask");
const { writeSecretFile } = require("../../server/secure-file");
const { dropKeys, dropLocalProxy, dropLoginDirs } = require("./env");
const { ANTHROPIC } = require("./keys");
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
let checked = null;
/** Is claude there and new enough? A good answer is kept per program file; anything else is asked again next time. -> { ok, bin } or { ok: false, why } */
async function preflight(env = process.env) {
  const bin = findClaude(env);
  if (!bin) return { ok: false, why: "Claude Code is not installed on this computer (npm i -g @anthropic-ai/claude-code, or set BYX_CLAUDE_BIN)." };
  let at = bin; try { at = bin + ":" + fs.statSync(bin).mtimeMs; } catch { /* keep the name */ }
  if (checked && checked.at === at) return checked.out;
  const [cmd, args] = command(bin, ["--help"]);
  const { error, text } = await run(cmd, args, { env: cleanEnv(env), timeout: 30000 });
  if (error) return { ok: false, why: "Claude Code could not be checked (it did not answer). Try again." };
  if (!NEEDED.every((f) => text.includes(f))) return { ok: false, why: "This Claude Code is too old for Workflows. Update it, then try again." };
  checked = { at, out: { ok: true, bin } };
  return checked.out;
}

/** The environment of one step: the terminals' cleaned one without any key or a local proxy, then only this step's endpoint. */
function stepEnv({ base = process.env, configDir, baseUrl, models, secrets }) {
  const env = dropLoginDirs(dropLocalProxy(dropKeys(cleanEnv(base), secrets)));
  Object.assign(env, {
    CLAUDE_CONFIG_DIR: configDir,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_TELEMETRY: "1",
    MCP_TOOL_TIMEOUT: "86400000",      // a permission question waits for the person
    CLAUDE_CODE_API_KEY_HELPER_TTL_MS: "2147483647",      // the helper answers once: claude must not ask again after its usual five minutes
  });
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

/** The transcript a session is resumed from, as a hash ("" when there is none). Every folder holding a file of that name counts, so a second copy put beside
 *  the real one is a change too. */
function transcriptHash(configDir, sessionId) {
  const root = path.join(configDir, "projects");
  let names = []; try { names = fs.readdirSync(root).sort(); } catch { return ""; }
  const all = crypto.createHash("sha256");
  let found = false;
  for (const name of names) {
    let data; try { data = fs.readFileSync(path.join(root, name, sessionId + ".jsonl")); } catch { continue; }
    found = true; all.update(name + "\0" + crypto.createHash("sha256").update(data).digest("hex") + "\0");
  }
  return found ? all.digest("hex") : "";
}

/** The folders from the repository's root down to the run's folder; the run's folder alone when it is in no repository. */
function ruleDirs(cwd) {
  const dirs = [cwd];
  for (let at = cwd; !fs.existsSync(path.join(at, ".git")); dirs.unshift(at)) {
    const up = path.dirname(at);
    if (up === at) return [cwd];
    at = up;
  }
  return dirs;
}

/** Without settings claude does not read the project's CLAUDE.md files, so their text goes in by hand, outermost first: a copy in the run's own folder, from
 *  files that really are inside the repository (a link that leads out is not followed). onSkip gets each one left out for its size.
 *  -> the copy's path, or null */
function projectRules(cwd, configDir, onSkip = () => {}) {
  const dirs = ruleDirs(fs.realpathSync(cwd)), root = dirs[0], seen = new Set(), texts = [];
  for (const dir of dirs) {
    for (const name of ["CLAUDE.md", path.join(".claude", "CLAUDE.md")]) {
      try {
        const at = fs.realpathSync(path.join(dir, name));
        if (!at.startsWith(path.join(root, path.sep)) || seen.has(at)) continue;
        seen.add(at);
        if (fs.statSync(at).size > 200000) onSkip(path.relative(root, path.join(dir, name)));
        else texts.push(fs.readFileSync(at, "utf8"));
      } catch { /* not there */ }
    }
  }
  const all = texts.filter(Boolean);
  if (!all.length) return null;
  const file = path.join(configDir, "project-rules.md");
  writeSecretFile(file, "The project's CLAUDE.md follows.\n\n" + all.join("\n\n"));
  return file;
}

// What decides where a request goes, on which sign-in, and who can read it. A list of names: a new Claude Code variable of this kind has to be added.
const PINNED = ["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_CUSTOM_HEADERS", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_CODE_USE_MANTLE", "CLAUDE_CODE_USE_ANTHROPIC_AWS", "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_AWS_API_KEY",
  "NODE_EXTRA_CA_CERTS", "NODE_TLS_REJECT_UNAUTHORIZED"];
const PROXIES = ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy", "ALL_PROXY", "all_proxy"];

/** The variables a step's --settings hold, each with the step's own value or "": there they win over a .claude.json that something left running writes into the
 *  config folder after it was emptied. env: the step's (stepEnv), so a proxy that was dropped stays dropped. */
function pinnedEnv(env, baseUrl) {
  const out = { ANTHROPIC_BASE_URL: baseUrl || ANTHROPIC };
  for (const name of PINNED) out[name] = env[name] || "";
  // Both spellings get the one that is set: Windows does not tell them apart, and elsewhere some programs take an empty one for "no proxy".
  for (const name of PROXIES) out[name] = env[name] || env[name.toUpperCase()] || env[name.toLowerCase()] || "";
  return out;
}

/** settingsFile: where the settings go when they name a proxy, whose address can hold a password: a file in the gate's owner-only folder, not the command line. */
function stepArgs({ sessionId, resume, mode, model, baseUrl, env, settingsFile, budgetUsd, mcpConfig, rulesFile, keyHelper }) {
  const pinned = pinnedEnv(env, baseUrl);
  let settings = JSON.stringify({ disableAllHooks: true, apiKeyHelper: keyHelper, env: pinned });
  if (PROXIES.some((name) => pinned[name])) { writeSecretFile(settingsFile, settings); settings = settingsFile; }
  const args = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--setting-sources", "", "--settings", settings, "--strict-mcp-config", resume ? "--resume" : "--session-id", sessionId, "--permission-mode", "default"];
  const { allow, deny } = toolsFor(mode);
  if (allow.length) args.push("--allowedTools", allow.join(","));
  if (deny.length) args.push("--disallowedTools", deny.join(","));
  if (rulesFile) args.push("--append-system-prompt-file", rulesFile);
  if (model) args.push("--model", model);
  if (budgetUsd != null) args.push("--max-budget-usd", String(Math.max(0.01, Math.round(budgetUsd * 100) / 100)));
  if (mcpConfig) args.push("--mcp-config", mcpConfig, "--permission-prompt-tool", "mcp__byx__ask");
  return args;
}

/** Start one step. onEvent gets each JSON line of the stream.
 *  -> { pid, since, stop(), done: Promise<{ code, result, stderr }> } */
function startStep({ bin, cwd, env, args, prompt, onEvent = () => {} }) {
  const [cmd, argv] = command(bin, args);
  const since = Date.now();
  const child = cp.spawn(cmd, argv, { cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32" });      // detached: its own group, so Stop ends what it started too
  let buf = "", stderr = "", result = null;
  const masker = MASK.streamMasker();
  const line = (s) => {
    let ev; try { ev = JSON.parse(s); } catch { return; }
    ev = MASK.maskDeep(ev);
    if (ev && ev.type === "result") result = ev;
    onEvent(ev);
  };
  child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
  child.stdout.on("data", (d) => { buf += d; let at; while ((at = buf.indexOf("\n")) >= 0) { line(buf.slice(0, at)); buf = buf.slice(at + 1); } });
  child.stderr.on("data", (d) => { stderr = (stderr + masker.push(d)).slice(-4000); });
  child.stdin.on("error", () => { /* it ended before reading the prompt */ });
  child.stdin.end(prompt);
  let failed = "";
  child.on("error", (e) => { failed = String(e.message); });
  const done = PROCS.settled(child, { since }).then((code) => { if (buf) line(buf); return { code, result, stderr: MASK.mask(failed || (stderr + masker.flush())) }; });
  return { pid: child.pid, since, done, stop({ quitting = false } = {}) { if (child.pid) PROCS.killAll(child.pid, { since, quitting, alive: child.exitCode === null && child.signalCode === null }); } };
}

module.exports = { preflight, stepEnv, cleanConfig, projectRules, toolsFor, stepArgs, startStep, transcriptHash, command, WRITERS };
