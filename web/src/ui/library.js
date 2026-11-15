// Library: skills, workflows, prompts and memory, and where each one applies. The tick tree (Everywhere > project > chat) and
// the "Live now" list are driven by GET/POST /api/v2/attachments; the lists come from /api/v2/skills, wf_overview, /api/library
// and wf_mem_list. Closest level wins; a change reaches running agents at their next pause, with no restart.
import { h, clear, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { switchEl, chip } from "../components.js";
import { projectOf } from "../lib/group.js";
import { treeRows, nextMode, scopeSummary, withMode, liveHolders, find, summarizeScope, resolveView, chatAliases, chatKey, scopeOf, tickOf } from "../lib/ticks.js";
import { filterSkills, STATUS_LABEL } from "../lib/fleet.js";
import { statusOf } from "../lib/group.js";
import { tickBox } from "./attachPicker.js";
import { loadSkills, loadWorkflows, loadMemory, loadLibrary, loadLibraryItem, loadMemoryText, setAttach } from "../lib/data.js";

const ls = { get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } } };
const TABS = [["skill", "Skills"], ["workflow", "Workflows"], ["prompt", "Prompts"], ["memory", "Memory"]];
const KIND_ICON = { skill: "bolt", workflow: "flow", memory: "book", prompt: "book" };
const KIND_COLOR = { skill: "var(--skill)", workflow: "var(--accl)", memory: "var(--tx2)", prompt: "var(--tx2)" };

export const memoryName = (scope) => (scope === "project" ? "Project memory" : scope.startsWith("node:") ? "Step memory · " + scope.slice(5) : scope.startsWith("project:") ? scope.slice(8) + " memory" : scope);

export function createLibrary({ ws, getState, setState, openAttach, refreshAttach }) {
  let tab = ls.get("pi.v2.lib.tab", "skill"), sel = {}, chipSel = { skill: "all", workflow: "all", prompt: "all" }, q = "", sub = "where";
  if (!TABS.some((t) => t[0] === tab)) tab = "skill";
  const L = { skill: null, workflow: null, memory: null, library: null, projects: [] };      // null = not loaded yet
  const text = new Map();                                                                  // "type\0id" -> loaded text result
  let loadedAt = 0, loading = false, last = null;

  const head = h("header", { class: "page-head" });
  const tabsEl = h("div", { class: "tabs", role: "tablist" });
  const listEl = h("section", { class: "lib-list", "aria-label": "Items" });
  const detail = h("section", { class: "lib-detail", "aria-label": "Details" });
  const el = h("section", { class: "page library", "aria-label": "Library" }, head, tabsEl, h("div", { class: "lib-body" }, listEl, detail));

  async function load(force) {
    if (loading || (!force && L.skill && Date.now() - loadedAt < 20000)) return;
    loading = true;
    const [sk, wf, mem, lib] = await Promise.all([loadSkills(), loadWorkflows(ws), loadMemory(ws), loadLibrary()]);
    L.skill = sk || []; L.workflow = wf ? wf.workflows : []; L.projects = wf ? wf.projects : []; L.memory = mem || []; L.library = lib || { items: [], counts: {}, exists: false };
    loadedAt = Date.now(); loading = false; render();
  }

  // ---- the items of the current tab, normalised: { id, name, desc, type }
  const items = (t) => {
    if (t === "skill") return (L.skill || []).map((s) => ({ id: s.id, name: s.name || s.id, desc: s.description || "", type: "skill", sources: s.sources || [] }));
    if (t === "workflow") return (L.workflow || []).map((w) => ({ id: w.id, name: w.name || w.id, desc: (w.projectId ? "Project · " + w.projectId : "General") + " · " + w.nodes + " steps" + (w.enabled ? "" : " · off"), type: "workflow", projectId: w.projectId || null }));
    if (t === "memory") return (L.memory || []).map((m) => ({ id: m.scope, name: memoryName(m.scope), desc: m.exists ? "v" + m.version + " · " + m.size + " characters" : "empty so far", type: "memory", exists: m.exists }));
    return ((L.library && L.library.items) || []).map((i) => ({ id: i.id, name: i.name, desc: i.description || "", type: "prompt", ptype: i.type, sources: i.sources || [] }));
  };
  const attachable = (t) => t !== "prompt";

  function counts() { return { skill: L.skill ? L.skill.length : "", workflow: L.workflow ? L.workflow.length : "", prompt: L.library ? (L.library.items || []).length : "", memory: L.memory ? L.memory.length : "" }; }

  function drawHead() {
    clear(head);
    put(head, h("button", { class: "iconbtn only-narrow", type: "button", "aria-label": "Open sidebar", onClick: () => document.dispatchEvent(new CustomEvent("pi:sidebar")) }, icon("menu", 20)),
      h("div", { class: "page-title" }, h("b", null, "Library"), h("span", null, "Skills, workflows, prompts and memory, and where each one applies")));
  }
  function drawTabs() {
    clear(tabsEl); const n = counts();
    for (const [id, label] of TABS) tabsEl.append(h("button", { type: "button", role: "tab", class: "tab" + (tab === id ? " on" : ""), "aria-selected": String(tab === id), onClick: () => { tab = id; q = ""; sub = "where"; ls.set("pi.v2.lib.tab", id); render(); } }, label, n[id] !== "" ? h("span", { class: "tab-n" }, String(n[id])) : null));
  }

  // ---- left list
  // The search box is built once so a background refresh never steals focus or the half-typed text.
  const search = h("input", { class: "field", type: "search", name: "q", "aria-label": "Filter" });
  search.addEventListener("input", () => { q = search.value; if (last) drawListBody(last); });
  const chips = h("div", { class: "lib-chips" });
  const rows = h("div", { class: "lib-rows", id: "lib-rows" });
  listEl.append(h("div", { class: "lib-filter" }, search, chips), rows);
  function drawList(st) {
    const keep = rows.scrollTop;
    search.placeholder = "Filter " + TABS.find((t) => t[0] === tab)[1].toLowerCase();
    if (search.value !== q) search.value = q;
    clear(chips); drawChips(chips, st); drawListBody(st);
    rows.scrollTop = keep;
  }
  function drawChips(box, st) {
    const mk = (v, label, n) => h("button", { type: "button", class: "fchip" + (chipSel[tab] === v ? " on" : ""), onClick: () => { chipSel[tab] = v; render(); } }, label, n != null ? h("span", null, String(n)) : null);
    if (tab === "skill") {
      const all = L.skill || [];
      box.append(mk("all", "All", all.length), mk("active", "Active", filterSkills(all, st.attach, { chip: "active" }).length), mk("off", "Not attached", filterSkills(all, st.attach, { chip: "off" }).length));
    } else if (tab === "workflow") {
      box.append(mk("all", "All"), mk("general", "General"), ...(L.projects || []).slice(0, 6).map((p) => mk("p:" + p.name, p.name)));
    } else if (tab === "prompt") {
      const c = (L.library && L.library.counts) || {};
      box.append(mk("all", "All"), ...Object.keys(c).sort().map((k) => mk("t:" + k, k, c[k])));
    }
  }
  function visible(st) {
    let list = items(tab);
    const f = chipSel[tab], needle = q.trim().toLowerCase();
    if (tab === "skill" && f !== "all") { const ok = new Set(filterSkills(L.skill || [], st.attach, { chip: f }).map((s) => s.id)); list = list.filter((i) => ok.has(i.id)); }
    if (tab === "workflow") { if (f === "general") list = list.filter((i) => !i.projectId); else if (f.startsWith("p:")) list = list.filter((i) => i.projectId === f.slice(2)); }
    if (tab === "prompt" && f.startsWith("t:")) list = list.filter((i) => i.ptype === f.slice(2));
    if (needle) list = list.filter((i) => (i.name + " " + i.desc).toLowerCase().includes(needle));
    return list;
  }
  function drawListBody(st) {
    const box = rows; clear(box);
    if (L.skill === null) { box.append(h("div", { class: "empty-note" }, "Loading…")); return; }
    const list = visible(st);
    if (!list.length) box.append(h("div", { class: "empty-note" }, q ? "Nothing matches " + q : tab === "skill" ? "No skills found on this machine." : tab === "workflow" ? "No workflows here." : tab === "memory" ? "No memory yet." : "The prompt library is empty or not installed."));
    for (const it of list) {
      const on = sel[tab] === it.id, sum = attachable(tab) ? scopeSummary(st.attach, tab, it.id) : null;
      const row = h("div", { class: "lrow" + (on ? " on" : "") + (sum && sum.active ? "" : " dim"), role: "button", tabindex: "0", "aria-pressed": String(on) },
        h("span", { class: "lrow-i", style: { color: KIND_COLOR[tab] } }, icon(KIND_ICON[tab], 16)),
        h("span", { class: "lrow-m" }, h("b", null, it.name), h("small", null, it.desc), sum ? h("span", { class: "lrow-s" + (sum.active ? " act" : "") }, sum.text) : it.ptype ? h("span", { class: "lrow-s" }, it.ptype) : null),
        sum ? switchEl({ checked: sum.text === "Everywhere", label: "Attach " + it.name + " everywhere", onChange: (v) => setTick("everywhere", tab, it.id, v ? "on" : null) }) : null);
      row.addEventListener("click", (e) => { if (e.target.closest(".switch")) return; sel[tab] = it.id; sub = "where"; render(); });
      row.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target === row) { e.preventDefault(); sel[tab] = it.id; sub = "where"; render(); } });
      box.append(row);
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
  function drawDetail(st) {
    clear(detail);
    const list = visible(st), cur = list.find((i) => i.id === sel[tab]) || null;
    if (!cur) { detail.append(h("div", { class: "empty" }, h("b", null, L.skill === null ? "Loading…" : "Pick one on the left"), h("p", null, tab === "prompt" ? "Read a prompt, command, agent or server definition." : "See where it applies and switch it on or off for a project or a single chat."))); return; }
    const sum = attachable(tab) ? scopeSummary(st.attach, tab, cur.id) : null;
    detail.append(h("div", { class: "ld-head" },
      h("span", { class: "ld-i", style: { color: KIND_COLOR[tab] } }, icon(KIND_ICON[tab], 19)),
      h("div", { class: "ld-title" }, h("b", null, cur.name), h("span", { class: "mono" }, tab === "skill" ? (cur.sources.length ? [...new Set(cur.sources.map((s) => (s.kind === "user" ? "user" : "project") + " skill"))].join(" · ") : "skill") : tab === "workflow" ? cur.id : tab === "memory" ? cur.id : (cur.ptype || "") + " · " + cur.id)),
      h("span", { class: "grow" }), sum ? h("span", { class: "ld-active" }, sum.active ? "Active" : "Not attached", switchEl({ checked: sum.text === "Everywhere", label: "Attach everywhere", onChange: (v) => setTick("everywhere", tab, cur.id, v ? "on" : null) })) : null),
      cur.desc ? h("p", { class: "ld-desc" }, cur.desc) : null);
    const subs = attachable(tab) && (tab === "skill" || tab === "memory") ? [["where", "Where it applies"], ["text", tab === "skill" ? "SKILL.md" : "Text"]] : attachable(tab) ? [["where", "Where it applies"]] : [["text", "Definition"]];
    if (!attachable(tab)) sub = "text";
    if (!subs.some((s) => s[0] === sub)) sub = subs[0][0];
    detail.append(h("div", { class: "tabs tabs--sub", role: "tablist" }, ...subs.map(([id, label]) => h("button", { type: "button", role: "tab", class: "tab" + (sub === id ? " on" : ""), "aria-selected": String(sub === id), onClick: () => { sub = id; render(); } }, label))));
    const body = h("div", { class: "ld-body" }); detail.append(body, h("div", { class: "lib-msg", role: "status" }));
    if (sub === "where") drawWhere(body, st, cur); else drawText(body, cur);
  }

  function drawWhere(body, st, cur) {
    const rows = treeRows({ data: st.attach, type: tab, id: cur.id, sessions: st.sessions, projects: st.projects });
    const tree = h("div", { class: "tree", role: "tree" });
    for (const r of rows) {
      if (r.kind === "h") { tree.append(h("div", { class: "tree-h", style: { paddingLeft: "14px" } }, h("b", null, r.label), h("span", null, r.meta))); continue; }
      const ic = r.kind === "g" ? icon("server", 16) : r.kind === "p" ? icon("folder", 16) : icon("chat", 15);
      tree.append(h("button", { type: "button", class: "trow2 trow2--" + r.kind + " is-" + r.state, role: "treeitem", style: { paddingLeft: 14 + r.pad + "px" }, title: tickOf(r.state).label, "aria-checked": r.state === "ticked" || r.state === "inherited" ? "true" : r.state === "partial" ? "mixed" : "false", onClick: () => clickRow(tab, cur.id, r) },
        tickBox(r.state), h("span", { class: "ticon", style: { color: r.kind === "p" ? "var(--proj)" : "var(--tx3)" } }, ic), h("span", { class: "tlabel" }, r.label), h("span", { class: "tmeta" }, r.meta)));
    }
    const holders = liveHolders(st.attach, tab, cur.id, st.sessions, st.projects, projectOf);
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
  const signature = (st) => JSON.stringify([st.attach, (st.projects || []).map((p) => [p.name, p.path]), (st.sessions || []).map((s) => [s.id, s.file, s.name, s.cwd, s.alive, s.running, s.pid])]);
  return { el, update(st) { last = st; load(false); const s = signature(st); if (s !== sig) { sig = s; render(); } }, reload() { load(true); } };
}
