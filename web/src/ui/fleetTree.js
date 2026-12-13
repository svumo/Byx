// Fleet's machine tree (Agents tab, above the agent list): every machine Byx knows in one tree of folders the person makes (lib/fleetTree.js holds the model).
// This computer, its SSH hosts, each Linked Server and the SSH hosts that Server reaches (and, on a Server's Web console, the desktop apps paired with it).
// A folder nests; any row drags into a folder (the middle of its row), above or below another row (its top or bottom part); a Linked Server holds its own hosts.
// Folds are kept in this browser. The layout is saved on the first connected Linked Server, so every device linked to it draws the same tree, and in this login's
// own settings too (the only copy when no Server is linked). A click on a row (or a folder) filters the agent list below to what it holds; again: All machines.
// Right click (or long press, or the row's ... button) opens the row's menu: New chat here, New terminal here, Move to folder, Rename, Check connection, Show in
// Fleet, Remove (an SSH host: hidden from Byx, ~/.ssh/config is not touched); a folder's: New chat here, New folder, Rename, Collapse all inside, Delete folder.
import { h, clear } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { menu, modal, button } from "../components.js";
import { dragSource, dropZone } from "../lib/pointerDrag.js";
import { toShared, fromShared, HOME, sshKey, srvKey, srvSshKey, readTree, writeTree, fromOldFolders, buildTree, keysUnder, moveNode, addFolder, renameFolder, deleteFolder, folderList2, foldersUnder, labelsOf, hiddenOf, setLabel, setHidden } from "../lib/fleetTree.js";
import { serverState } from "../lib/servers.js";
import { reachable, needsCount, liveCount, statusText, statusDotClass, startRefusal } from "../lib/machines.js";
import { orderMachines, showMachineDetail } from "./sidebarMachines.js";
import { checkServer } from "../lib/data.js";
import { openAddServer } from "./addServer.js";
import { isLive } from "../lib/group.js";

export const TREE_CLOSED_KEY = "byx.v2.fleet.treeClosed";      // the folded folders and Servers, kept in this browser
const ls = { get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } } };
const fresh = () => Date.now().toString(36);
export const DEVICE_TAG_KEY = "byx.v2.fleet.device";      // this install's tag in the tree shared through a Linked Server (lib/fleetTree.js toShared)
const deviceTag = () => { let t = ls.get(DEVICE_TAG_KEY, ""); if (!/^[a-z0-9]{6,20}$/.test(t)) { t = (Math.random().toString(36).slice(2, 10) + Date.now().toString(36)).slice(0, 14); ls.set(DEVICE_TAG_KEY, t); } return t; };

/**
 * o: { nav, refreshLists, refreshTerms, setLayout(patch), machines: app.js machineActions (list, retry, startChat, saveTree, link, setSync...), onSelect(sel), showDetail(alias) }
 * sel: null (All machines) or { key, label, keys: the machine keys it holds }.
 */
export function createFleetTree(o) {
  let closed = new Set(); try { closed = new Set(JSON.parse(ls.get(TREE_CLOSED_KEY, "[]"))); } catch { /* all open */ }
  const keepClosed = () => ls.set(TREE_CLOSED_KEY, JSON.stringify([...closed]));
  let sel = null, override = null, showHidden = false, st = null, srvRefused = false;      // srvRefused: the last save to the Server failed, so this login's copy is the newer one
  const el = h("section", { class: "ft", "aria-label": "Machines" });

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

  // ---- the machines, in their natural order
  function machinesOf() {
    const out = [], local = st.mode === "desktop" ? "This computer" : "This machine";
    const alive = (st.sessions || []).filter((s) => isLive(s) && !s.loc).length;
    out.push({ key: HOME, kind: "home", name: local, dot: st.conn === "open" ? "var(--live)" : "var(--rest)", meta: st.termMax ? alive + " of " + st.termMax + " running" : alive ? alive + " running" : "idle", title: st.conn === "open" ? "Online" : "Not connected" });
    for (const s of st.servers || []) { const v = serverState(s); out.push({ key: sshKey(s.alias), kind: "ssh", name: s.alias, s, dot: v.ok ? "var(--live)" : v.tried ? "var(--err)" : "var(--rest)", meta: "ssh", title: v.label }); }
    if (st.switching) for (const m of orderMachines(st.machines || [], (st.sidebar || {}).machineOrder)) {
      const ok = reachable(m), n = needsCount(m), live = liveCount(m);
      out.push({ key: srvKey(m.id), kind: "server", name: m.name, m, dotCls: statusDotClass(m), meta: !ok ? (m.status === "reconnecting" ? "retrying" : "offline") : n ? n + " need you" : live + " live", needs: n, title: statusText(m) });
      for (const a of m.sshHosts || []) out.push({ key: srvSshKey(m.id, a), kind: "rssh", name: a, m, alias: a, dot: ok ? "var(--live)" : "var(--rest)", meta: "ssh", title: "Through " + m.name });
    }
    for (const d of st.fleetDevices || []) out.push({ key: "dev:" + d.id, kind: "device", name: d.name, dot: d.paired ? "var(--live)" : "var(--rest)", meta: "desktop app", title: d.paired ? "Paired" : "Removed" });
    return out;
  }

  // ---- what a row can do
  const newChatOn = (n, term) => {
    const t = term ? "&tab=term" : "";
    if (n.kind === "home") return o.nav("#/new?fresh=" + fresh() + t);
    if (n.kind === "server") return o.nav("#/new?fresh=" + fresh() + "&on=" + encodeURIComponent(n.m.id) + t);
    if (n.kind === "rssh") return o.machines.startChat(n.m.id, n.alias);
  };
  const canNew = (n, term) => n.kind === "home" || (n.kind === "server" && !startRefusal(n.m, "", true)) || (!term && n.kind === "rssh" && !startRefusal(n.m, n.alias, true));
  const select = (key, label, keys) => { sel = sel && sel.key === key ? null : { key, label, keys }; o.onSelect(sel); };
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
      { label: "Check connection", value: "check", disabled: !(n.kind === "ssh" || n.kind === "server" || n.kind === "home") },
      { label: "Show in Fleet", value: "show", hint: "its agents" },
      ...(n.kind === "ssh" ? [{ label: hiddenOf(entries()).has(n.key) ? "Show again" : "Remove", value: "remove", hint: hiddenOf(entries()).has(n.key) ? "" : "hides it here" }] : []),
    ];
    menu(anchor, items, (it) => {
      if (it.value === "chat") newChatOn(n, false);
      else if (it.value === "term") newChatOn(n, true);
      else if (it.value === "move") moveMenu(anchor, n.key, at);
      else if (it.value === "rename") ask("Rename " + n.name, labelsOf(entries()).get(n.key) || n.name, (v) => save(setLabel(entries(), n.key, v === n.name ? "" : v)));
      else if (it.value === "check") check(n);
      else if (it.value === "show") { sel = null; select(n.key, n.label || n.name, keysUnder(n.node)); o.scrollToAgents && o.scrollToAgents(); }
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
      else if (it.value === "fold") { for (const id of foldersUnder(f)) closed.add("f:" + id); for (const k of keysUnder(f)) if (/^srv:[^/]+$/.test(k)) closed.add(k); keepClosed(); draw(st); }
      else if (it.value === "delete") save(deleteFolder(machinesOf(), entries(), f.id));
    }, { at });
  }
  function headMenu(anchor, at) {
    menu(anchor, [{ label: "Collapse all", value: "c" }, { label: "Expand all", value: "e" }, { label: "New folder", value: "f" }, ...(hiddenOf(entries()).size ? [{ label: showHidden ? "Hide removed hosts" : "Show removed hosts", value: "h" }] : [])], (it) => {
      if (it.value === "c") foldAll(true); else if (it.value === "e") foldAll(false); else if (it.value === "f") newFolder(); else { showHidden = !showHidden; draw(st); }
    }, { at });
  }
  const newFolder = () => ask("New folder", "", (v) => { if (v) save(addFolder(machinesOf(), entries(), v, "").entries); }, "Create");
  function foldAll(close) {
    const top = buildTree(machinesOf(), entries()), all = [];
    const walk = (list) => { for (const n of list) { if (n.kind === "folder") all.push("f:" + n.id); else if (n.children.length) all.push(n.key); walk(n.children); } };
    walk(top);
    if (close) for (const k of all) closed.add(k); else closed.clear();
    keepClosed(); draw(st);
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
    return dragSource(row, { group: "ft", scope: "fleet", payload: id, label: () => label, not: ".ft-more, .ft-fold",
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
      end: () => draw(st) });
  }

  // ---- drawing
  function rowFor(n, depth, labels, hidden) {
    if (n.kind === "folder") {
      const open = !closed.has("f:" + n.id), keys = keysUnder(n), on = sel && sel.key === "f:" + n.id;
      const fold = h("button", { class: "ft-fold", type: "button", "aria-expanded": String(open), "aria-label": (open ? "Fold " : "Unfold ") + n.name, onClick: (e) => { e.stopPropagation(); if (open) closed.add("f:" + n.id); else closed.delete("f:" + n.id); keepClosed(); draw(st); } }, icon("chevron", 13));
      const row = h("div", { class: "ft-row ft-row--folder" + (on ? " on" : ""), style: { "--d": String(depth) }, role: "treeitem", "aria-expanded": String(open), "aria-selected": String(!!on), tabindex: "0", title: "Show the agents on the machines in " + n.name,
        onClick: () => select("f:" + n.id, n.name, keys), onKeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select("f:" + n.id, n.name, keys); } else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) { e.preventDefault(); folderMenu(row, n); } } },
        fold, icon("folder", 14), h("span", { class: "ft-t" }, n.name), h("span", { class: "ft-n", "aria-label": keys.length + " machines" }, String(keys.filter((k) => !hidden.has(k)).length)),
        h("button", { class: "ft-more iconbtn", type: "button", "aria-label": "More for " + n.name, "aria-haspopup": "menu", onClick: (e) => { e.stopPropagation(); folderMenu(e.currentTarget, n); } }, icon("dots", 14)));
      wireMenu(row, (a, at) => folderMenu(a, n, at));
      const out = [draggable(row, "f:" + n.id, n.name, { id: "f:" + n.id, holds: true })];
      if (open) { for (const c of n.children) out.push(...rowFor(c, depth + 1, labels, hidden)); if (!n.children.length) out.push(h("div", { class: "ft-empty", style: { "--d": String(depth + 1) } }, "Drag machines here")); }
      return out;
    }
    const m = n.m, isHidden = hidden.has(n.key);
    if (isHidden && !showHidden) return [];
    const label = labels.get(n.key) || m.name, holds = m.kind === "server", open = !closed.has(n.key), on = sel && sel.key === n.key;
    const ctx = { ...m, label, node: n };
    const fold = n.children.length ? h("button", { class: "ft-fold", type: "button", "aria-expanded": String(open), "aria-label": (open ? "Fold " : "Unfold ") + label, onClick: (e) => { e.stopPropagation(); if (open) closed.add(n.key); else closed.delete(n.key); keepClosed(); draw(st); } }, icon("chevron", 13)) : h("span", { class: "ft-fold ft-fold--none", "aria-hidden": "true" });
    const ico = m.kind === "home" ? "desktop" : m.kind === "server" ? "server" : m.kind === "device" ? "desktop" : "flow";
    const keys = keysUnder(n);
    const row = h("div", { class: "ft-row ft-row--" + m.kind + (on ? " on" : "") + (isHidden ? " ft-row--hidden" : ""), style: { "--d": String(depth) }, role: "treeitem", "aria-selected": String(!!on), tabindex: "0", title: (label !== m.name ? m.name + " · " : "") + m.title,
      onClick: () => select(n.key, label, keys), onKeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(n.key, label, keys); } else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) { e.preventDefault(); machineMenu(row, ctx); } } },
      fold, m.dotCls ? h("span", { class: "dot " + m.dotCls, title: m.title }) : h("span", { class: "dot", style: { background: m.dot }, title: m.title }), icon(ico, 14),
      h("span", { class: "ft-t" }, label), h("span", { class: "ft-m" + (m.needs ? " need" : "") }, isHidden ? "removed" : m.meta),
      m.kind === "server" ? h("button", { class: "ft-more iconbtn ft-i", type: "button", "aria-label": "Details for " + label, title: "Details, Sync and connection", onClick: (e) => { e.stopPropagation(); showMachineDetail(m.m.id, o.machines); } }, icon("info", 14))
        : m.kind === "ssh" ? h("button", { class: "ft-more iconbtn ft-i", type: "button", "aria-label": "Details for " + label, title: "The full result of the last check", onClick: (e) => { e.stopPropagation(); o.showDetail(m.s); } }, icon("info", 14)) : null,
      h("button", { class: "ft-more iconbtn", type: "button", "aria-label": "More for " + label, "aria-haspopup": "menu", onClick: (e) => { e.stopPropagation(); machineMenu(e.currentTarget, ctx); } }, icon("dots", 14)));
    wireMenu(row, (a, at) => machineMenu(a, ctx, at));
    const out = [draggable(row, n.key, label, { id: n.key, holds })];
    if (open) for (const c of n.children) out.push(...rowFor(c, depth + 1, labels, hidden));
    return out;
  }

  function draw(state) {
    st = state; clear(el);
    const list = machinesOf(), ents = entries(), top = buildTree(list, ents), labels = labelsOf(ents), hidden = hiddenOf(ents);
    if (sel && !list.some((m) => sel.keys.includes(m.key)) && !sel.key.startsWith("f:")) { sel = null; o.onSelect(null); }
    const checkAll = h("button", { class: "btn btn--sm", type: "button", title: "Check every SSH host now (a host is only contacted when you ask)", disabled: !(st.servers || []).length, onClick: async (e) => { const b = e.currentTarget; b.disabled = true; b.textContent = "Checking…"; await Promise.all((st.servers || []).map((s) => checkServer(s.alias))); o.refreshLists(); } }, "Check all");
    const add = h("button", { class: "btn btn--sm", type: "button", "aria-haspopup": "menu", onClick: (e) => menu(e.currentTarget, [{ label: "Add SSH host", value: "ssh", hint: "a Host in ~/.ssh/config" }, { label: "New folder", value: "folder" }, ...(st.mode === "desktop" ? [{ label: "Link a Server", value: "link", hint: "in Settings" }] : [])],
      (it) => { if (it.value === "ssh") openAddServer({ refreshLists: o.refreshLists }); else if (it.value === "folder") newFolder(); else o.machines.link(); }) }, icon("plus", 13), "Add");
    const anyOpen = top.some(function walk(n) { return (n.kind === "folder" ? !closed.has("f:" + n.id) : n.children.length && !closed.has(n.key)) || (n.children || []).some(walk); });
    const foldBtn = h("button", { class: "iconbtn ft-foldall", type: "button", title: anyOpen ? "Collapse all" : "Expand all", "aria-label": anyOpen ? "Collapse all" : "Expand all", onClick: () => foldAll(anyOpen) }, icon(anyOpen ? "foldAll" : "unfoldAll", 15));
    const head = h("div", { class: "ft-h" }, h("h3", { class: "ft-ht" }, "Machines"),
      sel ? h("button", { class: "ft-all", type: "button", title: "Show every machine's agents", onClick: () => { sel = null; o.onSelect(null); draw(st); } }, "All machines") : null,
      h("span", { class: "grow" }), foldBtn, checkAll, add);
    wireMenu(head, (a, at) => headMenu(a, at));
    const tree = h("div", { class: "ft-tree", role: "tree", "aria-label": "Machines and folders" });
    for (const n of top) for (const r of rowFor(n, 0, labels, hidden)) tree.append(r);
    el.append(head, tree);
    return el;
  }
  return { el, draw, selection: () => sel };
}
