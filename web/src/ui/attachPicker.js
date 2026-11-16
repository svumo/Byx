// "Attach to this chat": pick skills, workflows, memory or projects and choose how far the change reaches (this chat,
// its project, or everywhere). Nothing is saved until Attach is pressed; then each change is one POST to
// /api/v2/attachments, and the server tells any running agent at its next pause (the chat shows that as a chip).
import { h, clear } from "../lib/dom.js";
import { modal, button, segmented } from "../components.js";
import { projectOf, sessionProject, baseName } from "../lib/group.js";
import { termRows } from "../lib/termData.js";
import { TYPES, TYPE_LABEL, resolveView, find, tickOf, chatAliases, scopeOf, chatKey } from "../lib/ticks.js";
import { loadSkills, loadWorkflows, loadMemory, loadAttach, setAttach } from "../lib/data.js";

export const tickBox = (state, extra) => h("span", { class: "tick " + tickOf(state).cls + (extra ? " " + extra : ""), "aria-hidden": "true" }, tickOf(state).glyph);

/**
 * opts: { ws, getState, session (the chat, or null), onApplied(), tab }
 * Returns { close }.
 */
export function openAttachPicker({ ws, getState, session, onApplied, tab: startTab }) {
  const st0 = getState();
  const proj = session ? sessionProject(session, st0.projects) : null;
  const levels = [...(session ? [["chat", "This chat"]] : []), ...(proj ? [["project", proj.name]] : []), ["everywhere", "Everywhere"]];
  let tab = TYPES.includes(startTab) ? startTab : "skill", level = levels[0][0], q = "";
  let data = st0.attach || {}, lists = { skill: null, workflow: null, memory: null, project: (st0.projects || []).map((p) => ({ id: p.name, name: p.name, description: p.path })) };
  const pending = new Map();                                   // "type\0id" -> mode ("on" or null = remove)
  const keyOf = (t, i) => t + "\0" + i;

  const view = () => (level === "chat" ? { project: proj ? proj.name : null, chats: chatAliases(session) } : level === "project" ? { project: proj.name } : {});
  const scope = () => (level === "chat" ? scopeOf.chat(chatKey(session)) : level === "project" ? scopeOf.project(proj.name) : "everywhere");
  const levelName = () => (level === "chat" ? "this chat only" : level === "project" ? "all " + chatsIn() + " chat" + (chatsIn() === 1 ? "" : "s") + " in " + proj.name : "every chat on every account");
  const chatsIn = () => termRows(getState().v2terms || []).filter((s) => proj && sessionProject(s, getState().projects) && sessionProject(s, getState().projects).name === proj.name).length;

  const tabsEl = h("div", { class: "pk-tabs", role: "tablist" });
  const seg = segmented({ options: levels.map(([v, l]) => ({ value: v, label: l })), value: level, onChange: (v) => { level = v; pending.clear(); draw(); } });
  const hint = h("div", { class: "pk-hint" });
  const search = h("input", { class: "field", type: "search", name: "q", placeholder: "Search", "aria-label": "Search" });
  search.addEventListener("input", () => { q = search.value; drawRows(); });
  const rowsEl = h("div", { class: "pk-rows" });
  const msg = h("div", { class: "pk-msg", role: "status" });
  const summary = h("div", { class: "pk-sum" });
  const goBtn = button("Attach", { variant: "primary", onClick: apply });
  const cancel = button("Cancel", { onClick: () => m.close() });
  const sub = h("div", { class: "pk-sub" }, session ? (session.name || baseName(session.cwd) || "Chat") + (proj ? " · " + proj.name : "") : "Everywhere");
  const body = h("div", { class: "pk" }, sub, tabsEl, h("div", { class: "pk-apply" }, h("span", { class: "sec-title" }, "Apply to"), seg), hint, search, rowsEl, msg);
  const m = modal({ title: "Attach to this chat", body, foot: [summary, cancel, goBtn] });
  m.box.classList.add("modal--picker");

  const itemsFor = (t) => lists[t];
  function stateOf(t, id) { const r = find(resolveView(data, view()), t, id); return r ? { state: r.state, source: r.source } : { state: "off", source: null }; }
  const srcLabel = (s) => (!s ? "" : s === "everywhere" ? "Everywhere" : s.startsWith("project:") ? s.slice(8) : "this chat");

  function rowInfo(t, it) {
    const k = keyOf(t, it.id), cur = stateOf(t, it.id), p = pending.has(k) ? pending.get(k) : undefined;
    if (p === "on") return { state: "ticked", note: "will attach", noteCls: "on", pend: true, cur };
    if (p === null) return { state: "off", note: "will detach", noteCls: "rm", pend: true, cur };
    if (cur.state === "inherited") return { state: "inherited", note: "already on · " + srcLabel(cur.source), noteCls: "", pend: false, cur };
    if (cur.state === "ticked") return { state: "ticked", note: "attached · " + (level === "chat" ? "this chat" : level === "project" ? proj.name : "everywhere"), noteCls: "on", pend: false, cur };
    if (cur.state === "excluded") return { state: "excluded", note: "excluded here", noteCls: "rm", pend: false, cur };
    return { state: "off", note: "", noteCls: "", pend: false, cur };
  }
  function toggle(t, it) {
    const k = keyOf(t, it.id), cur = stateOf(t, it.id);
    if (pending.has(k)) { pending.delete(k); return; }
    if (cur.state === "inherited") return;                    // already on from a broader level: exclude it from the Library tree instead
    pending.set(k, cur.state === "ticked" ? null : "on");
  }

  function drawTabs() {
    clear(tabsEl);
    for (const t of TYPES) {
      const n = itemsFor(t) ? itemsFor(t).length : "";
      tabsEl.append(h("button", { type: "button", role: "tab", class: "pk-tab" + (tab === t ? " on" : ""), "aria-selected": String(tab === t), onClick: () => { tab = t; q = ""; search.value = ""; draw(); } }, TYPE_LABEL[t], n !== "" ? h("span", { class: "pk-n" }, String(n)) : null));
    }
  }
  function drawRows() {
    clear(rowsEl);
    const list = itemsFor(tab);
    if (list === null) { rowsEl.append(h("div", { class: "empty-note" }, "Loading…")); return; }
    const needle = q.trim().toLowerCase();
    const shown = list.filter((it) => !needle || (it.name + " " + (it.description || "")).toLowerCase().includes(needle));
    if (!shown.length) rowsEl.append(h("div", { class: "empty-note" }, needle ? "Nothing matches " + q : tab === "skill" ? "No skills found on this machine." : tab === "workflow" ? "No workflows yet." : tab === "memory" ? "No memory scopes yet." : "No projects found."));
    for (const it of shown) {
      const info = rowInfo(tab, it), locked = info.cur.state === "inherited" && !info.pend;
      rowsEl.append(h("button", { type: "button", class: "pk-row" + (info.pend ? " pend" : "") + (locked ? " locked" : ""), "aria-pressed": String(info.state === "ticked"), title: locked ? "Already on from a broader level" : null,
        onClick: () => { toggle(tab, it); drawRows(); drawFoot(); } },
        tickBox(info.state), h("span", { class: "pk-main" }, h("b", null, it.name), it.description ? h("small", null, it.description) : null), h("span", { class: "pk-note " + info.noteCls }, info.note)));
    }
  }
  function drawFoot() {
    const on = [...pending.values()].filter((v) => v === "on").length, rm = pending.size - on;
    clear(summary);
    summary.append(pending.size ? h("span", null, [on ? on + " will attach" : "", on && rm ? " and " : "", rm ? rm + " will detach" : ""].join(""), " on ", h("b", null, levelName()), ".") : h("span", null, "Changes apply to ", h("b", null, levelName()), ". Running agents hear about it at their next pause."));
    goBtn.textContent = pending.size ? "Attach " + pending.size : "Done"; goBtn.disabled = false;
  }
  function draw() { seg.setValue(level); hint.textContent = level === "chat" ? "Only this chat gets it." : level === "project" ? "Every chat in " + proj.name + " gets it, including ones started later." : "Every chat on every account gets it."; drawTabs(); drawRows(); drawFoot(); }

  async function apply() {
    if (!pending.size) { m.close(); return; }
    goBtn.disabled = true; msg.textContent = ""; msg.className = "pk-msg";
    const errs = [];
    for (const [k, mode] of pending) { const i = k.indexOf("\0"), r = await setAttach(scope(), k.slice(0, i), k.slice(i + 1), mode); if (!r || !r.ok) errs.push((r && r.error) || "no answer"); }
    const fresh = await loadAttach(); if (fresh) data = fresh;
    if (errs.length) { msg.textContent = errs.length + " change" + (errs.length === 1 ? "" : "s") + " did not save: " + errs[0]; msg.className = "pk-msg err"; pending.clear(); draw(); return; }
    if (onApplied) onApplied(fresh);
    m.close();
  }

  draw();
  (async () => {
    const [sk, wf, mem, at] = await Promise.all([loadSkills(), loadWorkflows(ws), loadMemory(ws), loadAttach()]);
    if (at) data = at;
    lists.skill = (sk || []).map((s) => ({ id: s.id, name: s.name || s.id, description: s.description || "" }));
    lists.workflow = ((wf && wf.workflows) || []).map((w) => ({ id: w.id, name: w.name || w.id, description: (w.projectId ? w.projectId + " · " : "General · ") + w.nodes + " steps" }));
    lists.memory = (mem || []).map((x) => ({ id: x.scope, name: x.scope === "project" ? "Project memory" : x.scope, description: (x.exists ? "v" + x.version + " · " + x.size + " chars" : "empty") }));
    draw();
  })();
  return { close: m.close };
}
