// The 248px sidebar (spec 6.1): the lockup, + New chat, search (Ctrl/⌘K), the destinations, then the sections Chats (newest first, one list across
// machines), Projects, Earlier chats and Archived (the machines are Fleet's tree, ui/fleetTree.js), the "Link your Server" card (Byx Desktop, not linked) and the account footer.
// This file keeps the sidebar's state, the search, the new-project box, the Chats and Projects sections and the Link card; its other parts are sidebarSpaces.js (the Spaces section), sidebarNav.js (the
// destinations and their handle), sidebarToggles.js (Live only, folding), sidebarGroups.js (project heads, section moves,
// Earlier chats, Archived), sidebarRows.js (a chat's row) and sidebarFoot.js.
import { h, clear } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { statusDot, tag, menu } from "../components.js";
import { mark, byxText } from "../lib/brand.js";
import { sidebarEmptyNote } from "../lib/earlierChats.js";
import { isMulti, allIds as muxAll } from "../lib/mux.js";
import { isTermId } from "../lib/termData.js";
import { isRemoteId } from "../lib/machines.js";
import { visibleChats, termKey, setArchived } from "../lib/archive.js";
import { setPinned } from "../lib/pins.js";
import { chatKey } from "../lib/spaces.js";
import { isLive, groupSessions, projectCut, recentChats, filterGroups, filterLive, projectItems, applyOrder, sessionTitle, RECENT_MAX, PROJECT_MAX } from "../lib/group.js";
import { chatGroups, chatChips, chipKeeps, groupOf, GROUPS_CLOSED_KEY, readClosed } from "../lib/chatList.js";
import { projColor } from "../lib/projColor.js";
import { showLinkCard, linkDismissed, dismissLink, LINK_HIDE_EVENT, LINK_COPY, searchKeyLabel, isSearchKey } from "../lib/sidebarPrefs.js";
import { button } from "../components.js";
import { createSidebarNav } from "./sidebarNav.js";
import { createSidebarToggles } from "./sidebarToggles.js";
import { createSectionGrips } from "./sidebarGrips.js";
import { createSidebarGroups } from "./sidebarGroups.js";
import { createSidebarRows } from "./sidebarRows.js";
import { createSidebarSpaces } from "./sidebarSpaces.js";
import { drawFoot } from "./sidebarFoot.js";
import { dragging } from "../lib/pointerDrag.js";
import { machineGrouping, machineList, foldMemory, machineHead, machineNone, LOCAL_NAME } from "./sidebarMachineGroups.js";

// The logo starts a new chat in the default folder, as New session does (#/new?fresh=...: the remembered folder is reset).
const freshNew = (e) => { e.preventDefault(); location.hash = "#/new?fresh=" + Date.now().toString(36); };

export { FLEET_STATE_KEY } from "./sidebarNav.js";      // Fleet's own state filter (ui/fleet.js reads it)
export { CLOSED_KEY, LIVE_ONLY_KEY } from "./sidebarToggles.js";   // which sections are folded; Live only. All four are kept in this browser
export const SERVER_CHATS_CLOSED_KEY = "byx.v2.sidebar.serverChatsClosed";      // the Chats section's folded machine groups (This computer "local", Server ids), kept in this browser
export const CHATS_FILTER_KEY = "byx.v2.sidebar.chatsFilter";      // Chats' machine filter: "all", "local" (This computer) or a Linked Server's id, kept in this browser
export const MACHINE_PROJECTS_CLOSED_KEY = "byx.v2.sidebar.machineProjectsClosed";      // the Projects section's folded machine groups, kept in this browser

/** extraNav: private destinations behind the gate (ui/sidebarNav.js); public Byx passes none. */
export function createSidebar({ store, nav, newChat, refreshLists, setLayout, createProject, openBeside = () => {}, keepChat = null, setChatProject = null, machines = null, extraNav = [] }) {
  let q = "";
  let showAll = false, recentAll = false; const unfolded = new Set();      // project keys whose other chats are shown; recentAll: Chats past the first 8
  let linkHidden = linkDismissed();      // shared with Settings' copy of the card (lib/sidebarPrefs.js)
  // The machine groups (Byx Desktop, a Server linked: ui/sidebarMachineGroups.js): which are folded in Chats and in Projects, kept in this browser by machine id;
  // which Chats groups show all their chats (this visit).
  const projFold = foldMemory(MACHINE_PROJECTS_CLOSED_KEY);
  let chatsFilter = "all"; try { chatsFilter = localStorage.getItem(CHATS_FILTER_KEY) || "all"; } catch { /* All */ }
  const setChatsFilter = (v) => { chatsFilter = v; recentAll = false; try { localStorage.setItem(CHATS_FILTER_KEY, v); } catch { /* not kept */ } draw(store.get()); };
  let reorder = false, adding = false, addErr = "", addBusy = false, visibleSecs = [];
  // The chat list (the redesign): Running / Needs you / Recent, each folded on its own (kept in this browser); the search button shows the filter chips and the search box.
  let searchOpen = false, chip = "all";
  let groupsClosed = readClosed(null); try { groupsClosed = readClosed(localStorage.getItem(GROUPS_CLOSED_KEY)); } catch { /* none folded */ }
  const keepClosed = () => { try { localStorage.setItem(GROUPS_CLOSED_KEY, JSON.stringify([...groupsClosed])); } catch { /* not kept */ } };
  const flipGroup = (k) => { if (groupsClosed.has(k)) groupsClosed.delete(k); else groupsClosed.add(k); keepClosed(); draw(store.get()); };
  let focusNext = null;      // after a pin used by keyboard: the chat whose row or button gets the focus back once the list is rebuilt
  /** Pins or unpins chat s. from: the row or the button of it that has the keyboard's focus and gets it again, null after a mouse. */
  function pinChat(s, on, from) {
    const key = chatKey(s), patch = { pinned: setPinned(layout().pinned, key, on) };
    if (on && groupsClosed.delete("pinned")) keepClosed();      // or the chat would seem to vanish
    const arch = layout().archived || [];
    if (on && !s.loc && arch.includes(termKey(s.id))) patch.archived = setArchived(arch, [termKey(s.id)], false);      // shown only while it runs or needs you: its pin would vanish with it
    focusNext = from ? { key, button: [".srow-pin", ".srow-more"].find((c) => from.matches(c)) || "", block: ["spaces", "projects"].find((id) => from.closest(".sb-block--" + id)) || "recent", group: on ? "pinned" : groupOf(s) } : null;
    setLayout(patch);
  }
  const redraw = () => draw(store.get());
  const layout = () => store.get().sidebar || { collapsed: [], order: [] };       // saved per login on the server, cached in localStorage (app.js)
  const toggles = createSidebarToggles({ q: () => q, redraw });
  const scroll = h("div", { class: "sb-scroll" });
  // What the parts are given: the state they read (q, reorder, the sections on screen) and the actions they call.
  const sb = { store, layout, setLayout, pinChat, newChat, refreshLists, openBeside, keepChat, setChatProject, createProject, machines, redraw, scroll, toggles, q: () => q, reorder: () => reorder, visibleSecs: () => visibleSecs, archBtn: null, groups: null };
  const rows = createSidebarRows(sb);
  sb.archBtn = rows.archBtn;                         // the groups put the same archive box on earlier and archived chats
  const groups = createSidebarGroups(sb);
  sb.groups = groups;
  const spacesSec = createSidebarSpaces(sb, rows);
  const grips = createSectionGrips(redraw);
  const SECS = ["recent", "spaces", "projects", "earlier", "archive"];
  /** Collapse all / Expand all: folds every section away, or opens them all again. The project groups inside keep their own folds both ways. */
  const foldAll = (close) => toggles.setAll(SECS, close);
  const anyOpen = () => SECS.some((id) => !toggles.closed.has(id));
  const foldAllBtn = () => { const close = anyOpen(); return h("button", { class: "iconbtn sb-foldall", type: "button", "aria-label": close ? "Collapse all sections" : "Expand all sections", title: close ? "Collapse all" : "Expand all", onClick: () => foldAll(close) }, icon(close ? "foldAll" : "unfoldAll", 14)); };
  const addInput = h("input", { class: "sb-newproj-in", type: "text", name: "project-name", placeholder: "New project name", autocomplete: "off", maxlength: "64", "aria-label": "New project name" });
  addInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { adding = false; addErr = ""; draw(store.get()); }
    else if (e.key === "Enter") { e.preventDefault(); submitNew(); }
  });
  async function submitNew() {
    const name = addInput.value.trim();
    if (!name || addBusy) return;
    addBusy = true; addErr = ""; draw(store.get());
    const r = await createProject(name);
    addBusy = false;
    if (r && r.ok) { adding = false; addInput.value = ""; } else addErr = (r && r.error) || "could not create the project";
    draw(store.get());
  }

  const search = h("input", { class: "sb-search", type: "search", name: "q", placeholder: "Search", "aria-label": "Search chats and projects", autocomplete: "off", autocorrect: "off", autocapitalize: "off", spellcheck: "false" });
  search.addEventListener("input", () => { q = search.value; draw(store.get()); });
  // Esc clears the search (a second Esc clears the chip and leaves the box); Ctrl/⌘K focuses it from anywhere (app.js opens the drawer or a folded sidebar first: byx:search-focus)
  search.addEventListener("keydown", (e) => { if (e.key !== "Escape") return; if (search.value) { e.preventDefault(); e.stopPropagation(); search.value = ""; q = ""; draw(store.get()); } else { chip = "all"; search.blur(); setSearch(false); } });      // Esc in an empty box also puts the chip back to All and hides the chips
  addEventListener("keydown", (e) => { if (!isSearchKey(e)) return; e.preventDefault(); document.dispatchEvent(new CustomEvent("byx:search-focus")); if (!searchOpen) setSearch(true); search.focus(); search.select(); });
  const platform = (typeof navigator !== "undefined" && ((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform)) || "";

  const hideBtn = h("button", { class: "iconbtn sb-hide", type: "button", "aria-label": "Hide the sidebar", title: "Hide the sidebar (Ctrl+\\)", hidden: true, onClick: () => setLayout({ hidden: true }) }, icon("sidebar", 19));
  // The lockup (mark + name) starts a fresh New chat; the hide button shows only where the page has no chat header with its own toggle
  // The top (the earlier look, kept over the redesign's compact row): the lockup in the middle with the hide button, New chat across the
  // width, the search box. The chat list's filter chips (All, Running, Needs you, a project) show under the box while it is in use or a chip is on.
  const chipsEl = h("div", { class: "sb-chips", role: "group", "aria-label": "Show these chats", id: "sb-searcharea", hidden: true });
  chipsEl.addEventListener("pointerdown", (e) => { if (e.target.closest && e.target.closest(".sb-chip")) e.preventDefault(); });      // a chip keeps the box's focus, so the chips stay up while one is picked
  const searchWrap = h("label", { class: "sb-searchwrap", title: "Search chats and projects" }, icon("search", 14), search, h("kbd", null, searchKeyLabel(platform)));
  function setSearch(open) {      // the chips show while the box is in use; leaving an empty box with no chip on hides them again
    const want = open || !!q || chip !== "all";
    if (want === searchOpen) return;
    searchOpen = want; chipsEl.hidden = !want; draw(store.get());
  }
  let boxFocused = false;
  search.addEventListener("focus", () => { boxFocused = true; setSearch(true); });
  const inChips = () => typeof document !== "undefined" && !!document.activeElement && chipsEl.contains(document.activeElement);      // Tab from the box moves on to a chip: the chips stay up
  search.addEventListener("blur", () => { boxFocused = false; setTimeout(() => { if (!boxFocused && !inChips()) setSearch(false); }, 0); });
  chipsEl.addEventListener("focusout", () => { setTimeout(() => { if (!boxFocused && !inChips()) setSearch(false); }, 0); });      // and they go when the focus leaves them too
  const top = h("div", { class: "sb-top" },
    h("div", { class: "sb-toprow" },
      h("a", { class: "sb-brand", href: "#/new", title: "Start a new chat", "aria-label": "Byx: start a new chat", onClick: freshNew }, mark(26, { tight: true }), h("span", { class: "sb-word", "aria-hidden": "true" }, ...byxText("Byx"))),
      hideBtn),
    h("button", { class: "btn sb-new", type: "button", onClick: () => newChat("") }, icon("plus", 15), "New chat"),      // the concept's words (build choice): it was New session
    searchWrap, chipsEl);
  const { navEl, draw: drawNav } = createSidebarNav({ extra: extraNav });
  const foot = h("div", { class: "sb-foot" });
  const linkBox = h("div", { class: "sb-linkwrap" });
  const el = h("aside", { class: "sidebar", "aria-label": "Sidebar" }, top, navEl, scroll, linkBox, foot);      // the destinations are one short row of tiles: no handle under them
  // right click on any section header (Chats, Spaces, Projects, Earlier chats, Archived): the section's own actions first (a head's _menu: New space,
  // New project, Live only, Reorder), then Collapse all / Expand all
  el.addEventListener("contextmenu", (e) => {
    const sec = e.target && e.target.closest ? e.target.closest(".sb-sec") : null; if (!sec) return;
    e.preventDefault();
    const own = Array.isArray(sec._menu) ? sec._menu : [];
    menu(sec, [...own.map((x, i) => ({ label: x.label, icon: x.icon, check: x.check, value: "own" + i })), { label: "Collapse all", value: "c", disabled: !anyOpen() }, { label: "Expand all", value: "e" }],
      (it) => { const i = /^own(\d+)$/.exec(it.value || ""); if (i) return own[+i[1]].run(); foldAll(it.value === "c"); }, { at: { x: e.clientX, y: e.clientY } });
  });
  const hideLink = () => { linkHidden = true; dismissLink(); draw(store.get()); };
  try { globalThis.addEventListener(LINK_HIDE_EVENT, () => { if (!linkHidden) { linkHidden = true; draw(store.get()); } }); } catch { /* no window events */ }      // dismissed in Settings
  /** The dashed "Link your Server" card (spec 6.1): Byx Desktop, while no Server is linked and it was not dismissed. Link a Server opens Settings › Servers. */
  function drawLink(st) {
    clear(linkBox);
    if (!showLinkCard({ mode: st.mode, linked: !!st.linked, dismissed: linkHidden })) return;
    linkBox.append(h("div", { class: "sb-link", role: "region", "aria-label": LINK_COPY.title },
      h("div", { class: "sb-link-h" }, h("b", null, LINK_COPY.title), h("button", { class: "sb-link-x", type: "button", "aria-label": "Dismiss", title: LINK_COPY.later, onClick: hideLink }, icon("x", 13))),
      h("p", { class: "sb-link-t" }, LINK_COPY.text),
      h("div", { class: "sb-link-acts" },
        button("Link a Server", { variant: "primary", onClick: () => (machines && machines.link ? machines.link() : nav("#/settings/servers")) }),
        button("I don't have one", { variant: "ghost", onClick: hideLink })),
      h("p", { class: "sb-link-later" }, LINK_COPY.later)));
  }

  function draw(st) {
    if (grips.busy()) return;      // a section grip is being dragged: drawn again when it is let go
    if (dragging("sidebar")) return;      // a project, section or Machines row is being dragged (lib/pointerDrag.js): the rows stay put, the drag's end draws again
    const route = st.route;
    hideBtn.hidden = route.dest === "sessions" && !route.draft && (isTermId(route.id) || (!!st.switching && isRemoteId(route.id)) || isMulti(st.mux));      // a chat or the split view has a header with the sidebar toggle in it
    drawNav(st, route);

    // each section is built into its own block, then the blocks go in the saved order (an empty one is left out)
    const typingSpace = spacesSec.typing();      // asked before the rebuild takes the box off the page
    const onHead = document.activeElement && document.activeElement.classList && document.activeElement.classList.contains("ph-name") && document.activeElement.matches(":focus-visible") ? document.activeElement.closest(".ph") : null;      // a Space's or project's name button has the keyboard's focus (a keyboard pick in its colour menu ends there): the rebuild would drop it to the page. After a mouse click it is let go, or .ph:focus-within would keep the row's count hidden
    const headAt = onHead ? (onHead.getAttribute("data-space") ? ["data-space", onHead.getAttribute("data-space")] : onHead.getAttribute("data-key") ? ["data-key", onHead.getAttribute("data-key")] : null) : null;
    clear(scroll);
    const blocks = Object.fromEntries(["servers", "recent", "spaces", "projects", "earlier", "archive"].map((id) => [id, h("div", { class: "sb-block sb-block--" + id })]));
    const pj = blocks.projects;      // "servers" (Machines) stays empty: the machines moved to Fleet's tree, its saved place in the order is kept for old layouts

    // projects
    const arch = layout().archived || [], live = visibleChats(st.sessions, arch);
    const liveOnly = toggles.liveOnly(), liveOn = liveOnly && !reorder;                // Reorder shows every project (it moves them), so it ignores the filter while it is open
    const model = filterGroups(liveOn ? filterLive(groupSessions(live, st.projects)) : groupSessions(live, st.projects), q);
    // Chats-first projects, then projects with no chat yet, in the saved order (the person's drag, or the default). The first FIRST empty ones show; the rest fold away.
    const lay = layout(), collapsed = new Set(lay.collapsed);
    const allKeys = applyOrder(projectItems(groupSessions(live, st.projects)), lay.order).map((i) => i.key);   // screen order ignoring the search filter
    const heads = applyOrder(projectItems(model), lay.order);
    const typing = adding && document.activeElement === addInput;
    // Chats (spec 6.1): one list, newest first, across This computer and every Linked Server; the 8 newest, "Show N more" for the rest. Not while searching (the
    // Projects section shows the matches); under Live only it lists the live ones. With a Linked Server a filter button picks All, This computer or one Server,
    // and a Server's chat carries its machine tag (a chat on this computer has none: build choice, the tag marks the exception).
    const grouped = machineGrouping(st), mlist = grouped ? machineList(st.machines, lay.machineOrder) : [], pcName = typeof st.deviceName === "string" ? st.deviceName : "";
    const rec = blocks.recent;
    let saidNone = false;      // the chat list already said "No chats match this filter.": the sidebar's own "Nothing matches" note would say it twice
    const flt = grouped && (chatsFilter === "local" || mlist.some((m) => !m.local && m.id === chatsFilter)) ? chatsFilter : "all";
    const allChats = model.groups.flatMap((g) => g.sessions).concat(model.others.flatMap((g) => g.sessions));
    const pool = grouped ? (liveOn ? live.filter(isLive) : live).filter((s) => !s.loc || mlist.some((m) => m.id === s.loc.id)) : allChats.filter((s) => !s.loc);
    const recList = recentChats(pool.filter((s) => flt === "all" || (flt === "local" ? !s.loc : !!s.loc && s.loc.id === flt)), RECENT_MAX);
    const liveGroups = groupSessions(live, st.projects), colourOf = new Map(); for (const g of [...liveGroups.groups, ...liveGroups.others]) for (const s of g.sessions) colourOf.set(s.id, !g.project ? "var(--tx3)" : s.loc ? s.pcolor || "var(--proj)" : projColor(g.path || g.name));      // a Linked Server's chat takes its Server's colour for the project, never this computer's
    const recCount = recList.all.length;
    // The chat list (the redesign): Running (also a chat whose sub-agents, background jobs or monitors still run), Needs you and Recent, each with a fold head.
    // The search button's chips filter it (All, Running, Needs you, a project) and so does the search box. The section's own head ("Chats", with its machine
    // filter and the section tools) only shows where it has a job: with a Linked Server (the filter) or while reordering the sections.
    const projOf = new Map(); for (const g of liveGroups.groups) for (const s of g.sessions) projOf.set(s.id, g);
    const pkey = (s) => (projOf.get(s.id) || {}).key || "";
    const groupName = new Map(); for (const g of [...liveGroups.groups, ...liveGroups.others]) for (const s of g.sessions) groupName.set(s.id, (g.name || "").toLowerCase());      // a search matches the project or the folder a chat is in
    if (searchOpen) {
      const chips = chatChips(liveGroups.groups.filter((g) => g.sessions.length).map((g) => ({ key: g.key, name: g.name })));
      if (!chips.some((c) => c.key === chip)) chip = "all";
      clear(chipsEl);
      for (const c of chips) chipsEl.append(h("button", { class: "chip sb-chip" + (chip === c.key ? " chip--on" : ""), type: "button", "aria-pressed": String(chip === c.key), onClick: () => { chip = c.key; recentAll = false; draw(store.get()); search.focus({ preventScroll: true }); } }, c.label));
    }
    const needle = q.trim().toLowerCase(), keep = (s) => chipKeeps(searchOpen ? chip : "all", s, pkey) && (!needle || sessionTitle(s).toLowerCase().includes(needle) || (groupName.get(s.id) || "").includes(needle));
    const listPool = pool.filter((s) => flt === "all" || (flt === "local" ? !s.loc : !!s.loc && s.loc.id === flt));
    const gs = chatGroups(listPool, { keep, max: RECENT_MAX, all: recentAll, pinned: layout().pinned || [] });
    if (recCount || grouped || !liveOn || needle) {
      const fltM = flt !== "all" && flt !== "local" ? mlist.find((m) => m.id === flt) : null, fltOff = !!fltM && fltM.status !== "connected";      // a Server that is away has no chats to show
      const fltName = flt === "all" ? "All" : flt === "local" ? LOCAL_NAME : (mlist.find((m) => m.id === flt) || {}).name || "All";
      const fltBtn = grouped && !reorder ? h("button", { class: "sb-add sb-filter" + (flt !== "all" ? " on" : ""), type: "button", "aria-haspopup": "menu", title: "Show the chats of one machine", "aria-label": "Chats filter: " + fltName,
        onClick: (e) => menu(e.currentTarget, [{ label: "All", value: "all", icon: "stack", check: flt === "all" }, ...mlist.map((m) => ({ label: m.name, value: m.local ? "local" : m.id, icon: m.local ? "laptop" : "server", check: flt === (m.local ? "local" : m.id) }))], (it) => setChatsFilter(it.value)) },
        h("span", { class: "sb-filter-t" }, fltName), icon("chevron", 11)) : null;
      const showHead = grouped || reorder;
      if (showHead) rec.append(groups.dragSection(h("div", { class: "sb-sec sb-sec--recent" }, toggles.secToggle("recent", "Chats", recCount),
        reorder ? null : fltBtn, h("span", { class: "sb-sec-tools" }, reorder ? groups.secMove("recent", "Chats") : null, foldAllBtn())), "recent"));
      else rec.append(h("div", { class: "sb-sec sb-sec--recent sb-sec--bare", hidden: true }));      // the section's place (the grips and the order read the first child); nothing to show
      if (!showHead || toggles.open("recent")) {
        for (const g of gs) {
          const open = !groupsClosed.has(g.key) || !!needle;
          rec.append(h("button", { class: "sb-ghead sb-ghead--" + g.key, type: "button", "aria-expanded": String(open), title: (open ? "Hide " : "Show ") + g.name, onClick: () => flipGroup(g.key) },
            icon("chevron", 13), h("span", { class: "sb-ghead-t" }, g.name), h("span", { class: "sb-ghead-n" }, String(g.count))));
          if (!open) continue;
          g.chats.forEach((s) => rec.append(rows.listRow(s, route, { project: s.loc ? s.project || "" : (projOf.get(s.id) || {}).name || "" })));
          if (g.key === "recent" && (g.more || recentAll) && g.count > RECENT_MAX) rec.append(h("button", { class: "sb-more", type: "button", "aria-expanded": String(recentAll), onClick: () => { recentAll = !recentAll; draw(store.get()); } }, recentAll ? "Show fewer" : "Show " + g.more + " more"));
        }
        if (!gs.length && (needle || (searchOpen && chip !== "all"))) { rec.append(h("p", { class: "sbe" }, "No chats match this filter.")); saidNone = true; }
        else if (!recList.all.length && grouped) rec.append(h("p", { class: "sbe" }, flt === "all" ? "No chats yet" : fltOff ? fltName + " is offline" : "No chats on " + fltName + (liveOn ? " are live" : " yet")));
      }
    }
    // Spaces: every chat that could be on screen, whatever Chats' machine filter says (it is Chats' own). Searching hides the section, like Chats.
    if (!q) {
      const mine = live.filter((s) => !s.loc || (grouped && mlist.some((m) => m.id === s.loc.id)));
      spacesSec.draw(blocks.spaces, route, { chats: liveOn ? mine.filter(isLive) : mine, colourOf });
    }
    // Projects: with no Linked Server one list (as before). With one, one group per machine in the same order and with the same head: This computer's projects
    // as before (its saved order, drag and Reorder), then each Server's projects (the ones its chats name, by recent; they are not moved by hand: build choice).
    const projSecs = !grouped ? [{ g: null, model, heads, keys: allKeys }] : mlist.map((g) => {
      const mine = live.filter((s) => (g.local ? !s.loc : !!s.loc && s.loc.id === g.id)), projs = g.local ? st.projects : [];
      const m = filterGroups(liveOn ? filterLive(groupSessions(mine, projs)) : groupSessions(mine, projs), q);
      return { g, model: m, heads: g.local ? applyOrder(projectItems(m), lay.order) : projectItems(m), keys: g.local ? applyOrder(projectItems(groupSessions(mine, projs)), lay.order).map((i) => i.key) : null };
    });
    const listed = (x) => x.heads.length + x.model.others.length;      // every project listed, with chats or not (counting only those with chats showed 0 on a fresh install)
    const pjHead = h("div", { class: "sb-sec sb-sec--projects" }, toggles.secToggle("projects", "Projects", projSecs.reduce((n, x) => n + listed(x), 0)),
      h("span", { class: "sb-sec-tools" },
        reorder ? groups.secMove("projects", "Projects") : h("button", { class: "sb-add sb-live" + (liveOnly ? " on" : ""), type: "button", "aria-pressed": String(liveOnly), title: liveOnly ? "Showing live chats only. Show all chats" : "Show only live chats and their projects", onClick: () => toggles.setLiveOnly(!liveOnly) }, "Live only"),
        h("button", { class: "sb-add sb-reorder" + (reorder ? " on" : ""), type: "button", "aria-pressed": String(reorder), title: "Move projects and sections up and down (with a mouse, drag them)", onClick: () => { reorder = !reorder; draw(store.get()); } }, reorder ? "Done" : "Reorder"),
        h("button", { class: "sb-plus", type: "button", "aria-label": "New project", title: "New project", onClick: () => { adding = !adding; addErr = ""; if (adding) toggles.unfold("projects"); draw(store.get()); if (adding) addInput.focus(); } }, icon("plus", 15))));
    pjHead._menu = [{ label: "New project", icon: "plus", run: () => { if (!adding) { adding = true; addErr = ""; toggles.unfold("projects"); draw(store.get()); addInput.focus(); } } },
      { label: "Live only", check: !!liveOnly, run: () => toggles.setLiveOnly(!liveOnly) }, { label: reorder ? "Done reordering" : "Reorder", run: () => { reorder = !reorder; draw(store.get()); } }];
    pj.append(groups.dragSection(pjHead, "projects"));
    if (adding) pj.append(h("div", { class: "sb-newproj" }, h("div", { class: "sb-newproj-row" }, addInput,
        h("button", { class: "iconbtn sb-newproj-x", type: "button", "aria-label": "Cancel new project", title: "Cancel (Esc)", onClick: () => { adding = false; addErr = ""; addInput.value = ""; draw(store.get()); } }, icon("x", 14))),
      h("span", { class: "sb-newproj-m" }, addBusy ? "Creating…" : "Enter to create, Esc to cancel"),
      addErr ? h("span", { class: "sb-newproj-e", role: "alert" }, addErr) : null));
    if (typing) addInput.focus();                     // the rebuild above detached the box while the person was typing in it
    const FIRST = 6, foldEmpty = !q && !showAll && !reorder;
    let emptyN = 0;
    // Each project shows its first 3 chats (and the one on screen, and any that needs you); the rest fold behind "N more" (not while searching or reordering).
    const foldOn = !q && !reorder, openId = route.dest === "sessions" ? route.id : "";
    const chatRows = (g) => {
      if (!g.sessions.length) return;
      const kids = h("div", { class: "sb-tree" }); pj.append(kids);      // the chats hang from the project's square by tree lines (sidebar.css)
      if (!foldOn) { g.sessions.forEach((s) => kids.append(rows.sessionRow(s, route))); return; }
      const mx = store.get().mux, f = projectCut(g.sessions, { max: PROJECT_MAX, openIds: [openId, ...(isMulti(mx) ? muxAll(mx) : [])] }), all = unfolded.has(g.key);
      (all ? g.sessions : f.shown).forEach((s) => kids.append(rows.sessionRow(s, route)));
      if (f.hidden > 0) kids.append(h("button", { class: "sb-more sb-fold", type: "button", "aria-expanded": String(all), "aria-label": all ? "Show fewer chats in " + g.name : "Show " + f.hidden + " more chats in " + g.name, onClick: () => { if (unfolded.has(g.key)) unfolded.delete(g.key); else unfolded.add(g.key); draw(store.get()); } },
        all ? "Show fewer" : f.hidden + " more"));
    };
    for (const x of projSecs) {
      if (x.g) {      // a machine's group: its head, then (open) its projects as below
        const n = listed(x);
        if (!n && (q || liveOn)) continue;      // nothing on it matches the search or is live
        const open = q ? true : projFold.open(x.g.id);
        pj.append(machineHead(x.g, { count: n, what: "projects", open, pcName, flip: () => { projFold.flip(x.g.id); draw(store.get()); } }));
        if (!open) continue;
        if (!n) { pj.append(machineNone(x.g, "projects")); continue; }
      }
      for (const g of x.heads) {
        const isEmpty = g.sessions.length === 0;
        if (isEmpty && foldEmpty && ++emptyN > FIRST) continue;
        const open = isEmpty ? false : q ? true : !collapsed.has(g.key);
        pj.append(groups.projectHead(g, g.sessions.length, open, x.keys, { inMachine: !!x.g }));
        if (open) chatRows(g);
      }
      for (const g of x.model.others) {
        const open = q ? true : !collapsed.has(g.key);
        pj.append(groups.projectHead(g, g.sessions.length, open, null, { inMachine: !!x.g }));
        if (open) chatRows(g);
      }
      // the projects with no chat past the first FIRST fold behind one button, under the group they belong to (only This computer has any)
      const hidden = x.heads.filter((g) => !g.sessions.length).length - FIRST;
      if (hidden > 0 && !q && !reorder) pj.append(h("button", { class: "sb-more", type: "button", "aria-expanded": String(showAll), onClick: () => { showAll = !showAll; draw(store.get()); } }, showAll ? "Show fewer projects" : "Show " + hidden + " more projects"));
    }
    if (st.route.draft) pj.append(h("div", { class: "srow on draftrow" }, statusDot("idle"), h("span", { class: "srow-t" }, "New chat")));
    const earlierN = liveOn ? 0 : groups.drawEarlier(st, route, blocks.earlier);       // earlier and archived chats are never live
    if (!liveOn) groups.drawArchive(st, route, blocks.archive);
    const headsN = projSecs.reduce((n, x) => n + x.heads.length, 0), othersN = projSecs.reduce((n, x) => n + x.model.others.length, 0);
    const noneLive = liveOn && !headsN && !othersN;
    const emptyText = liveOn ? "" : sidebarEmptyNote({ q, heads: headsN, others: othersN, earlier: earlierN });
    if (!toggles.open("projects")) while (pj.childNodes.length > 1) pj.lastChild.remove();      // folded: the title stays, the projects and their chats go
    // a chip or a search narrows the chat list, which already matches project names: Spaces and Projects step aside so the matches are the list (build choice)
    const narrowed = !!needle || (searchOpen && chip !== "all");
    const emptyMatch = !!needle && (!searchOpen || chip === "all") && ((model.empty || []).length > 0 || model.groups.some((g) => !g.sessions.length));      // a project with no chats yet that the search names: Projects stays to show it
    const ord = groups.secOrder(); visibleSecs = ord.filter((id) => blocks[id].childNodes.length && !(narrowed && (id === "spaces" || (id === "projects" && !emptyMatch))));
    for (const id of visibleSecs) scroll.append(id === "recent" ? blocks[id] : grips.wrap(id, blocks[id], !!q));      // the chat list has its own group folds, no grip
    if (typingSpace) spacesSec.refocus();
    if (headAt) { const again = [...scroll.querySelectorAll(".ph")].find((r) => r.getAttribute(headAt[0]) === headAt[1]), nb = again && again.querySelector(".ph-name"); if (nb) nb.focus({ preventScroll: true }); }
    if (focusNext) {      // in the section it was used in: a row in Projects or Spaces stays where it is. In Chats it may not be drawn (a folded group, past the Recent cut): then the head of the group it went to
      const { key, button: cls, block, group } = focusNext; focusNext = null;
      const row = [...blocks[block].querySelectorAll("[data-chat]")].find((r) => r.getAttribute("data-chat") === key);
      const to = (row && ((cls && row.querySelector(cls)) || row)) || scroll.querySelector(".sb-ghead--" + group);
      if (to) to.focus({ preventScroll: true });
    }
    if (emptyText && !saidNone) (!q && blocks.recent.parentNode ? blocks.recent : scroll).append(h("p", { class: "empty-note sbe" }, emptyText));      // no chats yet: the note sits in the Chats section (concept #states)
    if (noneLive) scroll.append(h("div", { class: "empty-note empty-note--live", role: "status" }, h("span", null, q ? "No live chats match " + q : "No chats are live right now."), h("button", { class: "sb-more sb-showall", type: "button", onClick: () => toggles.setLiveOnly(false) }, "Show all")));
    visibleSecs.forEach((id, i) => { const up = blocks[id].querySelector(".sec-up"), dn = blocks[id].querySelector(".sec-dn"); if (up) up.disabled = i === 0; if (dn) dn.disabled = i === visibleSecs.length - 1; });

    drawLink(st);
    drawFoot(foot, st);
  }

  return { el, draw };
}
