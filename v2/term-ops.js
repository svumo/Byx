"use strict";
// What the chips under a terminal chat may ask for, checked on the server (pure, unit-tested): which model names a terminal of an account kind
// accepts, which permission modes the chip offers, and whether the terminal is in a state where either can be changed now.
// The lists the page shows live in web/src/lib/newChatModels.js; test/v2-termops.test.js checks every one of them passes here.
const ACC = require("../accounts");

const MODES = ["plan", "acceptEdits", "default", "bypassPermissions"];         // what the mode chip offers (a terminal may also have started in another mode: auto, dontAsk). bypassPermissions is interactive terminals only (see SECURITY.md); workflow steps never get it
const CLAUDE_MODEL = /^(?:(?:sonnet|opus|haiku|fable|opusplan|default)(?:\[1m\])?|claude-[\w.\-]{1,50}(?:\[1m\])?)$/;
const GLM_MODEL = /^glm-[\w.\-]{1,40}$/;
const COPILOT_MODELS = ["auto", "claude-sonnet-5.5", "claude-opus-5.5"];   // "auto" = no --model flag
const COPILOT_MODES = ["plan", "default", "bypassPermissions"];             // acceptEdits has no Copilot equivalent
const API_MODEL = /^[\w.:/@\-]{1,100}$/;                                      // a provider added in Settings: whatever model name that service uses

/** "claude", "glm", "copilot" or "api" (a provider added in Settings): the model family a terminal on `account` speaks ("" = the default Claude account). */
const kindOf = (account) => { if (account && ACC.isCopilot(account)) return "copilot"; const r = account ? ACC.get(account) : null; return r && r.kind === "glm" ? "glm" : r && r.kind === "api" ? "api" : "claude"; };

/** -> { ok: true, model } or { ok: false, error }. */
function checkModel(account, model) {
  const m = typeof model === "string" ? model.trim() : "";
  if (!m) return { ok: false, error: "a model is required" };
  const kind = kindOf(account);
  if (kind === "copilot") return COPILOT_MODELS.includes(m) ? { ok: true, model: m } : { ok: false, error: m.slice(0, 40) + " is not a model a Copilot terminal offers" };
  if (!(kind === "glm" ? GLM_MODEL : kind === "api" ? API_MODEL : CLAUDE_MODEL).test(m)) return { ok: false, error: m.slice(0, 40) + " is not a model a " + (kind === "glm" ? "GLM" : kind === "api" ? "provider" : "Claude") + " terminal accepts" };
  return { ok: true, model: m };
}

/** -> { ok: true, mode } or { ok: false, error }. */
function checkMode(mode, account) {
  const m = typeof mode === "string" ? mode : "";
  const list = account && kindOf(account) === "copilot" ? COPILOT_MODES : MODES;
  return list.includes(m) ? { ok: true, mode: m } : { ok: false, error: "mode must be one of " + list.join(", ") };
}

/**
 * Can this terminal take a model or mode change right now? `status` is the bridge's own status (idle, failed, running, needs_you, starting, stopped).
 * A Claude model is typed into the running TUI, so it needs an idle one; a mode (and a Copilot model) is a restart, so a stopped terminal just takes it for its next start.
 * -> "" when yes, else the sentence to show.
 */
function changeBlocked(what, status, account) {
  const restart = what === "mode" || (account && kindOf(account) === "copilot");
  if (restart && status === "stopped") return "";
  if (status === "idle" || status === "failed") return "";
  if (status === "stopped") return "The terminal is stopped. Resume it first.";
  const who = account && kindOf(account) === "copilot" ? "Copilot" : "Claude";
  if (status === "needs_you") return who + " is waiting for your answer. Answer it first, then change the " + what + ".";
  if (status === "starting") return "The terminal is still starting. Try again in a moment.";
  return who + " is working. Wait for it to finish (or stop it), then change the " + what + ".";
}

module.exports = { MODES, COPILOT_MODELS, COPILOT_MODES, kindOf, checkModel, checkMode, changeBlocked };
