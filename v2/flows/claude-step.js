"use strict";
// One AI step: the official claude program, run once with -p. This is the only file of Byx that starts it headless (test/stripped.test.js keeps it so).
// The prompt goes in on stdin, the key in the environment of that one process, never on a command line, and no shell is used. Project settings are not
// read (--setting-sources user, an empty config folder of its own) and Claude Code is told the endpoint and key are managed by Byx, so a repository
// cannot send the key somewhere else. The project's CLAUDE.md still applies.
const fs = require("fs"), path = require("path"), cp = require("child_process");
const { findClaude } = require("../../src/terminals/agents/claude.ts");
const { cleanEnv } = require("../../src/terminals/env.ts");
const PLAT = require("../../src/platform/index.ts");
const MASK = require("../../server/credential-mask");
const { writeSecretFile } = require("../../server/secure-file");

const NEEDED = ["--setting-sources", "--strict-mcp-config", "--max-budget-usd", "--output-format", "--session-id", "--permission-mode"];
const command = (bin, args) => (/\.[cm]?js$/i.test(bin) ? [process.execPath, [bin, ...args]] : [bin, args]);      // BYX_CLAUDE_BIN may name a script (tests)

/** On Linux, Claude Code can only keep the key away from a step's commands with bubblewrap installed; it refuses to start without it. */
const canScrub = (env = process.env) => process.platform !== "linux" || String(env.PATH || "").split(path.delimiter).some((d) => d && fs.existsSync(path.join(d, "bwrap")));

let checked = null;
/** Is claude there and new enough? Looked at once per program file. -> { ok, bin } or { ok: false, why } */
function preflight(env = process.env) {
  const bin = findClaude(env);
  if (!bin) return { ok: false, why: "Claude Code is not installed on this computer (npm i -g @anthropic-ai/claude-code, or set BYX_CLAUDE_BIN)." };
  if (command(bin, [])[0] === bin && !canScrub(env)) return { ok: false, why: "On Linux, Workflows need bubblewrap, which keeps the API key away from a step's commands. Install it (sudo apt-get install bubblewrap), then try again." };
  let at = bin; try { at = bin + ":" + fs.statSync(bin).mtimeMs; } catch { /* keep the name */ }
  if (checked && checked.at === at) return checked.out;
  const [cmd, args] = command(bin, ["--help"]);
  const r = cp.spawnSync(cmd, args, { env: cleanEnv(env), encoding: "utf8", timeout: 30000, windowsHide: true });
  const text = String(r.stdout || "") + String(r.stderr || "");
  const out = NEEDED.every((f) => text.includes(f)) ? { ok: true, bin } : { ok: false, why: "This Claude Code is too old for Workflows. Update it, then try again." };
  checked = { at, out };
  return out;
}

/** The environment of one step: the terminals' cleaned one, then only this step's key and endpoint. */
function stepEnv({ base = process.env, configDir, apiKey, baseUrl, authToken, models }) {
  const env = cleanEnv(base);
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

/** Without project settings claude does not read the project's CLAUDE.md, so its text goes in by hand: a copy in the run's own folder, from files that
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
  const args = ["-p", "--output-format", "stream-json", "--verbose", "--setting-sources", "user", "--strict-mcp-config", resume ? "--resume" : "--session-id", sessionId, "--permission-mode", mode];
  if (rulesFile) args.push("--append-system-prompt-file", rulesFile);
  if (model) args.push("--model", model);
  if (budgetUsd != null) args.push("--max-budget-usd", String(Math.max(0.01, Math.round(budgetUsd * 100) / 100)));
  if (mcpConfig) args.push("--mcp-config", mcpConfig, "--permission-prompt-tool", "mcp__byx__ask");
  return args;
}

/** Start one step. onEvent gets each JSON line of the stream. -> { pid, stop(), done: Promise<{ code, result, stderr, stopped }> } */
function startStep({ bin, cwd, env, args, prompt, onEvent = () => {} }) {
  const [cmd, argv] = command(bin, args);
  const child = cp.spawn(cmd, argv, { cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32" });      // detached: its own group, so Stop ends what it started too
  let buf = "", stderr = "", result = null, stopped = false;
  const line = (s) => {
    let ev; try { ev = JSON.parse(s); } catch { return; }
    ev = MASK.maskDeep(ev);
    if (ev && ev.type === "result") result = ev;
    onEvent(ev);
  };
  child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
  child.stdout.on("data", (d) => { buf += d; let at; while ((at = buf.indexOf("\n")) >= 0) { line(buf.slice(0, at)); buf = buf.slice(at + 1); } });
  child.stderr.on("data", (d) => { stderr = (stderr + d).slice(-4000); });
  child.stdin.on("error", () => { /* it ended before reading the prompt */ });
  child.stdin.end(prompt);
  const done = new Promise((resolve) => {
    child.on("error", (e) => resolve({ code: -1, result, stderr: String(e.message), stopped }));
    child.on("close", (code) => { if (buf) line(buf); resolve({ code, result, stderr: MASK.mask(stderr), stopped }); });
  });
  return { pid: child.pid, done, stop() { if (child.exitCode !== null || !child.pid) return; stopped = true; killAll(child.pid); } };
}

/** The process and everything it started. */
function killAll(pid) {
  // Both are synchronous on purpose: Byx may be quitting, and nothing asynchronous runs after that.
  if (process.platform === "win32") return void cp.spawnSync(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"), ["/PID", String(pid), "/T", "/F"], { windowsHide: true, timeout: 10000 });
  PLAT.killTree(pid).catch(() => {});
  try { process.kill(-pid, "SIGTERM"); } catch { /* already gone */ }
}

module.exports = { canScrub, preflight, stepEnv, projectRules, stepArgs, startStep, killAll, command };
