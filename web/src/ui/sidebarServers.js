// The sidebar's SSH hosts section (ui/sidebar.js; called "Servers" before Byx Desktop, and still "servers" in its keys and prefs): "This computer" with "N of 4 running" (the terminal cap, BYX_MAX_TERMINALS) and the
// connection dot, then the ssh hosts, in the order the person dragged them and in their folders (lib/sidebarPrefs.js). This computer, loose servers and
// folders are all top-level rows and can sit in any order. + Add offers a server or a folder.
// Only a server's (i) opens its result; nothing here contacts a server on its own.
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { menu } from "../components.js";
import { serverState } from "../lib/servers.js";
import { isLive } from "../lib/group.js";
import { serverTree, dropServer, addFolder, removeFolder, moveTop, HOME, folderKey, folderNames, folderOf, firstFolderKey, homeLabel } from "../lib/sidebarPrefs.js";
import { showServerDetail } from "./fleet.js";
import { openAddServer } from "./addServer.js";
import { drawLinked, LINKED_TITLE, LINK_ITEM } from "./sidebarMachines.js";

const FOLDERS_CLOSED_KEY = "byx.v2.sidebar.foldersClosed";      // which server folders are folded, kept in this browser

/** The SSH hosts section's own state across redraws: what is being dragged, the New folder box, the folded folders. sb: the sidebar (sidebar.js). */
export function createServers(sb) {
  let srvDrag = null, folderDrag = null, homeDrag = false, adding = false, err = "";
  let foldersClosed = new Set(); try { const v = JSON.parse(localStorage.getItem(FOLDERS_CLOSED_KEY) || "[]"); if (Array.isArray(v)) foldersClosed = new Set(v.map(String)); } catch { /* all open */ }
  const input = h("input", { class: "sb-newproj-in", type: "text", name: "folder-name", placeholder: "New folder name", autocomplete: "off", maxlength: "40", "aria-label": "New folder name" });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { adding = false; err = ""; sb.redraw(); }
    else if (e.key === "Enter") { e.preventDefault(); const r = addFolder(sb.layout(), input.value); if (r.error) { err = r.error; sb.redraw(); return; } adding = false; err = ""; input.value = ""; sb.setLayout(r); }
  });

  /** box: the SSH hosts block. */
  function draw(st, box) {
    const { secToggle } = sb.toggles, { dragSection, secMove } = sb.groups, refreshLists = sb.refreshLists, q = sb.q();
    const alive = st.sessions.filter((s) => isLive(s) && !s.loc).length;      // this computer's own chats (a Linked Server's carry loc)
    // Server switching on (Byx Desktop, lib/machines.js): the section is "Servers", This computer and its SSH hosts first, then each Linked Server with its own SSH hosts
    // The section is "Machines" on both (spec 6.1; its key stays "servers", so saved layouts and folded sections carry over): the home row, then the ssh hosts, and on Byx Desktop the Linked Servers.
    const linked = !!st.switching, home = homeLabel(st.mode);
    const count = 1 + st.servers.length + (linked ? (st.machines || []).length : 0);
    const toggle = secToggle("servers", LINKED_TITLE, count), move = () => secMove("servers", LINKED_TITLE);
    const addMenu = (e) => menu(e.currentTarget, [{ label: "Add SSH host", value: "server", hint: "a Host in ~/.ssh/config" }, { label: "New folder", value: "folder", hint: "drag SSH hosts into it" }, ...(linked ? [LINK_ITEM] : [])],
      (it) => { if (it.value === "server") openAddServer({ refreshLists }); else if (it.value === "link") sb.machines.link(); else { adding = true; err = ""; sb.toggles.unfold("servers"); sb.redraw(); input.focus(); } });
    box.append(dragSection(h("div", { class: "sb-sec sb-sec--machines" }, toggle, sb.reorder() ? move() : h("button", { class: "sb-add", type: "button", title: "Add an SSH host or a folder", "aria-label": "Add an SSH host or a folder", "aria-haspopup": "menu", onClick: addMenu }, "+ Add")), "servers"));
    if (!sb.toggles.open("servers")) return;
    const tree = serverTree(st.servers, sb.layout()), all = st.servers.map((s) => s.alias);
    const clearOver = () => sb.scroll.querySelectorAll(".ph--over").forEach((x) => x.classList.remove("ph--over"));
    // Drops. A server: on a server, before it (in its folder); on a folder head, last in that folder; on This computer, just above it.
    // A folder or This computer: on any top-level row (This computer, a server, a folder), just above it; on a server inside a folder, above that folder.
    const target = (el, { folder = "", alias = null, isFolder = false, home = false } = {}) => {
      const selfKey = home ? HOME : folder ? folderKey(folder) : null;      // a row can't be dropped on itself, nor on a server inside it
      const topKey = () => (folderDrag != null ? folderKey(folderDrag) : homeDrag ? HOME : null);
      const topOk = () => { const k = topKey(); return !!k && k !== selfKey; };
      el.addEventListener("dragover", (e) => { if ((srvDrag && srvDrag !== alias) || topOk()) { e.preventDefault(); e.stopPropagation(); el.classList.add("ph--over"); } });
      el.addEventListener("dragleave", () => el.classList.remove("ph--over"));
      el.addEventListener("drop", (e) => {
        e.preventDefault(); e.stopPropagation(); el.classList.remove("ph--over");
        if (srvDrag && srvDrag !== alias) sb.setLayout(home ? dropServer(sb.layout(), all, srvDrag, "", HOME) : dropServer(sb.layout(), all, srvDrag, folder, isFolder ? null : alias));
        else if (topOk()) sb.setLayout(moveTop(sb.layout(), topKey(), home ? HOME : isFolder ? folderKey(folder) : alias, all));
        srvDrag = null; folderDrag = null; homeDrag = false;
      });
      return el;
    };
    const homeRow = () => {
      // the concept's machine row [.sb-srv .cr]: status dot, name, then a small "N of M running" (the terminal cap) or "N running" / "nothing running"
      const a = h("a", { class: "srv srv--home", href: "#/fleet" }, h("span", { class: "dot", style: { background: st.conn === "open" ? "var(--live)" : "var(--rest)" }, title: st.conn }), h("span", { class: "srv-t" }, home),
        h("span", { class: "srv-cap", title: st.termMax ? "Terminals running now, of the " + st.termMax + " that may run at once (BYX_MAX_TERMINALS). A new chat closes the one idle longest when all are taken." : alive + " live on this machine" }, st.termMax ? alive + " of " + st.termMax + " running" : alive ? alive + " running" : "nothing running"));
      if (!q) {
        a.draggable = true;
        a.addEventListener("dragstart", (e) => { e.stopPropagation(); homeDrag = true; a.classList.add("ph--drag"); try { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", home); } catch { /* ignore */ } });
        a.addEventListener("dragend", () => { homeDrag = false; a.classList.remove("ph--drag"); clearOver(); });
      }
      return target(a, { home: true });
    };
    if (adding) { box.append(h("div", { class: "sb-newproj" }, input, h("span", { class: "sb-newproj-m" }, "Enter to create, Esc to cancel"), err ? h("span", { class: "sb-newproj-e", role: "alert" }, err) : null)); if (document.activeElement === input) input.focus(); }
    const row = (s, folder) => {
      const { ok, tried, label } = serverState(s);
      // Only the (i) opens the server's full result: a stray click on the row does nothing. The (i) is a real button (keyboard, and always shown on touch screens).
      // Dragging does not work on most touch screens, so a server can also be filed from a menu: right-click or long-press the row, or Move to folder in its details.
      const moveTo = (anchor, done) => {
        const cur = folderOf(sb.layout()).get(s.alias) || "";
        menu(anchor, [{ title: "Move " + s.alias + " to" }, { label: "Top", value: "", selected: !cur }, ...folderNames(sb.layout()).map((n) => ({ label: n, value: n, selected: cur === n }))],
          (it) => { if (it.value !== cur) sb.setLayout(dropServer(sb.layout(), all, s.alias, it.value, it.value ? null : firstFolderKey(sb.layout(), all))); if (done) done(); });      // Top: above the folders, where it was before folders could move
      };
      const hasFolders = () => folderNames(sb.layout()).length > 0;
      const open = (e) => { e.preventDefault(); showServerDetail(s, refreshLists, hasFolders() ? moveTo : null); };
      const r = h("div", { class: "srv-row" + (folder ? " srv-row--in" : "") },
        h("div", { class: "srv srv--static", title: label }, h("span", { class: "dot", style: { background: ok ? "var(--live)" : tried ? "var(--err)" : "var(--rest)" }, title: label }), h("span", { class: "srv-t" }, s.alias), "project" in s ? h("span", { class: "srv-tag", title: "ssh " + s.alias + (s.project ? " opens a folder on the host: " + s.project : " runs its own command on connect") }, s.project ? "folder" : "command") : null, h("span", { class: "srv-cap" }, tried && !ok ? "unreachable" : "ssh")),
        h("button", { class: "srv-i", type: "button", "aria-label": "Details for " + s.alias, title: "Details for " + s.alias, onClick: open }, icon("info", 14)));
      if (q) return r;
      r.addEventListener("contextmenu", (e) => { if (hasFolders()) { e.preventDefault(); moveTo(r); } });
      r.draggable = true; r.title = "Drag to move " + s.alias + " (onto a folder to put it in there)";
      r.addEventListener("dragstart", (e) => { e.stopPropagation(); srvDrag = s.alias; r.classList.add("ph--drag"); try { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", s.alias); } catch { /* ignore */ } });
      r.addEventListener("dragend", () => { srvDrag = null; r.classList.remove("ph--drag"); clearOver(); });
      return target(r, { folder, alias: s.alias });
    };
    // The top level in the person's order: This computer, loose servers and folders can each sit anywhere
    for (const r of tree.rows) {
      if (r.kind === "home") { box.append(homeRow()); continue; }
      if (r.kind === "server") { box.append(row(r.s, "")); continue; }
      const f = r;
      const fOpen = !!q || !foldersClosed.has(f.name);
      const head = h("div", { class: "srv-folder" },
        h("button", { class: "srv-hid", type: "button", "aria-expanded": String(fOpen), title: (fOpen ? "Fold away " : "Show ") + f.name, onClick: () => { if (foldersClosed.has(f.name)) foldersClosed.delete(f.name); else foldersClosed.add(f.name); try { localStorage.setItem(FOLDERS_CLOSED_KEY, JSON.stringify([...foldersClosed])); } catch { /* ignore */ } sb.redraw(); } },
          icon("chevron", 13), icon("folder", 14), h("span", { class: "srv-hid-t" }, f.name), h("span", { class: "pc" }, String(f.servers.length))),
        h("button", { class: "srv-fx", type: "button", title: "Remove the folder " + f.name + " (its SSH hosts move back to the top)", "aria-label": "Remove the folder " + f.name, onClick: () => sb.setLayout(removeFolder(sb.layout(), f.name)) }, icon("x", 12)));
      if (!q) {
        head.draggable = true;
        head.addEventListener("dragstart", (e) => { folderDrag = f.name; head.classList.add("ph--drag"); try { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", f.name); } catch { /* ignore */ } });
        head.addEventListener("dragend", () => { folderDrag = null; head.classList.remove("ph--drag"); clearOver(); });
      }
      box.append(target(head, { folder: f.name, isFolder: true }));
      if (fOpen) { for (const s of f.servers) box.append(row(s, f.name)); if (!f.servers.length && !q) box.append(h("div", { class: "srv-empty" }, "Drag SSH hosts here")); }
    }
    if (linked) drawLinked(box, st.machines || [], sb.machines);
  }
  return { draw };
}
