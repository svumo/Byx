// The 264px sidebar: New session, search, the five destinations, servers, projects with their chats, account footer.
// This file keeps the sidebar's state, the search, the new-project box and the Projects section; its other parts are sidebarNav.js (the
// destinations and their handle), sidebarToggles.js (Live only, folding), sidebarServers.js, sidebarGroups.js (project heads, section moves,
// Earlier chats, Archived), sidebarRows.js (a chat's row) and sidebarFoot.js.
import { h, clear } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { statusDot } from "../components.js";
import { mark, byxText } from "../lib/brand.js";
import { sidebarEmptyNote } from "../lib/earlierChats.js";
import { isMulti, allIds as muxAll } from "../lib/mux.js";
import { isTermId } from "../lib/termData.js";
import { isRemoteId } from "../lib/machines.js";
import { visibleChats } from "../lib/archive.js";
import { groupSessions, foldChats, filterGroups, filterLive, projectItems, applyOrder } from "../lib/group.js";
import { createSidebarNav } from "./sidebarNav.js";
import { createSidebarToggles } from "./sidebarToggles.js";
import { createServers } from "./sidebarServers.js";
import { createSectionGrips } from "./sidebarGrips.js";
import { createSidebarGroups } from "./sidebarGroups.js";
import { createSidebarRows } from "./sidebarRows.js";
import { drawFoot } from "./sidebarFoot.js";

// The logo starts a new chat in the default folder, as New session does (#/new?fresh=...: the remembered folder is reset).
const freshNew = (e) => { e.preventDefault(); location.hash = "#/new?fresh=" + Date.now().toString(36); };

export { NAV_H_KEY, FLEET_STATE_KEY } from "./sidebarNav.js";      // the destinations list's height; Fleet's own state filter (ui/fleet.js reads it)
export { CLOSED_KEY, LIVE_ONLY_KEY } from "./sidebarToggles.js";   // which sections are folded; Live only. All four are kept in this browser

export function createSidebar({ store, nav, newChat, refreshLists, setLayout, createProject, openBeside = () => {}, setChatProject = null, machines = null }) {
  let q = "";
  let showAll = false; const unfolded = new Set();      // project keys whose older chats are shown
  let reorder = false, adding = false, addErr = "", addBusy = false, visibleSecs = [];
  const redraw = () => draw(store.get());
  const layout = () => store.get().sidebar || { collapsed: [], order: [] };       // saved per login on the server, cached in localStorage (app.js)
  const toggles = createSidebarToggles({ q: () => q, redraw });
  const scroll = h("div", { class: "sb-scroll" });
  // What the parts are given: the state they read (q, reorder, the sections on screen) and the actions they call.
  const sb = { store, layout, setLayout, newChat, refreshLists, openBeside, setChatProject, machines, redraw, scroll, toggles, q: () => q, reorder: () => reorder, visibleSecs: () => visibleSecs, archBtn: null, groups: null };
  const rows = createSidebarRows(sb);
  sb.archBtn = rows.archBtn;                         // the groups put the same archive box on earlier and archived chats
  const groups = createSidebarGroups(sb);
  sb.groups = groups;
  const servers = createServers(sb), grips = createSectionGrips(redraw);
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

  const search = h("input", { class: "sb-search", type: "search", name: "q", placeholder: "Search", "aria-label": "Search chats and projects" });
  search.addEventListener("input", () => { q = search.value; draw(store.get()); });
  addEventListener("keydown", (e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); search.focus(); search.select(); } });

  const hideBtn = h("button", { class: "iconbtn sb-hide", type: "button", "aria-label": "Hide the sidebar", title: "Hide the sidebar (Ctrl+\\)", hidden: true, onClick: () => setLayout({ hidden: true }) }, icon("sidebar", 19));
  const top = h("div", { class: "sb-top" },
    h("div", { class: "sb-toprow" },
      h("a", { class: "sb-brand", href: "#/new", title: "Byx", "aria-label": "Byx: start a new chat", onClick: freshNew }, mark(34, { tight: true })),      // mark left, name right; the hide button shows only where the page has no chat header with its own toggle
      h("span", { class: "grow" }), hideBtn, h("a", { class: "sb-word", href: "#/new", tabindex: "-1", "aria-hidden": "true", onClick: freshNew }, ...byxText("Byx"))),
    h("button", { class: "btn btn--primary sb-new", type: "button", onClick: () => newChat("") }, icon("plus", 16), "New session"),      // as wide as the search box under it, and plainly the main action
    h("label", { class: "sb-searchwrap" }, icon("search", 15), search, h("kbd", null, "Ctrl K")));
  const { navEl, navGrip, draw: drawNav } = createSidebarNav();
  const foot = h("div", { class: "sb-foot" });
  const el = h("aside", { class: "sidebar", "aria-label": "Sidebar" }, top, navEl, navGrip, scroll, foot);

  function draw(st) {
    if (grips.busy()) return;      // a section grip is being dragged: drawn again when it is let go
    const route = st.route;
    hideBtn.hidden = route.dest === "sessions" && !route.draft && (isTermId(route.id) || (!!st.switching && isRemoteId(route.id)) || isMulti(st.mux));      // a chat or the split view has a header with the sidebar toggle in it
    drawNav(st, route);

    // each section is built into its own block, then the blocks go in the saved order (an empty one is left out)
    clear(scroll);
    const blocks = Object.fromEntries(["servers", "projects", "earlier", "archive"].map((id) => [id, h("div", { class: "sb-block sb-block--" + id })]));
    const pj = blocks.projects;
    servers.draw(st, blocks.servers);

    // projects
    const arch = layout().archived || [], live = visibleChats(st.sessions, arch);
    const liveOnly = toggles.liveOnly(), liveOn = liveOnly && !reorder;                // Reorder shows every project (it moves them), so it ignores the filter while it is open
    const model = filterGroups(liveOn ? filterLive(groupSessions(live, st.projects)) : groupSessions(live, st.projects), q);
    // Chats-first projects, then projects with no chat yet, in the saved order (the person's drag, or the default). The first FIRST empty ones show; the rest fold away.
    const lay = layout(), collapsed = new Set(lay.collapsed);
    const allKeys = applyOrder(projectItems(groupSessions(live, st.projects)), lay.order).map((i) => i.key);   // screen order ignoring the search filter
    const heads = applyOrder(projectItems(model), lay.order);
    const typing = adding && document.activeElement === addInput;
    pj.append(groups.dragSection(h("div", { class: "sb-sec sb-sec--projects" }, toggles.secToggle("projects", "Projects"),
      h("span", { class: "sb-sec-tools" },
        reorder ? groups.secMove("projects", "Projects") : h("button", { class: "sb-add sb-live" + (liveOnly ? " on" : ""), type: "button", "aria-pressed": String(liveOnly), title: liveOnly ? "Showing live chats only. Show all chats" : "Show only live chats and their projects", onClick: () => toggles.setLiveOnly(!liveOnly) }, "Live only"),
        h("button", { class: "sb-add sb-reorder" + (reorder ? " on" : ""), type: "button", "aria-pressed": String(reorder), title: "Move projects and sections up and down", onClick: () => { reorder = !reorder; draw(store.get()); } }, reorder ? "Done" : "Reorder"),
        h("button", { class: "sb-plus", type: "button", "aria-label": "New project", title: "New project", onClick: () => { adding = !adding; addErr = ""; if (adding) toggles.closed.delete("projects"); draw(store.get()); if (adding) addInput.focus(); } }, icon("plus", 15)))), "projects"));
    if (adding) pj.append(h("div", { class: "sb-newproj" }, addInput,
      h("span", { class: "sb-newproj-m" }, addBusy ? "Creating…" : "Enter to create, Esc to cancel"),
      addErr ? h("span", { class: "sb-newproj-e", role: "alert" }, addErr) : null));
    if (typing) addInput.focus();                     // the rebuild above detached the box while the person was typing in it
    const FIRST = 6, foldEmpty = !q && !showAll && !reorder;
    let emptyN = 0;
    // Each project shows its newest few chats and the ones in use or just finished; the rest fold behind one button (not while searching or reordering).
    const foldOn = !q && !reorder, openId = route.dest === "sessions" ? route.id : "";
    const chatRows = (g) => {
      if (!foldOn) { g.sessions.forEach((s) => pj.append(rows.sessionRow(s, route))); return; }
      const mx = store.get().mux, f = foldChats(g.sessions, { openId, openIds: isMulti(mx) ? muxAll(mx) : [] }), all = unfolded.has(g.key);
      (all ? g.sessions : f.shown).forEach((s) => pj.append(rows.sessionRow(s, route)));
      if (f.hidden > 0) pj.append(h("button", { class: "sb-more sb-fold", type: "button", "aria-expanded": String(all), onClick: () => { if (unfolded.has(g.key)) unfolded.delete(g.key); else unfolded.add(g.key); draw(store.get()); } },
        all ? "Show fewer chats" : "Show " + f.hidden + " older chat" + (f.hidden === 1 ? "" : "s")));
    };
    for (const g of heads) {
      const isEmpty = g.sessions.length === 0;
      if (isEmpty && foldEmpty && ++emptyN > FIRST) continue;
      const open = isEmpty ? false : q ? true : !collapsed.has(g.key);
      pj.append(groups.projectHead(g, g.sessions.length, open, allKeys));
      if (open) chatRows(g);
    }
    for (const g of model.others) {
      const open = q ? true : !collapsed.has(g.key);
      pj.append(groups.projectHead(g, g.sessions.length, open, null));
      if (open) chatRows(g);
    }
    if (st.route.draft) pj.append(h("div", { class: "srow on draftrow" }, statusDot("idle"), h("span", { class: "srow-t" }, "New chat")));
    const earlierN = liveOn ? 0 : groups.drawEarlier(st, route, blocks.earlier);       // earlier and archived chats are never live
    if (!liveOn) groups.drawArchive(st, route, blocks.archive);
    const noneLive = liveOn && !heads.length && !model.others.length;
    const emptyText = liveOn ? "" : sidebarEmptyNote({ q, heads: heads.length, others: model.others.length, earlier: earlierN });
    const hidden = heads.filter((g) => !g.sessions.length).length - FIRST;
    if (hidden > 0 && !q && !reorder) pj.append(h("button", { class: "sb-more", type: "button", "aria-expanded": String(showAll), onClick: () => { showAll = !showAll; draw(store.get()); } }, showAll ? "Show fewer projects" : "Show " + hidden + " more projects"));
    if (toggles.closed.has("projects") && !q) while (pj.childNodes.length > 1) pj.lastChild.remove();      // folded: the title stays, the projects and their chats go
    const ord = groups.secOrder(); visibleSecs = ord.filter((id) => blocks[id].childNodes.length);
    for (const id of visibleSecs) scroll.append(grips.wrap(id, blocks[id], !!q));
    if (emptyText) scroll.append(h("div", { class: "empty-note" }, emptyText));
    if (noneLive) scroll.append(h("div", { class: "empty-note empty-note--live", role: "status" }, h("span", null, q ? "No live chats match " + q : "No chats are live right now."), h("button", { class: "sb-more sb-showall", type: "button", onClick: () => toggles.setLiveOnly(false) }, "Show all")));
    visibleSecs.forEach((id, i) => { const up = blocks[id].querySelector(".sec-up"), dn = blocks[id].querySelector(".sec-dn"); if (up) up.disabled = i === 0; if (dn) dn.disabled = i === visibleSecs.length - 1; });

    drawFoot(foot, st);
  }

  return { el, draw };
}
