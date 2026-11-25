// The 264px sidebar: New session, search, the five destinations, servers, projects with their chats, account footer.
import { h, clear } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { serverState } from "../lib/servers.js";
import { showServerDetail } from "./fleet.js";
import { openAddServer } from "./addServer.js";
import { statusDot } from "../components.js";
import { mark } from "../lib/brand.js";
import { EARLIER_ROUTE, earlierHash, earlierTitle, filterEarlierChats, sidebarEmptyNote } from "../lib/earlierChats.js";
import { baseName } from "../lib/group.js";
import { isMulti, allIds as muxAll } from "../lib/mux.js";
import { RULES, termKey, earlierKey, setArchived, visibleChats, archivedChats, visibleEarlier, archivedEarlier, staleTermKeys, staleEarlierKeys, OLD_DAYS } from "../lib/archive.js";
import { sectionOrder, moveSection, dropSection, navHeight, dragNav } from "../lib/layout.js";
import { groupSessions, foldChats, filterGroups, filterLive, isLive, statusOf, sessionTitle, relTime, accountColor, projectItems, applyOrder, shiftKey, moveBefore } from "../lib/group.js";

const NAV = [
  { dest: "fleet", label: "Fleet", icon: "server" },
  { dest: "library", label: "Library", icon: "book" },
  { dest: "memory", label: "Memory", icon: "folder" },
  { dest: "security", label: "Security", icon: "shield" },
];

export const NAV_H_KEY = "byx.v2.sidebar.navH", CLOSED_KEY = "byx.v2.sidebar.closed";      // the destinations list's height, and which sections (Servers, Projects) are folded: both kept in this browser
export const LIVE_ONLY_KEY = "byx.v2.sidebar.liveOnly", FLEET_STATE_KEY = "byx.v2.fleet.state";   // the second is Fleet's own state filter (ui/fleet.js reads it)

export function createSidebar({ store, nav, newChat, refreshLists, setLayout, createProject, openBeside = () => {} }) {
  let q = "";
  let showAll = false; const unfolded = new Set();      // project keys whose older chats are shown
  let reorder = false, adding = false, addErr = "", addBusy = false, dragKey = null, secDrag = null, visibleSecs = [];
  let archOpen = false;                                                             // the "Archived" group at the bottom: folded until opened
  let earlierOpen = false, earlierAll = false;                                              // the "Earlier chats" group: folded until opened (the choice is kept in this browser)
  try { earlierOpen = localStorage.getItem("byx.v2.earlierOpen") === "1"; } catch { /* no storage: folded */ }
  let liveOnly = false;                                                                      // "Live only" in the Projects header: only chats that are live (kept in this browser)
  try { liveOnly = localStorage.getItem(LIVE_ONLY_KEY) === "1"; } catch { /* no storage: show all */ }
  const setLiveOnly = (on) => { liveOnly = on; try { localStorage.setItem(LIVE_ONLY_KEY, on ? "1" : "0"); } catch { /* ignore */ } draw(store.get()); };
  let closed = new Set(); try { const v = JSON.parse(localStorage.getItem(CLOSED_KEY) || "[]"); if (Array.isArray(v)) closed = new Set(v.filter((k) => k === "servers" || k === "projects")); } catch { /* no storage: both open */ }
  const toggleSec = (id) => { if (closed.has(id)) closed.delete(id); else closed.add(id); try { localStorage.setItem(CLOSED_KEY, JSON.stringify([...closed])); } catch { /* ignore */ } draw(store.get()); };
  // A section title that folds its rows away. Searching shows the matches whatever is folded.
  const secToggle = (id, label) => h("button", { class: "sec-toggle", type: "button", "aria-expanded": String(!closed.has(id) || !!q), title: (closed.has(id) ? "Show " : "Hide ") + label, onClick: () => toggleSec(id) }, icon("chevron", 13), h("span", { class: "sec-title" }, label));
  const layout = () => store.get().sidebar || { collapsed: [], order: [] };       // saved per login on the server, cached in localStorage (app.js)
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

  const top = h("div", { class: "sb-top" },
    h("div", { class: "sb-toprow" },
      h("a", { class: "sb-brand", href: "#/new", title: "Byx", "aria-label": "Byx: start a new chat" }, mark(34, { tight: true })),      // the transparent mark, top left: it takes the accent and the theme
      h("span", { class: "grow" }),
      h("button", { class: "iconbtn sb-hide", type: "button", "aria-label": "Hide the sidebar", title: "Hide the sidebar (Ctrl+\\)", onClick: () => setLayout({ hidden: true }) }, icon("sidebar", 19))),
    h("button", { class: "btn btn--primary sb-new", type: "button", onClick: () => newChat("") }, icon("plus", 16), "New session"),      // as wide as the search box under it, and plainly the main action
    h("label", { class: "sb-searchwrap" }, icon("search", 15), search, h("kbd", null, "Ctrl K")));
  const navEl = h("nav", { class: "sb-nav", "aria-label": "Destinations" });
  // The handle under the destinations: drag it up to tuck them away (the first one stays, so there is always something to pull back down), drag it down to bring them back.
  const navGrip = h("div", { class: "sb-grip", role: "separator", "aria-orientation": "horizontal", tabindex: "0", "aria-label": "Resize the destinations list", title: "Drag up to tuck the destinations away, down to bring them back (double click toggles)" }, h("span", { class: "sb-grip-pill" }));
  let navSaved = null; try { const v = parseFloat(localStorage.getItem(NAV_H_KEY)); if (Number.isFinite(v)) navSaved = v; } catch { /* no storage: all showing */ }
  const navMetrics = () => { const first = navEl.firstElementChild, pad = parseFloat(getComputedStyle(navEl).paddingTop) || 0; return { full: navEl.scrollHeight, min: first ? Math.round(pad + first.offsetHeight + 6) : 0, row: first ? first.offsetHeight + 2 : 36 }; };
  function paintNav(v) { navEl.style.maxHeight = v == null ? "" : v + "px"; navEl.classList.toggle("sb-nav--short", v != null); navGrip.setAttribute("aria-valuenow", String(v == null ? navEl.scrollHeight : v)); }      // v: px, or null for all of it
  function setNav(v) {      // the person's choice: kept in this browser
    navSaved = v; paintNav(v);
    try { if (v == null) localStorage.removeItem(NAV_H_KEY); else localStorage.setItem(NAV_H_KEY, String(v)); } catch { /* ignore */ }
  }
  let gy = 0, gh = 0, gdrag = false, glive = null;
  navGrip.addEventListener("pointerdown", (e) => { if (e.button != null && e.button !== 0) return; e.preventDefault(); try { navGrip.setPointerCapture(e.pointerId); } catch { /* ignore */ } gy = e.clientY; gh = navEl.getBoundingClientRect().height; glive = navSaved; gdrag = true; navGrip.classList.add("rz--drag"); });
  navGrip.addEventListener("pointermove", (e) => { if (!gdrag) return; const m = navMetrics(); glive = dragNav(gh, e.clientY - gy, m.min, m.full); paintNav(glive); });
  const gend = (e) => { if (!gdrag) return; gdrag = false; navGrip.classList.remove("rz--drag"); try { navGrip.releasePointerCapture(e.pointerId); } catch { /* ignore */ } setNav(glive); };
  navGrip.addEventListener("pointerup", gend); navGrip.addEventListener("pointercancel", gend);
  navGrip.addEventListener("dblclick", () => { const m = navMetrics(); setNav(navSaved == null ? m.min : null); });
  navGrip.addEventListener("keydown", (e) => {
    const m = navMetrics(), cur = navSaved == null ? m.full : navHeight(navSaved, m.min, m.full) ?? m.full;
    const next = e.key === "ArrowUp" ? dragNav(cur, -m.row, m.min, m.full) : e.key === "ArrowDown" ? dragNav(cur, m.row, m.min, m.full) : e.key === "Home" ? null : e.key === "End" ? m.min : undefined;
    if (next === undefined) return; e.preventDefault(); setNav(next);
  });
  const scroll = h("div", { class: "sb-scroll" });
  const foot = h("div", { class: "sb-foot" });
  const el = h("aside", { class: "sidebar", "aria-label": "Sidebar" }, top, navEl, navGrip, scroll, foot);

  function navItem(n, st, route) {
    const running = st.sessions.filter((s) => s.running).length, alive = st.sessions.filter(isLive).length;
    const text = alive + " live" + (running ? " · " + running + " working" : "");
    // The "N live" badge is its own link (a link inside a link is not valid): it opens Fleet already filtered to live agents. Fleet reads this key for its state filter.
    const badge = n.dest === "fleet" && alive ? h("a", { class: "nbadge nbadge--live", href: "#/fleet", title: alive + " running or resting on this machine. Show them in Fleet", "aria-label": text + ". Show live agents in Fleet",
      onClick: () => { try { localStorage.setItem(FLEET_STATE_KEY, "live"); } catch { /* no storage: Fleet opens as it was */ } } },
      h("span", { class: "dot", style: { background: "var(--live)" }, ...(running ? { class: "dot dot--running" } : {}) }), text) : null;
    const on = route.dest === n.dest || (n.also || []).includes(route.dest);
    const link = h("a", { class: "nav-item" + (on ? " on" : ""), href: "#/" + n.dest, "aria-current": on ? "page" : null }, icon(n.icon, 17), h("span", { class: "nav-label" }, n.label));
    return badge ? h("div", { class: "nav-wrap" }, link, badge) : link;
  }

  // The little box on a row that puts the chat away (or brings it back). Inside a link, so it must not follow it.
  const archBtn = (keys, on, what) => h("button", { class: "srow-x", type: "button", title: (on ? "Archive " : "Restore ") + what, "aria-label": (on ? "Archive " : "Restore ") + what,
    onClick: (e) => { e.preventDefault(); e.stopPropagation(); setLayout({ archived: setArchived(layout().archived || [], keys, on) }); } }, icon(on ? "archive" : "undo", 14));

  function sessionRow(s, route) {
    const on = route.dest === "sessions" && route.id === s.id, st = statusOf(s);
    const meta = st === "running" ? "running" : st === "needs" ? "needs you" : st === "failed" ? "failed" : relTime(s.lastAt || s.started);
    const mx = store.get().mux, inSplit = isMulti(mx) && muxAll(mx).includes(s.id);
    return h("a", { class: "srow" + (on ? " on" : "") + (inSplit ? " srow--split" : ""), href: "#/sessions/" + encodeURIComponent(s.id), "aria-current": on ? "page" : null },
      statusDot(st), h("span", { class: "srow-t" }, sessionTitle(s)), h("span", { class: "srow-m" + (st === "running" ? " run" : st === "needs" ? " needs" : st === "failed" ? " failed" : "") }, meta),
      inSplit ? null : h("button", { class: "srow-x srow-split", type: "button", title: "Open beside the current chat", "aria-label": "Open " + sessionTitle(s) + " beside the current chat", onClick: (e) => { e.preventDefault(); e.stopPropagation(); openBeside(s.id); } }, icon("layout", 14)),
      st === "running" || st === "needs" ? null : archBtn([termKey(s.id)], true, sessionTitle(s)));
  }

  // Sections (Servers, Projects, Earlier chats, Archived): in Reorder mode each head shows up/down buttons and can be dragged onto another. The order is saved with the sidebar layout.
  const secOrder = () => sectionOrder(layout().sectionOrder);
  const secMove = (id, label) => h("span", { class: "ph-move sec-move" },
    h("button", { class: "pm pm--up sec-up", type: "button", "aria-label": "Move the " + label + " section up", title: "Move the " + label + " section up", onClick: () => setLayout({ sectionOrder: moveSection(secOrder(), visibleSecs, id, -1) }) }, icon("chevron", 15)),
    h("button", { class: "pm sec-dn", type: "button", "aria-label": "Move the " + label + " section down", title: "Move the " + label + " section down", onClick: () => setLayout({ sectionOrder: moveSection(secOrder(), visibleSecs, id, 1) }) }, icon("chevron", 15)));
  function dragSection(head, id) {
    if (!reorder || q) return head;
    head.draggable = true; head.classList.add("sec--movable");
    head.addEventListener("dragstart", (e) => { secDrag = id; head.classList.add("ph--drag"); try { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", id); } catch { /* ignore */ } });
    head.addEventListener("dragend", () => { secDrag = null; head.classList.remove("ph--drag"); scroll.querySelectorAll(".ph--over").forEach((x) => x.classList.remove("ph--over")); });
    head.addEventListener("dragover", (e) => { if (secDrag && secDrag !== id) { e.preventDefault(); head.classList.add("ph--over"); } });
    head.addEventListener("dragleave", () => head.classList.remove("ph--over"));
    head.addEventListener("drop", (e) => { e.preventDefault(); head.classList.remove("ph--over"); if (secDrag && secDrag !== id) setLayout({ sectionOrder: dropSection(secOrder(), secDrag, id) }); secDrag = null; });
    return head;
  }

  // orderKeys: the project keys in screen order when this head can be moved (null for the non-project folders at the bottom).
  function projectHead(g, count, open, orderKeys) {
    const move = (keys) => setLayout({ order: keys });
    const ph = h("div", { class: "ph" + (orderKeys ? " ph--movable" : "") },
      h("button", { class: "ph-name", type: "button", "aria-expanded": String(open), onClick: () => { const c = new Set(layout().collapsed); if (c.has(g.key)) c.delete(g.key); else c.add(g.key); setLayout({ collapsed: [...c] }); } },
        h("span", { class: "dot dot--sq", style: { background: g.project ? "var(--proj)" : "var(--tx3)" } }), h("span", { class: "ph-t" }, g.name)),
      reorder && orderKeys
        ? h("span", { class: "ph-move" },
          h("button", { class: "pm pm--up", type: "button", "aria-label": "Move " + g.name + " up", disabled: orderKeys[0] === g.key, onClick: () => move(shiftKey(orderKeys, g.key, -1)) }, icon("chevron", 15)),
          h("button", { class: "pm", type: "button", "aria-label": "Move " + g.name + " down", disabled: orderKeys[orderKeys.length - 1] === g.key, onClick: () => move(shiftKey(orderKeys, g.key, 1)) }, icon("chevron", 15)))
        : [h("span", { class: "pc" }, String(count)),
          g.project ? h("button", { class: "pl", type: "button", "aria-label": "New chat in " + g.name, title: "New chat in " + g.name, onClick: () => newChat(g.path) }, icon("plus", 14)) : null]);
    if (orderKeys && !q) {       // mouse: drag a project onto another to put it there
      ph.draggable = true;
      ph.addEventListener("dragstart", (e) => { dragKey = g.key; ph.classList.add("ph--drag"); try { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", g.name); } catch { /* ignore */ } });
      ph.addEventListener("dragend", () => { dragKey = null; ph.classList.remove("ph--drag"); scroll.querySelectorAll(".ph--over").forEach((x) => x.classList.remove("ph--over")); });
      ph.addEventListener("dragover", (e) => { if (dragKey && dragKey !== g.key) { e.preventDefault(); ph.classList.add("ph--over"); } });
      ph.addEventListener("dragleave", () => ph.classList.remove("ph--over"));
      ph.addEventListener("drop", (e) => { e.preventDefault(); ph.classList.remove("ph--over"); if (dragKey && dragKey !== g.key) move(moveBefore(orderKeys, dragKey, g.key)); dragKey = null; });
    }
    return ph;
  }

  // Earlier chats: the read-only history of the old chats, folded away until opened. Searching opens it when something matches.
  function drawEarlier(st, route, box) {
    const all = visibleEarlier(st.earlierChats || [], layout().archived); if (!all.length) return 0;
    const found = filterEarlierChats(all, q); if (q && !found.length) return 0;
    const open = q ? true : earlierOpen, FIRST = 12, shown = open ? (earlierAll || q ? found : found.slice(0, FIRST)) : [];
    box.append(dragSection(h("div", { class: "ph ph--earlier" },
      h("button", { class: "ph-name", type: "button", "aria-expanded": String(open), onClick: () => { earlierOpen = !earlierOpen; try { localStorage.setItem("byx.v2.earlierOpen", earlierOpen ? "1" : "0"); } catch { /* ignore */ } draw(store.get()); } },
        h("span", { class: "dot dot--sq", style: { background: "var(--tx3)" } }), h("span", { class: "ph-t" }, "Earlier chats")),
      reorder ? secMove("earlier", "Earlier chats") : h("span", { class: "pc" }, String(found.length))), "earlier"));
    for (const c of shown) {
      const on = route.dest === EARLIER_ROUTE && route.id === c.id;
      box.append(h("a", { class: "srow srow--earlier" + (on ? " on" : ""), href: earlierHash(c.id), "aria-current": on ? "page" : null, title: "Read-only. Open it to continue in Claude Code." },
        statusDot("stopped"), h("span", { class: "srow-t" }, earlierTitle(c)), h("span", { class: "srow-m" }, relTime(c.at)), archBtn([earlierKey(c.id)], true, earlierTitle(c))));
    }
    if (open && !q && found.length > FIRST) box.append(h("button", { class: "sb-more", type: "button", "aria-expanded": String(earlierAll), onClick: () => { earlierAll = !earlierAll; draw(store.get()); } }, earlierAll ? "Show fewer earlier chats" : "Show " + (found.length - FIRST) + " more earlier chats"));
    return found.length;                                  // how many earlier chats this draw stands for (0 when nothing matched the search)
  }

  // Archived: everything put away, with one-tap clean-up for the old stopped chats. Nothing is deleted; Restore brings a chat back.
  function drawArchive(st, route, box) {
    const arch = layout().archived || [], rows = st.sessions || [];
    const aT = archivedChats(rows, arch), aP = archivedEarlier(st.earlierChats || [], arch);
    const sweepT = staleTermKeys(rows, arch), sweepP = staleEarlierKeys(st.earlierChats || [], arch);
    const n = aT.length + aP.length, sweep = sweepT.length + sweepP.length;
    if (!n && !sweep) return;
    const open = archOpen;
    box.append(dragSection(h("div", { class: "ph ph--archive" },
      h("button", { class: "ph-name", type: "button", "aria-expanded": String(open), onClick: () => { archOpen = !archOpen; draw(store.get()); } },
        h("span", { class: "dot dot--sq", style: { background: "var(--tx3)" } }), h("span", { class: "ph-t" }, "Archived")),
      reorder ? secMove("archive", "Archived") : h("span", { class: "pc" }, String(n))), "archive"));
    if (!open) return;
    if (sweep) box.append(h("button", { class: "sb-more sb-sweep", type: "button", title: "Stopped chats nobody has touched for " + OLD_DAYS + " days. They are hidden, not deleted.", onClick: () => setLayout({ archived: setArchived(layout().archived || [], [...sweepT, ...sweepP], true) }) },
      "Archive " + sweep + " old chat" + (sweep === 1 ? "" : "s") + " (stopped, over " + OLD_DAYS + " days)"));
    box.append(h("p", { class: "sb-rule" }, RULES.chats));
    // by project: the folder each chat worked in, so a project's old chats sit together (earlier chats carry their folder too)
    const proj = (cwd) => baseName(cwd || "") || "No folder", byProj = new Map();
    for (const r of aT) { const k = proj(r.cwd); (byProj.get(k) || byProj.set(k, { t: [], p: [] }).get(k)).t.push(r); }
    for (const c of aP) { const k = proj(c.cwd); (byProj.get(k) || byProj.set(k, { t: [], p: [] }).get(k)).p.push(c); }
    for (const [name, g] of [...byProj.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { sensitivity: "base" }))) {
      box.append(h("div", { class: "sb-arch-proj" }, h("span", null, name), h("small", null, String(g.t.length + g.p.length))));
      for (const r of g.t) box.append(h("a", { class: "srow srow--earlier", href: "#/sessions/" + encodeURIComponent(r.id) }, statusDot("stopped"), h("span", { class: "srow-t" }, sessionTitle(r)), h("span", { class: "srow-m" }, relTime(r.lastAt || r.started)), archBtn([termKey(r.id)], false, sessionTitle(r))));
      for (const c of g.p) box.append(h("a", { class: "srow srow--earlier", href: earlierHash(c.id) }, statusDot("stopped"), h("span", { class: "srow-t" }, earlierTitle(c)), h("span", { class: "srow-m" }, relTime(c.at)), archBtn([earlierKey(c.id)], false, earlierTitle(c))));
    }
    if (n > 1) box.append(h("button", { class: "sb-more", type: "button", onClick: () => setLayout({ archived: setArchived(layout().archived || [], [...aT.map((r) => termKey(r.id)), ...aP.map((c) => earlierKey(c.id))], false) }) }, "Restore all " + n));
  }

  function draw(st) {
    const route = st.route;
    const keepTop = navEl.scrollTop; clear(navEl); NAV.forEach((n) => navEl.append(navItem(n, st, route)));
    if (!gdrag) { const m = navMetrics(); paintNav(m.full ? navHeight(navSaved, m.min, m.full) : navSaved); navEl.scrollTop = keepTop; }      // the saved height, against what the list holds now (it can be more or fewer rows than when it was saved)

    // each section is built into its own block, then the blocks go in the saved order (an empty one is left out)
    clear(scroll);
    const blocks = Object.fromEntries(["servers", "projects", "earlier", "archive"].map((id) => [id, h("div", { class: "sb-block sb-block--" + id })]));
    const sv = blocks.servers, pj = blocks.projects;
    const alive = st.sessions.filter(isLive).length;
    sv.append(dragSection(h("div", { class: "sb-sec" }, secToggle("servers", "Servers"), reorder ? secMove("servers", "Servers") : h("button", { class: "sb-add", type: "button", title: "Add an ssh server", "aria-label": "Add a server", onClick: () => openAddServer({ refreshLists }) }, "+ Add")), "servers"));
    const svOpen = q || !closed.has("servers");
    if (svOpen) sv.append(h("a", { class: "srv", href: "#/fleet" }, icon("desktop", 15), h("span", { class: "srv-t" }, "This computer"), st.termMax ? h("span", { class: "srv-cap", title: "Terminals running now, of the " + st.termMax + " that may run at once (BYX_MAX_TERMINALS). A new chat closes the one idle longest when all are taken." }, alive + " of " + st.termMax + " running") : null, h("span", { class: "dot", style: { background: st.conn === "open" ? "var(--live)" : "var(--rest)" }, title: st.conn }), h("span", { class: "srv-n" + (alive ? " srv-n--live" : "") }, String(alive))));
    for (const s of svOpen ? st.servers : []) {
      const { ok, tried, label } = serverState(s);
      // Only the (i) opens the server's full result: a stray click on the row does nothing. The (i) is a real button (keyboard, and always shown on touch screens).
      const open = (e) => { e.preventDefault(); showServerDetail(s, refreshLists); };
      sv.append(h("div", { class: "srv-row" },
        h("div", { class: "srv srv--static", title: label }, icon("server", 15), h("span", { class: "srv-t" }, s.alias), h("span", { class: "dot", style: { background: ok ? "var(--live)" : tried ? "var(--err)" : "var(--rest)" }, title: label }), h("span", { class: "srv-n" })),
        h("button", { class: "srv-i", type: "button", "aria-label": "Details for " + s.alias, title: "Details for " + s.alias, onClick: open }, icon("info", 14))));
    }

    // projects
    const arch = layout().archived || [], live = visibleChats(st.sessions, arch);
    const liveOn = liveOnly && !reorder;                // Reorder shows every project (it moves them), so it ignores the filter while it is open
    const model = filterGroups(liveOn ? filterLive(groupSessions(live, st.projects)) : groupSessions(live, st.projects), q);
    // Chats-first projects, then projects with no chat yet, in the saved order (the person's drag, or the default). The first FIRST empty ones show; the rest fold away.
    const lay = layout(), collapsed = new Set(lay.collapsed);
    const allKeys = applyOrder(projectItems(groupSessions(live, st.projects)), lay.order).map((i) => i.key);   // screen order ignoring the search filter
    const heads = applyOrder(projectItems(model), lay.order);
    const typing = adding && document.activeElement === addInput;
    pj.append(dragSection(h("div", { class: "sb-sec sb-sec--projects" }, secToggle("projects", "Projects"),
      h("span", { class: "sb-sec-tools" },
        reorder ? secMove("projects", "Projects") : h("button", { class: "sb-add sb-live" + (liveOnly ? " on" : ""), type: "button", "aria-pressed": String(liveOnly), title: liveOnly ? "Showing live chats only. Show all chats" : "Show only live chats and their projects", onClick: () => setLiveOnly(!liveOnly) }, "Live only"),
        h("button", { class: "sb-add sb-reorder" + (reorder ? " on" : ""), type: "button", "aria-pressed": String(reorder), title: "Move projects and sections up and down", onClick: () => { reorder = !reorder; draw(store.get()); } }, reorder ? "Done" : "Reorder"),
        h("button", { class: "sb-plus", type: "button", "aria-label": "New project", title: "New project", onClick: () => { adding = !adding; addErr = ""; if (adding) closed.delete("projects"); draw(store.get()); if (adding) addInput.focus(); } }, icon("plus", 15)))), "projects"));
    if (adding) pj.append(h("div", { class: "sb-newproj" }, addInput,
      h("span", { class: "sb-newproj-m" }, addBusy ? "Creating…" : "Enter to create, Esc to cancel"),
      addErr ? h("span", { class: "sb-newproj-e", role: "alert" }, addErr) : null));
    if (typing) addInput.focus();                     // the rebuild above detached the box while the person was typing in it
    const FIRST = 6, foldEmpty = !q && !showAll && !reorder;
    let emptyN = 0;
    // Each project shows its newest few chats and the ones in use or just finished; the rest fold behind one button (not while searching or reordering).
    const foldOn = !q && !reorder, openId = route.dest === "sessions" ? route.id : "";
    const chatRows = (g) => {
      if (!foldOn) { g.sessions.forEach((s) => pj.append(sessionRow(s, route))); return; }
      const mx = store.get().mux, f = foldChats(g.sessions, { openId, openIds: isMulti(mx) ? muxAll(mx) : [] }), all = unfolded.has(g.key);
      (all ? g.sessions : f.shown).forEach((s) => pj.append(sessionRow(s, route)));
      if (f.hidden > 0) pj.append(h("button", { class: "sb-more sb-fold", type: "button", "aria-expanded": String(all), onClick: () => { if (unfolded.has(g.key)) unfolded.delete(g.key); else unfolded.add(g.key); draw(store.get()); } },
        all ? "Show fewer chats" : "Show " + f.hidden + " older chat" + (f.hidden === 1 ? "" : "s")));
    };
    for (const g of heads) {
      const isEmpty = g.sessions.length === 0;
      if (isEmpty && foldEmpty && ++emptyN > FIRST) continue;
      const open = isEmpty ? false : q ? true : !collapsed.has(g.key);
      pj.append(projectHead(g, g.sessions.length, open, allKeys));
      if (open) chatRows(g);
    }
    for (const g of model.others) {
      const open = q ? true : !collapsed.has(g.key);
      pj.append(projectHead(g, g.sessions.length, open, null));
      if (open) chatRows(g);
    }
    if (st.route.draft) pj.append(h("div", { class: "srow on draftrow" }, statusDot("idle"), h("span", { class: "srow-t" }, "New chat")));
    const earlierN = liveOn ? 0 : drawEarlier(st, route, blocks.earlier);       // earlier and archived chats are never live
    if (!liveOn) drawArchive(st, route, blocks.archive);
    const noneLive = liveOn && !heads.length && !model.others.length;
    const emptyText = liveOn ? "" : sidebarEmptyNote({ q, heads: heads.length, others: model.others.length, earlier: earlierN });
    const hidden = heads.filter((g) => !g.sessions.length).length - FIRST;
    if (hidden > 0 && !q && !reorder) pj.append(h("button", { class: "sb-more", type: "button", "aria-expanded": String(showAll), onClick: () => { showAll = !showAll; draw(store.get()); } }, showAll ? "Show fewer projects" : "Show " + hidden + " more projects"));
    if (closed.has("projects") && !q) while (pj.childNodes.length > 1) pj.lastChild.remove();      // folded: the title stays, the projects and their chats go
    const ord = secOrder(); visibleSecs = ord.filter((id) => blocks[id].childNodes.length);
    for (const id of visibleSecs) scroll.append(blocks[id]);
    if (emptyText) scroll.append(h("div", { class: "empty-note" }, emptyText));
    if (noneLive) scroll.append(h("div", { class: "empty-note empty-note--live", role: "status" }, h("span", null, q ? "No live chats match " + q : "No chats are live right now."), h("button", { class: "sb-more sb-showall", type: "button", onClick: () => setLiveOnly(false) }, "Show all")));
    visibleSecs.forEach((id, i) => { const up = blocks[id].querySelector(".sec-up"), dn = blocks[id].querySelector(".sec-dn"); if (up) up.disabled = i === 0; if (dn) dn.disabled = i === visibleSecs.length - 1; });

    // account footer
    clear(foot);
    // Who is signed in, What's new and Settings. The usage numbers, refresh and the stale / signed-out label are not here: they sit in the chat header, Fleet and Tasks, where they are about the thing being looked at.
    foot.append(h("div", { class: "acct" },
      h("span", { class: "dot", style: { background: accountColor(st.account) } }),
      h("div", { class: "acct-main" }, h("b", null, st.account)),
      h("a", { class: "iconbtn", href: "#/changelog", "aria-label": "What's new", title: "What's new" }, icon("bolt", 17)),
      h("a", { class: "iconbtn", href: "#/settings", "aria-label": "Settings", title: "Settings" }, icon("gear", 17))));
  }

  return { el, draw };
}
