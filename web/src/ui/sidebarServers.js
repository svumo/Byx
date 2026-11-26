// The sidebar's Servers section (ui/sidebar.js): "This computer" with "N of 4 running" (the terminal cap, BYX_MAX_TERMINALS) and the
// connection dot, then the ssh servers. Only a server's (i) opens its result; nothing here contacts a server on its own.
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { serverState } from "../lib/servers.js";
import { isLive } from "../lib/group.js";
import { showServerDetail } from "./fleet.js";
import { openAddServer } from "./addServer.js";

/** sb: the sidebar's state and actions (createSidebar in sidebar.js). box: the Servers block. */
export function drawServers(sb, st, box) {
  const { secToggle, closed } = sb.toggles, { dragSection, secMove } = sb.groups, refreshLists = sb.refreshLists;
  const alive = st.sessions.filter(isLive).length;
  box.append(dragSection(h("div", { class: "sb-sec" }, secToggle("servers", "Servers"), sb.reorder() ? secMove("servers", "Servers") : h("button", { class: "sb-add", type: "button", title: "Add an ssh server", "aria-label": "Add a server", onClick: () => openAddServer({ refreshLists }) }, "+ Add")), "servers"));
  const svOpen = sb.q() || !closed.has("servers");
  if (svOpen) box.append(h("a", { class: "srv", href: "#/fleet" }, icon("desktop", 15), h("span", { class: "srv-t" }, "This computer"), st.termMax ? h("span", { class: "srv-cap", title: "Terminals running now, of the " + st.termMax + " that may run at once (BYX_MAX_TERMINALS). A new chat closes the one idle longest when all are taken." }, alive + " of " + st.termMax + " running") : null, h("span", { class: "dot", style: { background: st.conn === "open" ? "var(--live)" : "var(--rest)" }, title: st.conn }), st.termMax ? null : h("span", { class: "srv-n" + (alive ? " srv-n--live" : "") }, String(alive))));      // with the cap shown the count is in it: no second number, so "This computer" keeps its room
  for (const s of svOpen ? st.servers : []) {
    const { ok, tried, label } = serverState(s);
    // Only the (i) opens the server's full result: a stray click on the row does nothing. The (i) is a real button (keyboard, and always shown on touch screens).
    const open = (e) => { e.preventDefault(); showServerDetail(s, refreshLists); };
    box.append(h("div", { class: "srv-row" },
      h("div", { class: "srv srv--static", title: label }, icon("server", 15), h("span", { class: "srv-t" }, s.alias), "project" in s ? h("span", { class: "srv-tag", title: "ssh " + s.alias + (s.project ? " opens a folder on the server: " + s.project : " runs its own command on connect") }, s.project ? "folder" : "command") : null, h("span", { class: "dot", style: { background: ok ? "var(--live)" : tried ? "var(--err)" : "var(--rest)" }, title: label }), h("span", { class: "srv-n" })),
      h("button", { class: "srv-i", type: "button", "aria-label": "Details for " + s.alias, title: "Details for " + s.alias, onClick: open }, icon("info", 14))));
  }
}
