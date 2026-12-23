// The Workflows page (#/flows): the workflows and their runs; #/flows/edit/<id|new|example> the builder; #/flows/run/<id> one run.
// It reads the server again when a run says it changed (v2_flow_changed) and after each press. No polling.
import { h, clear } from "../lib/dom.js";
import { topbar, button, card, item, empty, pill, armedButton } from "../components.js";
import { getJson, postJson } from "../lib/socket.js";
import { stateWord, pillOf, costText, blankDef, KIND_WORD } from "../lib/flowsView.js";
import { createBuilder } from "./flowBuilder.js";
import { drawRun } from "./flowRun.js";

const URL_ = "/api/v2/flows";

export function createFlowsPage({ bus, nav, onChanged = () => {} }) {
  const head = h("div", { class: "flw-head" }), body = h("div", { class: "flw-body" });
  const el = h("section", { class: "page flows", "aria-label": "Workflows" }, head, body);
  let state = null, run = null, route = { sub: "", id: null }, shown = false, builder = null, builderFor = "", note = "", seq = 0;
  const tasks = {};      // what is typed per workflow, kept over redraws

  const header = (title, back) => head.replaceChildren(topbar({ title, sub: "Started by you, on an API key", ...(back ? { back: { href: "#/flows", label: "Back to Workflows" } } : {}) }));
  const say = (t) => { note = t; draw(); };
  const took = (r) => { if (r && r.ok) { state = r; onChanged(r.enabled); } };
  async function load() {
    const n = ++seq;
    const [s, r] = await Promise.all([getJson(URL_), route.sub === "run" && route.id ? getJson(URL_ + "/run?id=" + encodeURIComponent(route.id)) : null]);
    if (n !== seq) return;
    if (s && s.ok) took(s);
    run = r && r.ok ? r.run : null;
    draw();
  }
  async function act(bodyOf) {
    const r = await postJson(URL_, bodyOf);
    note = r && r.ok ? "" : (r && r.error) || "That did not work.";
    took(r);
    if (r && r.ok && bodyOf.op === "start") return nav("#/flows/run/" + r.run.id);
    await load();
  }
  function defRow(def) {
    const task = h("input", { class: "field", type: "text", placeholder: "The task (optional)", "aria-label": "Task for " + def.name });
    task.value = tasks[def.id] || ""; task.addEventListener("input", () => { tasks[def.id] = task.value; });
    return h("div", { class: "card flw-step" },
      h("div", { class: "flw-step-h" }, h("b", null, def.name), h("span", { class: "grow" }), h("a", { class: "btn btn--ghost", href: "#/flows/edit/" + def.id }, "Edit"), armedButton({ label: "Delete", confirmLabel: "Delete it", onConfirm: () => act({ op: "delete", id: def.id }) })),
      h("small", null, def.steps.map((s) => KIND_WORD[s.kind]).join(" → ") + (def.project ? " · " + def.project : "")),
      h("div", { class: "flw-key" }, task, button("Start", { variant: "primary", onClick: () => act({ op: "start", defId: def.id, task: task.value }) })));
  }
  function drawList() {
    header("Workflows");
    const parts = [h("div", { class: "flw-acts" }, h("a", { class: "btn btn--primary", href: "#/flows/edit/new" }, "Blank workflow"))];
    if (state.defs.length) parts.push(...state.defs.map(defRow));
    if (state.runs.length) parts.push(h("h3", null, "Runs"), card(state.runs.map((r) => item(h("a", { href: "#/flows/run/" + r.id }, r.name), new Date(r.createdAt).toLocaleString() + " · " + costText(r), pill(pillOf(r.state), stateWord(r.state, r.wait)))), { list: true }));
    body.replaceChildren(...parts);
  }
  function draw() {
    if (!shown) return;
    if (!state) { header("Workflows"); body.replaceChildren(h("p", null, "Loading…")); return; }
    if (!state.enabled && route.sub !== "run") { header("Workflows"); builder = null; body.replaceChildren(empty({ title: "Workflows are off", text: "Turn them on in Settings.", action: h("a", { class: "btn", href: "#/settings/flows" }, "Open Settings") })); return; }
    if (route.sub === "edit") {
      const def = route.id === "new" ? blankDef() : state.defs.find((d) => d.id === route.id);
      header(def ? "Edit workflow" : "Workflow not found", true);
      if (!def) { body.replaceChildren(); return; }
      if (!builder || builderFor !== route.id) { builderFor = route.id; builder = createBuilder({ def, getState: () => state, onState: took, onSaved: () => nav("#/flows") }); }
      if (body.firstChild !== builder.el) body.replaceChildren(builder.el);      // a redraw never throws away what is being typed
      return;
    }
    builder = null;
    if (route.sub === "run") {
      header(run ? run.name : "Run", true);
      body.replaceChildren(...(run ? [drawRun(run, { act, say, enabled: state.enabled })] : [h("p", null, "That run is not there.")]), ...(note ? [h("p", { class: "flw-note flw-note--bad", role: "status" }, note)] : []));
      return;
    }
    drawList();
    if (note) body.append(h("p", { class: "flw-note flw-note--bad", role: "status" }, note));
  }
  bus.on("v2_flow_changed", () => { if (shown && route.sub !== "edit") load(); });
  return {
    el,
    update(st) {
      const r = st.route || {}, next = { sub: r.sub || "", id: r.id || null };
      if (shown && next.sub === route.sub && next.id === route.id) return;
      shown = true; route = next; note = ""; run = null; if (next.sub !== "edit") builder = null;
      draw(); load();
    },
    hide() { shown = false; builder = null; },
  };
}
