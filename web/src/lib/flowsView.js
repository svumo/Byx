// Words and small changes for the Workflows screens (ui/flows.js, flowRun.js, flowBuilder.js). Pure: no DOM, tested in node.
export const NEEDS_KEY = "Workflows need an API key. Plan logins are for chats.";
export const CONTAIN_NOTE = "Bypass is not a sandbox, and a worktree does not contain it.";
export const OVER_NOTE = "Work already in progress can go slightly over the limit.";
export const FROM_COMMIT_NOTE = "A worktree starts from the last commit, so uncommitted work is not in it.";
export const CHECK_NOTE = "A new worktree has no installed packages, so install them first: npm ci && npm test needs a package.json with its lock file. Change it to your project's own command. A check cannot start claude, codex or copilot.";

const WAIT = { approval: "Waiting for your approval", permission: "Waiting for your answer", limit: "Waiting at the limit", check: "A check failed", denied: "A step was refused a tool" };
const STATE = { running: "Running", interrupted: "Interrupted", done: "Done", failed: "Failed", stopped: "Stopped" };
/** wait: the wait's kind, as a string (a list row) or an object with kind (a whole run). */
export const stateWord = (state, wait) => (state === "waiting" ? WAIT[typeof wait === "string" ? wait : wait && wait.kind] || "Waiting" : STATE[state] || String(state));
export const pillOf = (state) => ({ running: "run", waiting: "need", failed: "err", done: "info" })[state] || "idle";

const money = (n) => "$" + (Math.round((n || 0) * 100) / 100).toFixed(2);
const count = (n) => Math.round(n || 0).toLocaleString("en-US");
/** What a run has used. A provider without typed prices has no dollar figure: it says "cost unknown", never 0. */
export function costText(run) {
  const parts = [];
  if (!run.unpriced || run.spentUsd > 0) parts.push("About " + money(run.spentUsd) + (run.limitUsd ? " of " + money(run.limitUsd) : ""));
  if (run.unpriced) parts.push("cost unknown: " + count(run.spentTokens) + " tokens" + (run.limitTokens ? " of " + count(run.limitTokens) : ""));
  return parts.join(" · ");
}

/** The Add more button says how much. */
export const addMoreWord = (run) => (run.wait && run.wait.unit === "tokens" ? "Add " + count(run.addTokens) + " more tokens" : "Add " + money(run.addUsd) + " more");
/** What an approval is about: the last step before it that wrote something, or null. */
export const beforeApproval = (run) => run.steps.slice(0, run.at).reverse().find((s) => s.output) || null;

/** Every AI step of a definition moved to one account. */
export const moveToAccount = (def, account) => ({ ...def, steps: def.steps.map((s) => (s.kind === "ai" ? { ...s, account, model: "" } : s)) });

/** The picker's choices: workflow keys first, then accounts; one that may not run a workflow is disabled. */
export function accountChoices(state) {
  return [
    ...(state.keys || []).map((k) => ({ value: "key:" + k.id, label: "API key: " + k.label, disabled: !k.set })),
    ...(state.accounts || []).map((a) => ({ value: a.id, label: a.label + (a.allowed ? "" : " (not for workflows)"), disabled: !a.allowed })),
  ];
}

export const KIND_WORD = { ai: "AI step", approval: "Your approval", check: "Check" };
export const newStep = (kind) => ({ kind, name: "", ...(kind === "ai" ? { account: "", model: "", mode: "default", prompt: "" } : kind === "check" ? { command: "" } : {}) });
export const blankDef = () => ({ name: "New workflow", project: "", worktree: true, limitUsd: 5, limitTokens: 2000000, steps: [newStep("ai")] });
