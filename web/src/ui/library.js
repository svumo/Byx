// Library (spec 6.7, concept #library): what your chats can use, and where each applies. The same page family as Fleet: topbar header ("Library", the note,
// the search box, + Add), tabs with counts (Overview, then each kind: Skills / MCP servers / Credentials / Agents / Prompts, and a kind a build adds, lib/ticks.js,
// only when its capability is on), then the list card with the picked item's detail beside it from 1100 px (#/library/<item key>; below that the detail is its own
// page with Back). The first tab is "My setup" (ui/setupMap.js, #/library/map): what a scan found in the accounts, and Adopt.
// Overview: per kind a folding heading and only the items in use (at most 3), then "See all N". A kind's tab: the items in use, then the rest in one folded
// "Not attached" group (Skills: family chips filter it). The detail: kind and source, name, description, how many live chats have it, "Where it applies" as
// switches (Everywhere, each project with its chat count), single chats as ONE line with a "Pick chats" sheet (only the ticked chats, or a search), Save / Undo
// (the attach data save as before), then what the kind has: its text (Open SKILL.md), Edit and Delete for your prompts, Copy to my prompts for a command,
// Archive for a skill (tap again), an MCP server's variables, a credential's reference and its safety notes.
// Real sources only: GET /api/v2/skills, /api/v2/mcp (read-only), /api/library, /api/v2/prompts, GET/POST /api/v2/attachments. The closest level wins;
// a saved change reaches running chats at their next pause, with no restart. Pure shaping lives in lib/libraryView.js and lib/ticks.js.
import { h, clear, put } from "../lib/dom.js";
import { topbar, segmented, button, armedButton, tag, ptag, card, kv, sheet } from "../components.js";
import { projectOf, groupSessions } from "../lib/group.js";
import { termRows } from "../lib/termData.js";
import { byxText } from "../lib/brand.js";
import { projColor } from "../lib/projColor.js";
import { nextMode, withMode, changedChats, TYPE_LABEL, extraKinds } from "../lib/ticks.js";
import { librarySections, pageTabs, filterRows, EMPTY, inTab, overviewGroups, splitAttached, skillFamilies, singleChatsLine, pickerRows, scopeSwitches, liveCount } from "../lib/libraryView.js";
import { remoteRows } from "../lib/credentialsView.js";
import { credentialCard, statusCard, openCredentialSheet, loadCredentials, loadCredentialStatus } from "./credentials.js";
import { tickBox } from "./attachPicker.js";
import { isReduced, readOnlyLine } from "../lib/readOnlyView.js";
import { loadSkills, loadMcp, loadLibrary, loadLibraryItem, setAttach, loadPrompts, savePrompt, deletePrompt } from "../lib/data.js";
import { dropPromptCache } from "./mention.js";
import { setArchived, has, RULES } from "../lib/archive.js";
import { createArms } from "../lib/armed.js";
import { icon } from "../lib/icons.js";
import { createSetupMap } from "./setupMap.js";
import { openLibraryEditor, storeItem, loadStore } from "./libraryEditor.js";
import { storeRowId, rowEdits } from "../lib/editorView.js";

const ls = { get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } } };
const TAB_KEY = "byx.v2.lib.tab", FOLD_KEY = "byx.v2.lib.folds";
const OLD_TAB = { skill: "skills", prompt: "prompts", mcp: "mcp" };      // the tab names before the R15 rewrite
const KIND_LABEL = { skill: "Skill", plugin: "Plugin", marketplace: "Marketplace", mcp: "MCP server", agent: "Agent", prompt: "Your prompt", command: "Command", credential: "Credential" };
const MAX_TITLE = 80, MAX_BODY = 20000;
const SUB = "What your chats can use, and where each one applies";
const RULE = "The closest level wins. A change reaches running chats at their next pause.";
const narrow = () => { try { return typeof matchMedia === "function" && matchMedia("(max-width: 899px)").matches; } catch { return false; } };
const plural = (n, one, many) => n + " " + (n === 1 ? one : many || one + "s");
const decodeKey = (id) => { try { return decodeURIComponent(id); } catch { return id; } };

/** A row's "where it applies" tags: Everywhere, up to two projects in their colours and "+N", single chats, or why an MCP server cannot start. */
export function scopeEls(scope, { max = 2 } = {}) {
  const list = scope || [], every = list.find((t) => t.kind === "every"), warn = list.find((t) => t.kind === "warn");
  if (every) return [tag("Everywhere")];
  if (warn) return [tag(warn.text, { warn: true })];
  const projs = list.filter((t) => t.kind === "proj"), chats = list.find((t) => t.kind === "chats");
  const out = projs.slice(0, max).map((t) => ptag(t.name, projColor(t.name)));
  const extra = projs.length - Math.min(max, projs.length);
  if (chats && !projs.length) out.push(tag(plural(chats.n, "chat")));
  else if (extra || chats) out.push(h("span", { class: "lb-plus", title: [extra ? plural(extra, "more project") : "", chats ? plural(chats.n, "single chat") : ""].filter(Boolean).join(", ") }, "+" + (extra + (chats ? chats.n : 0))));
  return out;
}

/** Memory's way in (ui/claudeMemory.js): open the Library on one credential, or on a new one prefilled. Kept in sessionStorage until the Library reads it. */
export const HANDOFF_KEY = "byx.v2.lib.handoff";

export function createLibrary({ getState, setState, refreshAttach, setLayout, sessionOf = null }) {
  const saved = ls.get(TAB_KEY, "map");
  let tab = OLD_TAB[saved] || saved || "all", q = "", showArchived = false, fam = "all";
  let folds = {};
  try { folds = JSON.parse(ls.get(FOLD_KEY, "{}")) || {}; } catch { folds = {}; }
  const L = { skill: null, library: null, prompts: [], mcp: [], mcpFile: "", mcpHidden: 0, creds: null, credsReduced: false, credStatus: null, remote: [] };      // skill null = not loaded yet; creds: this machine's credentials; remote: each Linked Server's (Byx Desktop)
  const text = new Map();                                                          // row key -> loaded text { ok, text, note } (null while loading)
  const shownText = new Set();                                                     // row keys whose text is open (Open SKILL.md)
  let pending = null;                                                              // the unsaved attach data for the picked item: { key, data }
  const waiting = new Map();                                                       // chat key -> saved changes that wait for its next pause (only while it works)
  const arms = createArms();                                                      // Delete and Archive are two presses; a redraw between them keeps them armed
  let loadedAt = 0, loading = false, last = null, sections = [], picker = null, wasNarrow = narrow();
  let mapCount = null;
  const setupMap = createSetupMap({ folds: () => folds, setFold: (k, shut) => setFold(k, shut), onCount: (n) => { if (n !== mapCount) { mapCount = n; if (last) drawTabs(last); } } });      // My setup: the map of what the accounts already have

  // The MCP list's file as the server names it, set apart (a path is not prose: a "Byx" folder in it is not the brand name).
  const mcpWhere = (lead, tail) => (L.mcpFile ? [...byxText(lead), h("span", { class: "mono" }, L.mcpFile), ...byxText(tail)] : byxText(lead + "the file named by BYX_MCP" + tail));

  const headSlot = h("div", { class: "tk-headslot lb-headslot" });
  const tabsEl = h("div", { class: "tabs wf-tabs tk-tabs lb-tabs", role: "tablist", "aria-label": "Library sections" });
  const search = h("input", { class: "field lb-q", type: "search", name: "q", "aria-label": "Search the Library", placeholder: "Search the library", autocomplete: "off", autocorrect: "off", autocapitalize: "off", spellcheck: "false" });
  search.addEventListener("input", () => { q = search.value; render(); });
  document.addEventListener("byx:lib-edit", (e) => { openLibraryEditor({ item: e.detail && e.detail.item, onSaved: () => { text.clear(); load(true); } }); });      // the setup map's Edit button (it never imports the editor)
  const qRow = h("div", { class: "lb-qrow" });
  const list = h("div", { class: "tk-listcard lb-listcard", id: "lib-panel", role: "tabpanel", "aria-label": "Library items" });
  const pane = h("aside", { class: "tk-detail lb-detail", "aria-label": "Details" });
  const msg = h("div", { class: "lib-msg", role: "status" });
  const el = h("section", { class: "page library", "aria-label": "Library" }, headSlot, tabsEl, qRow,
    h("div", { class: "tk-cols lb-cols" }, list, pane));

  const archived = () => (getState().sidebar || {}).archivedSkills || [];
  const archiveSkills = (ids, on) => { if (setLayout && ids.length) setLayout({ archivedSkills: setArchived(archived(), ids, on) }); };
  const fk = (node, key) => { if (node) node.setAttribute("data-fk", key); return node; };      // a focus key: render() puts the focus back on the rebuilt element
  const say = (t, ok) => { msg.textContent = t || ""; msg.classList.toggle("ok", !!ok); };
  const setFold = (k, shut) => { folds = { ...folds, [k]: shut }; ls.set(FOLD_KEY, JSON.stringify(folds)); render(); };
  const routeKey = (st) => (st && st.route && st.route.dest === "library" && st.route.id ? decodeKey(st.route.id) : "");

  async function load(force) {
    if (loading || (!force && L.skill && Date.now() - loadedAt < 20000)) return;
    loading = true;
    const [sk, mcp, lib, pr, cr] = await Promise.all([loadSkills(), loadMcp(), loadLibrary(), loadPrompts(), loadCredentials()]);
    if (pr) L.prompts = pr;
    L.creds = cr ? cr.entries || [] : L.creds || []; if (cr) L.credsReduced = isReduced(cr);
    loadCredentialStatus(false).then((s) => { if (s) { L.credStatus = s; render(); } });
    loadRemote();
    L.skill = sk || []; L.mcp = (mcp && mcp.servers) || []; L.mcpFile = (mcp && mcp.file) || ""; L.mcpHidden = (mcp && mcp.hidden) || 0; L.library = lib || { items: [], counts: {}, exists: false };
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
  function credSaved(r, name) { if (r && Array.isArray(r.entries)) L.creds = r.entries; q = ""; search.value = ""; refreshAttach(); if (name) go("cred:" + name); else render(); }
  const credCtx = () => ({ status: L.credStatus, arms, say, bare: true, readOnly: L.credsReduced, onEdit: (e) => openCredentialSheet({ editing: e, onSaved: (r) => credSaved(r, e.name) }),
    onRemoved: (r) => { credSaved(r, ""); go(""); say("Deleted. The chats it applied to are told it is gone.", true); } });
  const recheck = () => { L.credStatus = null; render(); loadCredentialStatus(true).then((s) => { L.credStatus = s || {}; render(); }); };
  // The added kinds this Server may show: what is attached of each, and what there is to attach.
  const gatedKinds = (st) => extraKinds(st.gate || st).map((k) => {
    const ids = new Set(k.list(st).map((x) => x.id));
    for (const items of Object.values(st.attach || {})) for (const i of items || []) if (i.type === k.type) ids.add(i.id);
    return { key: k.section, type: k.type, title: k.label, about: k.about, empty: k.empty, ids: [...ids].sort() };
  });
  const allRows = () => sections.flatMap((s) => s.rows);
  const kindOf = (key) => { const s = sections.find((x) => x.rows.some((r) => r.key === key)); return s ? s.group || s.key : ""; };

  // Picking an item: its own address on the Library page (Back and reload keep it).
  function go(key) {
    const want = key ? "#/library/" + encodeURIComponent(key) : "#/library";
    if (typeof location !== "undefined" && location.hash !== want) location.hash = want; else render();
  }

  // ---- the header and the tabs
  let headIn = null;      // where the search box sits now (true: in the header, false: its own row); the header is built again only when that changes, so typing keeps the focus
  function drawHead() {
    const inHead = !narrow();
    if (headIn === inHead) return;
    headIn = inHead;
    const had = typeof document !== "undefined" && document.activeElement === search, at = had ? [search.selectionStart, search.selectionEnd] : null;
    clear(headSlot);
    clear(qRow); qRow.hidden = inHead;
    const add = fk(h("button", { class: "btn btn--primary wf-new tk-new lb-add", type: "button", "aria-label": "Add to the Library", onClick: () => openAdd(null) }, icon("plus", 15), h("span", { class: "tk-new-l" }, "Add"), h("span", { class: "tk-new-s" }, "Add")), "add");
    put(headSlot, topbar({ title: "Library", sub: SUB }, inHead ? search : null, add));
    if (!inHead) qRow.append(search);
    if (had) { search.focus(); try { search.setSelectionRange(at[0], at[1]); } catch { /* not a text field */ } }
  }
  function drawTabs(st) {
    clear(tabsEl);
    for (const t of [{ value: "map", label: "My setup", n: mapCount }, ...pageTabs(sections)]) {
      tabsEl.append(fk(h("button", { type: "button", role: "tab", class: "tab" + (tab === t.value ? " on" : ""), "aria-selected": String(tab === t.value), "aria-controls": "lib-panel",
        onClick: () => switchTab(st, t.value) }, t.label, t.n == null ? null : h("span", { class: "tab-n" }, String(t.n))), "tab:" + t.value));
    }
  }
  function switchTab(st, v) {
    tab = v; ls.set(TAB_KEY, v); fam = "all";
    const sel = routeKey(st);
    if (sel === "map" ? v !== "map" : sel && v !== "all" && kindOf(sel) !== v) go(""); else render();
  }

  // ---- the list
  function rowEl(r, st, sel) {
    const on = r.key === sel;
    const n = r.attachable ? liveCount(st.attach, r.type, r.id, sessionsOf(st), st.projects, projectOf) : 0;
    const row = fk(h("div", { class: "tk-row lb-row" + (on ? " on" : ""), role: "button", tabindex: "0", "aria-pressed": String(on), "aria-label": r.name },
      h("div", { class: "tk-main" },
        h("div", { class: "lb-rtop" }, h("span", { class: "tk-title lb-name" }, r.name), h("span", { class: "lb-tags" }, ...scopeEls(r.scope))),
        r.desc ? h("div", { class: "tk-sub" }, h("span", { class: "tk-sub-t" }, r.desc)) : null),
      n ? h("span", { class: "lb-live" }, n + " live") : null), "row:" + r.key);
    const pick = () => { if (r.key !== sel) { pending = null; say(""); } go(r.key); };
    row.addEventListener("click", pick);
    row.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target === row) { e.preventDefault(); pick(); } });
    return row;
  }
  const HIDDEN = { mcp: ["MCP server is", "MCP servers are"], agents: ["agent is", "agents are"], prompts: ["prompt is", "prompts are"] }, inLibrary = ["library item is", "library items are"];
  const hiddenLine = (s) => s.hidden + " " + (HIDDEN[s.key] || inLibrary)[s.hidden === 1 ? 0 : 1] + " on this Server. " + readOnlyLine(s.hidden === 1 ? "it is" : "they are");      // a Read only device is told how many
  function emptyLine(s) {
    if (q.trim()) return byxText("Nothing matches " + q.trim());
    if (s.hidden) return [hiddenLine(s)];
    if (s.key === "mcp") return mcpWhere("No MCP servers are listed. The list is read from ", ".");
    if (s.key === "skills" && showArchived) return ["No archived skills."];
    return byxText(s.empty || EMPTY[s.key] || "Nothing here yet.");
  }
  const groupHead = (foldKey, shut, title, n, about, cls) => fk(h("button", { type: "button", class: "tk-ghead lb-ghead" + (cls ? " " + cls : ""), "aria-expanded": String(!shut), onClick: () => setFold(foldKey, !shut) },
    h("span", { class: "tk-chev" + (shut ? "" : " open") }, icon("chevron", 14)), h("span", { class: "lb-gt" }, title), h("span", { class: "tk-gn" }, String(n)), about ? h("span", { class: "lb-about" }, about) : null), "fold:" + foldKey);
  const staticHead = (title, n, about) => h("div", { class: "tk-ghead lb-ghead lb-ghead--static" }, h("span", { class: "lb-gt" }, title), n != null ? h("span", { class: "tk-gn" }, String(n)) : null, about ? h("span", { class: "lb-about" }, about) : null);

  function drawOverview(st, sel) {
    const groups = overviewGroups(sections, { q });
    if (!groups.length) { put(list, h("p", { class: "tk-pick" }, ...byxText("Nothing matches " + q.trim()))); return; }
    for (const g of groups) {
      const shut = !!folds["kind:" + g.key] && !q.trim();
      put(list, groupHead("kind:" + g.key, shut, g.title, g.n, g.about));
      if (shut) continue;
      for (const r of g.rows) put(list, rowEl(r, st, sel));
      const s = q.trim() ? null : sections.find((x) => x.key === g.key); if (s && s.hidden) put(list, h("p", { class: "lb-empty" }, hiddenLine(s)));
      if (g.more) put(list, fk(h("button", { type: "button", class: "lb-more", onClick: () => switchTab(st, g.key) }, g.more.text), "more:" + g.key));
    }
  }
  function drawKind(st, sel) {
    const secs = sections.filter((s) => inTab(s, tab));
    const searching = !!q.trim();
    for (const s of secs) {
      const rows = filterRows(s.rows, q);
      if (s.group) { put(list, staticHead(s.title, rows.length, s.about), ...(rows.length ? rows.map((r) => rowEl(r, st, sel)) : [h("p", { class: "lb-empty" }, ...emptyLine(s))])); continue; }      // a Linked Server's credentials: read only, as they are
      if (!rows.length) { put(list, h("p", { class: "lb-empty" }, ...emptyLine(s))); continue; }
      if (s.hidden && !searching) put(list, h("p", { class: "lb-empty" }, hiddenLine(s)));
      const { used, rest } = splitAttached(rows);
      const fams = s.key === "skills" && !showArchived ? skillFamilies(rest, st.projects) : { chips: [], of: new Map() };
      if (!fams.chips.some((c) => c.key === fam)) fam = "all";
      for (const r of used) put(list, rowEl(r, st, sel));
      if (!rest.length) continue;
      if (!rest.some((r) => r.attachable)) { for (const r of rest) put(list, rowEl(r, st, sel)); continue; }      // none of the rest can be attached (agents, commands, an MCP server that cannot start): listed as they are
      const foldKey = "off:" + s.key, shut = (folds[foldKey] ?? true) && !searching && fam === "all";
      put(list, groupHead(foldKey, shut, showArchived ? "Archived" : "Not attached", rest.length, showArchived ? "Out of the lists; restore one to use it again" : "Available, but no chat or project uses them"));
      if (shut) continue;
      if (fams.chips.length) {
        const chips = h("div", { class: "wf-chips lb-chips", role: "group", "aria-label": "Skill families" });
        for (const c of [{ key: "all", label: "All", n: rest.length }, ...fams.chips]) chips.append(fk(h("button", { type: "button", class: "wf-chip" + (fam === c.key ? " on" : ""), "aria-pressed": String(fam === c.key), onClick: () => { fam = c.key; render(); } }, c.label, h("span", { class: "wf-chip-n" }, String(c.n))), "fam:" + c.key));
        put(list, chips);
      }
      for (const r of rest) if (fam === "all" || fams.of.get(r.key) === fam) put(list, rowEl(r, st, sel));
    }
    const sk = secs.find((s) => s.key === "skills");
    if (sk && (sk.archivedCount || showArchived)) put(list, fk(h("button", { type: "button", class: "lb-more lb-arch", title: RULES.skills, onClick: () => { showArchived = !showArchived; render(); } }, showArchived ? "Back to the skills" : "Archived skills · " + sk.archivedCount), "archived"));
  }

  // ---- the detail
  const sessionsOf = (st) => termRows(st.v2terms || []);
  function drawDetail(st, cur) {
    clear(pane);
    put(pane, h("a", { class: "tk-back", href: "#/library" }, icon("chevron", 16), "Library"));
    if (!cur) {
      if (L.skill === null) { put(pane, h("p", { class: "tk-pick" }, "Loading…")); return; }
      put(pane, h("p", { class: "tk-pick" }, routeKey(st) ? "This item is not here any more." : "Pick something to see what it does and where it applies."));
      if (tab === "credentials") put(pane, statusCard(L.credStatus, recheck));
      return;
    }
    const body = h("div", { class: "tk-dbody lb-dbody" });
    const kind = cur.kind === "gated" ? TYPE_LABEL[cur.type] : cur.kind === "lib" && cur.type === "skill" ? "Library skill" : cur.kind === "lib" && cur.type === "mcp" ? "Library MCP definition" : cur.kind === "cred" || cur.kind === "rcred" ? "Credential" : KIND_LABEL[cur.type] || cur.type;
    const src = cur.kind === "mine" ? "Yours" : cur.kind === "rcred" ? "On " + cur.machine : cur.source ? "From " + cur.source : "";
    put(body, h("div", { class: "tk-dmeta" }, h("span", { class: "tk-spill" }, String(kind).replace(/s$/, "")), src ? h("span", { class: "tk-dkind" }, src) : null));
    put(body, h("h3", { class: "tk-dtitle" }, cur.name));
    if (cur.desc && cur.kind !== "cred" && cur.kind !== "rcred") put(body, h("p", { class: "tk-dwhere lb-desc" }, cur.desc));
    if (cur.attachable) {
      const sessions = sessionsOf(st), n = liveCount(st.attach, cur.type, cur.id, sessions, st.projects, projectOf);
      const waits = [...waiting.values()].reduce((a, b) => a + b, 0);
      put(body, h("p", { class: "lb-liveline" + (n ? " on" : "") }, n ? "Live now in " + plural(n, "chat") : "Not in use in a running chat", waits ? " · " + plural(waits, "change waits", "changes wait") + " for a chat's next pause" : ""));
      put(body, whereEl(st, cur));
    } else put(body, h("h4", { class: "tk-dsec" }, "Where it applies"), h("p", { class: "tk-hint lb-whereplain" }, plainWhere(cur)));
    put(body, ...kindEls(cur));
    put(body, msg);
    put(pane, body);
  }
  function plainWhere(cur) {
    if (cur.kind === "mine") return "Every chat: type @ and pick it.";
    if (cur.kind === "mcp") return cur.ready ? "Every chat started from now on can call it." : "Nowhere yet: " + cur.status + ".";
    if (cur.kind === "rcred") return "Chats on " + cur.machine + ".";
    if (cur.kind === "lib") return "In the prompt library only. Put a copy in a profile or a project to use it.";
    return "Not attachable here.";
  }

  // Where it applies: the switches (Everywhere, then each project with its chat count; dimmed while Everywhere is on, a tap there turns it off for that project),
  // then single chats as one line with Pick chats. Nothing is sent until Save; Undo drops the changes.
  function whereEl(st, cur) {
    const base = st.attach || {}, data = pending && pending.key === cur.key ? pending.data : base;
    const sessions = sessionsOf(st);
    const sw = scopeSwitches({ data, type: cur.type, id: cur.id, sessions, projects: st.projects, groupSessions });
    const box = h("div", { class: "lb-sw", role: "group", "aria-label": "Where " + cur.name + " applies" });
    for (const r of sw) {
      const b = fk(h("button", { type: "button", class: "lb-swrow" + (r.dim ? " dim" : "") + (r.level === "everywhere" ? " lb-swrow--every" : ""), role: "switch", "aria-checked": String(r.on), title: r.dim ? "On through Everywhere. Tap to turn it off for this project." : null,
        onClick: () => { pending = { key: cur.key, data: withMode(data, r.scope, cur.type, cur.id, nextMode(r.state, r.level)) }; say(""); render(); } },
        r.level === "project" ? h("span", { class: "lb-pdot", style: { background: projColor(r.name) }, "aria-hidden": "true" }) : null,
        h("span", { class: "lb-swt" }, h("span", { class: "lb-swn" }, r.name), h("span", { class: "lb-sws" }, r.sub)),
        h("span", { class: "switch lb-switch", "aria-hidden": "true", "aria-checked": String(r.on) })), "sw:" + r.scope);
      box.append(b);
    }
    const line = singleChatsLine(data, cur.type, cur.id, sessions);
    const chats = h("div", { class: "lb-chats" }, h("span", { class: "lb-chatst" }, line.text), fk(button("Pick chats", { onClick: () => openPicker(cur) }), "pick"));
    const changes = pendingScopes(base, data, cur);
    const acts = changes.length ? h("div", { class: "tk-dacts lb-save" }, fk(button("Save", { variant: "primary", onClick: () => saveTicks(st, cur, base, data, changes) }), "save"), fk(button("Undo", { variant: "ghost", onClick: () => { pending = null; render(); } }), "undo"),
      h("span", { class: "tk-hint" }, plural(changes.length, "change") + " not saved")) : null;
    return h("div", { class: "lb-where" }, h("h4", { class: "tk-dsec" }, "Where it applies"), box, chats, h("p", { class: "tk-hint lb-rule" }, RULE), acts);
  }
  const modeAt = (data, scope, cur) => { const e = ((data || {})[scope] || []).find((i) => i.type === cur.type && i.id === cur.id); return e ? e.mode : null; };
  function pendingScopes(base, data, cur) {
    const scopes = new Set([...Object.keys(base || {}), ...Object.keys(data || {})]);
    return [...scopes].filter((s) => modeAt(base, s, cur) !== modeAt(data, s, cur)).map((s) => ({ scope: s, mode: modeAt(data, s, cur) }));
  }
  async function saveTicks(st, cur, base, data, changes) {
    const sessions = sessionsOf(st);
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

  // Pick chats: a sheet with a search box. With nothing typed it lists only the chats that have their own setting; typing finds any chat by name or project.
  // A tap ticks (or, for a chat that has it from its project, turns it off there) in the same unsaved changes as the switches.
  function openPicker(cur) {
    const input = h("input", { class: "field lb-pq", type: "search", name: "chat-q", "aria-label": "Find a chat", placeholder: "Find a chat by name or project", autocomplete: "off", spellcheck: "false" });
    const rowsEl = h("div", { class: "lb-plist", role: "group", "aria-label": "Chats" });
    const foot = h("p", { class: "tk-hint lb-pfoot" });
    let pq = "";
    const draw = () => {
      const st = last || getState(), data = pending && pending.key === cur.key ? pending.data : st.attach || {};
      const { rows, more } = pickerRows({ data, type: cur.type, id: cur.id, sessions: sessionsOf(st), projects: st.projects, projectOf, q: pq });
      clear(rowsEl);
      if (!rows.length) rowsEl.append(h("p", { class: "tk-hint lb-pnone" }, pq.trim() ? "No chat matches " + pq.trim() + "." : "No chat has its own setting for it. Type to find one."));
      for (const r of rows) {
        const note = r.own === "on" ? "On here" : r.own === "off" ? "Off here" : r.state === "inherited" ? "On through " + (r.project && modeAt(data, "project:" + r.project, cur) === "on" ? r.project : "Everywhere") : "";
        rowsEl.append(h("button", { type: "button", class: "lb-prow", role: "checkbox", "aria-checked": r.state === "ticked" || r.state === "inherited" ? "true" : "false",
          onClick: () => { pending = { key: cur.key, data: withMode(data, r.scope, cur.type, cur.id, nextMode(r.state, "chat")) }; draw(); render(); } },
          tickBox(r.state), h("span", { class: "lb-pmain" }, h("span", { class: "lb-pname" }, r.name), r.project ? h("span", { class: "lb-pproj" }, h("span", { class: "lb-pdot", style: { background: projColor(r.projectPath || r.project) } }), r.project) : null),
          note ? h("span", { class: "lb-pnote" }, note) : null));
      }
      foot.textContent = more ? more + " more: type more to narrow it down." : pq.trim() ? "" : "Only the chats with their own setting are listed.";
    };
    input.addEventListener("input", () => { pq = input.value; draw(); });
    draw();
    const m = sheet({ title: "Pick chats for “" + cur.name + "”", label: "Pick chats", cls: "lb-picker", body: h("div", { class: "lb-pbody" }, input, rowsEl, foot),
      foot: [button("Done", { variant: "primary", onClick: () => m.close() })], onClose: () => { picker = null; }, focus: () => input });
    picker = m;
    return m;
  }

  // ---- what each kind has
  function kindEls(cur) {
    if (cur.kind === "cred" || cur.kind === "rcred") return [credentialCard(cur, credCtx()), cur.kind === "cred" ? statusCard(L.credStatus, recheck) : null];
    if (cur.kind === "mcp") return [kv([["Kind", cur.raw.transport === "http" ? "HTTP server" : "Command server"], ["Can start", cur.ready ? "Yes" : cur.status]]), mcpEnv(cur.raw),
      h("p", { class: "tk-hint" }, ...mcpWhere("One JSON file with an mcpServers map, the same shape Claude Code's .mcp.json uses, read from ", ". Set BYX_MCP to use another file. You edit it yourself; Byx adds a server only when you adopt one in My setup."))];
    const out = [];
    if (cur.kind === "skill" && cur.sources.length) out.push(kv([["Folders", cur.sources.map((s) => (s.kind === "user" && !s.root ? "a login folder (not shown)" : (s.kind === "user" ? "~/" + s.root : s.root + "/.claude") + "/skills/" + cur.id)).join(", ")]]));
    out.push(actions(cur));
    if (cur.kind === "mine" || shownText.has(cur.key)) out.push(textEl(cur));
    return out;
  }
  function mcpEnv(s) {
    const need = (s && s.needsEnv) || [], missing = (s && s.missingEnv) || [];
    if (!need.length) return h("p", { class: "tk-hint" }, "Needs no environment variables.");
    return kv(need.map((n) => [h("span", { class: "mono" }, n), missing.includes(n) ? "Not set on this server" : "Set"]));
  }
  function textEl(cur) {
    if (cur.kind === "mine") return h("pre", { class: "editor" }, cur.body);
    const type = cur.type === "skill" ? "skill" : cur.type === "command" || cur.type === "agent" ? cur.type : null;
    if (!type) return cur.desc ? h("p", { class: "tk-hint" }, cur.desc) : null;
    const got = text.get(cur.key);
    if (got === undefined) {
      text.set(cur.key, null);
      loadLibraryItem(type, cur.id).then((r) => { text.set(cur.key, r && r.ok ? { ok: true, text: r.text || "", note: r.truncated ? "Shortened" : "" } : { ok: false, text: cur.type === "skill" ? "The text of this skill is not in the prompt library, so it is not shown here." : cur.desc || "No text for this item." }); if (last) render(); });
    }
    if (!got) return h("p", { class: "tk-hint" }, "Loading…");
    return h("div", null, got.note ? h("p", { class: "tk-hint" }, got.note) : null, h("pre", { class: "editor" + (got.ok ? "" : " muted") }, got.text || "(empty)"));
  }
  function actions(cur) {
    const toggleText = (label) => fk(button(shownText.has(cur.key) ? "Hide the text" : label, { onClick: () => { if (shownText.has(cur.key)) shownText.delete(cur.key); else shownText.add(cur.key); render(); } }), "text:" + cur.key);
    const sid = storeRowId(cur);      // a row the store holds and every account folder of the row links (it was adopted): its text is edited in the store
    if (sid) loadStore(false).then((changed) => { if (changed && last) render(); });
    const edit = sid && rowEdits(cur, storeItem(sid)) ? fk(button("Edit", { onClick: () => openLibraryEditor({ item: { id: sid, title: cur.name }, onSaved: () => { text.delete(cur.key); load(true); } }) }), "store-edit") : null;
    if (cur.kind === "mine") return h("div", { class: "tk-dacts" }, fk(button("Edit", { variant: "primary", onClick: () => openAdd({ id: cur.id, title: cur.name, body: cur.body }) }), "edit"),
      armedButton({ label: "Delete", confirmLabel: "Tap again to delete", arms, armKey: "delete:" + cur.id, onConfirm: async () => {
        const r = await deletePrompt(cur.id);
        if (!r || !r.ok) { say("Could not delete: " + ((r && r.error) || "no answer")); return; }
        L.prompts = r.prompts || []; dropPromptCache(); go("");
      } }));
    if (cur.kind === "lib" && cur.type === "command") return h("div", { class: "tk-dacts" }, button("Copy to my prompts", { variant: "primary", onClick: () => copyToMine(cur) }), toggleText("Open"));
    if (cur.kind === "lib" && (cur.type === "agent" || cur.type === "skill")) return h("div", { class: "tk-dacts" }, toggleText(cur.type === "skill" ? "Open SKILL.md" : "Open"));
    if (cur.kind === "skill") {
      const isArch = has(archived(), cur.id);
      return h("div", { class: "tk-dacts" }, edit, toggleText("Open SKILL.md"),
        isArch ? fk(button("Restore", { title: RULES.skills, onClick: () => archiveSkills([cur.id], false) }), "restore")
          : fk(armedButton({ label: "Archive", confirmLabel: "Tap again to archive", variant: "ghost lb-archive", arms, armKey: "archive:" + cur.id, onConfirm: () => { archiveSkills([cur.id], true); say(cur.name + " archived. Find it under Archived skills.", true); } }), "archive"));
    }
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
    L.prompts = res.prompts || L.prompts; dropPromptCache(); go("my:" + res.prompt.id);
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
        ...where([["One project", "<project>/.claude/skills/<name>/"], ["Every project", "~/.claude/skills/<name>/"]], "It shows up here within seconds. Then switch on where it applies; running chats pick it up at their next pause."));
      else if (kind === "agent") put(inner, h("p", { class: "lnote" }, "An agent is one Markdown file with a name and a description at the top. Put it in one of these places:"),
        ...where([["One project", "<project>/.claude/agents/<name>.md"], ["Every project", "~/.claude/agents/<name>.md"]], "Claude Code finds it the next time a chat starts."));
      else if (kind === "mcp") put(inner, h("p", { class: "lnote" }, ...mcpWhere("Add the server to ", ": one JSON file with an mcpServers map, the same shape Claude Code's .mcp.json uses. You edit it yourself; Byx adds a server only when you adopt one in My setup.")),
        h("p", { class: "lnote" }, "Keep secrets as ${NAME} references; their values stay on the server."), h("div", { class: "popa" }, button("Close", { onClick: () => m.close() })));
      else {
        const t = h("input", { class: "field", type: "text", name: "title", maxlength: String(MAX_TITLE), placeholder: "Short name, e.g. Review this diff", value: draft.title });
        const b = h("textarea", { class: "field", name: "body", rows: "8", placeholder: "The text that gets pasted into the message", spellcheck: "true" }); b.value = draft.body;
        const count = h("span", { class: "lcount" }), note = h("p", { class: "lib-msg", role: "status" });
        const sync = () => { draft.title = t.value; draft.body = b.value; count.textContent = b.value.length + " / " + MAX_BODY; };
        t.addEventListener("input", sync); b.addEventListener("input", sync); sync();
        const goBtn = button(editing ? "Save changes" : "Save prompt", { variant: "pri", onClick: async () => {
          sync(); if (!draft.title.trim()) { note.textContent = "Give it a name."; return; } if (!draft.body.trim()) { note.textContent = "Write the prompt text."; return; }
          goBtn.disabled = true; note.textContent = "";
          const r = await savePrompt(editing ? editing.id : null, draft.title, draft.body); goBtn.disabled = false;
          if (!r || !r.ok) { note.textContent = "Could not save: " + ((r && r.error) || "no answer"); return; }
          L.prompts = r.prompts || L.prompts; dropPromptCache(); q = ""; search.value = ""; m.close(); go("my:" + r.prompt.id);
        } });
        put(inner, h("label", { class: "fl" }, "Name", t), h("label", { class: "fl" }, "Prompt text", b), count, h("p", { class: "lnote" }, "Your prompts work in every chat: type @ and pick one."), note,
          h("div", { class: "popa" }, button("Cancel", { onClick: () => m.close() }), goBtn));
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
    if (typeof h0.select === "string") { pending = null; go("cred:" + h0.select); }
    if (h0.prefill && typeof h0.prefill === "object") addCredential({ name: String(h0.prefill.name || ""), manager: "1password", ref: "", note: String(h0.prefill.note || "") });
  }
  function render() {
    if (!last) return;
    const st = last;
    const active = typeof document !== "undefined" ? document.activeElement : null;
    const focusKey = active && el.contains(active) && active.getAttribute ? active.getAttribute("data-fk") : null;
    sections = librarySections({ skills: L.skill, mcp: L.mcp, mcpHidden: L.mcpHidden, library: L.library, prompts: L.prompts, attach: st.attach, archived: archived(), showArchived, gated: gatedKinds(st), credentials: L.creds, remoteCredentials: L.remote });
    let routed = routeKey(st);
    if (routed === "map") { if (tab !== "map") { tab = "map"; ls.set(TAB_KEY, tab); } routed = ""; }      // #/library/map: the setup map's own address (the first-run step links to it)
    if (tab !== "map" && !pageTabs(sections).some((o) => o.value === tab)) tab = "all";
    if (routed && tab !== "all" && L.skill !== null) { const k = kindOf(routed); if (k && k !== tab) { tab = k; ls.set(TAB_KEY, tab); } }      // an item's own address shows its kind's tab
    // Nothing picked: beside the list (wide) the detail shows the first item in use of the tab, else the first item; on a phone the list stays alone.
    const shown = sections.filter((s) => inTab(s, tab)).flatMap((s) => s.rows);
    let sel = routed && allRows().some((r) => r.key === routed) ? routed : "";
    if (!sel && !routed) { const first = shown.find((r) => r.attachable && (r.scope || []).some((t) => t.kind !== "none")) || shown[0]; sel = first ? first.key : ""; }
    if (pending && pending.key !== sel) pending = null;
    const open = !!routed;
    const onMap = tab === "map" && !routed;
    el.classList.toggle("library--sel", open && !onMap); el.classList.toggle("library--map", onMap);
    drawHead(); drawTabs(st);
    if (onMap) {      // My setup: the map draws itself (its list here, the picked item's detail in the pane); it is only put in place once, so a redraw of the page keeps its scroll and focus
      if (setupMap.el.parentNode !== list) { clear(list); put(list, setupMap.el); }
      if (setupMap.detail.parentNode !== pane) { clear(pane); put(pane, setupMap.detail); }
      setupMap.show(q);
      if (search.value !== q) search.value = q;
      if (focusKey) { const to = el.querySelector('[data-fk="' + focusKey.replace(/["\\]/g, "") + '"]'); if (to) to.focus(); }
      return;
    }
    clear(list);
    if (L.skill === null) put(list, h("p", { class: "tk-pick" }, "Loading…"));
    else if (tab === "all") drawOverview(st, routed || (narrow() ? "" : sel));
    else drawKind(st, routed || (narrow() ? "" : sel));
    drawDetail(st, allRows().find((r) => r.key === sel) || null);
    if (search.value !== q) search.value = q;
    if (focusKey) { const to = el.querySelector('[data-fk="' + focusKey.replace(/["\\]/g, "") + '"]'); if (to) to.focus(); }
  }
  // The store changes constantly (usage, last-active times). Only what this screen shows is worth a redraw.
  let sig = "", machinesKey = "";
  const signature = (st) => JSON.stringify([archived(), st.attach, routeKey(st), (st.projects || []).map((p) => [p.name, p.path]), termRows(st.v2terms || []).map((s) => [s.id, s.name, s.cwd, s.alive, s.running, s.pid]), (st.gate || {}).features, extraKinds(st.gate || st).map((k) => k.list(st))]);
  if (typeof matchMedia === "function") { try { matchMedia("(max-width: 899px)").addEventListener("change", () => { if (narrow() !== wasNarrow) { wasNarrow = narrow(); render(); } }); } catch { /* an old engine: drawn at the next change */ } }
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
    reload() { load(true); setupMap.load(true); },
    openAdd,
  };
}
