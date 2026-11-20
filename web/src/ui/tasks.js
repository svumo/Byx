// Tasks: every task the server is working on, grouped by what needs attention, with a detail panel for the selected one.
// Real data only: GET /api/v2/tasks and the ws feed (tasks_all, task_update, load), detail from GET /api/v2/tasks/<id>.
// The server owns the work, so nothing here starts or stops anything by itself; the buttons call the task endpoints.
import { h, clear, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { menu, meter, armedButton, menuButton } from "../components.js";
import { accountColor, usageMap } from "../lib/group.js";
import {
  FILTERS, asFilter, tabCounts, groupTasks, applyScope, kindOf, stateLabel, rowNote, shortAgo, clockText, diffText, actionsFor, linksFor, timeline,
  itemFromTask, fromText, routerView, loadTask, loadWorkflowNames, taskAction, failText,
} from "../lib/tasksData.js";
import { needCard } from "./needsYou.js";
import { lightboxClick } from "./lightbox.js";

const ls = { get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } } };

function dotFor(t) {
  const k = kindOf(t);
  if (k === "review") return h("span", { class: "dot", style: { background: "var(--accl)" }, title: stateLabel(t) });
  const cls = { running: "running", needs: "needs", failed: "failed", stopped: "stopped", done: "idle" }[k] || "idle";
  return h("span", { class: "dot dot--" + cls, title: stateLabel(t) });
}
const tag = (label, dot, href) => { const kids = [dot ? h("span", { class: "dot", style: { background: dot } }) : null, label]; return href ? h("a", { class: "tk-tag", href }, ...kids) : h("span", { class: "tk-tag" }, ...kids); };

export function createTasks({ ws, getState }) {
  let filter = asFilter(ls.get("pi.v2.tasks.filter", "all")), project = "", server = "";
  let wfNames = {}, wfAt = 0, detail = { id: null, task: null, events: [], loadedFor: 0 }, last = null, listSig = "", detailSig = "";
  const msg = h("div", { class: "fl-msg", role: "status", hidden: true });
  let msgTimer = 0;
  const say = (text) => { msg.textContent = text; msg.hidden = !text; clearTimeout(msgTimer); if (text) msgTimer = setTimeout(() => say(""), 7000); };

  const head = h("header", { class: "page-head tk-head" });
  const tabs = h("div", { class: "tabs tk-tabs", role: "tablist" });
  const list = h("div", { class: "tk-list" });
  const pane = h("aside", { class: "tk-detail", "aria-label": "Task details" });
  const el = h("section", { class: "page tasks", "aria-label": "Tasks" }, head, tabs, msg, h("div", { class: "tk-cols" }, h("div", { class: "tk-listcol" }, list), pane));

  const menuBtn = () => menuButton();

  // ---- header
  function drawHead(st) {
    const L = st.taskLoad, c = st.taskCounts || { needs: 0, review: 0 };
    clear(head);
    put(head, menuBtn(),
      h("div", { class: "page-title" }, h("b", null, "Tasks"), h("span", null, "Everything runs on the server, whether or not this page is open")),
      h("span", { class: "grow" }),
      c.needs ? h("a", { class: "tk-needlink", href: "#/needs" }, h("span", { class: "dot dot--needs" }), c.needs + " need" + (c.needs === 1 ? "s" : "") + " you") : null,
      L ? h("div", { class: "tk-load", "aria-label": "Server load" },
        h("span", { class: "tk-load-i" }, h("span", { class: "dot" + (L.running ? " dot--running" : " dot--idle") }), L.running + " running"),
        h("span", { class: "tk-load-i hide-sm" }, "CPU", meter(L.cpuPct || 0, { small: true }), (L.cpuPct || 0) + "%"),
        h("span", { class: "tk-load-i hide-sm" }, "RAM", meter(L.ramTotalGB ? (L.ramUsedGB / L.ramTotalGB) * 100 : 0, { small: true }), L.ramUsedGB + " of " + L.ramTotalGB + " GB")) : null,
      h("a", { class: "btn btn--primary", href: "#/newtask" }, icon("plus", 15), "New task"));
  }

  function drawTabs(st) {
    const scoped = applyScope(st.tasks, { project, server }), counts = tabCounts(scoped);
    clear(tabs);
    for (const f of FILTERS) tabs.append(h("button", { type: "button", role: "tab", class: "tab" + (filter === f.id ? " on" : "") + (f.id === "needs" && counts.needs ? " tab--needs" : ""), "aria-selected": String(filter === f.id), onClick: () => { filter = f.id; ls.set("pi.v2.tasks.filter", f.id); render(getState(), true); } }, f.label, h("span", { class: "tab-n" }, String(counts[f.id]))));
    tabs.append(h("span", { class: "grow" }));
    const projects = [...new Set(st.tasks.map((t) => t.projectId).filter(Boolean))].sort(), servers = [...new Set(st.tasks.map((t) => t.machine).filter(Boolean))].sort();
    const hasUnrouted = st.tasks.some((t) => !t.projectId);
    tabs.append(
      h("button", { class: "chip", type: "button", "aria-haspopup": "menu", onClick: (e) => menu(e.currentTarget, [{ label: "All projects", value: "", selected: !project }, ...projects.map((p) => ({ label: p, value: p, dot: "var(--proj)", selected: project === p })), ...(hasUnrouted ? [{ label: "Not routed yet", value: "!", selected: project === "!" }] : [])], (it) => { project = it.value; render(getState(), true); }) },
        h("span", { class: "dot", style: { background: "var(--proj)" } }), project === "!" ? "Not routed" : project || "All projects", icon("chevron", 12)),
      h("button", { class: "chip", type: "button", "aria-haspopup": "menu", onClick: (e) => menu(e.currentTarget, [{ label: "All servers", value: "", selected: !server }, ...servers.map((s) => ({ label: s, value: s, selected: server === s }))], (it) => { server = it.value; render(getState(), true); }) }, server || "All servers", icon("chevron", 12)));
  }

  // ---- list
  function row(t, st, sel) {
    const u = usageMap(st), acc = t.account, usage = acc && u[acc] ? u[acc].pct + "%" : "";
    const wf = t.workflowId ? wfNames[t.workflowId] || "" : "";
    const note = rowNote(t), noteTone = t.state === "failed" ? "var(--err)" : t.state === "needs_you" ? "var(--warn)" : t.state === "review" ? "var(--accl)" : "";
    return h("a", { class: "tk-row" + (sel ? " on" : ""), href: "#/tasks/" + encodeURIComponent(t.id), "aria-current": sel ? "true" : null },
      dotFor(t),
      h("div", { class: "tk-main" },
        h("span", { class: "tk-title" }, t.title),
        h("span", { class: "tk-sub" }, t.projectId ? h("span", { class: "tk-proj" }, h("span", { class: "dot", style: { background: "var(--proj)" } }), t.projectId) : h("span", { class: "tk-proj tk-dim" }, "not routed yet"), wf ? h("span", null, wf) : null, note ? h("span", { style: noteTone ? { color: noteTone } : null }, "· " + note) : null)),
      h("span", { class: "tk-acc hide-md" }, acc ? [h("span", { class: "dot", style: { background: accountColor(acc) } }), acc, usage ? h("span", { class: "tk-dim" }, usage) : null] : h("span", { class: "tk-dim" }, "no account yet")),
      h("span", { class: "tk-mach hide-lg" }, t.machine || ""),
      h("span", { class: "tk-time mono" }, shortAgo(t.updatedAt)));
  }

  function drawList(st) {
    clear(list);
    if (!st.tasksReady) { put(list, h("div", { class: "empty" }, h("p", null, "Loading tasks…"))); return; }
    const scoped = applyScope(st.tasks, { project, server }), groups = groupTasks(scoped, filter);
    if (!st.tasks.length) { put(list, h("div", { class: "empty" }, h("b", null, "No tasks yet"), h("p", null, "Paste an intake and Pi works out which project it belongs to, then runs that project's workflow in the background."), h("a", { class: "btn btn--primary", href: "#/newtask" }, icon("plus", 15), "New task"))); return; }
    if (!groups.length) { put(list, h("div", { class: "empty" }, h("b", null, "Nothing here"), h("p", null, filter === "all" ? "No task matches these filters." : "No " + FILTERS.find((f) => f.id === filter).label.toLowerCase() + " tasks" + (project || server ? " for these filters." : "."), " "))); return; }
    for (const g of groups) {
      put(list, h("div", { class: "tk-group" }, h("span", { class: "tk-group-t", style: { color: g.color } }, g.title), h("span", { class: "tk-dim" }, String(g.count))));
      for (const t of g.rows) put(list, row(t, st, st.route.id === t.id));
    }
  }

  // ---- detail
  async function fetchDetail(id) {
    const r = await loadTask(id);
    if (detail.id !== id) return;
    if (r) { detail = { ...detail, task: r.task, events: r.events || [], missing: false, loadedFor: r.task.updatedAt }; }
    else detail = { ...detail, missing: !detail.task, failed: true };
    drawDetail(getState());
  }

  const act = async (t, id) => {
    const r = await taskAction(t.id, id);
    if (!r || !r.ok) say(failText(r));
    else { say(""); fetchDetail(t.id); }
  };

  function drawDetail(st) {
    clear(pane);
    const id = st.route.id;
    pane.classList.toggle("tk-detail--empty", !id);
    if (!id) { put(pane, h("div", { class: "empty" }, h("b", null, "Select a task"), h("p", null, "Its request, what has happened so far and what you can do with it show here."))); return; }
    const t = (st.tasks || []).find((x) => x.id === id) || detail.task;
    put(pane, h("a", { class: "tk-back only-narrow", href: "#/tasks" }, icon("chevron", 14), "All tasks"));
    if (!t) { put(pane, h("div", { class: "empty" }, h("b", null, detail.missing ? "No such task" : "Loading…"), detail.missing ? h("p", null, "It may have been removed.") : null)); return; }
    const k = kindOf(t), r = routerView(t), L = linksFor(t), wf = t.workflowId ? wfNames[t.workflowId] : "";
    const accUse = t.account && usageMap(st)[t.account] ? usageMap(st)[t.account].pct + "%" : "";
    // header
    put(pane, h("div", { class: "tk-d-head" },
      h("div", { class: "tk-d-title" }, h("b", null, t.title), h("span", { class: "tk-pill tk-pill--" + k }, dotFor(t), stateLabel(t))),
      h("div", { class: "tk-tags" },
        t.projectId ? tag(t.projectId, "var(--proj)", "#/project/" + encodeURIComponent(t.projectId)) : tag("not routed yet"),
        wf ? tag(wf, "var(--accl)") : null, t.machine ? tag(t.machine) : null,
        t.account ? tag(t.account + (accUse ? " " + accUse : ""), accountColor(t.account)) : null,
        t.mode === "plan" ? tag("Plan mode") : null, t.attempt > 1 ? tag("Attempt " + t.attempt) : null),
      t.reason && k !== "running" && t.state !== "failed" ? h("div", { class: "tk-reason" }, t.reason) : null));
    // what you asked
    const asked = h("div", { class: "tk-d-sec" }, h("span", { class: "sec-title" }, "What you asked"), h("p", { class: "tk-quote" }, t.text));
    if (t.images && t.images.length) put(asked, h("div", { class: "previews" }, ...t.images.map((im) => h("a", { class: "pv", href: "/api/v2/tasks/" + encodeURIComponent(t.id) + "/image/" + im.n, target: "_blank", rel: "noopener", onClick: lightboxClick("/api/v2/tasks/" + encodeURIComponent(t.id) + "/image/" + im.n, "attachment " + im.n) }, h("img", { src: "/api/v2/tasks/" + encodeURIComponent(t.id) + "/image/" + im.n, alt: "attachment " + im.n })))));
    put(asked, h("span", { class: "tk-hint" }, (r && r.project ? "Routed to " + r.project + " with " + r.percent + "% confidence, from " : "From ") + fromText(t) + " at " + clockText(t.createdAt)));
    put(pane, asked);
    // waiting on you
    const item = itemFromTask(t);
    if (item) put(pane, h("div", { class: "tk-d-sec" }, needCard(item, { after: () => fetchDetail(t.id) })));
    // what happened
    const tl = timeline(detail.id === t.id ? detail.events : []);
    put(pane, h("div", { class: "tk-d-sec tk-d-grow" }, h("span", { class: "sec-title" }, "What's happened"),
      tl.length ? h("div", { class: "tk-tl" }, ...tl.map((e, i) => h("div", { class: "tk-ev" }, h("span", { class: "mono tk-dim tk-ev-at" }, clockText(e.at)), h("span", { class: "dot", style: { background: e.dot, ...(i === 0 && t.state === "running" ? { animation: "pulse 1.6s ease-in-out infinite" } : {}) } }), h("span", { style: { color: e.tone } }, e.text))))
        : h("span", { class: "tk-hint" }, detail.id === t.id && detail.loadedFor ? "Nothing recorded yet." : detail.id === t.id && detail.failed ? "Could not load what has happened. The server did not answer for this task." : "Loading…")));
    // output + actions
    const d = diffText(t.result);
    const foot = h("div", { class: "tk-d-foot" });
    const out = [];
    if (d) out.push(h("span", { class: "mono" }, h("span", { style: { color: "var(--live)" } }, d.plus), " ", h("span", { style: { color: "var(--err)" } }, d.minus), " in " + d.files));
    if (L.branch) out.push(h("span", { class: "mono tk-dim", title: L.worktree || "" }, L.branch));
    if (t.result && t.result.summary) out.push(h("span", { class: "tk-sum" }, t.result.summary));
    if (out.length) put(foot, h("div", { class: "tk-out" }, h("span", { class: "tk-dim" }, "Output so far"), ...out));
    const buttons = h("div", { class: "tk-actions" });
    if (L.chat) put(buttons, h("a", { class: "btn btn--primary", href: L.chat }, "Open chat"));
    if (L.terminal) put(buttons, h("a", { class: L.chat ? "btn" : "btn btn--primary", href: L.terminal }, "Open terminal"));
    const dup = item && item.kind === "failed" ? ["retry", "stop"] : [];     // the failed card above already has these
    for (const a of actionsFor(t).filter((x) => !dup.includes(x.id))) put(buttons, a.id === "stop" ? armedButton({ label: a.label, confirmLabel: "Confirm " + a.label.toLowerCase(), variant: "danger", onConfirm: () => act(t, a.id) }) : h("button", { class: "btn" + (a.primary ? " btn--primary" : ""), type: "button", onClick: () => act(t, a.id) }, a.label));
    put(foot, buttons);
    put(pane, foot);
  }

  async function ensureNames() {
    if (Date.now() - wfAt < 60000) return;
    wfAt = Date.now();
    const n = await loadWorkflowNames(ws);
    if (n) { wfNames = n; listSig = ""; render(getState(), true); }
  }

  function render(st, force) {
    const id = st.route.id;
    el.classList.toggle("tasks--sel", !!id);
    ensureNames();
    if (id && detail.id !== id) { detail = { id, task: (st.tasks || []).find((x) => x.id === id) || null, events: [], loadedFor: 0 }; detailSig = ""; fetchDetail(id); }
    if (!id && detail.id) detail = { id: null, task: null, events: [], loadedFor: 0 };
    const sel = id ? (st.tasks || []).find((x) => x.id === id) : null;
    // keep the open task's timeline fresh: one extra GET when the server says it changed
    if (sel && detail.id === id && detail.loadedFor && sel.updatedAt !== detail.loadedFor && !el._fetching) { el._fetching = true; fetchDetail(id).finally(() => { el._fetching = false; }); }
    const lsig = JSON.stringify([filter, project, server, st.tasksReady, st.route.id, (st.tasks || []).map((t) => [t.id, t.state, t.updatedAt, t.account, t.machine]), Object.keys(wfNames).length, st.usageAll && st.usageAll.length]);
    const dsig = JSON.stringify([id, sel && sel.updatedAt, sel && sel.state, detail.events.length, detail.loadedFor, st.usageAll && st.usageAll.length, detail.missing, detail.failed, Object.keys(wfNames).length]);
    drawHead(st);
    if (force || lsig !== listSig) { listSig = lsig; drawTabs(st); drawList(st); }
    if (force || dsig !== detailSig) { detailSig = dsig; drawDetail(st); }
  }

  return { el, update(st) { render(st, false); } };
}
