// The model and mode chips under a terminal chat (pure, unit-tested in node). The server side of the same rules is v2/term-ops.js
// (test/v2-termops.test.js checks the two agree).
//   model: typed into the idle terminal as `/model <alias>` (ws v2_term_model). Claude terminals offer Claude Code's aliases, GLM terminals the Z.ai ids.
//   mode:  plan / acceptEdits / default / bypassPermissions, applied by stopping and resuming the SAME terminal with the new --permission-mode (ws v2_term_mode).
//   Both refuse a busy terminal; the chips say why instead of failing.
import { modelsFor, modelLabel } from "./newChatModels.js";
import { modelKind } from "./accounts.js";

export const MODE_LABEL = { default: "Asks first", acceptEdits: "Edits allowed", plan: "Plan only", auto: "Auto", dontAsk: "Never asks", bypassPermissions: "Bypass permissions" };
export const MODE_CHOICES = [
  { value: "plan", label: "Plan only", hint: "reads and plans, changes nothing" },
  { value: "default", label: "Asks first", hint: "asks before editing or running" },
  { value: "acceptEdits", label: "Edits allowed", hint: "edits files without asking" },
  { value: "bypassPermissions", label: "Bypass permissions", hint: "runs everything without asking" },
];

/** "glm" or "claude": the kind the account table (lib/accounts.js, loaded from the server's /api/accounts) gives the account; an unknown or empty account is Claude. */
export const kindOfAccount = (account) => modelKind(account);

export const modeLabel = (mode) => MODE_LABEL[mode] || mode || "Asks first";

/** The chip's model text: the label of the alias in this terminal's list, the id itself when it is not in the list, "Model" when none is known. */
export const modelChipLabel = (account, model) => (model ? modelLabel(kindOfAccount(account), model) : "Model");

/** The menu rows for the model chip: [{ value, label, hint, selected }]. */
export function modelItems(account, current) {
  const kind = kindOfAccount(account);
  return modelsFor(kind).map(([value, label]) => ({ value, label, hint: value === label ? "" : value, selected: value === current }));
}

/** The menu rows for the mode chip. Copilot has no "edits allowed" mode. */
export const modeItems = (current, account) => MODE_CHOICES.filter((m) => !(kindOfAccount(account) === "copilot" && m.value === "acceptEdits")).map((m) => ({ ...m, selected: m.value === current }));

/**
 * Can the chip change `what` ("model" or "mode") now? -> "" when yes, else the sentence to show. Same rule as the server (v2/term-ops.js changeBlocked):
 * a Claude model is typed into an idle terminal; a mode (and a Copilot model) is a restart, so a stopped terminal takes it for its next start; anything else waits.
 */
export function changeBlocked(what, status, account) {
  const cop = !!account && kindOfAccount(account) === "copilot";
  if ((what === "mode" || cop) && status === "stopped") return "";
  if (status === "idle" || status === "failed") return "";
  if (status === "stopped") return "The terminal is stopped. Resume it first.";
  const who = cop ? "Copilot" : "Claude";
  if (status === "needs_you") return who + " is waiting for your answer. Answer it first, then change the " + what + ".";
  if (status === "starting") return "The terminal is still starting. Try again in a moment.";
  return who + " is working. Wait for it to finish (or stop it), then change the " + what + ".";
}

export const modelMessage = (id, model) => ({ type: "v2_term_model", id, model: String(model) });
export const modeMessage = (id, mode) => ({ type: "v2_term_mode", id, mode: String(mode) });

/** What to tell the person once the server has answered: the ack of v2_term_model / v2_term_mode. */
export function changeNote(ack, wanted) {
  if (!ack) return "";
  if (ack.op === "model") return ack.changed === false ? "Already on " + wanted + "." : "Model set to " + wanted + ".";
  if (ack.op === "mode") return ack.restarted ? "Restarted in " + modeLabel(wanted) + " mode. The conversation carries on." : ack.mode === wanted ? "Mode set to " + modeLabel(wanted) + "." : "";
  return "";
}
