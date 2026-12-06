// Library (spec 6.7, concept #library; R15 rewrite): what your chats can use, and where each applies.
// Tabs All / Skills / MCP servers / Agents / Prompts and instructions with counts (a kind a build adds, lib/ticks.js, only when its capability is on); each section a
// title, count tag, one-line explanation and rows (name and description, where it applies as project tags or "Everywhere", where it comes from on the
// right). The right column: "Where X applies" (the tick tree: Everywhere, projects, chats; Space ticks, arrows move, Save sends), "Live now", and the item's
// own view (its text, Edit and Delete for your prompts, Copy to my prompts for a command, Archive for a skill). Add opens a sheet.
// Real sources only: GET /api/v2/skills, /api/v2/mcp (read-only), /api/library, /api/v2/prompts, GET/POST /api/v2/attachments. The closest level wins;
// a saved change reaches running chats at their next pause, with no restart. Pure shaping lives in lib/libraryView.js and lib/ticks.js.
import { h, clear, put } from "../lib/dom.js";
import { topbar, segmented, button, armedButton, tag, ptag, card, kv, empty, sheet } from "../components.js";
import { projectOf } from "../lib/group.js";
import { termRows } from "../lib/termData.js";
import { byxText } from "../lib/brand.js";
import { projColor } from "../lib/projColor.js";
import { treeRows, nextMode, withMode, tickOf, treeMove, changedChats, TYPE_LABEL, extraKinds } from "../lib/ticks.js";
import { librarySections, libraryTabs, filterRows, liveNow, liveText, EMPTY, inTab } from "../lib/libraryView.js";
import { remoteRows } from "../lib/credentialsView.js";
import { credentialCard, statusCard, openCredentialSheet, loadCredentials, loadCredentialStatus } from "./credentials.js";
import { tickBox } from "./attachPicker.js";
import { loadSkills, loadMcp, loadLibrary, loadLibraryItem, setAttach, loadPrompts, savePrompt, deletePrompt } from "../lib/data.js";
import { dropPromptCache } from "./mention.js";
import { setArchived, has, RULES } from "../lib/archive.js";
import { createArms } from "../lib/armed.js";
import { icon } from "../lib/icons.js";

const ls = { get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } } };
const TAB_KEY = "byx.v2.lib.tab";
const OLD_TAB = { skill: "skills", prompt: "prompts", mcp: "mcp" };      // the tab names before the rewrite
const KIND_LABEL = { skill: "Skill", plugin: "Plugin", marketplace: "Marketplace", mcp: "MCP server", agent: "Agent", prompt: "Your prompt", command: "Command" };
const MAX_TITLE = 80, MAX_BODY = 20000;
const SUB = "What your chats can use, and where each applies. The closest level wins; changes reach running chats at their next pause.";

/** A row's "where it applies" tags. */
export function scopeEls(scope) {
  return (scope || []).map((t) => t.kind === "every" ? tag("Everywhere") : t.kind === "proj" ? ptag(t.name, projColor(t.name)) : t.kind === "chats" ? tag(t.n + (t.n === 1 ? " chat" : " chats"))
    : t.kind === "warn" ? tag(t.text, { warn: true }) : t.kind === "lib" ? tag(t.text) : h("span", { class: "tag lnone" }, "Not attached"));
}

/** Memory's way in (ui/claudeMemory.js): open the Library on one credential, or on a new one prefilled. Kept in sessionStorage until the Library reads it. */
export const HANDOFF_KEY = "byx.v2.lib.handoff";

export function createLibrary({ getState, setState, refreshAttach, setLayout, sessionOf = null }) {
  const saved = ls.get(TAB_KEY, "all");
  let tab = OLD_TAB[saved] || saved || "all", selKey = "", q = "", showArchived = false;
  const L = { skill: null, library: null, prompts: [], mcp: [], mcpFile: "", creds: null, credStatus: null, remote: [] };      // creds: this machine's credentials (null: not loaded); remote: each Linked Server's (Byx Desktop)      // skill null = not loaded yet; mcpFile: the file the server reads the MCP list from
  const text = new Map();                                                          // row key -> loaded text { ok, text, note } (null while loading)
  let pending = null;                                                              // the tick tree's unsaved data for the selected item: { key, data }
  const folds = new Map();                                                         // the tick tree's projects: "<item key>\0<project scope>" -> open (set the first time it is drawn)
  const waiting = new Map();                                                       // chat key -> saved changes that wait for its next pause (only while it works)
  const arms = createArms();                                                      // Delete is two presses; a redraw between them keeps it armed
  let shownTab = "";
  let treeFocus = 0, loadedAt = 0, loading = false, last = null, sections = [];

  // The MCP list's file as the server names it, set apart (a path is not prose: a "Byx" folder in it is not the brand name).
  const mcpWhere = (lead, tail) => (L.mcpFile ? [...byxText(lead), h("span", { class: "mono" }, L.mcpFile), ...byxText(tail)] : byxText(lead + "the file named by BYX_MCP" + tail));

  const headSlot = h("div", { class: "lib-head" });
  const search = h("input", { class: "field lib-q", type: "search", name: "q", "aria-label": "Filter the Library", placeholder: "Filter", autocomplete: "off", autocorrect: "off", autocapitalize: "off", spellcheck: "false" });
  search.addEventListener("input", () => { q = search.value; render(); });
  const tabsSlot = h("div", { class: "lib-tabs" });
  const secs = h("div", { class: "lib-secs", id: "lib-panel", role: "tabpanel", "aria-label": "Library items" });
  const side = h("aside", { class: "lib-side", "aria-label": "Details" });
  const msg = h("div", { class: "lib-msg", role: "status" });
  const el = h("section", { class: "page library", "aria-label": "Library" }, headSlot,
    h("div", { class: "lib-main" }, h("div", { class: "lib-bar" }, tabsSlot, search), h("div", { class: "lib-two" }, secs, side)));

  const archived = () => (getState().sidebar || {}).archivedSkills || [];
  const archiveSkills = (ids, on) => { if (setLayout && ids.length) setLayout({ archivedSkills: setArchived(archived(), ids, on) }); };
  const fk = (node, key) => { node.setAttribute("data-fk", key); return node; };      // a focus key: render() puts the focus back on the rebuilt element
  const say = (t, ok) => { msg.textContent = t || ""; msg.classList.toggle("ok", !!ok); };

  async function load(force) {
    if (loading || (!force && L.skill && Date.now() - loadedAt < 20000)) return;
    loading = true;
    const [sk, mcp, lib, pr, cr] = await Promise.all([loadSkills(), loadMcp(), loadLibrary(), loadPrompts(), loadCredentials()]);
    if (pr) L.prompts = pr;
    L.creds = cr ? cr.entries || [] : L.creds || [];
    loadCredentialStatus(false).then((s) => { if (s) { L.credStatus = s; render(); } });
    loadRemote();
    L.skill = sk || []; L.mcp = (mcp && mcp.servers) || []; L.mcpFile = (mcp && mcp.file) || ""; L.library = lib || { items: [], counts: {}, exists: false };
    loadedAt = Date.now(); loading = false; render();
  }

  // Byx Desktop with Server switching on: each connected Linked Server's own list, read only, under that Server's group. Nothing of this computer's list is sent.
  async function loadRemote() {
    const st = last || getState();
    const ms = st && st.switching && typeof sessionOf === "function" ? (st.machines || []).filter((m) => m && m.status === "connected") : [];
    const got = await Promise.all(ms.map(async (m) => {
      const s = sessionOf(m.id), j = s && s.net ? await s.net.getJson("/api/v2/credentials") : null;
      return { id: m.id, name: m.name, rows: remoteRows(m, j), problem: j && j.ok ? "" : "Could not read the list on " + m.name + " (an older version answers nothing here)." };
    }));
    L.remote = got; render();
  }
  function credSaved(r, name) { if (r && Array.isArray(r.entries)) L.creds = r.entries; if (name) selKey = "cred:" + name; q = ""; search.value = ""; refreshAttach(); render(); }
  const credCtx = () => ({ status: L.credStatus, arms, say, onEdit: (e) => openCredentialSheet({ editing: e, onSaved: (r) => credSaved(r, e.name) }),
    onRemoved: (r) => { selKey = ""; credSaved(r, ""); say("Deleted. The chats it applied to are told it is gone.", true); } });
  const recheck = () => { L.credStatus = null; render(); loadCredentialStatus(true).then((s) => { L.credStatus = s || {}; render(); }); };
  // The added kinds this Server may show: what is attached of each, and what there is to attach.
  const gatedKinds = (st) => extraKinds(st.gate || st).map((k) => {
    const ids = new Set(k.list(st).map((x) => x.id));
    for (const items of Object.values(st.attach || {})) for (const i of items || []) if (i.type === k.type) ids.add(i.id);
    return { key: k.section, type: k.type, title: k.label, about: k.about, empty: k.empty, ids: [...ids].sort() };
  });
  const allRows = () => sections.flatMap((s) => s.rows);
  const selected = () => allRows().find((r) => r.key === selKey) || null;

  // ---- the header and the tabs
  function drawHead() {
    clear(headSlot);
    put(headSlot, topbar({ title: "Library", sub: SUB }, fk(button("Add", { variant: "pri", onClick: () => openAdd(null) }), "add")));
  }
  function drawTabs() {
    clear(tabsSlot);
    const opts = libraryTabs(sections);
    if (!opts.some((o) => o.value === tab)) tab = "all";
    const seg = segmented({ options: opts, value: tab, tabs: true, label: "Library sections", controls: () => "lib-panel", onChange: (v) => { tab = v; ls.set(TAB_KEY, v); render(); } });
    for (const b of seg.children) fk(b, "tab:" + b.dataset.value);
    tabsSlot.append(seg);
    const on = seg.querySelector("[aria-selected=\"true\"]");      // a long tab row scrolls sideways on a phone: keep the chosen tab in view
    if (on && on.scrollIntoView && tab !== shownTab) { shownTab = tab; try { on.scrollIntoView({ block: "nearest", inline: "nearest" }); } catch { /* old engine */ } }
  }

  // ---- the sections
  function rowEl(r) {
    const on = r.key === selKey;
    const row = fk(h("div", { class: "lrow" + (on ? " sel" : ""), role: "button", tabindex: "0", "aria-pressed": String(on), "aria-label": r.name },
      h("div", { class: "lmain" }, h("b", null, r.name), r.desc ? h("small", null, r.desc) : null),
      h("div", { class: "lscope" }, ...scopeEls(r.scope)),
      h("span", { class: "muted lsrc" }, r.source)), "row:" + r.key);
    const pick = () => { if (selKey !== r.key) { selKey = r.key; pending = null; treeFocus = 0; say(""); } render(); };
    row.addEventListener("click", pick);
    row.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target === row) { e.preventDefault(); pick(); } });
    return row;
  }
  function emptyLine(s) {
    if (q.trim()) return byxText("Nothing matches " + q.trim());
    if (s.key === "mcp") return mcpWhere("No MCP servers are listed. The list is read from ", ".");
    if (s.key === "skills" && showArchived) return ["No archived skills."];
    return byxText(s.empty || EMPTY[s.key] || "Nothing here yet.");
  }
  function drawSections() {
    clear(secs);
    if (L.skill === null) { secs.append(h("p", { class: "empty-note" }, "Loading…")); return; }
    const shown = sections.filter((s) => inTab(s, tab));
    for (const s of shown) {
      const rows = filterRows(s.rows, q);
      const extra = s.key === "skills" && (s.archivedCount || showArchived)
        ? fk(button(showArchived ? "Back to the list" : "Archived · " + s.archivedCount, { variant: "ghost", size: "xs", title: RULES.skills, onClick: () => { showArchived = !showArchived; render(); } }), "archived") : null;
      secs.append(h("section", { class: "lsec", "aria-label": s.title },
        h("div", { class: "lsh" }, h("h3", null, s.title), h("span", { class: "tag" }, String(rows.length)), h("span", { class: "muted" }, s.about), extra),
        rows.length ? card(rows.map(rowEl), { list: true }) : card(h("p", { class: "lempty" }, ...emptyLine(s)), { list: true })));
    }
  }

  // ---- the right column
  function drawSide(st) {
    clear(side);
    const cur = selected();
    if (cur && cur.attachable) side.append(whereCard(st, cur));
    side.append(liveCard(st));
    if (cur && (cur.kind === "cred" || cur.kind === "rcred")) side.append(credentialCard(cur, credCtx()));
    else if (cur) side.append(itemCard(cur));
    if (tab === "credentials" || (cur && cur.kind === "cred")) side.append(statusCard(L.credStatus, recheck));
    if (!cur && L.skill !== null) side.append(card(empty({ title: "Pick one on the left", text: "See where it applies, what it says, and switch it on or off for a project or a single chat." }), { cls: "det" }));
  }

  // The tick tree: changes stay in pending until Save; Space or Enter ticks the focused row, the arrows, Home and End move, Left and Right fold a project.
  // A project folds its chats away (a project can have dozens): folded at first, open when one of its chats has its own tick (or exclusion). Ticking a
  // folded project still ticks its chats: the rows are only hidden, the data is the same.
  function whereCard(st, cur) {
    const base = st.attach || {}, data = pending && pending.key === cur.key ? pending.data : base;
    const all = treeRows({ data, type: cur.type, id: cur.id, sessions: termRows(st.v2terms || []), projects: st.projects });
    const kids = new Map();                                                        // project row -> its chat rows
    let at = null;
    for (const r of all) { if (r.kind === "p") { at = r; kids.set(r, []); } else if (r.kind === "c" && at) kids.get(at).push(r); else at = null; }
    const foldKey = (p) => cur.key + "\0" + p.scope;
    const isOpen = (p) => {
      if (!folds.has(foldKey(p))) folds.set(foldKey(p), p.state === "partial" || kids.get(p).some((c) => c.state === "ticked" || c.state === "excluded"));
      return folds.get(foldKey(p));
    };
    const rows = [];
    at = null;
    for (const r of all) { if (r.kind === "p") at = r; else if (r.kind !== "c") at = null; if (r.kind !== "c" || !at || isOpen(at)) rows.push(r); }
    const items = rows.filter((r) => r.kind !== "h");
    treeFocus = Math.min(treeFocus, Math.max(0, items.length - 1));
    const tree = h("div", { class: "ltree", role: "tree", "aria-label": "Where " + cur.name + " applies" });
    const tick = (r) => { const next = withMode(data, r.scope, cur.type, cur.id, nextMode(r.state, r.level)); pending = { key: cur.key, data: next }; say(""); render(); };
    const fold = (p, i, open) => { treeFocus = i; folds.set(foldKey(p), open); render(); };
    let n = 0;
    for (const r of rows) {
      if (r.kind === "h") { tree.append(h("div", { class: "lt-h", role: "presentation" }, h("b", null, r.label), h("span", null, r.meta))); continue; }
      const i = n++;
      const label = r.kind === "p" ? ptag(r.label, projColor(r.label)) : r.kind === "c" ? h("span", { class: "lt-l" }, "This chat: " + r.label) : h("span", { class: "lt-l" }, r.label);
      const chats = r.kind === "p" ? kids.get(r) : null, open = chats ? isOpen(r) : false;
      const ticked = chats ? chats.filter((c) => c.state === "ticked").length : 0;
      const chev = !chats ? null : chats.length
        ? h("button", { class: "lt-fold", type: "button", tabindex: "-1", "aria-label": (open ? "Fold away the chats in " : "Show the chats in ") + r.label, title: open ? "Fold away its chats" : "Show its chats",
          "aria-expanded": String(open), onClick: (e) => { e.stopPropagation(); fold(r, i, !open); } }, icon("chevron", 13))
        : h("span", { class: "lt-fold lt-fold--none", "aria-hidden": "true" });
      const count = chats ? h("span", { class: "lt-n", "aria-label": ticked ? ticked + " of " + chats.length + " chats ticked" : chats.length + (chats.length === 1 ? " chat" : " chats") }, ticked ? ticked + "/" + chats.length : String(chats.length)) : null;
      const item = fk(h("div", { class: "lt-r lt-" + r.kind + " is-" + r.state, role: "treeitem", "aria-level": String(r.kind === "g" ? 1 : r.kind === "p" ? 2 : r.pad ? 3 : 2),
        "aria-checked": r.state === "ticked" || r.state === "inherited" ? "true" : r.state === "partial" ? "mixed" : "false", tabindex: i === treeFocus ? "0" : "-1", title: tickOf(r.state).label,
        ...(chats && chats.length ? { "aria-expanded": String(open) } : {}) },
        chev, tickBox(r.state), label, count, h("span", { class: "lt-m" }, r.meta)), "tree:" + i);
      item.addEventListener("click", () => { treeFocus = i; tick(r); });
      item.addEventListener("keydown", (e) => {
        if (e.key === " " || e.key === "Enter") { e.preventDefault(); treeFocus = i; tick(r); return; }
        if (chats && chats.length && (e.key === "ArrowRight" || e.key === "ArrowLeft")) { e.preventDefault(); if (open !== (e.key === "ArrowRight")) fold(r, i, e.key === "ArrowRight"); return; }
        const j = treeMove(e.key, i, items.length);
        if (j < 0) return;
        e.preventDefault(); treeFocus = j;
        for (const x of tree.querySelectorAll("[role=treeitem]")) x.setAttribute("tabindex", x.getAttribute("data-fk") === "tree:" + j ? "0" : "-1");
        const to = tree.querySelector('[data-fk="tree:' + j + '"]'); if (to) to.focus();
      });
      tree.append(item);
    }
    const changes = pendingScopes(base, data, cur);
    const save = fk(button(changes.length ? "Save" : "Saved", { variant: "pri", disabled: !changes.length, onClick: () => saveTicks(st, cur, base, data, changes) }), "save");
    return card([h("b", null, "Where “" + cur.name + "” applies"), tree, h("div", { class: "chipsrow" }, save, changes.length ? button("Undo", { variant: "ghost", onClick: () => { pending = null; render(); } }) : null), msg], { cls: "det" });
  }
  const modeAt = (data, scope, cur) => { const e = ((data || {})[scope] || []).find((i) => i.type === cur.type && i.id === cur.id); return e ? e.mode : null; };
  function pendingScopes(base, data, cur) {
    const scopes = new Set([...Object.keys(base || {}), ...Object.keys(data || {})]);
    return [...scopes].filter((s) => modeAt(base, s, cur) !== modeAt(data, s, cur)).map((s) => ({ scope: s, mode: modeAt(data, s, cur) }));
  }
  async function saveTicks(st, cur, base, data, changes) {
    const sessions = termRows(st.v2terms || []);
    for (const k of changedChats(base, data, cur.type, cur.id, sessions, st.projects, projectOf)) {
      const s = sessions.find((x) => (x.file || x.id) === k);
      if (s && s.running) waiting.set(k, (waiting.get(k) || 0) + 1);
    }
    setState({ attach: data }); pending = null;
    const res = await Promise.all(changes.map((c) => setAttach(c.scope, cur.type, cur.id, c.mode)));
    refreshAttach();
    const bad = res.find((r) => !r || !r.ok);
    say(bad ? "Could not save: " + ((bad && bad.error) || "no answer") : "Saved. Running chats pick it up at their next pause.", !bad);
  }

  function liveCard(st) {
    const rows = liveNow({ data: st.attach, sessions: termRows(st.v2terms || []), projects: st.projects, projectOf, waiting });
    const body = rows.length
      ? kv(rows.map((r) => [h("span", { class: "lv-k" }, h("span", { class: "mono" }, r.id + (r.project ? " ·" : "")), r.project ? ptag(r.project, projColor(r.projectPath || r.project)) : null), liveText(r)]))
      : h("p", { class: "lempty" }, "No chat is running right now.");
    return card([h("b", null, "Live now"), body], { cls: "det live-now" });
  }

  // ---- an item's own view
  function itemCard(cur) {
    const kind = cur.kind === "gated" ? TYPE_LABEL[cur.type] : cur.kind === "lib" && cur.type === "skill" ? "Library skill" : cur.kind === "lib" && cur.type === "mcp" ? "Library MCP definition" : KIND_LABEL[cur.type] || cur.type;
    const headRow = h("div", { class: "det-h" }, h("b", null, cur.name), h("span", { class: "tag" }, kind));
    const facts = [["Where", h("span", { class: "lscope" }, ...scopeEls(cur.scope))], ["Source", cur.source]];
    if (cur.kind === "mcp") return card([headRow, kv([...facts, ["Kind", cur.raw.transport === "http" ? "HTTP server" : "Command server"], ["Can start", cur.ready ? "Yes" : cur.status]]), mcpEnv(cur.raw),
      h("p", { class: "lnote" }, ...mcpWhere("One JSON file with an mcpServers map, the same shape Claude Code's .mcp.json uses, read from ", ". Set BYX_MCP to use another file. Nothing here edits it."))], { cls: "det" });
    if (cur.kind === "skill" && cur.sources.length) facts.push(["Folders", cur.sources.map((s) => (s.kind === "user" ? "~/" + s.root : s.root + "/.claude") + "/skills/" + cur.id).join(", ")]);
    return card([headRow, kv(facts), textEl(cur), actions(cur)], { cls: "det" });
  }
  function mcpEnv(s) {
    const need = (s && s.needsEnv) || [], missing = (s && s.missingEnv) || [];
    if (!need.length) return h("p", { class: "lnote" }, "Needs no environment variables.");
    return kv(need.map((n) => [h("span", { class: "mono" }, n), missing.includes(n) ? "Not set on this server" : "Set"]));
  }
  function textEl(cur) {
    if (cur.kind === "mine") return h("pre", { class: "editor" }, cur.body);
    const type = cur.type === "skill" ? "skill" : cur.type === "command" || cur.type === "agent" ? cur.type : null;
    if (!type) return cur.desc ? h("p", { class: "lnote" }, cur.desc) : null;
    const got = text.get(cur.key);
    if (got === undefined) {
      text.set(cur.key, null);
      loadLibraryItem(type, cur.id).then((r) => { text.set(cur.key, r && r.ok ? { ok: true, text: r.text || "", note: r.truncated ? "Shortened" : "" } : { ok: false, text: cur.type === "skill" ? "The text of this skill is not in the prompt library, so it is not shown here." : cur.desc || "No text for this item." }); if (last) render(); });
    }
    if (!got) return h("p", { class: "empty-note" }, "Loading…");
    return h("div", null, got.note ? h("p", { class: "lnote" }, got.note) : null, h("pre", { class: "editor" + (got.ok ? "" : " muted") }, got.text || "(empty)"));
  }
  function actions(cur) {
    if (cur.kind === "mine") return h("div", { class: "chipsrow" }, fk(button("Edit", { variant: "pri", onClick: () => openAdd({ id: cur.id, title: cur.name, body: cur.body }) }), "edit"),
      armedButton({ label: "Delete", confirmLabel: "Really delete?", arms, armKey: "delete:" + cur.id, onConfirm: async () => {
        const r = await deletePrompt(cur.id);
        if (!r || !r.ok) { say("Could not delete: " + ((r && r.error) || "no answer")); return; }
        L.prompts = r.prompts || []; dropPromptCache(); selKey = ""; render();
      } }));
    if (cur.kind === "lib" && cur.type === "command") return h("div", { class: "chipsrow" }, button("Copy to my prompts", { variant: "pri", onClick: () => copyToMine(cur) }));
    if (cur.kind === "skill") return h("div", { class: "chipsrow" }, button(has(archived(), cur.id) ? "Restore" : "Archive", { title: RULES.skills, onClick: () => archiveSkills([cur.id], !has(archived(), cur.id)) }));
    return null;
  }
  async function copyToMine(cur) {
    say("Copying…", true);
    const r = await loadLibraryItem("command", cur.id);
    if (!r || !r.ok || !String(r.text || "").trim()) { say("Could not read this command's text."); return; }
    const body = String(r.text).replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/, "").trim();      // the YAML header is not part of the prompt
    if (!body) { say("This command has no text after its header."); return; }
    const res = await savePrompt(null, String(cur.name || cur.id).slice(0, MAX_TITLE), body.slice(0, MAX_BODY));
    if (!res || !res.ok) { say("Could not save: " + ((res && res.error) || "no answer")); return; }
    L.prompts = res.prompts || L.prompts; dropPromptCache(); selKey = "my:" + res.prompt.id; render();
    say(body.length > MAX_BODY ? "Copied to your prompts (shortened to fit)." : "Copied to your prompts. Type @ in a chat to use it.", true);
  }

  // ---- Add (and editing one of your prompts): a sheet. Prompts are saved here; skills, agents and MCP servers are files, so the sheet says where they go.
  const KINDS = [{ value: "skill", label: "Skill" }, { value: "mcp", label: "MCP server" }, { value: "credential", label: "Credential" }, { value: "agent", label: "Agent" }, { value: "prompt", label: "Prompt" }];
  const addCredential = (prefill) => openCredentialSheet({ prefill, onSaved: (r) => credSaved(r, r.entry && r.entry.name) });
  function openAdd(editing) {
    if (!editing && tab === "credentials") return addCredential(null);
    let kind = editing ? "prompt" : tab === "mcp" ? "mcp" : tab === "agents" ? "agent" : tab === "prompts" ? "prompt" : "skill";
    const draft = { title: editing ? editing.title : "", body: editing ? editing.body : "" };
    const inner = h("div", { class: "lib-add" });
    const body = h("div", { class: "lib-addw" }, editing ? null : segmented({ options: KINDS, value: kind, label: "What to add", onChange: (v) => { kind = v; draw(); } }), inner);
    const m = sheet({ title: editing ? "Edit your prompt" : "Add to the Library", body, label: "Add to the Library" });
    const where = (lines, after) => [kv(lines.map(([k, v]) => [k, h("span", { class: "mono" }, v)])), h("p", { class: "lnote" }, after), h("div", { class: "popa" }, button("Close", { onClick: () => m.close() }))];
    function draw() {
      clear(inner);
      if (kind === "credential") { m.close(); addCredential(null); return; }
      if (kind === "skill") put(inner, h("p", { class: "lnote" }, "A skill is a folder with a SKILL.md in it. Put the folder in one of these places:"),
        ...where([["One project", "<project>/.claude/skills/<name>/"], ["Every project", "~/.claude/skills/<name>/"]], "It shows up here within seconds. Then tick where it applies; running chats pick it up at their next pause."));
      else if (kind === "agent") put(inner, h("p", { class: "lnote" }, "An agent is one Markdown file with a name and a description at the top. Put it in one of these places:"),
        ...where([["One project", "<project>/.claude/agents/<name>.md"], ["Every project", "~/.claude/agents/<name>.md"]], "Claude Code finds it the next time a chat starts."));
      else if (kind === "mcp") put(inner, h("p", { class: "lnote" }, ...mcpWhere("Add the server to ", ": one JSON file with an mcpServers map, the same shape Claude Code's .mcp.json uses. Nothing here edits it.")),
        h("p", { class: "lnote" }, "Keep secrets as ${NAME} references; their values stay on the server."), h("div", { class: "popa" }, button("Close", { onClick: () => m.close() })));
      else {
        const t = h("input", { class: "field", type: "text", name: "title", maxlength: String(MAX_TITLE), placeholder: "Short name, e.g. Review this diff", value: draft.title });
        const b = h("textarea", { class: "field", name: "body", rows: "8", placeholder: "The text that gets pasted into the message", spellcheck: "true" }); b.value = draft.body;
        const count = h("span", { class: "lcount" }), note = h("p", { class: "lib-msg", role: "status" });
        const sync = () => { draft.title = t.value; draft.body = b.value; count.textContent = b.value.length + " / " + MAX_BODY; };
        t.addEventListener("input", sync); b.addEventListener("input", sync); sync();
        const go = button(editing ? "Save changes" : "Save prompt", { variant: "pri", onClick: async () => {
          sync(); if (!draft.title.trim()) { note.textContent = "Give it a name."; return; } if (!draft.body.trim()) { note.textContent = "Write the prompt text."; return; }
          go.disabled = true; note.textContent = "";
          const r = await savePrompt(editing ? editing.id : null, draft.title, draft.body); go.disabled = false;
          if (!r || !r.ok) { note.textContent = "Could not save: " + ((r && r.error) || "no answer"); return; }
          L.prompts = r.prompts || L.prompts; dropPromptCache(); selKey = "my:" + r.prompt.id; q = ""; search.value = ""; m.close(); render();
        } });
        put(inner, h("label", { class: "fl" }, "Name", t), h("label", { class: "fl" }, "Prompt text", b), count, h("p", { class: "lnote" }, "Your prompts work in every chat: type @ and pick one."), note,
          h("div", { class: "popa" }, button("Cancel", { onClick: () => m.close() }), go));
      }
    }
    draw();
    return m;
  }

  // Memory sent the person here: a "credential: <name>" link (select it) or "Turn this into a credential" (a new entry, prefilled with a name and a note, never a value).
  function handoff() {
    let h0 = null; try { h0 = JSON.parse(sessionStorage.getItem(HANDOFF_KEY) || "null"); sessionStorage.removeItem(HANDOFF_KEY); } catch { h0 = null; }
    if (!h0 || typeof h0 !== "object") return;
    tab = "credentials"; ls.set(TAB_KEY, tab);
    if (typeof h0.select === "string") { selKey = "cred:" + h0.select; pending = null; render(); }
    if (h0.prefill && typeof h0.prefill === "object") addCredential({ name: String(h0.prefill.name || ""), manager: "1password", ref: "", note: String(h0.prefill.note || "") });
  }
  function render() {
    if (!last) return;
    const st = last;
    const active = typeof document !== "undefined" ? document.activeElement : null;
    const focusKey = active && el.contains(active) && active.getAttribute ? active.getAttribute("data-fk") : null;
    sections = librarySections({ skills: L.skill, mcp: L.mcp, library: L.library, prompts: L.prompts, attach: st.attach, archived: archived(), showArchived, gated: gatedKinds(st), credentials: L.creds, remoteCredentials: L.remote });
    if (!libraryTabs(sections).some((o) => o.value === tab)) tab = "all";
    const shownRows = sections.filter((s) => inTab(s, tab)).flatMap((s) => s.rows);      // the selection follows the tab you are on
    if (!shownRows.some((r) => r.key === selKey)) { const first = shownRows.find((r) => r.attachable) || shownRows[0]; selKey = first ? first.key : ""; pending = null; treeFocus = 0; }
    drawHead(); drawTabs(); drawSections(); drawSide(st);
    if (search.value !== q) search.value = q;
    if (focusKey) { const to = el.querySelector('[data-fk="' + focusKey + '"]'); if (to) to.focus(); }
  }
  // The store changes constantly (usage, last-active times). Only what this screen shows is worth a redraw.
  let sig = "", machinesKey = "";
  const signature = (st) => JSON.stringify([archived(), st.attach, (st.projects || []).map((p) => [p.name, p.path]), termRows(st.v2terms || []).map((s) => [s.id, s.name, s.cwd, s.alive, s.running, s.pid]), (st.gate || {}).features, extraKinds(st.gate || st).map((k) => k.list(st))]);
  return {
    el,
    update(st) {
      last = st; load(false);
      handoff();
      const mk = st.switching ? JSON.stringify((st.machines || []).map((m) => [m.id, m.status])) : "";
      if (mk !== machinesKey) { machinesKey = mk; if (L.skill !== null) loadRemote(); }
      for (const s of termRows(st.v2terms || [])) if (!s.running) waiting.delete(s.file || s.id);      // a chat that paused has picked up what waited for it
      const s = signature(st); if (s !== sig) { sig = s; render(); }
    },
    reload() { load(true); },
    openAdd,
  };
}
