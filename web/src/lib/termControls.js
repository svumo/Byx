// The model and mode chips under a terminal chat (pure, unit-tested in node). The server side of the same rules is v2/term-ops.js
// (test/v2-termops.test.js checks the two agree).
//   model: typed into the idle terminal as `/model <alias>` (ws v2_term_model). Claude Code's own aliases are offered.
//   mode:  plan / acceptEdits / auto / default / bypassPermissions, applied by stopping and resuming the SAME terminal with the new --permission-mode (ws v2_term_mode).
//   Both refuse a busy terminal; the chips say why instead of failing.
import { modelsFor, modelLabel } from "./newChatModels.js";
import { toolWord } from "./accounts.js";
import { backgroundTotal } from "./background.js";

export const MODE_LABEL = { default: "Asks first", acceptEdits: "Edits allowed", plan: "Plan only", auto: "Auto", dontAsk: "Never asks", bypassPermissions: "Bypass perms" };
export const MODE_CHOICES = [
  { value: "plan", label: "Plan only", hint: "reads and plans, changes nothing" },
  { value: "default", label: "Asks first", hint: "asks before editing or running" },
  { value: "acceptEdits", label: "Edits allowed", hint: "edits files without asking" },
  { value: "auto", label: "Auto", hint: "runs what is safe" },
  { value: "bypassPermissions", label: "Bypass perms", hint: "runs everything without asking" },
];

export const modeLabel = (mode) => MODE_LABEL[mode] || mode || "Asks first";

/** The chip's model text: the label of the alias in this terminal's list, the id itself when it is not in the list, "Model" when none is known. */
export const modelChipLabel = (model, kind) => (model ? modelLabel(kind || "claude", model) : "Model");      // kind: "copilot", "codex", "api:<id>", or Claude when empty (modelKind() in accounts.js)

/** The menu rows for the model chip: [{ value, label, hint, selected }]. */
export const modelItems = (current, kind) => modelsFor(kind).map(([value, label]) => ({ value, label, hint: value === label ? "" : value, selected: value === current }));

/** A Claude account's kind: modelKind() in accounts.js gives "claude" for it (callers pass that), and "" is the same thing (no account known). Copilot, Codex, a provider ("api:<id>")
 *  and a routed Claude folder (also "api:<id>") are not. Same as the server's kindOf() in v2/term-ops.js not being "api", "copilot" or "codex". */
export const isClaudeKind = (kind) => !kind || kind === "claude";

/** The menu rows for the mode chip. `modes`: the list the server offers (v2_term_list `modes`); bypass is left out unless it is in that list (the host sets BYX_ALLOW_BYPASS=1).
 *  Auto is for Claude accounts only (isClaudeKind: not copilot, codex or "api:<id>") and, like bypass, only when the server lists it (an older Linked Server would refuse it). */
export const modeItems = (current, modes, kind, only) => MODE_CHOICES.filter((m) => (!["bypassPermissions", "auto"].includes(m.value) || ((modes || []).includes(m.value) && (m.value !== "auto" || isClaudeKind(kind)))) && (!(kind === "copilot" || kind === "codex") || m.value !== "acceptEdits") && (!only || only.includes(m.value))).map((m) => ({ ...m, selected: m.value === current }));

/** The modes the server lists for ONE account (v2_term_list `accounts[].modes`), or null when it does not say (an older Server). A chat on a Linked Server is offered exactly these: this
 *  computer's account table (accounts.js) knows nothing about that Server's accounts, and the same name can be another kind here. Pass the result as modeItems' `only`. */
export const accountModes = (accounts, name) => { const row = (accounts || []).find((a) => a && a.name === name); return row && Array.isArray(row.modes) ? row.modes : null; };

/** The global mode list for a pick that matches none of a Server's accounts: when EVERY account row of that Server carries its own modes and `name` is none of them (or no account is given),
 *  Auto is dropped from the list (no account of that Server is known to have it). A Server with any row that lists no modes (an older one) keeps the list as it came. */
export const serverModes = (accounts, name, globalModes) => {
  const own = accountModes(accounts, name || ""), list = globalModes || [], rows = (accounts || []).filter(Boolean);
  if (own) return own;
  return rows.length && rows.every((a) => Array.isArray(a.modes)) ? list.filter((m) => m !== "auto") : list;
};

/** The mode menu rows of a chat. `linked`: the chat runs on a Linked Server. Only when that Server listed the modes of the chat's account (v2_term_list accounts[].modes) is no kind looked up and
 *  the menu is exactly that list. An older Server (no per-account list) or a chat with no account has no such row: then this computer's own lookup (`localKind`, modelKind() of the
 *  account) and the global list decide, as they did before per-account lists existed. */
export const chatModeItems = (current, globalModes, termAccounts, account, linked, localKind) => {
  const own = accountModes(termAccounts, account || "");
  return modeItems(current, own || serverModes(termAccounts, account || "", globalModes), linked && own ? "" : localKind, own);
};

/** A refusal of a mode ("mode must be one of plan, default") in plain words ("on this Server" only for a chat on a Linked Server: `linked`); any other error is returned as it came. */
export const modeRefusal = (error, wanted, linked) => (/mode must be one of/i.test(String(error || "")) ? modeLabel(wanted) + " is not available for this chat's account" + (linked ? " on this Server." : ".") : error);

/** The mode a new chat starts in: the remembered choice `p` when this account can have it, else Asks first. Auto is remembered on this device, so it must also be checked against
 *  the account the chat is about to start on (Copilot, Codex and provider accounts have none) and the server's list. Everything else: the server's list, when it sent one. */
export const startMode = (p, modes, kind) => {
  const offered = modes || [];
  if (p === "auto") return offered.includes("auto") && isClaudeKind(kind) ? p : "default";
  return !offered.length || offered.includes(p) ? p : "default";
};

/**
 * Can the chip change `what` ("model" or "mode") now? -> "" when yes, else the sentence to show. Same rule as the server (v2/term-ops.js changeBlocked):
 * a Claude model is typed into an idle terminal; a mode is a restart, so a stopped terminal takes it for its next start; anything else waits.
 */
export function changeBlocked(what, status, kind) {
  const flag = kind === "copilot" || kind === "codex";                  // a Copilot or Codex model is a launch flag: a restart, like a mode
  if ((what === "mode" || flag) && status === "stopped") return "";
  if (status === "idle" || status === "failed") return "";
  if (status === "stopped") return "The terminal is stopped. Resume it first.";
  const who = toolWord(kind);
  if (status === "needs_you") return who + " is waiting for your answer. Answer it first, then change the " + what + ".";
  if (status === "starting") return "The terminal is still starting. Try again in a moment.";
  return who + " is working. Wait for it to finish (or stop it), then change the " + what + ".";
}

/** Same as v2/term-ops.js changeWaits: the change is taken now and applied as soon as it can (a mode live while Claude works, a model when the turn ends). */
export const changeWaits = (status, background) => status === "running" || status === "needs_you" || status === "starting" || (status !== "stopped" && backgroundTotal({ background }) > 0);      // background: the chat's open sub-agents, jobs and monitors: a restart would end them

/** The menu rows of the account chip: a new chat on any account. `accounts`: [{ id, label, color, kind }]; `current`: this chat's account id. */
export const carryOnItems = (accounts, current) => [{ title: "Carry on in a new chat on" }, { note: "The last turns go in as a note. This chat stays as it is." },
  ...(accounts || []).map((a) => ({ value: a.id, label: a.label || a.id, dot: a.color, hint: a.id === current ? "same account" : toolWord(a.kind) }))];
export const carryOnMessage = (id, account, rid) => ({ type: "v2_term_carry_on", id, account: String(account), rid });

export const modelMessage = (id, model) => ({ type: "v2_term_model", id, model: String(model) });
export const modeMessage = (id, mode) => ({ type: "v2_term_mode", id, mode: String(mode) });

/** What to tell the person once the server has answered: the ack of v2_term_model / v2_term_mode. `current`: the chat's permission mode when the change was asked for. */
export function changeNote(ack, wanted, current) {
  if (!ack) return "";
  // A queued mode goes in live only when neither the wanted mode nor the chat's current one is Auto (v2/term-restarts.js liveMode never presses Shift+Tab into or out of Auto): else it waits for the turn to end.
  if (ack.queued) return ack.op === "model" ? "The model switches to " + wanted + " when this turn ends." : modeLabel(wanted) + (wanted === "auto" || current === "auto" ? " goes in when this turn ends" : " goes in as soon as it can (the turn carries on)") + (ack.answered ? "; the waiting request was allowed." : ".");
  if (ack.op === "model") return ack.changed === false ? "Already on " + wanted + "." : "Model set to " + wanted + ".";
  if (ack.op === "mode" && ack.notAvailable) return modeLabel(ack.wanted || wanted) + " is not available on this account or Claude Code version. It is in " + modeLabel(ack.mode) + ".";
  if (ack.op === "mode") return ack.restarted ? "Restarted in " + modeLabel(wanted) + " mode. The conversation carries on." : ack.mode === wanted ? "Mode set to " + modeLabel(wanted) + "." : "";
  return "";
}
