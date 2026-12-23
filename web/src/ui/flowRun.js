// One run: progress, cost, and the buttons that move it. Nothing here moves a run by itself. The page is brought up to date in place (lib/patch.js), and every
// answer names the question on screen (run.wait.ask), so a late or doubled press answers nothing.
import { h } from "../lib/dom.js";
import { patch } from "../lib/patch.js";
import { button, armedButton, confirmDialog, pill } from "../components.js";
import { postJson } from "../lib/socket.js";
import { stateWord, pillOf, costText, addMoreWord, beforeApproval, KIND_WORD, CONTAIN_NOTE, OVER_NOTE, FROM_COMMIT_NOTE } from "../lib/flowsView.js";

const URL_ = "/api/v2/flows";
const STEP_WORD = { pending: "Not started", running: "Running", waiting: "Waiting", done: "Done", failed: "Failed", stopped: "Stopped", skipped: "Skipped" };
const OVER = ["done", "failed", "stopped"];
const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };

/** The card that asks the person, or null. */
function askCard(run, post, stop) {
  const wait = run.state === "waiting" || run.state === "interrupted" ? run.wait : null;
  if (!wait) return null;
  const step = run.steps[run.at], a = { ask: wait.ask };
  const card = (title, body, buttons) => h("div", { class: "card flw-ask", role: "region", "aria-label": "Your answer" }, h("b", null, title), ...body, h("div", { class: "flw-acts" }, ...buttons));
  const pre = (text) => h("pre", null, text);
  if (wait.kind === "approval") {
    const shown = beforeApproval(run);
    return card("Approve to continue: " + step.name, shown ? [h("p", { class: "flw-note" }, "Output of " + shown.name + ":"), pre(shown.output)] : [h("p", { class: "flw-note" }, "No step before this one has written anything.")],
      [button("Approve", { variant: "primary", onClick: post("approve", a) }), button("Refuse and stop", { onClick: post("refuse", a) })]);
  }
  if (wait.kind === "permission") {
    const view = wait.view || { parts: [], cut: false };
    return card("The step asks to use " + wait.tool, [...view.parts.flatMap((p) => [h("p", { class: "flw-note" }, p.label), pre(p.text)]),
      ...(view.cut ? [h("p", { class: "flw-warn" }, "This was cut because it is too long to show in full, so it cannot be allowed.")] : [])],
    [view.cut ? null : button("Allow", { variant: "primary", onClick: post("allow", a) }), button("Refuse", { onClick: post("deny", a) }), stop()].filter(Boolean));
  }
  if (wait.kind === "limit") return card("The run reached its limit. " + OVER_NOTE, [], [button(addMoreWord(run), { variant: "primary", onClick: post("addMore", a) }), stop()]);
  if (wait.kind === "check") return card("The check failed: " + step.name, [pre(step.output)], [button("Send back to the AI step", { variant: "primary", onClick: post("sendBack", a) }), button("Continue anyway", { onClick: post("continue", a) }), stop()]);
  if (wait.kind === "denied") return card("A step was refused a tool it needed (" + wait.tools + "), so its work may be incomplete.", [pre(step.output)], [button("Continue anyway", { variant: "primary", onClick: post("continue", a) }), stop()]);
  return card("The app stopped while this run was working. Nothing runs until you press Continue.", [], [button("Continue", { variant: "primary", onClick: post("continue", a) }), stop()]);
}

function stepCard(s, i) {
  const state = h("span", { class: "flw-kind" }), pre = h("pre"), more = h("details", null, h("summary", null, "Output"), pre);
  const card = h("li", { class: "card flw-step" }, h("div", { class: "flw-step-h" }, h("b", null, (i + 1) + ". " + s.name), h("span", { class: "grow" }), state), s.command ? h("code", null, s.command) : null);
  let wanted = false;
  card.show = (step, { current, open }) => {
    setText(state, KIND_WORD[step.kind] + " · " + (STEP_WORD[step.status] || step.status));
    card.classList.toggle("current", current);
    const text = step.output || step.log || "";
    if (!text) { more.remove(); wanted = false; return; }
    setText(pre, text);
    if (more.parentNode !== card) card.append(more);
    if (open && !wanted) more.setAttribute("open", "");      // opened once when it matters; a section the person closes stays closed
    wanted = open;
  };
  return card;
}

/** ctx: act(body) sends it and reloads; say(text): a note on the page; arms: the page's armed buttons. -> { el, update(run, enabled) } */
export function createRunView({ act, say, arms }) {
  const el = h("div", { class: "flw-run" }), steps = h("ol", { class: "flw-steps" });
  const word = h("span"), cost = h("span"), line = h("div", { class: "flw-line" }, word, cost, h("span", { class: "grow" }));
  let run = null;
  const post = (op, extra) => () => act({ op, id: run.id, ...extra });
  const stop = () => button("Stop", { variant: "ghost", onClick: post("stop") });
  const lineStop = stop();

  async function removeWorktree() {
    const r = await postJson(URL_, { op: "worktreeChanges", id: run.id });
    if (!r || !r.ok) return say((r && r.error) || "That did not work.");
    const text = r.gone ? "The folder is already gone. The branch " + run.branch + " stays."
      : r.changes.length ? "These files are not committed or are ignored by git, and will be lost: " + r.changes.join(", ") + (r.more ? " and " + r.more + " more" : "")
      : "Nothing uncommitted or ignored is in it. The branch " + run.branch + " stays.";
    if (await confirmDialog({ title: "Remove the worktree?", text, confirm: "Remove", warn: true })) act({ op: "removeWorktree", id: run.id, sig: r.sig });
  }

  function update(next, enabled) {
    run = next;
    const over = OVER.includes(run.state), pillKey = run.state + ":" + (run.wait ? run.wait.kind : "");
    if (word.dataset.key !== pillKey) { word.dataset.key = pillKey; word.replaceChildren(pill(pillOf(run.state), stateWord(run.state, run.wait))); }
    setText(cost, costText(run));
    if (run.state === "running") { if (lineStop.parentNode !== line) line.append(lineStop); } else lineStop.remove();
    const last = run.steps.reduce((a, s, i) => (s.output || s.log ? i : a), -1);
    const card = askCard(run, post, stop);
    const text = (key, value, build) => (value ? [[key, value, build]] : []);
    patch(el, [
      ["line", "", () => line],
      ...text("error", run.error, () => h("p", { class: "flw-note flw-note--bad", role: "status" }, run.error)),
      ...text("off", !enabled, () => h("p", { class: "flw-note" }, "Workflows are off, so this run cannot continue.")),
      ["where", run.cwd + run.removed, () => h("p", { class: "flw-where" }, "Folder: ", h("code", null, run.cwd), run.branch ? [" · branch ", h("code", null, run.branch), ". " + FROM_COMMIT_NOTE] : null, run.removed ? " (removed)" : null)],
      ...text("note", run.note, () => h("p", { class: "flw-note" }, run.note)),
      ...text("left", (run.leftEmpty || []).join(", "), () => h("p", { class: "flw-note" }, "Claude Code left empty files in this folder: " + run.leftEmpty.join(", ") + ". Delete the ones you did not make.")),
      ...text("warn", run.steps.some((s) => s.mode === "bypassPermissions"), () => h("p", { class: "flw-warn" }, CONTAIN_NOTE)),
      ...(card ? [["ask", run.wait.ask, () => card]] : []),
      ["steps", "", () => steps],
      ...text("acts", over || run.state === "interrupted" ? [run.id, run.branch, run.removed, over].join() : "", () => h("div", { class: "flw-acts" },
        run.branch && !run.removed ? button("Remove worktree", { onClick: removeWorktree }) : null,
        over && (!run.branch || run.removed) ? armedButton({ label: "Delete run", confirmLabel: "Delete it", arms, armKey: "run:" + run.id, onConfirm: () => act({ op: "deleteRun", id: run.id }) }) : null)),
    ]);
    patch(steps, run.steps.map((s, i) => [s.id || i, s.name + (s.command || ""), () => stepCard(s, i), (node) => node.show(s, { current: i === run.at && !over, open: over ? i === last : i === run.at })]));
  }
  return { el, update };
}
