// The 264px sidebar: New session, search, the five destinations, servers, projects with their chats, account footer.
import { h, clear } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { serverState } from "../lib/servers.js";
import { showServerDetail } from "./fleet.js";
import { statusDot, meter, usageRefreshButton, staleBadge } from "../components.js";
import { usageRowOf, usageStatus, updatedText } from "../lib/usageView.js";
import { PI_ROUTE, piHash, piTitle, filterPiChats, sidebarEmptyNote } from "../lib/piChats.js";
import { baseName } from "../lib/group.js";
import { RULES, termKey, piKey, setArchived, visibleChats, archivedChats, visiblePi, archivedPi, staleTermKeys, stalePiKeys, OLD_DAYS } from "../lib/archive.js";
import { groupSessions, filterGroups, statusOf, sessionTitle, relTime, accountColor, usageMap, projectItems, applyOrder, shiftKey, moveBefore } from "../lib/group.js";

const NAV = [
  { dest: "tasks", label: "Tasks", icon: "chat", also: ["needs", "newtask", "project"] },
  { dest: "workflows", label: "Workflows", icon: "flow" },
  { dest: "fleet", label: "Fleet", icon: "server" },
  { dest: "library", label: "Library", icon: "book" },
  { dest: "memory", label: "Memory", icon: "folder" },
  { dest: "security", label: "Security", icon: "shield" },
];

export function createSidebar({ store, nav, newChat, refreshLists, setLayout, createProject }) {
  let q = "";
  let showAll = false, reorder = false, adding = false, addErr = "", addBusy = false, dragKey = null;
  let archOpen = false;                                                             // the "Archived" group at the bottom: folded until opened
  let piOpen = false, piAll = false;                                              // the "Earlier chats (pi)" group: folded until opened (the choice is kept in this browser)
  try { piOpen = localStorage.getItem("pi.v2.earlierOpen") === "1"; } catch { /* no storage: folded */ }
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
    h("button", { class: "btn btn--primary sb-new", type: "button", onClick: () => newChat("") }, icon("plus", 16), "New session"),
    h("label", { class: "sb-searchwrap" }, icon("search", 15), search, h("kbd", null, "Ctrl K")));
  const navEl = h("nav", { class: "sb-nav", "aria-label": "Destinations" });
  const scroll = h("div", { class: "sb-scroll" });
  const foot = h("div", { class: "sb-foot" });
  const el = h("aside", { class: "sidebar", "aria-label": "Sidebar" }, top, navEl, scroll, foot);

  function navItem(n, st, route) {
    const running = st.sessions.filter((s) => s.running).length, alive = st.sessions.filter((s) => s.alive !== false).length;
    const needs = n.dest === "tasks" && st.taskCounts ? st.taskCounts.needs : 0, tRunning = st.taskLoad ? st.taskLoad.running : 0;
    const badge = n.dest === "tasks" ? (needs ? h("span", { class: "nbadge nbadge--needs" }, h("span", { class: "dot dot--needs" }), needs + " need" + (needs === 1 ? "s" : "") + " you") : tRunning ? h("span", { class: "pill pill--count" }, tRunning + " running") : null)
      : n.dest === "fleet" && alive ? h("span", { class: "nbadge" }, alive + " live") : null;
    const on = route.dest === n.dest || (n.also || []).includes(route.dest);
    return h("a", { class: "nav-item" + (on ? " on" : ""), href: "#/" + n.dest, "aria-current": on ? "page" : null }, icon(n.icon, 17), h("span", { class: "nav-label" }, n.label), badge);
  }

  // The little box on a row that puts the chat away (or brings it back). Inside a link, so it must not follow it.
  const archBtn = (keys, on, what) => h("button", { class: "srow-x", type: "button", title: (on ? "Archive " : "Restore ") + what, "aria-label": (on ? "Archive " : "Restore ") + what,
    onClick: (e) => { e.preventDefault(); e.stopPropagation(); setLayout({ archived: setArchived(layout().archived || [], keys, on) }); } }, icon(on ? "archive" : "undo", 14));

  function sessionRow(s, route) {
    const on = route.dest === "sessions" && route.id === s.id, st = statusOf(s);
    const meta = st === "running" ? "running" : st === "needs" ? "needs you" : st === "failed" ? "failed" : relTime(s.lastAt || s.started);
    return h("a", { class: "srow" + (on ? " on" : ""), href: "#/sessions/" + encodeURIComponent(s.id), "aria-current": on ? "page" : null },
      statusDot(st), h("span", { class: "srow-t" }, sessionTitle(s)), h("span", { class: "srow-m" + (st === "running" ? " run" : st === "needs" ? " needs" : st === "failed" ? " failed" : "") }, meta), st === "running" || st === "needs" ? null : archBtn([termKey(s.id)], true, sessionTitle(s)));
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
          g.project ? h("button", { class: "pl", type: "button", "aria-label": "New chat in " + g.name, title: "New chat in " + g.name, onClick: () => newChat(g.path) }, icon("plus", 15)) : null]);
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

  // Earlier chats (pi): the read-only history of the old pi chats, folded away until opened. Searching opens it when something matches.
  function drawEarlier(st, route) {
    const all = visiblePi(st.piChats || [], layout().archived); if (!all.length) return 0;
    const found = filterPiChats(all, q); if (q && !found.length) return 0;
    const open = q ? true : piOpen, FIRST = 12, shown = open ? (piAll || q ? found : found.slice(0, FIRST)) : [];
    scroll.append(h("div", { class: "ph ph--earlier" },
      h("button", { class: "ph-name", type: "button", "aria-expanded": String(open), onClick: () => { piOpen = !piOpen; try { localStorage.setItem("pi.v2.earlierOpen", piOpen ? "1" : "0"); } catch { /* ignore */ } draw(store.get()); } },
        h("span", { class: "dot dot--sq", style: { background: "var(--tx3)" } }), h("span", { class: "ph-t" }, "Earlier chats (pi)")),
      h("span", { class: "pc" }, String(found.length))));
    for (const c of shown) {
      const on = route.dest === PI_ROUTE && route.id === c.id;
      scroll.append(h("a", { class: "srow srow--earlier" + (on ? " on" : ""), href: piHash(c.id), "aria-current": on ? "page" : null, title: "Read-only. Open it to continue in Claude Code." },
        statusDot("stopped"), h("span", { class: "srow-t" }, piTitle(c)), h("span", { class: "srow-m" }, relTime(c.at)), archBtn([piKey(c.id)], true, piTitle(c))));
    }
    if (open && !q && found.length > FIRST) scroll.append(h("button", { class: "sb-more", type: "button", "aria-expanded": String(piAll), onClick: () => { piAll = !piAll; draw(store.get()); } }, piAll ? "Show fewer earlier chats" : "Show " + (found.length - FIRST) + " more earlier chats"));
    return found.length;                                  // how many earlier chats this draw stands for (0 when nothing matched the search)
  }

  // Archived: everything put away, with one-tap clean-up for the old stopped chats. Nothing is deleted; Restore brings a chat back.
  function drawArchive(st, route) {
    const arch = layout().archived || [], rows = st.sessions || [];
    const aT = archivedChats(rows, arch), aP = archivedPi(st.piChats || [], arch);
    const sweepT = staleTermKeys(rows, arch), sweepP = stalePiKeys(st.piChats || [], arch);
    const n = aT.length + aP.length, sweep = sweepT.length + sweepP.length;
    if (!n && !sweep) return;
    const open = archOpen;
    scroll.append(h("div", { class: "ph ph--archive" },
      h("button", { class: "ph-name", type: "button", "aria-expanded": String(open), onClick: () => { archOpen = !archOpen; draw(store.get()); } },
        h("span", { class: "dot dot--sq", style: { background: "var(--tx3)" } }), h("span", { class: "ph-t" }, "Archived")),
      h("span", { class: "pc" }, String(n))));
    if (!open) return;
    if (sweep) scroll.append(h("button", { class: "sb-more sb-sweep", type: "button", title: "Stopped chats nobody has touched for " + OLD_DAYS + " days. They are hidden, not deleted.", onClick: () => setLayout({ archived: setArchived(layout().archived || [], [...sweepT, ...sweepP], true) }) },
      "Archive " + sweep + " old chat" + (sweep === 1 ? "" : "s") + " (stopped, over " + OLD_DAYS + " days)"));
    scroll.append(h("p", { class: "sb-rule" }, RULES.chats));
    // by project: the folder each chat worked in, so a project's old chats sit together (pi chats carry their folder too)
    const proj = (cwd) => baseName(cwd || "") || "No folder", byProj = new Map();
    for (const r of aT) { const k = proj(r.cwd); (byProj.get(k) || byProj.set(k, { t: [], p: [] }).get(k)).t.push(r); }
    for (const c of aP) { const k = proj(c.cwd); (byProj.get(k) || byProj.set(k, { t: [], p: [] }).get(k)).p.push(c); }
    for (const [name, g] of [...byProj.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { sensitivity: "base" }))) {
      scroll.append(h("div", { class: "sb-arch-proj" }, h("span", null, name), h("small", null, String(g.t.length + g.p.length))));
      for (const r of g.t) scroll.append(h("a", { class: "srow srow--earlier", href: "#/sessions/" + encodeURIComponent(r.id) }, statusDot("stopped"), h("span", { class: "srow-t" }, sessionTitle(r)), h("span", { class: "srow-m" }, relTime(r.lastAt || r.started)), archBtn([termKey(r.id)], false, sessionTitle(r))));
      for (const c of g.p) scroll.append(h("a", { class: "srow srow--earlier", href: piHash(c.id) }, statusDot("stopped"), h("span", { class: "srow-t" }, piTitle(c)), h("span", { class: "srow-m" }, relTime(c.at)), archBtn([piKey(c.id)], false, piTitle(c))));
    }
    if (n > 1) scroll.append(h("button", { class: "sb-more", type: "button", onClick: () => setLayout({ archived: setArchived(layout().archived || [], [...aT.map((r) => termKey(r.id)), ...aP.map((c) => piKey(c.id))], false) }) }, "Restore all " + n));
  }

  function draw(st) {
    const route = st.route;
    clear(navEl); NAV.forEach((n) => navEl.append(navItem(n, st, route)));

    // servers
    clear(scroll);
    const alive = st.sessions.filter((s) => s.alive !== false).length;
    scroll.append(h("div", { class: "sb-sec" }, h("span", { class: "sec-title" }, "Servers"), h("a", { class: "sb-add", href: "#/fleet" }, "+ Add")));
    scroll.append(h("a", { class: "srv", href: "#/fleet" }, icon("desktop", 15), h("span", { class: "srv-t" }, "This computer"), h("span", { class: "dot", style: { background: st.conn === "open" ? "var(--live)" : "var(--rest)" }, title: st.conn }), h("span", { class: "srv-n" }, String(alive))));
    for (const s of st.servers) {
      const { ok, tried, label } = serverState(s);
      scroll.append(h("a", { class: "srv", href: "#/fleet", title: label + " · click for the full result", onClick: (e) => { e.preventDefault(); showServerDetail(s, refreshLists); } }, icon("server", 15), h("span", { class: "srv-t" }, s.alias), h("span", { class: "dot", style: { background: ok ? "var(--live)" : tried ? "var(--err)" : "var(--rest)" }, title: label }), h("span", { class: "srv-n" })));
    }
    scroll.append(h("div", { class: "sb-div" }));

    // projects
    const arch = layout().archived || [], live = visibleChats(st.sessions, arch);
    const model = filterGroups(groupSessions(live, st.projects), q);
    // Chats-first projects, then projects with no chat yet, in the saved order (the person's drag, or the default). The first FIRST empty ones show; the rest fold away.
    const lay = layout(), collapsed = new Set(lay.collapsed);
    const allKeys = applyOrder(projectItems(groupSessions(live, st.projects)), lay.order).map((i) => i.key);   // screen order ignoring the search filter
    const heads = applyOrder(projectItems(model), lay.order);
    const typing = adding && document.activeElement === addInput;
    scroll.append(h("div", { class: "sb-sec sb-sec--projects" }, h("span", { class: "sec-title" }, "Projects"),
      h("span", { class: "sb-sec-tools" },
        allKeys.length > 1 ? h("button", { class: "sb-add sb-reorder" + (reorder ? " on" : ""), type: "button", "aria-pressed": String(reorder), title: "Move projects up and down", onClick: () => { reorder = !reorder; draw(store.get()); } }, reorder ? "Done" : "Reorder") : null,
        h("button", { class: "sb-plus", type: "button", "aria-label": "New project", title: "New project", onClick: () => { adding = !adding; addErr = ""; draw(store.get()); if (adding) addInput.focus(); } }, icon("plus", 15)))));
    if (adding) scroll.append(h("div", { class: "sb-newproj" }, addInput,
      h("span", { class: "sb-newproj-m" }, addBusy ? "Creating…" : "Enter to create, Esc to cancel"),
      addErr ? h("span", { class: "sb-newproj-e", role: "alert" }, addErr) : null));
    if (typing) addInput.focus();                     // the rebuild above detached the box while the person was typing in it
    const FIRST = 6, foldEmpty = !q && !showAll && !reorder;
    let emptyN = 0;
    for (const g of heads) {
      const isEmpty = g.sessions.length === 0;
      if (isEmpty && foldEmpty && ++emptyN > FIRST) continue;
      const open = isEmpty ? false : q ? true : !collapsed.has(g.key);
      scroll.append(projectHead(g, g.sessions.length, open, allKeys));
      if (open) g.sessions.forEach((s) => scroll.append(sessionRow(s, route)));
    }
    for (const g of model.others) {
      const open = q ? true : !collapsed.has(g.key);
      scroll.append(projectHead(g, g.sessions.length, open, null));
      if (open) g.sessions.forEach((s) => scroll.append(sessionRow(s, route)));
    }
    if (st.route.draft) scroll.append(h("div", { class: "srow on draftrow" }, statusDot("idle"), h("span", { class: "srow-t" }, "New chat")));
    const earlierN = drawEarlier(st, route);
    drawArchive(st, route);
    const emptyText = sidebarEmptyNote({ q, heads: heads.length, others: model.others.length, earlier: earlierN });
    if (emptyText) scroll.append(h("div", { class: "empty-note" }, emptyText));
    const hidden = heads.filter((g) => !g.sessions.length).length - FIRST;
    if (hidden > 0 && !q && !reorder) scroll.append(h("button", { class: "sb-more", type: "button", "aria-expanded": String(showAll), onClick: () => { showAll = !showAll; draw(store.get()); } }, showAll ? "Show fewer projects" : "Show " + hidden + " more projects"));

    // account footer
    clear(foot);
    const u = usageMap(st)[st.account], row = usageRowOf(st, st.account), stat = usageStatus(row);
    const uline = u ? h("span", { class: "acct-u", title: updatedText(row) + (stat.reason ? " · " + stat.reason : "") }, meter(u.pct, { small: true }), u.pct + "% · " + (u.win || "5h"), staleBadge(row))
      : row && stat.level !== "ok" ? h("span", { class: "acct-u", title: stat.reason }, staleBadge(row), stat.level === "signedout" ? null : "no numbers")
      : h("span", { class: "acct-u" }, "usage loading");
    foot.append(h("div", { class: "acct" },
      h("span", { class: "dot", style: { background: accountColor(st.account) } }),
      h("div", { class: "acct-main" }, h("b", null, st.account), uline),
      usageRefreshButton(st),
      h("a", { class: "iconbtn", href: "#/changelog", "aria-label": "What's new", title: "What's new" }, icon("bolt", 17)),
      h("a", { class: "iconbtn", href: "#/settings", "aria-label": "Settings", title: "Settings" }, icon("gear", 17))));
  }

  return { el, draw };
}
