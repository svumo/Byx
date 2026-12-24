// The Workflows page (#/flows): the workflows and their runs; #/flows/edit/<id|new|example> the builder; #/flows/run/<id> one run.
// It reads the server again when a run says it changed (v2_flow_changed), after each press, and when it may have missed one of those: the connection came back,
// or a hidden page is looked at again. No polling.
import { h } from "../lib/dom.js";
import { patch } from "../lib/patch.js";
import { createArms } from "../lib/armed.js";
import { topbar, button, card, item, empty, pill, armedButton } from "../components.js";
import { getJson, postJson } from "../lib/socket.js";
import { stateWord, pillOf, costText, blankDef, KIND_WORD } from "../lib/flowsView.js";
import { createBuilder } from "./flowBuilder.js";
import { createRunView } from "./flowRun.js";

const URL_ = "/api/v2/flows";

export function createFlowsPage({ bus, nav, onChanged = () => {} }) {
  const head = h("div", { class: "flw-head" }), body = h("div", { class: "flw-body" });
  const el = h("section", { class: "page flows", "aria-label": "Workflows" }, head, body);
  let state = null, run = null, route = { sub: "", id: null }, shown = false, builder = null, builderFor = "", view = null, note = "", seq = 0, busy = false, soon = 0, headed = "", conn = "";
  const arms = createArms();

  function header(title, back) {
    const key = title + !!back; if (headed === key) return; headed = key;
    head.replaceChildren(topbar({ title, sub: "Started by you, on an API key", ...(back ? { back: { href: "#/flows", label: "Back to Workflows" } } : {}) }));
  }
  const say = (t) => { note = t; draw(); };
  const took = (r) => { if (r && r.ok) { state = r; onChanged(r.enabled); } };
  async function load() {
    const n = ++seq;
    const [s, r] = await Promise.all([getJson(URL_), route.sub === "run" && route.id ? getJson(URL_ + "/run?id=" + encodeURIComponent(route.id)) : null]);
    if (n !== seq) return;
    if (s && s.ok) took(s);
    // a read that failed (a phone that just woke) never blanks the run on screen; one that is no longer in the list is gone
    const kept = run && run.id === route.id && !(s && s.ok && !s.runs.some((x) => x.id === route.id));
    run = r && r.ok ? r.run : kept ? run : null;
    draw();
  }
  /** One press at a time: every button waits until the answer is in. */
  async function act(bodyOf) {
    if (busy) return;
    busy = true;
    const held = [...el.querySelectorAll("button")].filter((b) => !b.disabled);
    for (const b of held) b.disabled = true;
    try {
      const r = await postJson(URL_, bodyOf);
      note = r && r.ok ? "" : (r && r.error) || "That did not work.";
      took(r);
      if (r && r.ok && bodyOf.op === "start") return nav("#/flows/run/" + r.run.id);
      if (r && r.ok && bodyOf.op === "deleteRun") return nav("#/flows");
      await load();
    } finally { busy = false; for (const b of held) b.disabled = false; }
  }
  function defRow(def) {
    const task = h("input", { class: "field", type: "text", placeholder: "The task (optional)", "aria-label": "Task for " + def.name });
    return h("div", { class: "card flw-step" },
      h("div", { class: "flw-step-h" }, h("b", null, def.name), h("span", { class: "grow" }), h("a", { class: "btn btn--ghost", href: "#/flows/edit/" + def.id }, "Edit"), armedButton({ label: "Delete", confirmLabel: "Delete it", arms, armKey: def.id, onConfirm: () => act({ op: "delete", id: def.id }) })),
      h("small", null, def.steps.map((s) => KIND_WORD[s.kind]).join(" → ") + (def.project ? " · " + def.project : "")),
      h("div", { class: "flw-key" }, task, button("Start", { variant: "primary", onClick: () => act({ op: "start", defId: def.id, task: task.value }) })));
  }
  const noteRow = () => (note ? [["note", note, () => h("p", { class: "flw-note flw-note--bad", role: "status" }, note)]] : []);
  const only = (key, sig, build) => patch(body, [[key, sig, build], ...noteRow()]);
  function drawList() {
    header("Workflows");
    patch(body, [
      ["new", "", () => h("div", { class: "flw-acts" }, h("a", { class: "btn btn--primary", href: "#/flows/edit/new" }, "Blank workflow"))],
      ...state.defs.map((def) => [def.id, JSON.stringify([def.name, def.project, def.steps.map((s) => s.kind)]), () => defRow(def)]),
      ...(state.runs.length ? [["runs-h", "", () => h("h3", null, "Runs")], ["runs", JSON.stringify(state.runs.map((r) => [r.id, r.state, r.wait, costText(r)])), () => card(state.runs.map((r) => item(h("a", { class: "flw-runlink", href: "#/flows/run/" + r.id }, r.name), new Date(r.createdAt).toLocaleString() + " · " + costText(r), pill(pillOf(r.state), stateWord(r.state, r.wait)))), { list: true })]] : []),
      ...noteRow(),
    ]);
  }
  function draw() {
    if (!shown) return;
    if (!state) { header("Workflows"); only("loading", "", () => h("p", null, "Loading…")); return; }
    if (!state.enabled && route.sub !== "run") { header("Workflows"); builder = null; only("off", "", () => empty({ title: "Workflows are off", text: "Turn them on in Settings.", action: h("a", { class: "btn", href: "#/settings/flows" }, "Open Settings") })); return; }
    if (route.sub === "edit") {
      const def = route.id === "new" ? blankDef() : state.defs.find((d) => d.id === route.id);
      header(def ? "Edit workflow" : "Workflow not found", true);
      if (!def) { patch(body, []); return; }
      if (!builder || builderFor !== route.id) { builderFor = route.id; builder = createBuilder({ def, getState: () => state, onState: took, onSaved: () => nav("#/flows") }); }
      if (body.firstChild !== builder.el) body.replaceChildren(builder.el);      // a redraw never throws away what is being typed
      return;
    }
    builder = null;
    if (route.sub === "run") {
      header(run ? run.name : "Run", true);
      if (!run) { only("gone", "", () => h("p", null, "That run is not there.")); return; }
      if (!view || view.id !== run.id) view = { id: run.id, ...createRunView({ act, say, arms }) };
      view.update(run, state.enabled);
      patch(body, [["run:" + run.id, "", () => view.el], ...noteRow()]);
      return;
    }
    drawList();
  }
  /** Read again after a gap. The builder is left alone: nothing typed may be lost. */
  const again = () => { if (shown && !(route.sub === "edit" && builder)) load(); };
  if (typeof document !== "undefined" && document.addEventListener) document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") again(); });
  // a working run says it changed many times a second: one read for each short burst
  bus.on("v2_flow_changed", () => { if (shown && route.sub !== "edit" && !soon) soon = setTimeout(() => { soon = 0; load(); }, 300); });
  return {
    el,
    update(st) {
      const r = st.route || {}, next = { sub: r.sub || "", id: r.id || null };
      const back = st.conn === "open" && conn !== "open"; conn = st.conn;
      if (shown && next.sub === route.sub && next.id === route.id) { if (back) again(); return; }
      shown = true; route = next; note = ""; run = null; view = null; if (next.sub !== "edit") builder = null;
      patch(body, []);
      draw(); load();
    },
    hide() { shown = false; builder = null; view = null; },
  };
}
