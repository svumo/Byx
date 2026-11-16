// New chat: one big composer ("What should <project> work on?"), with Plan|Agent, workflow, model and account on the
// composer, and folder / machine / worktree underneath. A new chat is always a Claude Code terminal: Start sends
// `v2_term_create` (account, folder, model, mode and the first message in one go) and opens the terminal chat it answers with.
// Plan mode starts the terminal in plan mode. The model choices and the message shape live in lib/newChatModels.js.
import { h, clear, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { chip, segmented, meter, menu } from "../components.js";
import { createComposer } from "./composer.js";
import { openFolderPicker } from "./folderPicker.js";
import { accountList, accountColor, accountOrDefault, accountKind, usageMap, baseName, projectOf, workflowProjectId } from "../lib/group.js";
import { modelsFor, modelStorageKey, termModel, modelLabel as labelOf, newChatMessage, folderIssue, createStartTracker } from "../lib/newChatModels.js";

const ls = { get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } } };

export function createNewChat({ ws, bus, getState, nav, noteFor }) {
  let mode = "agent", account = accountOrDefault(ls.get("pi.v2.account", "")), project = ls.get("pi.v2.project", ""), worktree = false;
  let routeKey = null, lastSig = "";
  // workflows this folder can call (wf_for_project): its own first, then General. chosen = the one picked on the composer, if any.
  let wfs = { own: [], general: [] }, wfKey = null, chosen = null;
  const kind = () => accountKind(account);
  const modelKey = () => modelStorageKey(kind());
  const modelId = () => termModel(kind(), ls.get(modelKey(), ""));
  const modelLabel = () => labelOf(kind(), modelId());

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

  // One start at a time (lib/newChatModels.js createStartTracker): the create carries a request id of its own and only the answer with that id opens a chat.
  // While it waits the Send button is off and "Starting…" shows; a failure of any kind (an error answer, a lost socket, no answer in time) gives the button
  // back and leaves the typed text and images exactly where they were. Only a success clears the composer.
  const tracker = createStartTracker();
  let settling = false, giveUp = 0;
  function ended(failText) { clearTimeout(giveUp); settling = false; composer.setBusy(false); if (failText) flash("err", failText); }

  function start({ text, images }) {
    if (settling) { flash("", "Still starting your chat, one moment…"); return; }
    const st = getState(), issue = st.projects.length ? folderIssue(project, st.projects) : "";
    if (issue) { flash("err", issue); return; }
    let name = text.replace(/\s+/g, " ").trim();
    if (name.length > 40) name = name.slice(0, 40).replace(/\s\S*$/, "") + "…";
    const wf = chosen;
    if (wf) name = wf.name + ": " + (name || "intake");
    const b = tracker.begin({ text, images, wf });
    if (b.busy) { flash("", "Still starting your chat, one moment…"); return; }
    // A workflow chat is created empty; the pasted text goes to the workflow engine as the intake instead of to the agent.
    let out; try { out = newChatMessage({ text, images, name, account, kind: kind(), project, model: modelId(), plan: mode === "plan", workflow: !!wf, rid: b.rid }); } catch (e) { tracker.abort(); flash("err", e.message); return; }
    composer.setBusy(true); flash("", wf ? "Starting " + wf.name + "…" : "Starting…");
    giveUp = setTimeout(() => { if (tracker.expire()) ended("The server did not answer. Check the sidebar before trying again: the chat may have been started."); }, 20500);
    if (!ws.send(out)) { tracker.abort(); ended("Not connected to the server. Try again in a moment."); }
  }
  // The server answers a create with v2_term_created (the app has already added the terminal to its list by now).
  bus.on("v2_term_created", async (m) => {
    const w = tracker.claim(m); if (!w) return;                         // not the answer to a start this screen is waiting for
    const id = m.terminal && m.terminal.id; if (!id) { ended("The server did not say which terminal it started"); return; }
    settling = true; clearTimeout(giveUp);
    if (w.wf) {
      let r; try { r = await ws.call({ type: "wf_start_from_chat", workflowId: w.wf.id, chatId: String(id), input: w.text, images: w.images }); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
      noteFor(id, r && r.ok ? "" : "err", r && r.ok ? "Started " + w.wf.name + " (run " + String(r.runId).slice(-6) + "). Its steps are logged in full under Workflows." : "Could not start " + w.wf.name + ": " + ((r && r.error) || "unknown error"));
      chosen = null; lastSig = "";
    }
    composer.clear(); ended(); flash("", "");
    if (location.hash.startsWith("#/new")) location.hash = "#/sessions/" + encodeURIComponent(id);      // the chat is already in the sidebar if you moved on meanwhile
  });
  bus.on("v2_term_error", (m) => { if (tracker.failure(m)) ended(m.error || "Could not start the chat"); });

  function drawChips(st) {
    const u = usageMap(st);
    const c = composer.chipsEl; clear(c);
    c.append(
      workflowChip(st),
      segmented({ options: [{ value: "agent", label: "Agent" }, { value: "plan", label: "Plan" }], value: mode, onChange: (v) => { mode = v; } }),
      h("span", { class: "grow" }),
      chip({ label: [modelLabel(), " ", icon("chevron", 12)], onClick: (e) => menu(e.currentTarget, modelsFor(kind()).map((m) => ({ label: m[1], value: m[0], selected: m[0] === modelId() })), (it) => { ls.set(modelKey(), it.value); redraw(); }), title: "Model" }),
      chip({ label: [account, u[account] ? meter(u[account].pct, { small: true }) : null, u[account] ? h("span", { class: "mono" }, u[account].pct + "%") : null, " ", icon("chevron", 12)], dot: accountColor(account),
        onClick: (e) => menu(e.currentTarget, accountList().map((a) => ({ label: a.id, dot: a.color, hint: u[a.id] ? u[a.id].pct + "% · " + (u[a.id].win || "5h") : "", selected: a.id === account, value: a.id })), (it) => { account = it.value; ls.set("pi.v2.account", account); redraw(); }), title: "Account for this chat. It stays fixed for the whole chat." }));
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
    const proj = projectOf(project, st.projects), issue = st.projects.length ? folderIssue(project, st.projects) : "";     // a folder from an older visit that is not a project: said here, not at the first failed Start
    put(ctxRow,
      chip({ label: ["This computer"], title: "Where the chat runs. Other machines arrive with the Fleet phase.", disabled: true }),
      chip({ label: [proj ? proj.name : project ? baseName(project) : "Default folder", " ", icon("chevron", 12)], dot: "var(--proj)", title: project || "Your home folder", onClick: () => pickFolder() }),
      project ? h("span", { class: "mono ctx-path" }, project) : null,
      issue ? h("span", { class: "hero-msg err", role: "alert" }, issue) : null,
      chip({ label: ["Worktree off"], title: "Run in a separate git worktree. Not available from this screen yet.", disabled: true }));
  }
  function pickFolder() {
    const st = getState();
    openFolderPicker({ projects: st.projects, projectsOnly: true, current: folderIssue(project, st.projects) ? "" : project, onPick: (p) => { project = p; ls.set("pi.v2.project", p); redraw(); composer.focus(); } });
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
      if (st.conn !== "open" && tracker.abort()) ended("Lost the connection before the server answered. Check the sidebar before trying again: the chat may have been started.");
      const sig = [key, project, account, mode, modelId(),JSON.stringify(usageMap(st)), st.projects.length, chosen && chosen.id, wfs.own.length + "/" + wfs.general.length].join("|");
      loadWorkflows(st);
      if (sig === lastSig) return;               // nothing this screen shows changed: don't rebuild (keeps open menus anchored)
      lastSig = sig; drawTitle(st); drawChips(st); drawCtx(st);
    },
    focus: () => composer.focus(),
    nav,
  };
}
