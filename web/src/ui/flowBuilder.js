// Building one workflow: its name and folder, and an ordered list of three kinds of step. The draft lives here until Save.
import { h, clear } from "../lib/dom.js";
import { button, picker } from "../components.js";
import { postJson } from "../lib/socket.js";
import { NEEDS_KEY, CONTAIN_NOTE, FROM_COMMIT_NOTE, CHECK_NOTE, KIND_WORD, newStep, moveToAccount, accountChoices } from "../lib/flowsView.js";

const URL_ = "/api/v2/flows";

/** def: the workflow to edit (a new one has no id). getState(): the last GET /api/v2/flows. onState(r): a newer one arrived. */
export function createBuilder({ def, getState, onState, onSaved }) {
  let draft = JSON.parse(JSON.stringify(def)), note = "", bad = false, adding = null, tested = null, pressing = false;
  const el = h("div", { class: "flw-builder" });
  const say = (t, isBad) => { note = t; bad = !!isBad; draw(); };
  const field = (label, control) => h(control.tagName === "BUTTON" ? "div" : "label", { class: "flw-f" }, h("span", null, label), control);
  function input(obj, key, props = {}) {
    const i = h(props.rows ? "textarea" : "input", { class: "field", spellcheck: "false", ...props });
    i.value = obj[key] ?? "";
    i.addEventListener("input", () => { obj[key] = i.value; });
    return i;
  }
  const select = (obj, key, options, label, after) => picker({ options, value: obj[key] || "", label, onChange: (v) => { obj[key] = v; if (after) after(); } });
  /** One press at a time. */
  const once = (fn) => async () => { if (pressing) return; pressing = true; try { await fn(); } finally { pressing = false; } };
  async function save() {
    const r = await postJson(URL_, { op: "save", def: draft });
    if (!r || !r.ok) return say((r && r.error) || "That did not work.", true);
    draft = r.def; onState(r);
    if (r.warnings.length) return say("Saved, but it cannot start yet. " + r.warnings.join(" "), true);
    onSaved(r.def);
  }
  // Add API key: paste, Test, then one press moves every AI step of this workflow to the key.
  function keyPanel() {
    if (tested) return h("div", { class: "flw-key" }, h("span", null, "Anthropic accepts this key."), button("Use it for every AI step", { variant: "primary", onClick: () => { draft = moveToAccount(draft, "key:" + tested); tested = null; adding = null; say("Every AI step now uses the key. Press Save."); } }));
    const key = h("input", { class: "field", type: "password", autocomplete: "new-password", placeholder: "Paste a Claude API key", "aria-label": "Claude API key" });
    return h("div", { class: "flw-key" }, key, button("Test", { variant: "primary", onClick: once(async () => {
      const added = await postJson(URL_, { op: "addKey", label: "API key", key: key.value });
      if (!added || !added.ok) return say((added && added.error) || "That did not work.", true);
      const r = await postJson(URL_, { op: "testKey", id: added.key.id });
      if (r && r.ok && r.test.ok) { tested = added.key.id; onState(r); return say(""); }
      onState(await postJson(URL_, { op: "removeKey", id: added.key.id }));
      say((r && r.test && r.test.error) || (r && r.error) || "That did not work.", true);
    }) }), button("Cancel", { variant: "ghost", onClick: () => { adding = null; draw(); } }));
  }
  function stepCard(step, i) {
    const state = getState();
    const move = (by) => () => { const j = i + by; [draft.steps[i], draft.steps[j]] = [draft.steps[j], draft.steps[i]]; draw(); };
    const body = [field("Name", input(step, "name", { placeholder: KIND_WORD[step.kind] }))];
    if (step.kind === "ai") {
      const modes = [{ value: "default", label: "Ask me before changes and commands" }, { value: "acceptEdits", label: "Edit files without asking" }, { value: "plan", label: "Plan only" },
        ...(state.bypass || step.mode === "bypassPermissions" ? [{ value: "bypassPermissions", label: "Bypass permissions" }] : [])];
      body.push(field("Account", select(step, "account", [{ value: "", label: "Choose an API key or provider" }, ...accountChoices(state)], "Account")),
        h("div", { class: "flw-hint" }, h("span", null, NEEDS_KEY), button("Add API key", { size: "sm", onClick: () => { adding = step; tested = null; draw(); } })),
        ...(adding === step ? [keyPanel()] : []),
        field("Model (optional)", input(step, "model", { placeholder: "The account's usual model" })),
        field("Permissions", select(step, "mode", modes, "Permissions", draw)),
        ...(step.mode === "bypassPermissions" ? [h("p", { class: "flw-warn" }, CONTAIN_NOTE)] : []),
        field("Prompt", input(step, "prompt", { rows: "4" })));
    }
    if (step.kind === "check") body.push(field("Command (it passes when it ends without an error)", input(step, "command", { placeholder: "npm test" })), h("p", { class: "flw-note" }, CHECK_NOTE));
    return h("li", { class: "card flw-step" },
      h("div", { class: "flw-step-h" }, h("b", null, (i + 1) + ". " + KIND_WORD[step.kind]), h("span", { class: "grow" }),
        button("Up", { size: "sm", variant: "ghost", disabled: i === 0, onClick: move(-1) }), button("Down", { size: "sm", variant: "ghost", disabled: i === draft.steps.length - 1, onClick: move(1) }),
        button("Remove", { size: "sm", variant: "ghost", onClick: () => { draft.steps.splice(i, 1); draw(); } })),
      ...body);
  }
  function draw() {
    const projects = getState().projects || [];
    clear(el);
    const wt = h("input", { type: "checkbox" }); wt.checked = draft.worktree !== false; wt.addEventListener("change", () => { draft.worktree = wt.checked; });
    el.append(h("div", { class: "card flw-step" },
      field("Name", input(draft, "name")),
      field("Project folder", input(draft, "project", { list: "flw-projects", placeholder: "Full path to the folder" })),
      h("datalist", { id: "flw-projects" }, ...projects.map((p) => h("option", { value: p.path }, p.name))),
      h("label", { class: "flw-check" }, wt, h("span", null, "Work in a separate git worktree and branch")),
      h("p", { class: "flw-note" }, FROM_COMMIT_NOTE),
      h("div", { class: "flw-two" }, field("Limit in US dollars per run", input(draft, "limitUsd", { type: "number", min: "0.1", step: "any" })), field("Token limit when the cost is unknown", input(draft, "limitTokens", { type: "number", min: "1000" })))),
    h("ol", { class: "flw-steps" }, ...draft.steps.map(stepCard)),
    h("div", { class: "flw-acts" }, ...Object.keys(KIND_WORD).map((k) => button(KIND_WORD[k], { icon: "plus", onClick: () => { draft.steps.push(newStep(k)); draw(); } }))));
    el.append(h("div", { class: "flw-acts" }, button("Save", { variant: "primary", onClick: once(save) }), h("a", { class: "btn btn--ghost", href: "#/flows" }, "Back")));
    if (note) el.append(h("p", { class: "flw-note" + (bad ? " flw-note--bad" : ""), role: "status" }, note));
  }
  draw();
  return { el };
}
