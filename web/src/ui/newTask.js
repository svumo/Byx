// New task: the global intake box. Paste a request (and screenshots), Pi routes it to a project on the server, and the card below
// shows what the router decided: the project, how sure it was, why, and whether the task started by itself (at or above that
// project's threshold) or is waiting for you to pick (below it, or when routing failed). The server starts the task itself the
// moment routing is done, so there is no countdown here: the card follows the real task state as it changes.
import { h, clear, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { chip, segmented, menu, armedButton } from "../components.js";
import { createComposer } from "./composer.js";
import { accountColor, usageMap } from "../lib/group.js";
import { newTaskBody, createTask, taskAction, routerView, intakePhase, intakeLine, refreshProjectCfg, loadWorkflowNames, itemFromTask, failText, pctText } from "../lib/tasksData.js";
import { needCard } from "./needsYou.js";

export function createNewTask({ ws, getState, setState }) {
  let project = "", account = "", machine = "", mode = "agent", taskId = null, fresh = null, sending = false, wfNames = {}, wfAt = 0, cfgAt = 0;
  const msg = h("div", { class: "hero-msg", role: "status" });
  const flash = (kind, text) => { msg.className = "hero-msg " + kind; msg.textContent = text; };
  const composer = createComposer({ hero: true, placeholder: "Paste the intake here, or describe the task", onFlash: flash, onSend: (p) => send(p) });
  const card = h("div", { class: "nt-card-wrap" });
  const topbar = h("header", { class: "chat-head" },
    h("button", { class: "iconbtn only-narrow", type: "button", "aria-label": "Open sidebar", onClick: () => document.dispatchEvent(new CustomEvent("pi:sidebar")) }, icon("menu", 20)),
    h("div", { class: "chat-title" }, h("b", null, "New task")), h("span", { class: "grow" }), h("a", { class: "tk-hint", href: "#/tasks" }, "All tasks"));
  const el = h("section", { class: "newchat newtask", "aria-label": "New task" }, topbar,
    h("div", { class: "nc-body" }, h("div", { class: "hero nt-hero" },
      h("h1", { class: "hero-title" }, "What needs doing?"),
      h("p", { class: "nt-sub" }, "Paste an intake from anywhere. Pi works out which project it belongs to and starts that project's workflow."),
      composer.el, msg, card)));

  async function send({ text, images }) {
    if (sending) return;
    sending = true; flash("", "Sending…");
    const r = await createTask(newTaskBody({ text, images, project, account, machine, mode }));
    sending = false;
    if (!r || !r.ok) { flash("err", r && r.error ? r.error : "The server did not accept the task."); return; }
    flash("", "");
    composer.clear(); taskId = r.task.id; fresh = r.task;
    draw(getState());
  }

  function chips(st) {
    const cfg = st.projectCfg, ch = composer.chipsEl;
    clear(ch);
    const projects = (cfg && cfg.projects || []).filter((p) => p.present);
    put(ch,
      chip({ label: [project || "Auto-route", " ", icon("chevron", 12)], dot: project ? "var(--proj)" : null, on: !!project, title: project ? "Pinned to " + project + ": the router is skipped" : "Let Pi pick the project",
        onClick: (e) => menu(e.currentTarget, [{ label: "Auto-route (Pi picks)", value: "", selected: !project }, ...projects.map((p) => ({ label: p.name, value: p.name, dot: "var(--proj)", selected: project === p.name }))], (it) => { project = it.value; chips(getState()); }) }),
      segmented({ options: [{ value: "agent", label: "Agent" }, { value: "plan", label: "Plan" }], value: mode, onChange: (v) => { mode = v; } }),
      chip({ label: [account || "Any account", " ", icon("chevron", 12)], dot: account ? accountColor(account) : null, on: !!account, title: account ? "Pinned to " + account : "Pi picks the least busy account",
        onClick: (e) => { const u = usageMap(getState()); menu(e.currentTarget, [{ label: "Any account", value: "", selected: !account }, ...((cfg && cfg.accounts) || []).map((a) => ({ label: a, value: a, dot: accountColor(a), hint: u[a] ? u[a].pct + "%" : "", selected: account === a }))], (it) => { account = it.value; chips(getState()); }); } }),
      chip({ label: [machine || "Any server", " ", icon("chevron", 12)], on: !!machine, title: machine ? "Runs on " + machine : "The project's primary server",
        onClick: (e) => menu(e.currentTarget, [{ label: "Any server", value: "", selected: !machine }, ...((cfg && cfg.servers) || []).filter((s) => s.local).map((s) => ({ label: s.name, value: s.name, hint: "this computer", selected: machine === s.name })), { title: "Remote servers cannot run tasks yet" }], (it) => { machine = it.value; chips(getState()); }) }));
  }

  const kv = (label, value, sub, dot) => h("div", { class: "nt-kv" }, h("span", { class: "tk-dim" }, label), h("span", { class: "nt-kv-v" }, dot || null, value), h("span", { class: "tk-dim nt-kv-s" }, sub));

  function draw(st) {
    clear(card);
    if (!taskId) return;
    const t = (st.tasks || []).find((x) => x.id === taskId) || fresh;
    if (!t) return;
    const phase = intakePhase(t), r = routerView(t), cfg = st.projectCfg && st.projectCfg.projects.find((p) => p.name === (t.projectId || (r && r.project))), th = cfg ? cfg.autostartThreshold : null;
    const body = h("div", { class: "nt-card" });
    // who the router thinks it is
    const projName = t.projectId || (r && r.project) || null;
    const live = phase === "routing";
    put(body, h("div", { class: "nt-top" },
      h("span", { class: "sec-title" }, phase === "chosen" ? "Project" : "Pi thinks this is"),
      live ? h("span", { class: "nt-wait" }, h("span", { class: "dot dot--running" }), "Reading it…")
        : projName ? h("span", { class: "nt-proj" }, h("span", { class: "dot dot--sq", style: { background: "var(--proj)" } }), projName) : h("span", { class: "tk-dim" }, r && r.error ? "no answer from the router" : "no project matched"),
      r && r.project ? h("span", { class: "nt-conf" }, meterBar(r.percent), r.percent + "% sure") : null,
      h("span", { class: "grow" }),
      projName ? h("a", { class: "linkbtn", href: "#/project/" + encodeURIComponent(projName) }, projName + " settings") : null));
    // why
    if (r && !r.error) {
      const lines = [...r.reasons.map((x) => ["✓", x, false])];
      if (r.alternatives.length) lines.push(["·", "Next best: " + r.alternatives.map((a) => a.project + " " + pctText(a.confidence)).join(", "), true]);
      if (lines.length) put(body, h("div", { class: "nt-why" }, ...lines.map(([m, x, dim]) => h("div", { class: "nt-why-r" + (dim ? " tk-dim" : "") }, h("span", { style: { color: dim ? "var(--tx3)" : "var(--live)" } }, m), x))));
    }
    // what will run it
    const wf = t.workflowId ? wfNames[t.workflowId] || "" : "";
    const later = "Chosen when it starts";
    put(body, h("div", { class: "nt-grid" },
      kv("Workflow", wf || (t.workflowId ? t.workflowId : t.projectId ? "None" : later), !t.workflowId && !t.projectId ? "After the project is known" : t.workflowId ?(t.pinned && t.pinned.workflow ? "Pinned" : cfg && cfg.defaultWorkflow === t.workflowId ? "The project's default" : "Picked by the router") : "A plain Claude Code session", wf || t.workflowId ? h("span", { class: "dot", style: { background: "var(--accl)" } }) : null),
      kv("Runs on", t.machine || later, t.machine ? (t.pinned && t.pinned.machine ? "Pinned" : "The project's server") + (t.mode === "plan" ? " · plan mode" : "") : phase === "routing" || phase === "ask" ? "After the project is known" : "Picking now", t.machine ? h("span", { class: "dot", style: { background: "var(--live)" } }) : null),
      kv("Account", t.account || later, t.account ? (t.pinned && t.pinned.account ? "Pinned" : "Least busy") : "Least busy account", t.account ? h("span", { class: "dot", style: { background: accountColor(t.account) } }) : null)));
    // the decision
    put(body, h("div", { class: "nt-foot" }));
    const foot = body.lastChild;
    const note = h("span", { class: "nt-line" }, phase === "routing" ? h("span", { class: "dot dot--running" }) : phase === "ask" ? h("span", { class: "dot dot--needs" }) : phase === "failed" ? h("span", { class: "dot dot--failed" }) : h("span", { class: "dot", style: { background: phase === "done" ? "var(--rest)" : "var(--live)" } }), intakeLine(t, th));
    const err = h("div", { class: "tk-err", role: "alert", hidden: true });
    put(foot, note);
    if (phase !== "ask") {
      const stoppable = ["queued", "running"].includes(t.state);
      put(foot, h("span", { class: "grow" }),
        stoppable ? armedButton({ label: "Stop", confirmLabel: "Confirm stop", variant: "danger", onConfirm: async () => { const x = await taskAction(t.id, "stop"); if (!x || !x.ok) { err.textContent = failText(x); err.hidden = false; } } }) : null,
        phase === "failed" ? h("button", { class: "btn", type: "button", onClick: async () => { const x = await taskAction(t.id, "retry"); if (!x || !x.ok) { err.textContent = failText(x); err.hidden = false; } } }, "Try once more") : null,
        h("a", { class: "btn btn--primary", href: "#/tasks/" + encodeURIComponent(t.id) }, "Open task"),
        h("button", { class: "btn", type: "button", onClick: () => { taskId = null; fresh = null; draw(getState()); composer.focus(); } }, "Add another"));
    }
    put(card, body);
    if (phase === "ask") { const item = itemFromTask(t); if (item) put(card, needCard(item, { after: () => {} })); }
    put(body, err);
    put(card, h("div", { class: "nt-fine" }, "Each project has its own start-by-itself threshold (85% unless you changed it). Under it, the task waits in Needs you and asks which project instead of starting. ", h("a", { href: "#/tasks" }, "See all tasks")));
  }
  // confidence is not a usage level: the bar is green, never amber or red
  const meterBar = (p) => h("span", { class: "nt-bar", role: "img", "aria-label": p + "% sure" }, h("i", { style: { width: Math.max(0, Math.min(100, p)) + "%" } }));

  return {
    el, composer,
    update(st) {
      if (Date.now() - cfgAt > 30000) { cfgAt = Date.now(); refreshProjectCfg(setState); }
      if (Date.now() - wfAt > 60000) { wfAt = Date.now(); loadWorkflowNames(ws).then((n) => { if (n) { wfNames = n; draw(getState()); } }); }
      chips(st); draw(st);
    },
  };
}
