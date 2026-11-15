// Project settings: how Pi decides an intake belongs to a project (description, keywords, start-by-itself threshold), where its tasks
// run and who runs them, which workflow starts by default, and what delivery does. Real data: GET /api/v2/project-config and
// POST /api/v2/project-config/<name> (partial, strict). Every change saves by itself a moment after you stop typing.
import { h, clear, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { switchEl } from "../components.js";
import { accountColor, usageMap, workflowProjectId } from "../lib/group.js";
import { MERGE_CHOICES, addKeyword, thresholdToSlider, sliderToThreshold, toggleIn, makePrimary, configPatch, copyConfig, accountsText, refreshProjectCfg, saveProjectConfig, loadWorkflowsFor } from "../lib/tasksData.js";

const SECTIONS = [["routing", "Routing"], ["servers", "Servers and accounts"], ["workflows", "Workflows"], ["delivery", "Delivery"]];

export function createProjectSettings({ ws, getState, setState }) {
  let name = null, saved = null, draft = null, wfs = null, wfFor = null, status = "", timer = 0, saving = false, again = false, loading = false, tried = false;
  const statusEl = h("span", { class: "ps-status", role: "status" });
  const head = h("header", { class: "page-head" });
  const side = h("nav", { class: "ps-side", "aria-label": "Sections" });
  const grid = h("div", { class: "ps-grid" });
  const el = h("section", { class: "page projsettings", "aria-label": "Project settings" }, head, h("div", { class: "ps-cols" }, side, h("div", { class: "page-body ps-body" }, grid)));

  const setStatus = (s, tone) => { status = s; statusEl.textContent = s; statusEl.className = "ps-status" + (tone ? " ps-status--" + tone : ""); };

  function change(mut) { mut(draft); setStatus("Saving…"); clearTimeout(timer); timer = setTimeout(flush, 600); }
  async function flush() {
    if (saving) { again = true; return; }
    const patch = configPatch(saved, draft);
    if (!Object.keys(patch).length) { setStatus("Saved automatically"); return; }
    saving = true;
    const sent = name, r = await saveProjectConfig(name, patch);
    saving = false;
    if (sent !== name) return;
    if (r && r.ok && r.project) {
      saved = copyConfig(r.project);
      const cfg = getState().projectCfg;
      if (cfg) setState({ projectCfg: { ...cfg, projects: cfg.projects.map((p) => (p.name === r.project.name ? r.project : p)) } });
      setStatus("Saved", "ok");
    } else setStatus((r && r.error) || "Could not save", "err");
    if (again) { again = false; flush(); }
  }

  const card = (id, title, sub, ...kids) => h("section", { class: "ps-card ps-card--" + id, id: "ps-" + id }, h("div", { class: "ps-card-h" }, h("b", null, title), h("span", null, sub)), ...kids);

  function routing() {
    const ta = h("textarea", { class: "ps-desc", name: "description", rows: "3", maxlength: "1000", placeholder: "What this project is, in a sentence or two. The router reads it.", "aria-label": "Description for the router" });
    ta.value = draft.description;
    ta.addEventListener("input", () => change((d) => { d.description = ta.value; }));
    const kw = h("div", { class: "ps-kw" });
    const drawKw = () => {
      clear(kw);
      put(kw, h("span", { class: "tk-dim ps-kw-l" }, "Keywords"));
      for (const k of draft.keywords) put(kw, h("span", { class: "ps-kwchip" }, k, h("button", { type: "button", "aria-label": "Remove " + k, onClick: () => { change((d) => { d.keywords = d.keywords.filter((x) => x !== k); }); drawKw(); } }, "×")));
      const add = h("input", { class: "ps-kwadd", type: "text", name: "keyword", placeholder: "+ Add", "aria-label": "Add a keyword", maxlength: "40" });
      const commit = () => { if (!add.value.trim()) return; const next = addKeyword(draft.keywords, add.value); if (next.length !== draft.keywords.length) { change((d) => { d.keywords = next; }); drawKw(); const n = kw.querySelector(".ps-kwadd"); if (n) n.focus(); } else add.value = ""; };
      add.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); commit(); } });
      add.addEventListener("blur", commit);
      put(kw, add);
    };
    drawKw();
    const val = h("span", { class: "ps-thv mono" }, thresholdToSlider(draft.autostartThreshold) + "%");
    const rng = h("input", { class: "ps-range", type: "range", name: "threshold", min: "50", max: "100", step: "1", value: String(thresholdToSlider(draft.autostartThreshold)), "aria-label": "Start by itself at" });
    rng.addEventListener("input", () => { val.textContent = rng.value + "%"; change((d) => { d.autostartThreshold = sliderToThreshold(rng.value); }); });
    return card("routing", "Routing", "How Pi decides an intake belongs here. The router reads this description and these keywords next to what recently changed in the repo.", ta, kw,
      h("div", { class: "ps-th" }, h("span", { class: "ps-th-l" }, h("b", null, "Start by itself at"), h("small", null, "Below this, the task asks you first")), rng, val));
  }

  function servers(st) {
    const cfg = st.projectCfg, all = (cfg && cfg.servers) || [], accs = (cfg && cfg.accounts) || [], use = usageMap(st);
    const sv = h("div", { class: "ps-list" }), ac = h("div", { class: "ps-accs" }), hint = h("p", { class: "tk-hint" });
    const drawSv = () => {
      clear(sv);
      if (!all.length) put(sv, h("div", { class: "tk-hint" }, "The server did not list any servers."));
      for (const s of all) {
        const on = draft.servers.includes(s.name), primary = on && draft.servers[0] === s.name;
        put(sv, h("div", { class: "ps-row" + (on ? " on" : "") },
          h("button", { class: "ps-check", type: "button", role: "checkbox", "aria-checked": String(on), "aria-label": s.name + " can run this project's tasks", onClick: () => { change((d) => { d.servers = toggleIn(d.servers, s.name); }); drawSv(); } }, on ? icon("check", 13) : null),
          h("div", { class: "ps-row-m" }, h("b", null, s.name), h("small", null, s.local ? "This computer" : "SSH server · tasks cannot run here yet")),
          primary ? h("span", { class: "ps-tag ps-tag--ok" }, "Primary") : on ? h("button", { class: "linkbtn", type: "button", onClick: () => { change((d) => { d.servers = makePrimary(d.servers, s.name); }); drawSv(); } }, "Make primary") : null));
      }
    };
    const drawAc = () => {
      clear(ac);
      for (const a of accs) {
        const on = draft.accounts.includes(a);
        put(ac, h("button", { class: "ps-acc" + (on ? " on" : ""), type: "button", "aria-pressed": String(on), onClick: () => { change((d) => { d.accounts = toggleIn(d.accounts, a); }); drawAc(); hint.textContent = accHint(); } }, h("span", { class: "dot", style: { background: accountColor(a) } }), a, use[a] ? h("small", null, use[a].pct + "%") : null));
      }
      if (!accs.length) put(ac, h("span", { class: "tk-hint" }, "No accounts reported."));
    };
    const accHint = () => (draft.accounts.length ? "Only " + accountsText(draft.accounts) + " can run this project's tasks." : "None ticked: every account can be picked.") + " Pi chooses the least busy one and skips accounts that are logged out or near their limit.";
    drawSv(); drawAc(); hint.textContent = accHint();
    return card("servers", "Servers and accounts", "Where this project's tasks run, and who runs them.", h("span", { class: "sec-title" }, "Servers"), sv, h("span", { class: "sec-title ps-gap" }, "Accounts"), ac, hint);
  }

  function workflows() {
    const box = h("div", { class: "ps-list" });
    const pid = workflowProjectId(name);
    const drawWf = () => {
      clear(box);
      if (!pid) { put(box, h("div", { class: "tk-hint" }, name + " has spaces or odd characters in its folder name, so it cannot own workflows.")); return; }
      if (!wfs) { put(box, h("div", { class: "tk-hint" }, wfFor === name ? "Could not load the workflows." : "Loading…")); return; }
      const rows = [{ id: null, name: "No default", sub: "A new task starts a plain Claude Code session" }, ...wfs.own.map((w) => ({ id: w.id, name: w.name, sub: (w.nodes || 0) + " steps · this project's" + (w.enabled ? "" : " · disabled") })), ...wfs.general.map((w) => ({ id: w.id, name: w.name, sub: (w.nodes || 0) + " steps · General" + (w.enabled ? "" : " · disabled") }))];
      for (const w of rows) {
        const on = (draft.defaultWorkflow || null) === w.id;
        put(box, h("button", { class: "ps-wf" + (on ? " on" : ""), type: "button", role: "radio", "aria-checked": String(on), onClick: () => { change((d) => { d.defaultWorkflow = w.id; }); drawWf(); } },
          h("span", { class: "ps-radio" }), h("span", { class: "ps-row-m" }, h("b", null, w.name), h("small", null, w.sub)), on && w.id ? h("span", { class: "ps-tag ps-tag--ok" }, "Default") : null));
      }
    };
    drawWf();
    el._drawWf = drawWf;
    return card("workflows", "Workflows", "What a new task here can run. The default starts when the router picks this project.", box,
      h("a", { class: "ps-newwf", href: "#/workflows" }, "+ New workflow (open Workflows)"));
  }

  function delivery() {
    const sel = h("select", { class: "field ps-sel", name: "merge", "aria-label": "After CI passes" }, ...MERGE_CHOICES.map(([v, l]) => h("option", { value: v }, l)));
    sel.value = draft.delivery.merge;
    sel.addEventListener("change", () => change((d) => { d.delivery.merge = sel.value; }));
    const note = h("span", { class: "tk-dim" }, draft.delivery.deploy ? "On" : "Off");
    const sw = switchEl({ checked: draft.delivery.deploy, label: "Deploy to the running copy", onChange: (v) => { note.textContent = v ? "On" : "Off"; change((d) => { d.delivery.deploy = v; }); } });
    const cmd = h("input", { class: "field mono ps-cmd", type: "text", name: "previewCommand", maxlength: "300", placeholder: "npm run dev -- --port {port}", "aria-label": "Preview command" });
    cmd.value = draft.delivery.previewCommand;
    cmd.addEventListener("input", () => change((d) => { d.delivery.previewCommand = cmd.value; }));
    const f = (label, ...kids) => h("label", { class: "ps-f" }, h("span", { class: "tk-dim" }, label), ...kids);
    return card("delivery", "Delivery", "What happens when a task finishes and you accept it.", h("div", { class: "ps-dgrid" }, f("After CI passes", sel), h("div", { class: "ps-f" }, h("span", { class: "tk-dim" }, "Deploy to the running copy"), h("span", { class: "ps-sw" }, sw, note)), f("Preview command", cmd)));
  }

  function build(st) {
    const p = st.projectCfg.projects.find((x) => x.name === name);
    clear(head); clear(side); clear(grid);
    put(head, h("button", { class: "iconbtn only-narrow", type: "button", "aria-label": "Open sidebar", onClick: () => document.dispatchEvent(new CustomEvent("pi:sidebar")) }, icon("menu", 20)));
    if (!p) {
      put(head, h("div", { class: "page-title" }, h("b", null, name), h("span", null, "Project settings")));
      put(grid, h("div", { class: "empty" }, h("b", null, "No such project"), h("p", null, "Pi does not know a project called " + name + ". It may have been moved or deleted."), h("a", { class: "btn", href: "#/tasks" }, "Back to Tasks")));
      return;
    }
    saved = copyConfig(p); draft = copyConfig(p);
    put(head, h("div", { class: "page-title" }, h("b", { class: "ps-name" }, h("span", { class: "dot dot--sq", style: { background: "var(--proj)" } }), name), h("span", { title: p.path || "" }, "Project settings · " + (p.path || "no folder"))),
      h("span", { class: "grow" }), statusEl);
    setStatus("Saved automatically");
    for (const [id, label] of SECTIONS) put(side, h("button", { type: "button", class: "ps-sidebtn", onClick: () => { const t = grid.querySelector("#ps-" + id); if (t) t.scrollIntoView({ block: "start", behavior: "smooth" }); } }, label));
    put(side, h("a", { class: "ps-sidebtn", href: "#/tasks" }, "Back to Tasks"));
    if (!p.present) put(grid, h("div", { class: "banner banner--err ps-wide" }, h("b", null, "This project's folder is gone"), "Pi cannot route tasks to it until the folder is back."));
    put(grid, routing(), servers(st), workflows(), delivery());
    if (workflowProjectId(name) && wfFor !== name) { wfFor = name; wfs = null; loadWorkflowsFor(ws, name).then((r) => { if (name === wfFor) { wfs = r; el._drawWf && el._drawWf(); } }); }
  }

  const update2 = () => { if (getState().route.dest === "project") api.update(getState()); };
  const api = {
    el,
    update(st) {
      const want = st.route.id || null;
      if (!want) { clear(head); clear(grid); put(grid, h("div", { class: "empty" }, h("b", null, "Pick a project"), h("p", null, "Open a project's settings from a task's detail panel."), h("a", { class: "btn", href: "#/tasks" }, "Back to Tasks"))); name = null; return; }
      if (!st.projectCfg) {
        if (!loading && !tried) { loading = true; refreshProjectCfg(setState).then((ok) => { loading = false; tried = !ok; if (!ok) { setTimeout(() => { tried = false; update2(); }, 4000); } }); }
        clear(head); clear(side); clear(grid); put(grid, h("div", { class: "empty" }, h("p", null, tried ? "Could not load project settings from the server." : "Loading…")));
        name = null; return;
      }
      if (want !== name) { name = want; wfs = null; wfFor = null; clearTimeout(timer); build(st); }
    },
  };
  return api;
}
