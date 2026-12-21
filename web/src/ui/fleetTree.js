// Fleet's Machines tab: every machine Byx knows, in groups (lib/fleet.js machineGroups): This machine first, then the folders the person makes (lib/fleetTree.js holds
// the model), each Linked Server with the SSH hosts it reaches, and the machines left at the top. On a Server's Web console the desktop apps paired with it too.
// A group folds (kept in this browser). A row opens the machine's detail (#/fleet/<key>, ui/fleet.js). Any row drags into a folder (the middle of a folder's
// header), above or below another row; a Linked Server holds its own hosts. The layout is saved on the first connected Linked Server, so every device linked to it
// sorts the same way, and in this login's own settings too (the only copy when no Server is linked).
// Right click (or long press) opens a row's menu: New chat here, New terminal here, Move to folder, Rename, Check connection, Details, Show its agents, Remove
// (an SSH host: hidden from Byx, ~/.ssh/config is not touched); a folder's (also its ... button): New chat here, New folder, Rename, Collapse all inside, Delete folder.
import { h, clear } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { menu, modal, button } from "../components.js";
import { dragSource, dropZone } from "../lib/pointerDrag.js";
import { toShared, fromShared, HOME, sshKey, srvKey, srvSshKey, readTree, writeTree, fromOldFolders, buildTree, keysUnder, moveNode, addFolder, renameFolder, deleteFolder, folderList2, labelsOf, hiddenOf, setLabel, setHidden } from "../lib/fleetTree.js";
import { startRefusal } from "../lib/machines.js";
import { machineView, machineGroups, upText } from "../lib/fleet.js";
import { orderMachines, showMachineDetail } from "./sidebarMachines.js";
import { checkServer } from "../lib/data.js";
import { openAddServer } from "./addServer.js";

export const TREE_CLOSED_KEY = "byx.v2.fleet.treeClosed";      // the folded folders and Servers, kept in this browser
const ls = { get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } } };
const fresh = () => Date.now().toString(36);
export const DEVICE_TAG_KEY = "byx.v2.fleet.device";      // this install's tag in the tree shared through a Linked Server (lib/fleetTree.js toShared)
const deviceTag = () => { let t = ls.get(DEVICE_TAG_KEY, ""); if (!/^[a-z0-9]{6,20}$/.test(t)) { t = (Math.random().toString(36).slice(2, 10) + Date.now().toString(36)).slice(0, 14); ls.set(DEVICE_TAG_KEY, t); } return t; };

/**
 * o: { nav, refreshLists, refreshTerms, setLayout(patch), machines: app.js machineActions (list, retry, startChat, saveTree, link, setSync...), onSelect(sel), showDetail(server), onChange() }
 * onSelect gets { key, label, keys: the machine keys it holds } (Show its agents); onChange: draw the page again (a fold, a save).
 */
export function createFleetTree(o) {
  let closed = new Set(); try { closed = new Set(JSON.parse(ls.get(TREE_CLOSED_KEY, "[]"))); } catch { /* all open */ }
  const keepClosed = () => ls.set(TREE_CLOSED_KEY, JSON.stringify([...closed]));
  let sel = null, override = null, showHidden = false, st = null, srvRefused = false;      // srvRefused: the last save to the Server failed, so this login's copy is the newer one
  const el = h("div", { class: "fl-machines", "aria-label": "Machines" });

  // ---- where the layout lives: the first connected Linked Server (shared), else this login's settings; what was just saved wins until the Server has it
  const homeServer = () => (st && st.switching ? orderMachines(st.machines || [], (st.sidebar || {}).machineOrder).find((m) => m.status === "connected") : null) || null;
  function entries() {
    const srv = homeServer(), lay = (st && st.sidebar) || {};
    if (override) { const caught = srv && srv.tree ? JSON.stringify(srv.tree) === JSON.stringify(writeTree(toShared(readTree(override), deviceTag()))) : !srv && JSON.stringify(lay.machineTree) === JSON.stringify(override); if (caught) override = null; else return readTree(override); }      // cleared once the saved copy has it, so a later save from another browser shows
    if (srv && srv.tree && !srvRefused) return fromShared(readTree(srv.tree), deviceTag());
    if (Array.isArray(lay.machineTree)) return readTree(lay.machineTree);
    return fromOldFolders(lay);
  }
  function save(next) {
    const list = writeTree(next); override = list;
    o.setLayout({ machineTree: list });      // this login's copy (and the only one with no Server linked); it redraws
    const srv = homeServer(); if (srv && o.machines.saveTree) o.machines.saveTree(srv.id, writeTree(toShared(next, deviceTag()))).then((ok) => { srvRefused = !ok; });
  }

  // ---- the machines, in their natural order (lib/fleet.js machineView puts each in words)
  function machinesOf() {
    const out = [];
    out.push({ key: HOME, kind: "home", name: st.mode === "desktop" ? "This computer" : "This machine", conn: st.conn, mode: st.mode });
    for (const s of st.servers || []) out.push({ key: sshKey(s.alias), kind: "ssh", name: s.alias, s });
    if (st.switching) for (const m of orderMachines(st.machines || [], (st.sidebar || {}).machineOrder)) {
      out.push({ key: srvKey(m.id), kind: "server", name: m.name, m });
      for (const a of m.sshHosts || []) out.push({ key: srvSshKey(m.id, a), kind: "rssh", name: a, m, alias: a });
    }
    for (const d of st.fleetDevices || []) out.push({ key: "dev:" + d.id, kind: "device", name: d.name, d });
    return out;
  }
  const redraw = () => (o.onChange ? o.onChange() : draw(st, lastSel));

  // ---- what a row can do
  const newChatOn = (n, term) => {
    const t = term ? "&tab=term" : "";
    if (n.kind === "home") return o.nav("#/new?fresh=" + fresh() + t);
    if (n.kind === "server") return o.nav("#/new?fresh=" + fresh() + "&on=" + encodeURIComponent(n.m.id) + t);
    if (n.kind === "rssh") return o.machines.startChat(n.m.id, n.alias);
  };
  const canNew = (n, term) => n.kind === "home" || (n.kind === "server" && !startRefusal(n.m, "", true)) || (!term && n.kind === "rssh" && !startRefusal(n.m, n.alias, true));
  const select = (key, label, keys) => { sel = { key, label, keys }; o.onSelect(sel); };
  function check(n) {
    if (n.kind === "ssh") { checkServer(n.s.alias).then(() => o.refreshLists()); return; }
    if (n.kind === "server") { o.machines.retry(n.m.id); return; }
    if (n.kind === "home") o.refreshTerms();
  }
  function ask(title, value, done, okLabel = "Save") {
    const input = h("input", { class: "ft-in", type: "text", value: value || "", maxlength: "80", "aria-label": title });
    const go = () => { const v = input.value.trim(); dlg.close(); done(v); };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); go(); } });
    const dlg = modal({ title, body: h("div", { class: "ft-ask" }, input), foot: [button("Cancel", { onClick: () => dlg.close() }), button(okLabel, { variant: "primary", onClick: go })] });
    setTimeout(() => { input.focus(); input.select(); }, 0);
  }
  function moveMenu(anchor, id, at) {
    const top = buildTree(machinesOf(), entries());
    const items = [{ title: "Move to" }, { label: "Top", value: "" }, ...folderList2(top).map((f) => ({ label: "  ".repeat(f.depth) + f.name, value: "f:" + f.id }))];
    if (items.length === 2) items.push({ note: "No folders yet. New folder makes one." });
    menu(anchor, items, (it) => save(moveNode(machinesOf(), entries(), id, { into: it.value })), { at });
  }
  function machineMenu(anchor, n, at) {
    const term = n.kind === "home" || n.kind === "server";
    const items = [
      { label: "New chat here", value: "chat", disabled: !canNew(n, false), hint: n.kind === "ssh" ? "Not on an SSH host yet" : n.kind === "device" ? "Runs on that PC" : "" },
      { label: "New terminal here", value: "term", disabled: !term || !canNew(n, true), hint: term ? "" : "Not on this machine yet" },
      { label: "Move to folder", value: "move", hint: "▸" },
      { label: "Rename", value: "rename" },
      { label: "Check connection", value: "check", disabled: !(n.kind === "ssh" || n.kind === "server") },
      ...(n.kind === "ssh" || n.kind === "server" ? [{ label: "Details", value: "detail", hint: n.kind === "ssh" ? "the last check, projects" : "sync, connection" }] : []),
      { label: "Show its agents", value: "show", hint: "Agents tab" },
      ...(n.kind === "ssh" ? [{ label: hiddenOf(entries()).has(n.key) ? "Show again" : "Remove", value: "remove", hint: hiddenOf(entries()).has(n.key) ? "" : "hides it here" }] : []),
    ];
    menu(anchor, items, (it) => {
      if (it.value === "chat") newChatOn(n, false);
      else if (it.value === "term") newChatOn(n, true);
      else if (it.value === "move") moveMenu(anchor, n.key, at);
      else if (it.value === "rename") ask("Rename " + n.name, labelsOf(entries()).get(n.key) || n.name, (v) => save(setLabel(entries(), n.key, v === n.name ? "" : v)));
      else if (it.value === "check") check(n);
      else if (it.value === "detail") { if (n.kind === "ssh") o.showDetail(n.s); else showMachineDetail(n.m.id, o.machines); }
      else if (it.value === "show") select(n.key, n.label || n.name, keysUnder(n.node));
      else if (it.value === "remove") save(setHidden(entries(), n.key, !hiddenOf(entries()).has(n.key)));
    }, { at });
  }
  function folderMenu(anchor, f, at) {
    const inside = keysUnder(f).map((k) => machinesOf().find((m) => m.key === k)).filter(Boolean).filter((m) => canNew(m, false));
    menu(anchor, [
      { label: "New chat here", value: "chat", disabled: !inside.length, hint: inside.length ? "▸" : "No machine here can start one" },
      { label: "New folder", value: "folder", hint: "inside" },
      { label: "Rename", value: "rename" },
      { label: "Collapse all inside", value: "fold" },
      { label: "Delete folder", value: "delete", hint: "its machines move up" },
    ], (it) => {
      if (it.value === "chat") menu(anchor, [{ title: "New chat on" }, ...inside.map((m) => ({ label: m.label || m.name, value: m.key }))], (x) => { const m = inside.find((y) => y.key === x.value); if (m) newChatOn(m, false); }, { at });
      else if (it.value === "folder") ask("New folder in " + f.name, "", (v) => { if (v) { const r = addFolder(machinesOf(), entries(), v, f.id); closed.delete("f:" + f.id); keepClosed(); save(r.entries); } }, "Create");
      else if (it.value === "rename") ask("Rename folder", f.name, (v) => { if (v) save(renameFolder(entries(), f.id, v)); });
      else if (it.value === "fold") { const all = groupsNow(), me = all.find((x) => x.key === "f:" + f.id); for (const g of all) if (g === me || (me && g.name.startsWith(me.name + " › "))) closed.add(g.key); keepClosed(); redraw(); }
      else if (it.value === "delete") save(deleteFolder(machinesOf(), entries(), f.id));
    }, { at });
  }
  function headMenu(anchor, at) {
    menu(anchor, [{ label: "Collapse all", value: "c" }, { label: "Expand all", value: "e" }, { label: "New folder", value: "f" }, ...(hiddenOf(entries()).size ? [{ label: showHidden ? "Hide removed hosts" : "Show removed hosts", value: "h" }] : [])], (it) => {
      if (it.value === "c") foldAll(true); else if (it.value === "e") foldAll(false); else if (it.value === "f") newFolder(); else { showHidden = !showHidden; redraw(); }
    }, { at });
  }
  /** + Add machine: an SSH host, this computer linked to a Server (Desktop), a device paired with this Server (Web console: approved in Sign-in and security), or a folder. */
  function addMenu(anchor) {
    const desk = st && st.mode === "desktop";
    menu(anchor, [{ label: "Add SSH host", value: "ssh", hint: "a Host in ~/.ssh/config" }, desk ? { label: "Link a Server", value: "link", hint: "in Settings" } : { label: "Pair a device", value: "pair", hint: "approve it in Sign-in and security" }, { label: "New folder", value: "folder" }],
      (it) => { if (it.value === "ssh") openAddServer({ refreshLists: o.refreshLists }); else if (it.value === "folder") newFolder(); else if (it.value === "link") o.machines.link(); else o.nav("#/settings/security"); });
  }
  const newFolder = () => ask("New folder", "", (v) => { if (v) save(addFolder(machinesOf(), entries(), v, "").entries); }, "Create");
  const groupsNow = () => machineGroups(buildTree(machinesOf(), entries()), { hidden: hiddenOf(entries()), showHidden });
  function foldAll(close) {
    if (close) for (const g of groupsNow()) closed.add(g.key); else closed.clear();
    keepClosed(); redraw();
  }
  /** Right click, the context-menu key, or a long press on a touch screen. */
  function wireMenu(row, open) {
    row.addEventListener("contextmenu", (e) => { e.preventDefault(); const r = row.getBoundingClientRect(); open(row, e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : { x: r.left + 16, y: r.bottom }); });
    let hold = 0;
    row.addEventListener("touchstart", (e) => { if (e.touches.length !== 1) return; const t = e.touches[0]; clearTimeout(hold); hold = setTimeout(() => open(row, { x: t.clientX, y: t.clientY }), 550); }, { passive: true });
    for (const t of ["touchend", "touchmove", "touchcancel"]) row.addEventListener(t, () => clearTimeout(hold), { passive: true });
  }

  // ---- dragging: into a folder or a Server (the middle of its row), above or below any row
  const zoneOf = (at) => { const r = at.el.getBoundingClientRect(), y = (at.clientY - r.top) / (r.height || 1); return y < 0.3 ? "before" : y > 0.7 ? "after" : "into"; };
  const clearMarks = (el) => el.classList.remove("dnd-into", "dnd-over--before", "dnd-over--after");
  function draggable(row, id, label, info) {
    dropZone(row, "ft", { ...info, el: row });
    return dragSource(row, { group: "ft", scope: "fleet", payload: id, label: () => label, not: ".fl-gmore",
      accept: (t, p, at) => {
        clearMarks(t.el); if (t.id === p) return false;
        const z = t.holds ? zoneOf(at) : at.after ? "after" : "before";
        const next = z === "into" ? moveNode(machinesOf(), entries(), p, { into: t.id }) : moveNode(machinesOf(), entries(), p, { beside: t.id, after: z === "after" });
        const ok = writeTree(next).join("\n") !== writeTree(entries()).join("\n");
        if (ok) { at.el.classList.remove("dnd-over--before", "dnd-over--after"); at.el.classList.add(z === "into" ? "dnd-into" : "dnd-over--" + z); }
        return ok;
      },
      leave: (t) => clearMarks(t.el),
      drop: (t, p, at) => { clearMarks(t.el); const z = t.holds ? zoneOf(at) : at.after ? "after" : "before"; save(z === "into" ? moveNode(machinesOf(), entries(), p, { into: t.id }) : moveNode(machinesOf(), entries(), p, { beside: t.id, after: z === "after" })); },
      end: () => redraw() });
  }

  // ---- drawing: the groups (This machine first, then the folders, each Linked Server, the rest), each folding (remembered), rows that open the machine's detail
  function rowEl(n, labels, hidden, views, selKey) {
    const m = n.m, label = labels.get(n.key) || m.name, v = views.get(n.key), isHidden = hidden.has(n.key), on = selKey === n.key;
    const ctx = { ...m, label, node: n };
    const row = h("a", { class: "fl-mrow" + (on ? " on" : "") + (isHidden ? " fl-mrow--hidden" : "") + (n.key === HOME && !selKey ? " fl-mrow--def" : ""), href: "#/fleet/" + encodeURIComponent(n.key), "aria-current": on ? "true" : null, "data-key": n.key,
      title: (label !== m.name ? m.name + " · " : "") + v.pill, onKeydown: (e) => { if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) { e.preventDefault(); machineMenu(row, ctx); } } },
      h("span", { class: "dot fl-mdot " + v.dot, title: v.pill }),
      h("span", { class: "fl-mmain" }, h("span", { class: "fl-mname" }, label), h("span", { class: "fl-msub" }, isHidden ? "removed, shown on request" : v.sub)),
      h("span", { class: "fl-mnote fl-mnote--" + v.tone }, v.note));
    wireMenu(row, (a, at) => machineMenu(a, ctx, at));
    return draggable(row, n.key, label, { id: n.key, holds: m.kind === "server" });
  }
  function groupHead(g, rows, views) {
    const shut = closed.has(g.key), up = upText(rows, views);
    const fold = () => { if (shut) closed.delete(g.key); else closed.add(g.key); keepClosed(); redraw(); };
    const head = h("div", { class: "fl-ghead" },
      h("button", { type: "button", class: "tk-ghead fl-gfold", "aria-expanded": String(!shut), onClick: fold, onKeydown: (e) => { if (g.folder && (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))) { e.preventDefault(); folderMenu(e.currentTarget, g.folder); } } }, h("span", { class: "tk-chev" + (shut ? "" : " open") }, icon("chevron", 14)), g.name, h("span", { class: "tk-gn" }, up)),
      g.folder ? h("button", { class: "iconbtn fl-gmore", type: "button", "aria-label": "More for " + g.name, "aria-haspopup": "menu", onClick: (e) => folderMenu(e.currentTarget, g.folder) }, icon("dots", 16)) : null);
    if (g.folder) { wireMenu(head, (a, at) => folderMenu(a, g.folder, at)); return draggable(head, "f:" + g.folder.id, g.folder.name, { id: "f:" + g.folder.id, holds: true }); }
    return head;
  }
  let lastSel = null;
  /** The machines and their state in words (lib/fleet.js machineView), keyed by machine key: Fleet's header pill and tab count read the same map. */
  function views(state, agents) { st = state; const hidden = hiddenOf(entries()); return new Map(machinesOf().filter((m) => !hidden.has(m.key)).map((m) => [m.key, machineView(m, { agents })])); }
  function draw(state, selKey = null, agents = null) {
    st = state; lastSel = selKey; if (agents) lastAgents = agents; clear(el);
    const list = machinesOf(), ents = entries(), top = buildTree(list, ents), labels = labelsOf(ents), hidden = hiddenOf(ents);
    const vs = new Map(list.map((m) => [m.key, machineView(m, { agents: lastAgents })]));
    const checkAll = h("button", { class: "btn fl-checkall", type: "button", title: "Check every SSH host now (a host is only contacted when you ask)", disabled: !(st.servers || []).length, onClick: async (e) => { const b = e.currentTarget; b.disabled = true; b.textContent = "Checking…"; await Promise.all((st.servers || []).map((s) => checkServer(s.alias))); o.refreshLists(); } }, "Check all");
    const more = h("button", { class: "iconbtn fl-treemore", type: "button", "aria-label": "More for the machine list", "aria-haspopup": "menu", onClick: (e) => headMenu(e.currentTarget) }, icon("dots", 16));
    const bar = h("div", { class: "fl-mbar" }, h("span", { class: "fl-mhint" }, "Right click or hold a machine for its menu. Drag to sort it into a folder."), checkAll, more);
    wireMenu(bar, (a, at) => headMenu(a, at));
    el.append(bar);
    for (const g of machineGroups(top, { hidden, showHidden, hereName: "Here" })) {
      el.append(groupHead(g, g.rows, vs));
      if (closed.has(g.key)) continue;
      for (const n of g.rows) el.append(rowEl(n, labels, hidden, vs, selKey));
      if (g.folder && !g.rows.length) el.append(h("div", { class: "fl-gempty" }, "Drag machines here"));
    }
    return el;
  }
  let lastAgents = [];
  /** A machine by key, with its name as the person gave it, for the detail pane. */
  function machine(state, key) { st = state; const m = machinesOf().find((x) => x.key === key); if (!m) return null; const ents = entries(); return { ...m, label: labelsOf(ents).get(key) || m.name, hidden: hiddenOf(ents).has(key), node: { kind: "machine", key, m, children: [] } }; }
  return { el, draw, views, machine, newChatOn, canNew, check, machineMenu, headMenu, addMenu, selection: () => sel };
}
