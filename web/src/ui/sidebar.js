// The 264px sidebar: New session, search, the five destinations, servers, projects with their chats, account footer.
import { h, clear } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { serverState } from "../lib/servers.js";
import { showServerDetail } from "./fleet.js";
import { statusDot, meter } from "../components.js";
import { groupSessions, filterGroups, statusOf, sessionTitle, relTime, accountColor, usageMap } from "../lib/group.js";

const NAV = [
  { dest: "tasks", label: "Tasks", icon: "chat", also: ["needs", "newtask", "project"] },
  { dest: "workflows", label: "Workflows", icon: "flow" },
  { dest: "fleet", label: "Fleet", icon: "server" },
  { dest: "library", label: "Library", icon: "book" },
  { dest: "security", label: "Security", icon: "shield" },
];

export function createSidebar({ store, nav, newChat, refreshLists }) {
  let q = "";
  const collapsed = new Set(), seen = new Set();
  let showAll = false;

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

  function sessionRow(s, route) {
    const on = route.dest === "sessions" && route.id === s.id, st = statusOf(s);
    const meta = st === "running" ? "running" : st === "needs" ? "needs you" : st === "failed" ? "failed" : relTime(s.lastAt || s.started);
    return h("a", { class: "srow" + (on ? " on" : ""), href: "#/sessions/" + encodeURIComponent(s.id), "aria-current": on ? "page" : null },
      statusDot(st), h("span", { class: "srow-t" }, sessionTitle(s)), h("span", { class: "srow-m" + (st === "running" ? " run" : st === "needs" ? " needs" : st === "failed" ? " failed" : "") }, meta));
  }

  function projectHead(g, count, open) {
    return h("div", { class: "ph" },
      h("button", { class: "ph-name", type: "button", "aria-expanded": String(open), onClick: () => { if (collapsed.has(g.key)) collapsed.delete(g.key); else collapsed.add(g.key); draw(store.get()); } },
        h("span", { class: "dot dot--sq", style: { background: g.project ? "var(--proj)" : "var(--tx3)" } }), h("span", { class: "ph-t" }, g.name)),
      h("span", { class: "pc" }, String(count)),
      g.project ? h("button", { class: "pl", type: "button", "aria-label": "New chat in " + g.name, title: "New chat in " + g.name, onClick: () => newChat(g.path) }, icon("plus", 15)) : null);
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
    const model = filterGroups(groupSessions(st.sessions, st.projects), q);
    scroll.append(h("div", { class: "sb-sec" }, h("span", { class: "sec-title" }, "Projects")));
    for (const g of [...model.groups, ...model.others]) {
      if (!seen.has(g.key)) seen.add(g.key);
      const open = q ? true : !collapsed.has(g.key);
      scroll.append(projectHead(g, g.sessions.length, open));
      if (open) g.sessions.forEach((s) => scroll.append(sessionRow(s, route)));
    }
    if (st.route.draft) scroll.append(h("div", { class: "srow on draftrow" }, statusDot("idle"), h("span", { class: "srow-t" }, "New chat")));
    if (!model.groups.length && !model.others.length && !model.empty.length) scroll.append(h("div", { class: "empty-note" }, q ? "Nothing matches " + q : "No chats yet. Start one with New session."));
    if (model.empty.length) {
      // Projects with no chat yet stay reachable (they carry the "+"): the first few always show, the rest fold away.
      const FIRST = 6, open = q ? true : showAll, rest = model.empty.length - FIRST;
      for (const p of open ? model.empty : model.empty.slice(0, FIRST)) scroll.append(projectHead({ key: p.path, name: p.name, path: p.path, project: true }, 0, false));
      if (rest > 0 && !q) scroll.append(h("button", { class: "sb-more", type: "button", "aria-expanded": String(showAll), onClick: () => { showAll = !showAll; draw(store.get()); } }, showAll ? "Show fewer projects" : "Show " + rest + " more projects"));
    }

    // account footer
    clear(foot);
    const u = usageMap(st)[st.account];
    foot.append(h("div", { class: "acct" },
      h("span", { class: "dot", style: { background: accountColor(st.account) } }),
      h("div", { class: "acct-main" }, h("b", null, st.account), u ? h("span", { class: "acct-u" }, meter(u.pct, { small: true }), u.pct + "% · 5h") : h("span", { class: "acct-u" }, "usage loading")),
      h("a", { class: "iconbtn", href: "#/settings", "aria-label": "Settings", title: "Settings" }, icon("gear", 17))));
  }

  return { el, draw };
}
