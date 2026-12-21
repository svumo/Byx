"use strict";
// What the chips under a terminal chat may ask for, checked on the server (pure, unit-tested): which model names a terminal accepts,
// which permission modes the chip offers, and whether the terminal is in a state where either can be changed now.
// The lists the page shows live in web/src/lib/newChatModels.js; test/v2-termops.test.js checks every one of them passes here.
const ACC = require("../server/accounts");

const MODES = ["plan", "acceptEdits", "auto", "default", "bypassPermissions"];  // what the mode chip can offer (a terminal may also have started in dontAsk, which is only read back). auto is offered to Claude accounts only (checkMode); bypassPermissions only when the host set BYX_ALLOW_BYPASS=1 (see .github/SECURITY.md)
const modesFor = (allowBypass) => MODES.filter((m) => allowBypass || m !== "bypassPermissions");
const COPILOT_MODELS = ["auto", "claude-sonnet-5.5", "claude-opus-5.5"];   // "auto" = no --model flag
const COPILOT_MODES = ["plan", "default", "bypassPermissions"];             // acceptEdits has no Copilot or Codex equivalent (Codex: plan = read-only sandbox, default = workspace-write, bypass = no sandbox, terminals.js codexArgs)
const CODEX_MODELS = ["auto"];                                              // "auto" = no --model flag: the model in the person's own Codex config. Any other name Codex knows is accepted (CODEX_MODEL)
const CODEX_MODEL = /^[\w.:/@\-]{1,60}$/;
const API_MODEL = /^[\w.:/@\-]{1,100}$/;                                      // a provider added in Settings: whatever model name that service uses
/** "claude", "copilot", "codex" or "api" (a provider added in Settings): the model family a terminal on `account` speaks ("" = the default Claude account).
 *  A Claude account whose folder is routed to another endpoint in its own settings.json (accounts.js route: Z.ai's glm-* models, say) speaks that endpoint's model
 *  names, so it is checked like a provider: Claude Code takes them with --model or /model just the same. */
const kindOf = (account) => {
  if (account && ACC.isCopilot(account)) return "copilot"; if (account && ACC.isCodex(account)) return "codex";
  const r = ACC.get(account || ACC.defaultId()); if (r && r.kind === "api") return "api";
  return r && r.kind === "claude" && ACC.route(r.id) ? "api" : "claude";
};
const CLAUDE_MODEL = /^(?:(?:sonnet|opus|haiku|fable|opusplan|default)(?:\[1m\])?|claude-[\w.\-]{1,50}(?:\[1m\])?)$/;

/** -> { ok: true, model } or { ok: false, error }. `account` (optional): the terminal's account; a Copilot or provider terminal has its own model names. */
function checkModel(model, account) {
  const m = typeof model === "string" ? model.trim() : "";
  if (!m) return { ok: false, error: "a model is required" };
  const kind = kindOf(account);
  if (kind === "codex") return CODEX_MODELS.includes(m) || CODEX_MODEL.test(m) ? { ok: true, model: m } : { ok: false, error: m.slice(0, 40) + " is not a model name a Codex terminal accepts" };
  if (kind === "copilot") return COPILOT_MODELS.includes(m) ? { ok: true, model: m } : { ok: false, error: m.slice(0, 40) + " is not a model a Copilot terminal offers" };
  if (!(kind === "api" ? API_MODEL : CLAUDE_MODEL).test(m)) return { ok: false, error: m.slice(0, 40) + " is not a model a " + (kind === "api" ? "provider" : "Claude") + " terminal accepts" };
  return { ok: true, model: m };
}

/** -> { ok: true, mode } or { ok: false, error }. allowBypass: bypassPermissions is a choice only when true (default: off). `account` (optional): a Copilot or Codex terminal has no acceptEdits and no auto; a provider or routed Claude account has no auto. */
function checkMode(mode, allowBypass = false, account) {
  const kind = kindOf(account), m = typeof mode === "string" ? mode : "", list = modesFor(allowBypass).filter((x) => (!["copilot", "codex"].includes(kind) || COPILOT_MODES.includes(x)) && (kind !== "api" || x !== "auto"));
  return list.includes(m) ? { ok: true, mode: m } : { ok: false, error: "mode must be one of " + list.join(", ") };
}

/** Does a model change on this account restart the terminal (a launch flag), rather than being typed into the running TUI as /model? */
const modelIsFlag = (account) => ["copilot", "codex"].includes(kindOf(account));

/**
 * Can this terminal take a model or mode change right now? `status` is the bridge's own status (idle, failed, running, needs_you, starting, stopped).
 * A Claude model is typed into the running TUI, so it needs an idle one; a mode (and a Copilot model) is a restart, so a stopped terminal just takes it for its next start.
 * -> "" when yes, else the sentence to show.
 */
function changeBlocked(what, status, account) {
  const cop = modelIsFlag(account), restart = what === "mode" || cop;
  if (restart && status === "stopped") return "";
  if (status === "idle" || status === "failed") return "";
  if (status === "stopped") return "The terminal is stopped. Resume it first.";
  const who = kindOf(account) === "codex" ? "Codex" : cop ? "Copilot" : "Claude";
  if (status === "needs_you") return who + " is waiting for your answer. Answer it first, then change the " + what + ".";
  if (status === "starting") return "The terminal is still starting. Try again in a moment.";
  return who + " is working. Wait for it to finish (or stop it), then change the " + what + ".";
}

/** A change that cannot be applied now but is taken and applied as soon as it can (term-restarts.js queue): the terminal is working, waiting for an answer or starting.
 *  A mode goes in live with Shift+Tab while Claude works (a Copilot or Codex mode, and every model, wait for the turn to end). The page's chips offer the menu then. */
const backgroundTotal = (b) => (typeof b === "number" ? b : b && typeof b === "object" ? (Number(b.agents) || 0) + (Number(b.jobs) || 0) + (Number(b.monitors) || 0) : 0);
/** background: the chat's open background work ({ agents, jobs, monitors }, or a number): a restart would end it, so the change waits for it as well. */
const changeWaits = (status, background) => status === "running" || status === "needs_you" || status === "starting" || (status !== "stopped" && backgroundTotal(background) > 0);

module.exports = { MODES, COPILOT_MODELS, COPILOT_MODES, CODEX_MODELS, modesFor, kindOf, modelIsFlag, checkModel, checkMode, changeBlocked, changeWaits, backgroundTotal };
