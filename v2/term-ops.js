"use strict";
// What the chips under a terminal chat may ask for, checked on the server (pure, unit-tested): which model names a terminal of an account kind
// accepts, which permission modes the chip offers, and whether the terminal is in a state where either can be changed now.
// The lists the page shows live in web/src/lib/newChatModels.js; test/v2-termops.test.js checks every one of them passes here.
const ACC = require("../accounts");

const MODES = ["plan", "acceptEdits", "default", "bypassPermissions"];         // what the mode chip offers (a terminal may also have started in another mode: auto, dontAsk). bypassPermissions is interactive terminals only (see SECURITY.md); workflow steps never get it
const CLAUDE_MODEL = /^(?:(?:sonnet|opus|haiku|fable|opusplan|default)(?:\[1m\])?|claude-[\w.\-]{1,50}(?:\[1m\])?)$/;
const GLM_MODEL = /^glm-[\w.\-]{1,40}$/;

/** "claude" or "glm": the model family a terminal on `account` speaks ("" = the default Claude account). */
const kindOf = (account) => { const r = account ? ACC.get(account) : null; return r && r.kind === "glm" ? "glm" : "claude"; };

/** -> { ok: true, model } or { ok: false, error }. */
function checkModel(account, model) {
  const m = typeof model === "string" ? model.trim() : "";
  if (!m) return { ok: false, error: "a model is required" };
  const kind = kindOf(account);
  if (!(kind === "glm" ? GLM_MODEL : CLAUDE_MODEL).test(m)) return { ok: false, error: m.slice(0, 40) + " is not a model a " + (kind === "glm" ? "GLM" : "Claude") + " terminal accepts" };
  return { ok: true, model: m };
}

/** -> { ok: true, mode } or { ok: false, error }. */
function checkMode(mode) {
  const m = typeof mode === "string" ? mode : "";
  return MODES.includes(m) ? { ok: true, mode: m } : { ok: false, error: "mode must be one of " + MODES.join(", ") };
}

/**
 * Can this terminal take a model or mode change right now? `status` is the bridge's own status (idle, failed, running, needs_you, starting, stopped).
 * A model is typed into the running TUI, so it needs an idle one; a mode is a restart, so a stopped terminal just takes it for its next start.
 * -> "" when yes, else the sentence to show.
 */
function changeBlocked(what, status) {
  if (what === "mode" && status === "stopped") return "";
  if (status === "idle" || status === "failed") return "";
  if (status === "stopped") return "The terminal is stopped. Resume it first.";
  if (status === "needs_you") return "Claude is waiting for your answer. Answer it first, then change the " + what + ".";
  if (status === "starting") return "The terminal is still starting. Try again in a moment.";
  return "Claude is working. Wait for it to finish (or stop it), then change the " + what + ".";
}

module.exports = { MODES, kindOf, checkModel, checkMode, changeBlocked };
