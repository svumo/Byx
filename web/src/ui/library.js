// Library: skills, workflows, MCP servers and prompts, and where each one applies (workflow memory is the same screen, embedded in the Memory page: tabs: ["memory"]). The tick tree (Everywhere > project > chat) and
// the "Live now" list are driven by GET/POST /api/v2/attachments; the lists come from /api/v2/skills, wf_overview, /api/library
// and wf_mem_list. Closest level wins; a change reaches running agents at their next pause, with no restart.
import { h, clear, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { switchEl, chip, menuButton } from "../components.js";
import { projectOf } from "../lib/group.js";
import { termRows } from "../lib/termData.js";
import { mcpView } from "../lib/mcpView.js";
import { treeRows, nextMode, scopeSummary, withMode, liveHolders, find, summarizeScope, resolveView, chatAliases, chatKey, scopeOf, tickOf } from "../lib/ticks.js";
import { filterSkills, STATUS_LABEL } from "../lib/fleet.js";
import { statusOf } from "../lib/group.js";
import { tickBox } from "./attachPicker.js";
import { loadSkills, loadWorkflows, loadMemory, loadLibrary, loadLibraryItem, loadMemoryText, setAttach, loadPrompts, savePrompt, deletePrompt } from "../lib/data.js";
import { dropPromptCache } from "./mention.js";
import { setArchived, has, visibleSkills, archivedSkillRows, groupSkills, RULES } from "../lib/archive.js";

const ls = { get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } } };
const TABS = [["skill", "Skills"], ["workflow", "Workflows"], ["mcp", "MCP"], ["prompt", "Prompts"], ["memory", "Memory"]];
const KIND_ICON = { skill: "bolt", workflow: "flow", memory: "book", prompt: "book", mcp: "server" };
const KIND_COLOR = { skill: "var(--skill)", workflow: "var(--accl)", memory: "var(--tx2)", prompt: "var(--tx2)", mcp: "var(--proj)" };

export const memoryName = (scope) => (scope === "project" ? "Project memory" : scope.startsWith("node:") ? "Step memory · " + scope.slice(5) : scope.startsWith("project:") ? scope.slice(8) + " memory" : scope);

// tabs: which tabs this instance shows. The Library page shows all but memory; the Memory page embeds one with only "memory" (embedded: no page header or tab bar of its own).
export const LIBRARY_TABS = ["skill", "workflow", "mcp", "prompt"];
export function createLibrary({ ws, getState, setState, openAttach, refreshAttach, setLayout, tabs = LIBRARY_TABS, embedded = false }) {
  const tabSet = TABS.filter(([id]) => tabs.includes(id)), tabKey = embedded ? "pi.v2.lib.tab.embedded" : "pi.v2.lib.tab";
  const savedTab = ls.get(tabKey, tabSet[0][0]);
  let tab = tabSet.some(([id]) => id === savedTab) ? savedTab : tabSet[0][0], sel = {}, chipSel = { skill: "all", workflow: "all", prompt: "all", mcp: "all" }, q = "", sub = "where";
  if (!TABS.some((t) => t[0] === tab)) tab = "skill";
  const L = { skill: null, workflow: null, memory: null, library: null, prompts: [], projects: [], mcp: [], queue: [] };      // queue: memory additions waiting for a person (after-run reviews, agents' proposals)      // null = not loaded yet
  let edit = null, editEl = null;                                                          // the open new/edit prompt form: { id|null, title, body }; editEl is built once so a background redraw never eats what is being typed
  const text = new Map();                                                                  // "type\0id" -> loaded text result
  let loadedAt = 0, loading = false, last = null;

  const head = h("header", { class: "page-head" });
  const tabsEl = h("div", { class: "tabs", role: "tablist" });
  const listEl = h("section", { class: "lib-list", "aria-label": "Items" });
  const detail = h("section", { class: "lib-detail", "aria-label": "Details" });
  const el = h("section", { class: "page library" + (embedded ? " library--embedded" : ""), "aria-label": embedded ? "Workflow memory" : "Library" }, head, tabsEl, h("div", { class: "lib-body" }, listEl, detail));
  head.hidden = embedded; tabsEl.hidden = tabSet.length < 2;

  // Archived skills (hidden from the list, never deleted): saved per login with the sidebar layout.
  const archived = () => (getState().sidebar || {}).archivedSkills || [];
  const archiveSkills = (ids, on) => { if (setLayout && ids.length) setLayout({ archivedSkills: setArchived(archived(), ids, on) }); };

  async function load(force) {
    if (loading || (!force && L.skill && Date.now() - loadedAt < 20000)) return;
    loading = true;
    const [sk, wf, mem, lib, pr, qu] = await Promise.all([loadSkills(), loadWorkflows(ws), loadMemory(ws), loadLibrary(), loadPrompts(), ws.call({ type: "wf_mem_queue" }).catch(() => null)]);
    L.queue = qu && qu.ok ? qu.queue || [] : L.queue;
    if (pr) L.prompts = pr;
    L.skill = sk || []; L.workflow = wf ? wf.workflows : []; L.projects = wf ? wf.projects : []; L.mcp = wf ? wf.mcp : []; L.memory = mem || []; L.library = lib || { items: [], counts: {}, exists: false };
    loadedAt = Date.now(); loading = false; render();
  }

  // ---- the items of the current tab, normalised: { id, name, desc, type }
  const items = (t) => {
    if (t === "skill") return (L.skill || []).map((s) => ({ id: s.id, name: s.name || s.id, desc: s.description || "", type: "skill", sources: s.sources || [] }));
    if (t === "workflow") return (L.workflow || []).map((w) => ({ id: w.id, name: w.name || w.id, desc: (w.projectId ? "Project · " + w.projectId : "General") + " · " + w.nodes + " steps" + (w.enabled ? "" : " · off"), type: "workflow", projectId: w.projectId || null }));
    if (t === "mcp") return (L.mcp || []).map(mcpView);
    if (t === "memory") return (L.memory || []).map((m) => { const n = (L.queue || []).filter((x) => x.scope === m.scope).length; return { id: m.scope, name: memoryName(m.scope), desc: (m.exists ? "v" + m.version + " · " + m.size + " characters" : "empty so far") + (n ? " · " + n + " suggested" : ""), type: "memory", exists: m.exists }; });
    const mine = (L.prompts || []).map((p) => ({ id: "my:" + p.id, rawId: p.id, name: p.title, desc: (p.body.split(/\r?\n/).find((l) => l.trim()) || "").trim().slice(0, 140), type: "prompt", ptype: "custom", body: p.body, sources: [] }));
    return [...mine, ...((L.library && L.library.items) || []).map((i) => ({ id: i.id, name: i.name, desc: i.description || "", type: "prompt", ptype: i.type, sources: i.sources || [] }))];
  };
  const attachable = (t) => t !== "prompt" && t !== "mcp";

  function counts() { return { skill: L.skill ? visibleSkills(L.skill, archived()).length : "", workflow: L.workflow ? L.workflow.length : "", mcp: L.skill ? (L.mcp || []).length : "", prompt: L.library ? (L.library.items || []).length + (L.prompts || []).length : "", memory: L.memory ? L.memory.length : "" }; }

  function drawHead() {
    clear(head);
    put(head, menuButton(),
      h("div", { class: "page-title" }, h("b", null, "Library"), h("span", null, "Skills, workflows, MCP servers and prompts, and where each one applies")));
  }
  function drawTabs() {
    clear(tabsEl); const n = counts();
    for (const [id, label] of tabSet) tabsEl.append(h("button", { type: "button", role: "tab", class: "tab" + (tab === id ? " on" : ""), "aria-selected": String(tab === id), onClick: () => { tab = id; q = ""; sub = "where"; ls.set(tabKey, id); render(); } }, label, n[id] !== "" ? h("span", { class: "tab-n" }, String(n[id])) : null));
  }

  // ---- left list
  // The search box is built once so a background refresh never steals focus or the half-typed text.
  const search = h("input", { class: "field", type: "search", name: "q", "aria-label": "Filter" });
  search.addEventListener("input", () => { q = search.value; if (last) drawListBody(last); });
  const chips = h("div", { class: "lib-chips" });
  const rows = h("div", { class: "lib-rows", id: "lib-rows" });
  const newBtn = h("button", { type: "button", class: "btn btn--primary pr-new", onClick: () => openEditor(null) }, icon("plus", 15), "New prompt");
  listEl.append(h("div", { class: "lib-filter" }, newBtn, search, chips), rows);
  function drawList(st) {
    const keep = rows.scrollTop;
    newBtn.hidden = tab !== "prompt";
    search.placeholder = "Filter " + TABS.find((t) => t[0] === tab)[1].toLowerCase();
    if (search.value !== q) search.value = q;
    clear(chips); drawChips(chips, st); drawBulk(chips, st); drawListBody(st);
    rows.scrollTop = keep;
  }
  function drawChips(box, st) {
    const mk = (v, label, n) => h("button", { type: "button", class: "fchip" + (chipSel[tab] === v ? " on" : ""), onClick: () => { chipSel[tab] = v; render(); } }, label, n != null ? h("span", null, String(n)) : null);
    if (tab === "skill") {
      const all = visibleSkills(L.skill || [], archived()), gone = archivedSkillRows(L.skill || [], archived());
      box.append(mk("all", "All", all.length), mk("active", "Active", filterSkills(all, st.attach, { chip: "active" }).length), mk("off", "Not attached", filterSkills(all, st.attach, { chip: "off" }).length), ...(gone.length || chipSel.skill === "archived" ? [mk("archived", "Archived", gone.length)] : []));
    } else if (tab === "workflow") {
      box.append(mk("all", "All"), mk("general", "General"), ...(L.projects || []).slice(0, 6).map((p) => mk("p:" + p.name, p.name)));
    } else if (tab === "mcp") {
      const all = (L.mcp || []).map(mcpView);
      box.append(mk("all", "All", all.length), mk("ready", "Ready", all.filter((x) => x.ready).length), mk("setup", "Needs setup", all.filter((x) => !x.ready).length), mk("used", "Used by a step", all.filter((x) => (x.raw.usedBy || []).length).length));
    } else if (tab === "prompt") {
      const c = (L.library && L.library.counts) || {};
      box.append(mk("all", "All"), mk("mine", "My prompts", (L.prompts || []).length), ...Object.keys(c).sort().map((k) => mk("t:" + k, k, c[k])));
    }
  }
  // One tap to put the whole shown list away: "Not attached" or a search, then Archive N. On the Archived chip it is Restore.
  function drawBulk(box, st) {
    if (tab !== "skill" || L.skill === null || (chipSel.skill !== "off" && chipSel.skill !== "archived" && !q.trim())) return;
    const shown = visible(st).map((i) => i.id), restore = chipSel.skill === "archived";
    if (!shown.length) return;
    box.append(h("button", { type: "button", class: "fchip fchip--act", title: restore ? "Bring these back" : "Hide these from the list. Nothing is deleted.", onClick: () => archiveSkills(shown, !restore) }, (restore ? "Restore " : "Archive ") + shown.length + (restore ? "" : " shown")));
  }
  function visible(st) {
    let list = items(tab);
    const f = chipSel[tab], needle = q.trim().toLowerCase();
    if (tab === "skill") {
      const inArch = (i) => has(archived(), i.id);
      if (f === "archived") list = list.filter(inArch);
      else { list = list.filter((i) => !inArch(i)); if (f !== "all") { const ok = new Set(filterSkills(L.skill || [], st.attach, { chip: f }).map((s) => s.id)); list = list.filter((i) => ok.has(i.id)); } }
    }
    if (tab === "workflow") { if (f === "general") list = list.filter((i) => !i.projectId); else if (f.startsWith("p:")) list = list.filter((i) => i.projectId === f.slice(2)); }
    if (tab === "mcp") { if (f === "ready") list = list.filter((i) => i.ready); else if (f === "setup") list = list.filter((i) => !i.ready); else if (f === "used") list = list.filter((i) => (i.raw.usedBy || []).length); }
    if (tab === "prompt" && f === "mine") list = list.filter((i) => i.ptype === "custom");
    if (tab === "prompt" && f.startsWith("t:")) list = list.filter((i) => i.ptype === f.slice(2));
    if (needle) list = list.filter((i) => (i.name + " " + i.desc).toLowerCase().includes(needle));
    return list;
  }
  function drawListBody(st) {
    const box = rows; clear(box);
    if (L.skill === null) { box.append(h("div", { class: "empty-note" }, "Loading…")); return; }
    const list = visible(st);
    if (!list.length) box.append(h("div", { class: "empty-note" }, q ? "Nothing matches " + q : tab === "skill" ? "No skills found on this machine." : tab === "workflow" ? "No workflows here." : tab === "mcp" ? "No MCP servers are set up. Servers you have not installed yet are listed under Prompts." : tab === "memory" ? "No memory yet." : "The prompt library is empty or not installed."));
    if (tab === "skill" && list.length) box.append(h("p", { class: "lib-rule" }, RULES.skills));
    const buckets = tab === "skill" ? groupSkills(list) : [{ label: "", items: list }], restoring = tab === "skill" && chipSel.skill === "archived";
    for (const bucket of buckets) {
      if (bucket.label) box.append(h("div", { class: "lib-group" }, h("span", { class: "lib-group-t" }, bucket.label), h("span", { class: "lib-group-n" }, bucket.items.length + (bucket.items.length === 1 ? " skill" : " skills")),
        h("button", { type: "button", class: "linkbtn", title: (restoring ? "Bring back" : "Hide") + " every skill in " + bucket.label, onClick: () => archiveSkills(bucket.items.map((i) => i.id), !restoring) }, restoring ? "Restore all" : "Archive all")));
    for (const it of bucket.items) {
      const on = sel[tab] === it.id, sum = attachable(tab) ? scopeSummary(st.attach, tab, it.id) : null;
      const row = h("div", { class: "lrow" + (on ? " on" : "") + ((sum ? sum.active : it.ready) ? "" : " dim"), role: "button", tabindex: "0", "aria-pressed": String(on) },
        h("span", { class: "lrow-i", style: { color: KIND_COLOR[tab] } }, icon(KIND_ICON[tab], 16)),
        h("span", { class: "lrow-m" }, h("b", null, it.name), h("small", null, it.desc), sum ? h("span", { class: "lrow-s" + (sum.active ? " act" : "") }, sum.text) : it.status ? h("span", { class: "lrow-s" + (it.ready ? " act" : "") }, it.status) : it.ptype ? h("span", { class: "lrow-s" + (it.ptype === "custom" ? " act" : "") }, it.ptype === "custom" ? "yours" : it.ptype) : null),
        sum ? switchEl({ checked: sum.text === "Everywhere", label: "Attach " + it.name + " everywhere", onChange: (v) => setTick("everywhere", tab, it.id, v ? "on" : null) }) : null);
      row.addEventListener("click", (e) => { if (e.target.closest(".switch")) return; sel[tab] = it.id; sub = "where"; edit = null; editEl = null; render(); });
      row.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target === row) { e.preventDefault(); sel[tab] = it.id; sub = "where"; edit = null; editEl = null; render(); } });
      box.append(row);
    }
    }
  }

  // ---- saving a tick: optimistic update of the shared attach data, then POST, then re-read (which also reverts a failure)
  async function setTick(scope, type, id, mode) {
    setState({ attach: withMode(getState().attach, scope, type, id, mode) });
    const r = await setAttach(scope, type, id, mode); refreshAttach();
    if (!r || !r.ok) { const f = detail.querySelector(".lib-msg"); if (f) f.textContent = "Could not save: " + ((r && r.error) || "no answer"); }
  }
  const clickRow = (type, id, r) => { if (r.kind === "h") return; setTick(r.scope, type, id, nextMode(r.state, r.level)); };

  // ---- right detail
  // ---- custom prompts: the form, saving, deleting and copying a library command into "yours"
  const MAX_TITLE = 80, MAX_BODY = 20000;
  function openEditor(p) {
    tab = "prompt"; ls.set("pi.v2.lib.tab", "prompt");
    edit = p ? { id: p.rawId, title: p.name, body: p.body } : { id: null, title: "", body: "" };
    editEl = null; render();
    const t = detail.querySelector(".pr-form input"); if (t) t.focus();
  }
  const closeEditor = () => { edit = null; editEl = null; render(); };
  const say = (msg, ok) => { const f = detail.querySelector(".lib-msg"); if (f) { f.textContent = msg || ""; f.classList.toggle("ok", !!ok); } };
  const afterSave = (r) => { L.prompts = r.prompts || L.prompts; dropPromptCache(); sel.prompt = "my:" + r.prompt.id; chipSel.prompt = "all"; q = ""; edit = null; editEl = null; render(); };

  function buildEditor() {
    const draft = edit;
    const title = h("input", { class: "field", type: "text", name: "title", maxlength: String(MAX_TITLE), placeholder: "Short name, e.g. Review this diff", value: draft.title });
    const body = h("textarea", { class: "field", name: "body", rows: "10", placeholder: "The text that gets pasted into the message", spellcheck: "true" }); body.value = draft.body;
    const count = h("span", { class: "pr-count" });
    const msg = h("div", { class: "lib-msg", role: "status" });
    const sync = () => { draft.title = title.value; draft.body = body.value; count.textContent = body.value.length + " / " + MAX_BODY; };
    title.addEventListener("input", sync); body.addEventListener("input", sync); sync();
    const save = h("button", { type: "button", class: "btn btn--primary", onClick: async () => {
      sync(); if (!draft.title.trim()) { msg.textContent = "Give it a name."; return; } if (!draft.body.trim()) { msg.textContent = "Write the prompt text."; return; }
      save.disabled = true; msg.textContent = "";
      const r = await savePrompt(draft.id, draft.title, draft.body); save.disabled = false;
      if (!r || !r.ok) { msg.textContent = "Could not save: " + ((r && r.error) || "no answer"); return; }
      afterSave(r);
    } }, draft.id ? "Save changes" : "Save prompt");
    return h("div", { class: "ld-body" }, h("form", { class: "pr-form", onSubmit: (e) => e.preventDefault() },
      h("label", null, "Name", title), h("label", null, "Prompt text", body), count,
      h("div", { class: "pr-acts" }, save, h("button", { type: "button", class: "btn", onClick: closeEditor }, "Cancel"))), msg);
  }

  async function copyToMine(cur) {
    say("Copying…", true);
    const r = await loadLibraryItem(cur.ptype, cur.id);
    if (!r || !r.ok || !String(r.text || "").trim()) { say("Could not read this command's text."); return; }
    const text = String(r.text).replace(/^﻿?---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/, "").trim();      // the YAML header is not part of the prompt
    if (!text) { say("This command has no text after its header."); return; }
    const res = await savePrompt(null, String(cur.name || cur.id).slice(0, MAX_TITLE), text.slice(0, MAX_BODY));
    if (!res || !res.ok) { say("Could not save: " + ((res && res.error) || "no answer")); return; }
    afterSave(res);
    say(text.length > MAX_BODY ? "Copied to your prompts (shortened to fit)." : "Copied to your prompts. Type @ in a chat to use it.", true);
  }

  function promptActions(cur) {
    if (cur.ptype === "custom") {
      let armed = false, timer = 0;
      const del = h("button", { type: "button", class: "btn btn--danger", onClick: async () => {
        if (!armed) { armed = true; del.textContent = "Really delete?"; del.classList.add("btn--armed"); timer = setTimeout(() => { armed = false; del.textContent = "Delete"; del.classList.remove("btn--armed"); }, 4000); return; }
        clearTimeout(timer); del.disabled = true; const r = await deletePrompt(cur.rawId);
        if (!r || !r.ok) { del.disabled = false; say("Could not delete: " + ((r && r.error) || "no answer")); return; }
        L.prompts = r.prompts || []; dropPromptCache(); delete sel.prompt; render();
      } }, "Delete");
      return h("div", { class: "pr-acts" }, h("button", { type: "button", class: "btn", onClick: () => openEditor(cur) }, "Edit"), del);
    }
    if (cur.ptype === "command") return h("div", { class: "pr-acts" }, h("button", { type: "button", class: "btn btn--primary", onClick: () => copyToMine(cur) }, "Copy to my prompts"));
    return null;
  }

  function drawDetail(st) {
    if (tab === "prompt" && edit) {      // the form stays as it is while the store redraws around it
      if (!editEl) editEl = buildEditor();
      if (detail.firstChild !== editEl) { clear(detail); detail.append(editEl); }
      return;
    }
    clear(detail);
    const list = visible(st), cur = list.find((i) => i.id === sel[tab]) || null;
    if (!cur) { detail.append(h("div", { class: "empty" }, h("b", null, L.skill === null ? "Loading…" : "Pick one on the left"), h("p", null, tab === "prompt" ? "Read a prompt, command, agent or server definition." : "See where it applies and switch it on or off for a project or a single chat."))); return; }
    const sum = attachable(tab) ? scopeSummary(st.attach, tab, cur.id) : null;
    detail.append(h("div", { class: "ld-head" },
      h("span", { class: "ld-i", style: { color: KIND_COLOR[tab] } }, icon(KIND_ICON[tab], 19)),
      h("div", { class: "ld-title" }, h("b", null, cur.name), h("span", { class: "mono" }, tab === "skill" ? (cur.sources.length ? [...new Set(cur.sources.map((s) => (s.kind === "user" ? "user" : "project") + " skill"))].join(" · ") : "skill") : tab === "workflow" ? cur.id : tab === "memory" ? cur.id : tab === "mcp" ? (cur.raw.transport === "http" ? "HTTP server" : "Command server") : cur.ptype === "custom" ? "Your prompt · type @ in a chat to paste it" : (cur.ptype || "") + " · " + cur.id)),
      h("span", { class: "grow" }), tab === "skill" ? h("button", { type: "button", class: "btn", onClick: () => archiveSkills([cur.id], !has(archived(), cur.id)) }, has(archived(), cur.id) ? "Restore" : "Archive") : null, sum ? h("span", { class: "ld-active" }, sum.active ? "Active" : "Not attached", switchEl({ checked: sum.text === "Everywhere", label: "Attach everywhere", onChange: (v) => setTick("everywhere", tab, cur.id, v ? "on" : null) })) : null),
      cur.desc ? h("p", { class: "ld-desc" }, cur.desc) : null);
    if (tab === "mcp") { detail.append(drawMcp(cur)); return; }
    const nq = tab === "memory" ? (L.queue || []).filter((x) => x.scope === cur.id).length : 0;
    const subs = tab === "memory" ? [["where", "Where it applies"], ["text", "Text"], ["suggest", "Suggested" + (nq ? " (" + nq + ")" : "")]] : attachable(tab) && tab === "skill" ? [["where", "Where it applies"], ["text", "SKILL.md"]] : attachable(tab) ? [["where", "Where it applies"]] : [["text", "Definition"]];
    if (!attachable(tab)) sub = "text";
    if (!subs.some((s) => s[0] === sub)) sub = subs[0][0];
    detail.append(h("div", { class: "tabs tabs--sub", role: "tablist" }, ...subs.map(([id, label]) => h("button", { type: "button", role: "tab", class: "tab" + (sub === id ? " on" : ""), "aria-selected": String(sub === id), onClick: () => { sub = id; render(); } }, label))));
    const body = h("div", { class: "ld-body" }); detail.append(body, tab === "prompt" ? promptActions(cur) : null, h("div", { class: "lib-msg", role: "status" }));
    if (sub === "where") drawWhere(body, st, cur); else if (sub === "suggest") drawSuggest(body, cur); else drawText(body, cur);
  }

  // An MCP server: whether it can start, what it needs, where it runs, and which workflow steps use it. Values of secrets are never here, only the ${NAME} references.
  function drawMcp(cur) {
    const s = cur.raw, used = s.usedBy || [], ok = (v) => h("span", { class: "mcp-mark " + (v ? "ok" : "no") }, v ? "yes" : "no");
    const env = (s.needsEnv || []).length ? s.needsEnv.map((n) => h("div", { class: "live-i" }, h("span", { class: "dot dot--" + ((s.missingEnv || []).includes(n) ? "failed" : "ok") }), h("span", { class: "live-m" }, h("b", { class: "mono" }, n), h("small", null, (s.missingEnv || []).includes(n) ? "Not set on this server" : "Set")))) : [h("div", { class: "empty-note" }, "Needs no environment variables.")];
    const steps = used.length ? used.map((u) => h("div", { class: "live-i" }, h("span", { class: "live-m" }, h("b", null, u.workflowName + " · " + u.step), h("small", null, "runs in " + (u.runtime === "terminal" ? "a Claude Code terminal" : "a pi session") + " · " + (u.allow && u.allow.length ? "only " + u.allow.join(", ") : "all tools"))))) : [h("div", { class: "empty-note" }, "No workflow step is wired to this server yet. Add a Tool / MCP node and connect it to a step.")];
    return h("div", { class: "ld-body mcp" },
      h("div", { class: "ld-cols" },
        h("div", { class: "ld-tree" }, h("div", { class: "ld-th" }, h("b", null, "Works in"), h("span", null, "Where a step wired to this server can run")),
          h("div", { class: "live-i" }, h("span", { class: "live-m" }, h("b", null, "pi sessions"), h("small", null, "Every server in the list")), ok(s.valid !== false)),
          h("div", { class: "live-i" }, h("span", { class: "live-m" }, h("b", null, "Claude Code terminals"), h("small", null, "Loaded into that step's terminal only, and only the tools wired to the step are pre-approved")), ok(s.valid !== false)),
          h("div", { class: "ld-th", style: { marginTop: "14px" } }, h("b", null, "Environment"), h("span", null, "Secrets stay as ${NAME} references; values are never shown")), ...env),
        h("div", { class: "ld-side" }, h("div", { class: "live" }, h("div", { class: "live-h" }, h("b", null, "Used by"), h("span", null, used.length + " step" + (used.length === 1 ? "" : "s"))), ...steps),
          h("div", { class: "legend" }, h("b", null, "Where this list comes from"), h("p", null, "One file, shared by pi and Claude Code terminals. Servers you migrated but have not installed are under Prompts.")))));
  }

  // Additions waiting for a person: an after-run review (workflow/retro.js) or an agent proposed them. Accept appends to this memory
  // (a new version, so it can be restored); Reject drops it. Nothing reaches the agents until accepted.
  function drawSuggest(body, cur) {
    const mine = (L.queue || []).filter((x) => x.scope === cur.id);
    if (!mine.length) { body.append(h("div", { class: "empty-note" }, "Nothing suggested. After a run that went wrong (a confused answer, a failed step), a short review suggests notes here for you to accept.")); return; }
    const msg = h("div", { class: "lib-msg", role: "status" });
    const decide = async (it, accept, btns) => {
      btns.forEach((b) => { b.disabled = true; });
      const r = await ws.call({ type: "wf_mem_decide", id: it.id, accept }).catch((e) => ({ ok: false, error: String((e && e.message) || e) }));
      if (!r || !r.ok) { btns.forEach((b) => { b.disabled = false; }); msg.textContent = (r && r.error) || "Could not save that."; return; }
      L.queue = L.queue.filter((x) => x.id !== it.id); text.delete("memory\0" + cur.id); msg.textContent = accept ? "Added to the memory." : "Dropped."; render();
    };
    for (const it of mine) {
      const yes = h("button", { type: "button", class: "btn btn--primary" }, "Accept"), no = h("button", { type: "button", class: "btn" }, "Reject");
      yes.addEventListener("click", () => decide(it, true, [yes, no])); no.addEventListener("click", () => decide(it, false, [yes, no]));
      const from = it.from && it.from.run ? h("a", { href: "#/workflows/run/" + encodeURIComponent(it.from.run) }, "from run " + String(it.from.run).slice(-6)) : null;
      body.append(h("div", { class: "live-i lib-sugg" }, h("span", { class: "live-m" }, h("b", null, it.text), h("small", null, new Date(it.at).toLocaleString(), from ? " · " : "", from)), h("span", { class: "lib-sugg-b" }, no, yes)));
    }
    body.append(msg);
  }

  function drawWhere(body, st, cur) {
    const rows = treeRows({ data: st.attach, type: tab, id: cur.id, sessions: termRows(st.v2terms || []), projects: st.projects });
    const tree = h("div", { class: "tree", role: "tree" });
    for (const r of rows) {
      if (r.kind === "h") { tree.append(h("div", { class: "tree-h", style: { paddingLeft: "14px" } }, h("b", null, r.label), h("span", null, r.meta))); continue; }
      const ic = r.kind === "g" ? icon("server", 16) : r.kind === "p" ? icon("folder", 16) : icon("chat", 15);
      tree.append(h("button", { type: "button", class: "trow2 trow2--" + r.kind + " is-" + r.state, role: "treeitem", style: { paddingLeft: 14 + r.pad + "px" }, title: tickOf(r.state).label, "aria-checked": r.state === "ticked" || r.state === "inherited" ? "true" : r.state === "partial" ? "mixed" : "false", onClick: () => clickRow(tab, cur.id, r) },
        tickBox(r.state), h("span", { class: "ticon", style: { color: r.kind === "p" ? "var(--proj)" : "var(--tx3)" } }, ic), h("span", { class: "tlabel" }, r.label), h("span", { class: "tmeta" }, r.meta)));
    }
    const holders = liveHolders(st.attach, tab, cur.id, termRows(st.v2terms || []), st.projects, projectOf);
    const live = h("div", { class: "live" },
      h("div", { class: "live-h" }, h("b", null, "Live now"), h("span", null, holders.length + " agent" + (holders.length === 1 ? "" : "s"))),
      ...(holders.length ? holders.map((x) => {
        const s = x.session, key = chatKey(s), scope = scopeOf.chat(key), mine = ((st.attach || {})[scope] || []).find((i) => i.type === tab && i.id === cur.id);
        const via = x.state === "ticked" ? "this chat only" : "via " + (x.source === "everywhere" ? "everywhere" : x.source.replace(/^project:/, ""));
        return h("div", { class: "live-i" }, h("span", { class: "dot dot--" + statusOf(s) }), h("span", { class: "live-m" }, h("b", null, s.name || "Chat"), h("small", null, (s.pid ? "PID " + s.pid + " · " : "") + via)),
          h("button", { class: "linkbtn", type: "button", onClick: () => setTick(scope, tab, cur.id, mine ? null : "off") }, "Detach"));
      }) : [h("div", { class: "empty-note" }, "No running agent has this right now.")]));
    const legend = h("div", { class: "legend" }, h("b", null, "How ticks resolve"),
      ...["ticked", "inherited", "partial", "excluded"].map((s) => h("div", { class: "legend-i" }, tickBox(s), tickOf(s).label)),
      h("p", null, "The closest level wins: chat, then project, then everywhere. Changes reach running agents at their next pause, with no restart."));
    body.append(h("div", { class: "ld-cols" }, h("div", { class: "ld-tree" }, h("div", { class: "ld-th" }, h("b", null, "Apply to"), h("span", null, "Tick a project to cover every chat in it")), tree), h("div", { class: "ld-side" }, live, legend)));
  }

  function drawText(body, cur) {
    if (cur.ptype === "custom") { put(body, h("pre", { class: "ld-pre" }, h("code", null, cur.body))); return; }
    const key = tab + "\0" + cur.id, got = text.get(key);
    if (got === undefined) {
      body.append(h("div", { class: "empty-note" }, "Loading…")); text.set(key, null);
      const done = (v) => { text.set(key, v); if (last) render(); };
      if (tab === "memory") loadMemoryText(ws, cur.id).then((m) => done(m ? { ok: true, text: m.text || "", note: "Version " + m.version + (m.updatedAt ? " · saved " + new Date(m.updatedAt).toLocaleString() : "") } : { ok: false, error: "Could not read this memory." }));
      else if (tab === "skill") loadLibraryItem("skill", cur.id).then((r) => done(r && r.ok ? { ok: true, text: r.text || "", note: r.truncated ? "Shortened" : "", files: r.files } : { ok: false, error: "The text of this skill is not in the prompt library, so it is not shown here." }));
      else loadLibraryItem(cur.ptype === "skill" ? "skill" : cur.ptype, cur.id).then((r) => done(r && r.ok ? { ok: true, text: r.text || cur.desc || "", note: r.truncated ? "Shortened" : "", files: r.files } : { ok: true, text: cur.desc || "No text for this item.", note: "" }));
      return;
    }
    if (got === null) { body.append(h("div", { class: "empty-note" }, "Loading…")); return; }
    if (!got.ok) { body.append(h("div", { class: "empty-note" }, got.error)); return; }
    put(body, got.note ?h("div", { class: "fd-p" }, got.note) : null, h("pre", { class: "ld-pre" }, h("code", null, got.text || "(empty)")));
  }

  function render() {
    if (!last) return;
    drawHead(); drawTabs(); drawList(last); drawDetail(last);
  }
  // The store changes constantly (usage, last-active times). Only what this screen shows is worth a redraw.
  let sig = "";
  const signature = (st) => JSON.stringify([archived(), st.attach, (st.projects || []).map((p) => [p.name, p.path]), termRows(st.v2terms || []).map((s) => [s.id, s.name, s.cwd, s.alive, s.running, s.pid])]);
  return { el, update(st) { last = st; load(false); const s = signature(st); if (s !== sig) { sig = s; render(); } }, reload() { load(true); } };
}
