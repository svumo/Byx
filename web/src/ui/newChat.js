// New chat: one big composer ("What should <project> work on?"), with Plan|Agent, workflow (placeholder), model and
// account on the composer, and folder / machine / worktree underneath. Starting a chat sends the same `create`
// message as the current console; Plan mode is applied right after creation with /plan, before the first message.
import { h, clear, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { chip, segmented, meter, menu } from "../components.js";
import { createComposer } from "./composer.js";
import { openFolderPicker } from "./folderPicker.js";
import { accountList, accountColor, accountOrDefault, accountKind, usageMap, baseName, projectOf, workflowProjectId } from "../lib/group.js";

// Same choices as the current console's new-chat pills (provider "zai" is the glm account).
const MODELS = {
  "pi-claude-code-provider": [["sonnet", "Sonnet 5.5"], ["fable", "Fable 5.1"], ["opus", "Opus 5.5"], ["haiku", "Haiku"]],
  zai: [["glm-5.3", "GLM 5.3"], ["glm-5.3-flash", "GLM 5.3 Flash"], ["glm-5.3-highspeed", "GLM 5.3 Highspeed"], ["glm-5.2", "GLM 5.2"], ["glm-5.2-highspeed", "GLM 5.2 Highspeed"]],
};
const ls = { get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } } };
export const providerOf = (acc) => (accountKind(acc) === "glm" ? "zai" : "pi-claude-code-provider");

export function createNewChat({ ws, bus, getState, nav, rememberAccount, noteFor }) {
  let mode = "agent", account = accountOrDefault(ls.get("pi.v2.account", "")), project = ls.get("pi.v2.project", ""), worktree = false;
  let routeKey = null, wantOpen = null, lastSig = "";
  // workflows this folder can call (wf_for_project): its own first, then General. chosen = the one picked on the composer, if any.
  let wfs = { own: [], general: [] }, wfKey = null, chosen = null;
  const modelId = () => { const list = MODELS[providerOf(account)], want = ls.get("pi.v2.model." + providerOf(account), ""); return list.some((m) => m[0] === want) ? want : list[0][0]; };
  const modelLabel = () => (MODELS[providerOf(account)].find((m) => m[0] === modelId()) || [])[1] || modelId();

  const title = h("h1", { class: "hero-title" });
  const composer = createComposer({
    hero: true, placeholder: "Paste the intake here, or describe a task",
    onFlash: (k, t) => flash(k, t),
    onSend: (p) => start(p),
  });
  const ctxRow = h("div", { class: "hero-ctx" });
  const msg = h("div", { class: "hero-msg", role: "status" });
  const topbar = h("header", { class: "chat-head" },
    h("button", { class: "iconbtn only-narrow", type: "button", "aria-label": "Open sidebar", onClick: () => document.dispatchEvent(new CustomEvent("pi:sidebar")) }, icon("menu", 20)),
    h("div", { class: "chat-title" }, h("b", null, "New chat")));
  const el = h("section", { class: "newchat", "aria-label": "New chat" }, topbar, h("div", { class: "nc-body" }, h("div", { class: "hero" }, title, composer.el, ctxRow, msg)));

  function flash(kind, text) { msg.className = "hero-msg " + kind; msg.textContent = text; }

  function start({ text, images }) {
    let name = text.replace(/\s+/g, " ").trim();
    if (name.length > 40) name = name.slice(0, 40).replace(/\s\S*$/, "") + "…";
    const wf = chosen, planFirst = mode === "plan" && !wf;
    flash("", wf ? "Starting " + wf.name + "…" : "Starting…");
    wantOpen = { text, images, planFirst, wf, account };
    if (wf) name = wf.name + ": " + (name || "intake");
    // A workflow chat is created empty; the pasted text goes to the workflow engine as the intake instead of to the agent.
    ws.send({ type: "create", cwd: project, name: (name || "New chat").slice(0, 40), message: wf || planFirst ? "" : text, images: wf || planFirst ? [] : images, acc: account, provider: providerOf(account), model: modelId() });
  }
  bus.on("created", async (m) => {
    if (!wantOpen) return;
    const w = wantOpen; wantOpen = null;
    rememberAccount(m.id, w.account);                     // the account is chosen here and stays with the chat
    if (w.wf) {
      const r = await ws.call({ type: "wf_start_from_chat", workflowId: w.wf.id, chatId: String(m.id), input: w.text, images: w.images });
      noteFor(m.id, r.ok ? "" : "err", r.ok ? "Started " + w.wf.name + " (run " + String(r.runId).slice(-6) + "). Its steps are logged in full under Workflows." : "Could not start " + w.wf.name + ": " + (r.error || "unknown error"));
      chosen = null; lastSig = "";
    } else if (w.planFirst) { ws.send({ type: "send", id: m.id, message: "/plan" }); setTimeout(() => ws.send({ type: "send", id: m.id, message: w.text, images: w.images }), 300); }
    composer.clear(); flash("", "");
    location.hash = "#/sessions/" + encodeURIComponent(m.id);
  });
  bus.on("error", (m) => { if (!m.id && wantOpen) { wantOpen = null; flash("err", m.error || "Could not start the chat"); } });

  function drawChips(st) {
    const u = usageMap(st);
    const c = composer.chipsEl; clear(c);
    c.append(
      workflowChip(st),
      segmented({ options: [{ value: "agent", label: "Agent" }, { value: "plan", label: "Plan" }], value: mode, onChange: (v) => { mode = v; } }),
      h("span", { class: "grow" }),
      chip({ label: [modelLabel(), " ", icon("chevron", 12)], onClick: (e) => menu(e.currentTarget, MODELS[providerOf(account)].map((m) => ({ label: m[1], value: m[0], selected: m[0] === modelId() })), (it) => { ls.set("pi.v2.model." + providerOf(account), it.value); redraw(); }), title: "Model" }),
      chip({ label: [account, u[account] ? meter(u[account].pct, { small: true }) : null, u[account] ? h("span", { class: "mono" }, u[account].pct + "%") : null, " ", icon("chevron", 12)], dot: accountColor(account),
        onClick: (e) => menu(e.currentTarget, accountList().map((a) => ({ label: a.id, dot: a.color, hint: u[a.id] ? u[a.id].pct + "% · 5h" : "", selected: a.id === account, value: a.id })), (it) => { account = it.value; ls.set("pi.v2.account", account); redraw(); }), title: "Account for this chat. It stays fixed for the whole chat." }));
  }

  // The folder's project id for workflows (null for folders with spaces or odd characters, which cannot own workflows).
  const wfProject = (st) => { const p = projectOf(project, st.projects); return p ? workflowProjectId(p.name) : null; };
  function loadWorkflows(st) {
    const p = project ? wfProject(st) : null, key = project ? (p || "!") : "";
    if (key === wfKey) return; wfKey = key;
    if (key === "!") { wfs = { own: [], general: [] }; chosen = null; return; }
    ws.call({ type: "wf_for_project", project: p }).then((r) => {
      if (wfKey !== key) return;
      wfs = r.ok ? { own: r.own || [], general: r.general || [] } : { own: [], general: [] };
      if (chosen && ![...wfs.own, ...wfs.general].some((w) => w.id === chosen.id)) chosen = null;
      redraw();
    });
  }
  function workflowChip(st) {
    const p = projectOf(project, st.projects), blocked = !!project && !wfProject(st);
    const all = [...wfs.own, ...wfs.general];
    if (blocked) return chip({ label: ["Workflow"], title: (p ? p.name : baseName(project)) + " cannot own workflows (its folder name has spaces or odd characters), so workflow features are off for it.", disabled: true });
    return chip({
      label: [chosen ? chosen.name : "Workflow", " ", icon("chevron", 12)], dot: chosen ? "var(--accl)" : null, on: !!chosen,
      title: all.length ? "Run a workflow from this chat: paste the intake and the chat drives it." : "No workflows for this folder yet.",
      onClick: (e) => {
        const items = [{ label: "No workflow, just chat", value: null, selected: !chosen }];
        if (wfs.own.length) items.push({ title: (p ? p.name : "Project") + " workflows" }, ...wfs.own.map((w) => ({ label: w.name, value: w, selected: chosen && chosen.id === w.id, hint: w.enabled ? "" : "disabled" })));
        if (wfs.general.length) items.push({ title: "General" }, ...wfs.general.map((w) => ({ label: w.name, value: w, selected: chosen && chosen.id === w.id, hint: w.enabled ? "" : "disabled" })));
        menu(e.currentTarget, items, (it) => { chosen = it.value ? { id: it.value.id, name: it.value.name } : null; composer.setPlaceholder(chosen ? "Paste the intake for " + chosen.name : "Paste the intake here, or describe a task"); redraw(); });
      },
    });
  }

  function drawCtx(st) {
    clear(ctxRow);
    const proj = projectOf(project, st.projects);
    put(ctxRow,
      chip({ label: ["This computer"], title: "Where the chat runs. Other machines arrive with the Fleet phase.", disabled: true }),
      chip({ label: [proj ? proj.name : project ? baseName(project) : "Default folder", " ", icon("chevron", 12)], dot: "var(--proj)", title: project || "Your home folder", onClick: () => pickFolder() }),
      project ? h("span", { class: "mono ctx-path" }, project) : null,
      chip({ label: ["Worktree off"], title: "Run in a separate git worktree. Arrives with the workflows phase.", disabled: true }));
  }
  function pickFolder() {
    const st = getState();
    openFolderPicker({ projects: st.projects, recent: st.sessions.map((s) => s.cwd), current: project, onPick: (p) => { project = p; ls.set("pi.v2.project", p); redraw(); composer.focus(); } });
  }
  function redraw() { lastSig = ""; const st = getState(); drawTitle(st); drawChips(st); drawCtx(st); }
  function drawTitle(st) {
    const proj = projectOf(project, st.projects);
    title.textContent = "What should " + (proj ? proj.name : project ? baseName(project) : "Pi") + " work on?";
  }

  return {
    el, composer,
    update(st) {
      const key = "new:" + (st.route.project || "");
      if (key !== routeKey) { routeKey = key; if (st.route.project) { project = st.route.project; ls.set("pi.v2.project", project); } composer.focus(); }
      const sig = [key, project, account, mode, modelId(), JSON.stringify(usageMap(st)), st.projects.length, chosen && chosen.id, wfs.own.length + "/" + wfs.general.length].join("|");
      loadWorkflows(st);
      if (sig === lastSig) return;               // nothing this screen shows changed: don't rebuild (keeps open menus anchored)
      lastSig = sig; drawTitle(st); drawChips(st); drawCtx(st);
    },
    focus: () => composer.focus(),
    nav,
  };
}
