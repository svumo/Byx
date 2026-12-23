// One run: progress, cost, and the buttons that move it. Nothing here moves a run by itself.
import { h } from "../lib/dom.js";
import { button, confirmDialog, pill } from "../components.js";
import { postJson } from "../lib/socket.js";
import { stateWord, pillOf, costText, KIND_WORD, CONTAIN_NOTE, OVER_NOTE } from "../lib/flowsView.js";

const URL_ = "/api/v2/flows";
const STEP_WORD = { pending: "Not started", running: "Running", waiting: "Waiting", done: "Done", failed: "Failed", stopped: "Stopped", skipped: "Skipped" };

/** run: the whole run. act(body): sends it and reloads; say(text): a note on the page. */
export function drawRun(run, { act, say, enabled }) {
  const post = (op, extra) => () => act({ op, id: run.id, ...extra });
  const step = run.steps[run.at], wait = run.state === "waiting" ? run.wait : null;
  const stop = button("Stop", { variant: "ghost", onClick: post("stop") });
  let ask = null;
  if (wait && wait.kind === "approval") ask = ["Approve to continue: " + step.name, null, [button("Approve", { variant: "primary", onClick: post("approve") }), button("Refuse", { onClick: post("refuse") })]];
  if (wait && wait.kind === "permission") ask = ["The step asks to use " + wait.tool, wait.input, [button("Allow", { variant: "primary", onClick: post("allow", { ask: wait.ask }) }), button("Refuse", { onClick: post("deny", { ask: wait.ask }) }), stop]];
  if (wait && wait.kind === "limit") ask = ["The run reached its limit. " + OVER_NOTE, null, [button("Add more", { variant: "primary", onClick: post("addMore") }), stop]];
  if (wait && wait.kind === "check") ask = ["The check failed: " + step.name, step.output, [button("Send back to the AI step", { variant: "primary", onClick: post("sendBack") }), button("Continue anyway", { onClick: post("continue") }), stop]];
  if (run.state === "interrupted") ask = ["The app stopped while this run was working. Nothing runs until you press Continue.", null, [button("Continue", { variant: "primary", onClick: post("continue") }), stop]];
  const over = ["done", "failed", "stopped", "interrupted"].includes(run.state);

  async function removeWorktree() {
    const r = await postJson(URL_, { op: "worktreeChanges", id: run.id });
    if (!r || !r.ok) return say((r && r.error) || "That did not work.");
    const text = r.changes.length ? "These changes are not committed and will be lost: " + r.changes.join(", ") : "Nothing uncommitted is in it. The branch " + run.branch + " stays.";
    if (await confirmDialog({ title: "Remove the worktree?", text, confirm: "Remove", warn: true })) act({ op: "removeWorktree", id: run.id });
  }

  return h("div", { class: "flw-run" },
    h("div", { class: "flw-line" }, pill(pillOf(run.state), stateWord(run.state, run.wait)), h("span", null, costText(run)), h("span", { class: "grow" }), run.state === "running" ? stop : null),
    run.error ? h("p", { class: "flw-note flw-note--bad", role: "status" }, run.error) : null,
    !enabled ? h("p", { class: "flw-note" }, "Workflows are off, so this run cannot continue.") : null,
    h("p", { class: "flw-where" }, "Folder: ", h("code", null, run.cwd), run.branch ? [" · branch ", h("code", null, run.branch)] : null, run.removed ? " (removed)" : null),
    run.note ? h("p", { class: "flw-note" }, run.note) : null,
    run.steps.some((s) => s.mode === "bypassPermissions") ? h("p", { class: "flw-warn" }, CONTAIN_NOTE) : null,
    ask ? h("div", { class: "card flw-ask", role: "region", "aria-label": "Your answer" }, h("b", null, ask[0]), ask[1] ? h("pre", null, ask[1]) : null, h("div", { class: "flw-acts" }, ...ask[2])) : null,
    h("ol", { class: "flw-steps" }, ...run.steps.map((s, i) => h("li", { class: "card flw-step" + (i === run.at && !over ? " current" : "") },
      h("div", { class: "flw-step-h" }, h("b", null, (i + 1) + ". " + s.name), h("span", { class: "grow" }), h("span", { class: "flw-kind" }, KIND_WORD[s.kind] + " · " + (STEP_WORD[s.status] || s.status))),
      s.command ? h("code", null, s.command) : null,
      s.output || s.log ? h("details", { open: i === run.at ? "" : null }, h("summary", null, "Output"), h("pre", null, s.output || s.log)) : null))),
    run.branch && !run.removed && over ? h("div", { class: "flw-acts" }, button("Remove worktree", { onClick: removeWorktree })) : null);
}
