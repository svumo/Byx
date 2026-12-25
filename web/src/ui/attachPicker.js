// The Attach sheet [concept ov=attach]: "Attach to this chat" with the scope seg (This chat / Its project / Everywhere), one row per kind (Skills, any
// kind a build adds (lib/ticks.js), Memory, Projects) that shows what is on and opens into its list, and the line "Nothing is saved until you
// press Attach". Pressing Attach sends each change as one POST to /api/v2/attachments; the server tells any running agent at its next pause (the chat shows
// that as a chip).
import { h, clear } from "../lib/dom.js";
import { modal, button, segmented } from "../components.js";
import { icon } from "../lib/icons.js";
import { projectOf, sessionProject, baseName } from "../lib/group.js";
import { termRows } from "../lib/termData.js";
import { TYPE_LABEL, resolveView, find, tickOf, chatAliases, scopeOf, chatKey, extraKinds } from "../lib/ticks.js";
import { readOnlyLine } from "../lib/readOnlyView.js";
import { loadSkills, loadAttach, setAttach, loadMemoryHubs } from "../lib/data.js";
import { gateCtx } from "../lib/features.js";

/** The kinds the sheet offers, in the concept's order; an added kind only where its capability is on (lib/features.js). gate: a features ctx. */
export const attachTypes = (gate) => ["skill", ...extraKinds(gate).map((k) => k.type), "memory", "project"];

/** The second line of a kind's row: the names that are on first (with a check), then the others, at most max of them. -> string */
export function typeSummary(list, isOn, max = 4) {
  if (!list) return "Loading…";
  if (!list.length) return "None here yet";
  const on = list.filter((it) => isOn(it)), off = list.filter((it) => !isOn(it)), shown = [...on.map((it) => it.name + " ✓"), ...off.map((it) => it.name)].slice(0, max);
  return shown.join(" · ") + (list.length > max ? " · +" + (list.length - max) : "");
}

export const tickBox = (state, extra) => h("span", { class: "tick " + tickOf(state).cls + (extra ? " " + extra : ""), "aria-hidden": "true" }, tickOf(state).glyph);

/**
 * opts: { ws, getState, session (the chat, or null), project (New chat: the picked folder, or null), onApplied(), tab (a kind to open) }
 * Returns { close }.
 */
export function openAttachPicker({ ws, getState, session, onApplied, tab: startTab, project: projPath = null }) {
  const st0 = getState();
  const proj = session ? sessionProject(session, st0.projects) : projPath ? projectOf(projPath, st0.projects) : null;
  const gate = gateCtx({ features: st0.features, mode: st0.mode, linked: st0.linked, switchOn: false });
  const types = attachTypes(gate), added = extraKinds(gate);
  const levels = [...(session ? [["chat", "This chat"]] : []), ...(proj ? [["project", "Its project"]] : []), ["everywhere", "Everywhere"]];
  let open = types.includes(startTab) ? startTab : null, level = levels[0][0], q = "";
  let data = st0.attach || {};
  const lists = { skill: null, memory: null, project: (st0.projects || []).map((p) => ({ id: p.name, name: p.name, description: p.path })),
    ...Object.fromEntries(added.map((k) => [k.type, k.list(st0)])) };
  const emptyText = { skill: "No skills found on this machine.", memory: "No memory notes yet.", project: "No projects found", ...Object.fromEntries(added.map((k) => [k.type, k.empty])) };
  let notListed = "";                                          // the Memory row's line on a Read only device, which is not sent the folders
  const pending = new Map();                                   // "type\0id" -> mode ("on" or null = remove)
  const keyOf = (t, i) => t + "\0" + i;

  const view = () => (level === "chat" ? { project: proj ? proj.name : null, chats: chatAliases(session) } : level === "project" ? { project: proj.name } : {});
  const scope = () => (level === "chat" ? scopeOf.chat(chatKey(session)) : level === "project" ? scopeOf.project(proj.name) : "everywhere");
  const chatsIn = () => termRows(getState().v2terms || []).filter((s) => proj && sessionProject(s, getState().projects) && sessionProject(s, getState().projects).name === proj.name).length;
  const levelName = () => (level === "chat" ? "this chat only" : level === "project" ? "all " + chatsIn() + " chat" + (chatsIn() === 1 ? "" : "s") + " in " + proj.name : "every chat on every account");

  const seg = segmented({ options: levels.map(([v, l]) => ({ value: v, label: l, title: v === "project" && proj ? proj.name : null })), value: level, label: "Attach to", onChange: (v) => { level = v; pending.clear(); draw(); } });
  const hint = h("div", { class: "pk-hint" });
  const search = h("input", { class: "field", type: "search", name: "q", placeholder: "Search", "aria-label": "Search", autocomplete: "off", autocorrect: "off", autocapitalize: "off", spellcheck: "false" });
  search.addEventListener("input", () => { q = search.value; drawRows(); });
  const list = h("div", { class: "card list att-list" });
  const msg = h("div", { class: "pk-msg", role: "status" });
  const summary = h("div", { class: "pk-sum" });
  const goBtn = button("Attach", { variant: "primary", onClick: apply });
  const cancel = button("Cancel", { onClick: () => m.close() });
  const sub = h("div", { class: "pk-sub" }, session ? (session.name || baseName(session.cwd) || "Chat") + (proj ? " · " + proj.name : "") : proj ? "New chats in " + proj.name : "Every chat");
  const note = h("p", { class: "att-note" }, "Nothing is saved until you press Attach. A running chat picks it up at its next pause.");
  const body = h("div", { class: "pk att" }, sub, h("div", { class: "att-row" }, seg), hint, list, note, msg);
  const m = modal({ title: session ? "Attach to this chat" : "Attach", body, foot: [summary, cancel, goBtn] });
  m.box.classList.add("modal--picker");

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
  const isOn = (t) => (it) => { const s = rowInfo(t, it).state; return s === "ticked" || s === "inherited"; };
  function toggle(t, it) {
    const k = keyOf(t, it.id), cur = stateOf(t, it.id);
    if (pending.has(k)) { pending.delete(k); return; }
    if (cur.state === "inherited") return;                    // already on from a broader level: exclude it from the Library tree instead
    pending.set(k, cur.state === "ticked" ? null : "on");
  }

  function drawRows() {
    clear(list);
    for (const t of types) {
      const items = lists[t], isOpen = open === t, pid = "att-" + t;
      if (t === "memory" && notListed) { list.append(h("div", { class: "li att-type att-shut" }, h("div", { class: "li-t" }, h("b", null, TYPE_LABEL[t]), h("small", { class: "att-why" }, notListed)))); continue; }      // nothing to open
      list.append(h("button", { type: "button", class: "li att-type" + (isOpen ? " open" : ""), "aria-expanded": String(isOpen), "aria-controls": pid,
        onClick: () => { open = isOpen ? null : t; q = ""; search.value = ""; drawRows(); } },
        h("div", { class: "li-t" }, h("b", null, TYPE_LABEL[t]), h("small", null, typeSummary(items, isOn(t)))),
        h("span", { class: "att-n" }, items ? String(items.length) : ""), h("span", { class: "att-chev", "aria-hidden": "true" }, icon("chevron", 14))));
      if (!isOpen) continue;
      const box = h("div", { class: "att-items", id: pid, role: "group", "aria-label": TYPE_LABEL[t] });
      if (items && items.length > 8) box.append(search);
      const needle = q.trim().toLowerCase();
      const shown = (items || []).filter((it) => !needle || (it.name + " " + (it.description || "")).toLowerCase().includes(needle));
      if (!items) box.append(h("div", { class: "empty-note" }, "Loading…"));
      else if (!shown.length) box.append(h("div", { class: "empty-note" }, needle ? "Nothing matches " + q : emptyText[t]));
      for (const it of shown) {
        const info = rowInfo(t, it), locked = info.cur.state === "inherited" && !info.pend;
        box.append(h("button", { type: "button", class: "pk-row" + (info.pend ? " pend" : "") + (locked ? " locked" : ""), "aria-pressed": String(info.state === "ticked"), title: locked ? "Already on from a broader level" : null,
          onClick: () => { toggle(t, it); drawRows(); drawFoot(); } },
          tickBox(info.state), h("span", { class: "pk-main" }, h("b", null, it.name), it.description ? h("small", null, it.description) : null), h("span", { class: "pk-note " + info.noteCls }, info.note)));
      }
      list.append(box);
    }
  }
  function drawFoot() {
    const on = [...pending.values()].filter((v) => v === "on").length, rm = pending.size - on;
    clear(summary);
    if (pending.size) summary.append(h("span", null, [on ? on + " will attach" : "", on && rm ? " and " : "", rm ? rm + " will detach" : ""].join(""), " on ", h("b", null, levelName()), "."));
    goBtn.textContent = pending.size ? "Attach " + pending.size : "Done"; goBtn.disabled = false;
  }
  function draw() { seg.setValue(level); hint.textContent = level === "chat" ? "Only this chat gets it." : level === "project" ? "Every chat in " + proj.name + " gets it, including ones started later." : "Every chat on every account gets it."; drawRows(); drawFoot(); }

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
    const [sk, at, mem] = await Promise.all([loadSkills(), loadAttach(), loadMemoryHubs()]);
    if (at) data = at;
    lists.skill = (sk || []).map((s) => ({ id: s.id, name: s.name || s.id, description: s.description || "" }));
    if (mem && mem.reduced) { notListed = readOnlyLine("the memory folders are"); }
    lists.memory = ((mem && mem.hubs) || []).map((x) => ({ id: x.id, name: x.title || x.id, description: x.notes ? x.notes + " note" + (x.notes === 1 ? "" : "s") : "" }));
    draw();
  })();
  return { close: m.close };
}
