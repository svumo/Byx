// The sidebar's Servers section (ui/sidebar.js): "This computer" with "N of 4 running" (the terminal cap, BYX_MAX_TERMINALS) and the
// connection dot, then the ssh servers, in the order the person dragged them and in their folders (lib/sidebarPrefs.js). + Add offers a server or a folder.
// Only a server's (i) opens its result; nothing here contacts a server on its own.
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { menu } from "../components.js";
import { serverState } from "../lib/servers.js";
import { isLive } from "../lib/group.js";
import { serverTree, dropServer, addFolder, removeFolder, moveFolder, folderNames, folderOf } from "../lib/sidebarPrefs.js";
import { showServerDetail } from "./fleet.js";
import { openAddServer } from "./addServer.js";

const FOLDERS_CLOSED_KEY = "byx.v2.sidebar.foldersClosed";      // which server folders are folded, kept in this browser

/** The Servers section's own state across redraws: what is being dragged, the New folder box, the folded folders. sb: the sidebar (sidebar.js). */
export function createServers(sb) {
  let srvDrag = null, folderDrag = null, adding = false, err = "";
  let foldersClosed = new Set(); try { const v = JSON.parse(localStorage.getItem(FOLDERS_CLOSED_KEY) || "[]"); if (Array.isArray(v)) foldersClosed = new Set(v.map(String)); } catch { /* all open */ }
  const input = h("input", { class: "sb-newproj-in", type: "text", name: "folder-name", placeholder: "New folder name", autocomplete: "off", maxlength: "40", "aria-label": "New folder name" });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { adding = false; err = ""; sb.redraw(); }
    else if (e.key === "Enter") { e.preventDefault(); const r = addFolder(sb.layout(), input.value); if (r.error) { err = r.error; sb.redraw(); return; } adding = false; err = ""; input.value = ""; sb.setLayout(r); }
  });

  /** box: the Servers block. */
  function draw(st, box) {
    const { secToggle, closed } = sb.toggles, { dragSection, secMove } = sb.groups, refreshLists = sb.refreshLists, q = sb.q();
    const alive = st.sessions.filter(isLive).length;
    const addMenu = (e) => menu(e.currentTarget, [{ label: "Add server", value: "server", hint: "an ssh host" }, { label: "New folder", value: "folder", hint: "drag servers into it" }],
      (it) => { if (it.value === "server") openAddServer({ refreshLists }); else { adding = true; err = ""; closed.delete("servers"); sb.redraw(); input.focus(); } });
    box.append(dragSection(h("div", { class: "sb-sec" }, secToggle("servers", "Servers"), sb.reorder() ? secMove("servers", "Servers") : h("button", { class: "sb-add", type: "button", title: "Add a server or a folder", "aria-label": "Add a server or a folder", "aria-haspopup": "menu", onClick: addMenu }, "+ Add")), "servers"));
    if (!(q || !closed.has("servers"))) return;
    const tree = serverTree(st.servers, sb.layout()), all = st.servers.map((s) => s.alias), firstTop = tree.top[0] ? tree.top[0].alias : null;
    const clearOver = () => sb.scroll.querySelectorAll(".ph--over").forEach((x) => x.classList.remove("ph--over"));
    // a drop on a server puts the dragged one before it (in its folder); on a folder head, at the end of that folder; on This computer, first at the top
    const target = (el, folder, alias, isFolder) => {
      el.addEventListener("dragover", (e) => { if ((srvDrag && srvDrag !== alias) || (folderDrag && isFolder && folderDrag !== folder)) { e.preventDefault(); e.stopPropagation(); el.classList.add("ph--over"); } });
      el.addEventListener("dragleave", () => el.classList.remove("ph--over"));
      el.addEventListener("drop", (e) => {
        e.preventDefault(); e.stopPropagation(); el.classList.remove("ph--over");
        if (srvDrag && srvDrag !== alias) sb.setLayout(dropServer(sb.layout(), all, srvDrag, folder, isFolder ? null : alias));
        else if (folderDrag && isFolder && folderDrag !== folder) sb.setLayout(moveFolder(sb.layout(), folderDrag, folder));
        srvDrag = null; folderDrag = null;
      });
      return el;
    };
    box.append(target(h("a", { class: "srv srv--home", href: "#/fleet" }, icon("desktop", 15), h("span", { class: "srv-t" }, "This computer"), st.termMax ? h("span", { class: "srv-cap", title: "Terminals running now, of the " + st.termMax + " that may run at once (BYX_MAX_TERMINALS). A new chat closes the one idle longest when all are taken." }, alive + " of " + st.termMax + " running") : null, h("span", { class: "dot", style: { background: st.conn === "open" ? "var(--live)" : "var(--rest)" }, title: st.conn }), st.termMax ? null : h("span", { class: "srv-n" + (alive ? " srv-n--live" : "") }, String(alive))), "", firstTop));      // with the cap shown the count is in it: no second number, so "This computer" keeps its room
    if (adding) { box.append(h("div", { class: "sb-newproj" }, input, h("span", { class: "sb-newproj-m" }, "Enter to create, Esc to cancel"), err ? h("span", { class: "sb-newproj-e", role: "alert" }, err) : null)); if (document.activeElement === input) input.focus(); }
    const row = (s, folder) => {
      const { ok, tried, label } = serverState(s);
      // Only the (i) opens the server's full result: a stray click on the row does nothing. The (i) is a real button (keyboard, and always shown on touch screens).
      // Dragging does not work on most touch screens, so a server can also be filed from a menu: right-click or long-press the row, or Move to folder in its details.
      const moveTo = (anchor, done) => {
        const cur = folderOf(sb.layout()).get(s.alias) || "";
        menu(anchor, [{ title: "Move " + s.alias + " to" }, { label: "Top", value: "", selected: !cur }, ...folderNames(sb.layout()).map((n) => ({ label: n, value: n, selected: cur === n }))],
          (it) => { if (it.value !== cur) sb.setLayout(dropServer(sb.layout(), all, s.alias, it.value, null)); if (done) done(); });
      };
      const hasFolders = () => folderNames(sb.layout()).length > 0;
      const open = (e) => { e.preventDefault(); showServerDetail(s, refreshLists, hasFolders() ? moveTo : null); };
      const r = h("div", { class: "srv-row" },
        h("div", { class: "srv srv--static", title: label }, icon("server", 15), h("span", { class: "srv-t" }, s.alias), "project" in s ? h("span", { class: "srv-tag", title: "ssh " + s.alias + (s.project ? " opens a folder on the server: " + s.project : " runs its own command on connect") }, s.project ? "folder" : "command") : null, h("span", { class: "dot", style: { background: ok ? "var(--live)" : tried ? "var(--err)" : "var(--rest)" }, title: label }), h("span", { class: "srv-n" })),
        h("button", { class: "srv-i", type: "button", "aria-label": "Details for " + s.alias, title: "Details for " + s.alias, onClick: open }, icon("info", 14)));
      if (q) return r;
      r.addEventListener("contextmenu", (e) => { if (hasFolders()) { e.preventDefault(); moveTo(r); } });
      r.draggable = true; r.title = "Drag to move " + s.alias + " (onto a folder to put it in there)";
      r.addEventListener("dragstart", (e) => { e.stopPropagation(); srvDrag = s.alias; r.classList.add("ph--drag"); try { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", s.alias); } catch { /* ignore */ } });
      r.addEventListener("dragend", () => { srvDrag = null; r.classList.remove("ph--drag"); clearOver(); });
      return target(r, folder, s.alias, false);
    };
    for (const s of tree.top) box.append(row(s, ""));
    for (const f of tree.folders) {
      const fOpen = !!q || !foldersClosed.has(f.name);
      const head = h("div", { class: "srv-folder" },
        h("button", { class: "srv-hid", type: "button", "aria-expanded": String(fOpen), title: (fOpen ? "Fold away " : "Show ") + f.name, onClick: () => { if (foldersClosed.has(f.name)) foldersClosed.delete(f.name); else foldersClosed.add(f.name); try { localStorage.setItem(FOLDERS_CLOSED_KEY, JSON.stringify([...foldersClosed])); } catch { /* ignore */ } sb.redraw(); } },
          icon("chevron", 13), icon("folder", 14), h("span", { class: "srv-hid-t" }, f.name), h("span", { class: "pc" }, String(f.servers.length))),
        h("button", { class: "srv-fx", type: "button", title: "Remove the folder " + f.name + " (its servers move back to the top)", "aria-label": "Remove the folder " + f.name, onClick: () => sb.setLayout(removeFolder(sb.layout(), f.name)) }, icon("x", 12)));
      if (!q) {
        head.draggable = true;
        head.addEventListener("dragstart", (e) => { folderDrag = f.name; head.classList.add("ph--drag"); try { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", f.name); } catch { /* ignore */ } });
        head.addEventListener("dragend", () => { folderDrag = null; head.classList.remove("ph--drag"); clearOver(); });
      }
      box.append(target(head, f.name, null, true));
      if (fOpen) { for (const s of f.servers) box.append(row(s, f.name)); if (!f.servers.length && !q) box.append(h("div", { class: "srv-empty" }, "Drag servers here")); }
    }
  }
  return { draw };
}
