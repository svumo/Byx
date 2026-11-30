// The Linked Servers in the sidebar's Servers section (Server switching, layout A; ui/sidebarServers.js draws This computer and its ssh hosts first).
// Each Server row: its status dot, the "needs you" count (amber) or its live chats, the sync state, and the (i) with its details and the Sync switch.
// Its ssh hosts (the ones that Server's engine reaches) sit under it; clicking one asks for a new chat on that host through that Server (lib/machines.js
// startRefusal says why that can't happen yet). Nothing here contacts a Server: the rows draw what lib/machines.js holds.
import { h, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { modal, button, switchEl } from "../components.js";
import { dragSource, dropZone } from "../lib/pointerDrag.js";
import { placeKey } from "../lib/group.js";
import { reachable, needsCount, liveCount, statusText, statusDotClass, syncText, syncMark, machineOf, syncNeedsConfirm, syncConfirm } from "../lib/machines.js";

export const LINKED_TITLE = "Machines";      // the section's title (ui/sidebarServers.js, spec 6.1): This computer (This machine on a Server), its SSH hosts and, on Byx Desktop, the Linked Servers
export const LINK_ITEM = { label: "Link a Server", value: "link", hint: "in Settings" };      // under + Add

/** The Linked Servers in the person's order (the ids they dragged into, sidebar layout machineOrder); ones not in it follow, as they came. */
export function orderMachines(list, order) {
  const at = new Map((Array.isArray(order) ? order : []).map((id, i) => [String(id), i]));
  return [...list.filter((m) => at.has(m.id)).sort((a, b) => at.get(a.id) - at.get(b.id)), ...list.filter((m) => !at.has(m.id))];
}

/**
 * box: the Servers block. list: the Linked Servers (lib/machines.js). actions: { list(), retry(id), setSync(id, on, { backfill }), setImages(id, on), resumeSync(id), startChat(id, ssh), link() } (app.js).
 * drag: { order: the saved machineOrder, move(ids): save a new order (null: no dragging, e.g. while searching), end(): the drag is over }. A Server row is
 * dragged (mouse, lib/pointerDrag.js) above or below another Server row; its SSH hosts move with it.
 */
export function drawLinked(box, list, actions, drag = {}) {
  const shown = orderMachines(list, drag.order), ids = shown.map((m) => m.id);
  for (const m of shown) {
    const ok = reachable(m), n = needsCount(m), live = liveCount(m);
    const meta = !ok ? h("span", { class: "srv-cap", title: m.problem || statusText(m) }, m.status === "reconnecting" ? "retrying" : m.status === "revoked" ? "revoked" : m.problem ? "update" : "offline")
      : n ? h("span", { class: "srv-needs", title: n + (n === 1 ? " chat needs" : " chats need") + " you" }, String(n))
      : h("span", { class: "srv-n" + (live ? " srv-n--live" : ""), title: live + " live" }, String(live));
    const sync = h("span", { class: "srv-sync srv-sync--" + syncMark(m) + (m.sync.on ? " on" : ""), title: syncText(m), "aria-label": syncText(m) }, icon("refresh", 12));      // the mark: synced, pending, paused or error (sidebar.css)
    const row = h("div", { class: "srv-row srv-mrow" + (ok ? "" : " srv-mrow--off") },
      h("div", { class: "srv srv--static", title: m.name + " · " + statusText(m) + " · " + syncText(m) }, icon("server", 15), h("span", { class: "srv-t", title: m.name }, m.name), sync, meta, h("span", { class: "dot " + statusDotClass(m), title: statusText(m) }), h("span", { class: "srv-n" })),      // the empty srv-n keeps the dot clear of the (i), as on the SSH host rows
      h("button", { class: "srv-i", type: "button", "aria-label": "Details for " + m.name, title: "Details, Sync and connection", onClick: (e) => { e.preventDefault(); showMachineDetail(m.id, actions); } }, icon("info", 14)));
    if (drag.move) {
      dropZone(row, "linked", m.id);
      dragSource(row, { group: "linked", scope: "sidebar", payload: m.id, label: () => m.name, not: ".srv-i", drop: (target, id, at) => drag.move(placeKey(ids, id, target, at.after)), end: drag.end });
    }
    box.append(row);
    for (const a of m.sshHosts) box.append(h("div", { class: "srv-row srv-row--in" }, h("button", { class: "srv srv-ssh", type: "button", title: "New chat on " + a + ", through " + m.name, "aria-label": "New chat on " + a + " through " + m.name, onClick: () => actions.startChat(m.id, a) },
      icon("flow", 13), h("span", { class: "srv-t" }, a), h("span", { class: "dot " + (ok ? "dot--live" : "dot--stopped") }), h("span", { class: "srv-n" }))));
  }
}

/**
 * The (i) of a Linked Server: its connection, version and protocol level, the Sync switch (off by default) and Include images. actions.list() reads the
 * machine afresh. Switching Sync on asks first (confirmSync); switching it off does not.
 */
export function showMachineDetail(id, actions) {
  const m = machineOf(actions.list(), id);
  if (!m) return;
  const row = (k, v) => h("div", { class: "srvd-r" }, h("span", { class: "srvd-k" }, k), h("span", { class: "srvd-v" }, v));
  const ok = reachable(m);
  const syncLine = h("p", { class: "srvd-hint" }, syncText(m));
  const body = h("div", { class: "srvd" });
  const resume = button("Try Sync again", { onClick: () => { actions.resumeSync(m.id); fresh(); } });
  const fresh = () => { const x = machineOf(actions.list(), m.id); syncLine.textContent = x ? syncText(x) : ""; resume.hidden = !x || !x.sync.on || !["paused", "error"].includes(x.sync.state); return x; };
  const setSw = (sw, v) => sw.setAttribute("aria-checked", String(!!v));
  const syncSw = switchEl({ checked: m.sync.on, label: "Sync session records to " + m.name, onChange: (v) => {
    const x = machineOf(actions.list(), m.id);
    if (!x) return;
    if (!syncNeedsConfirm(x, v)) { actions.setSync(m.id, v); fresh(); return; }
    setSw(syncSw, false);      // stays off until the dialog is answered
    confirmSync(x, (o) => { if (o.images !== !!x.sync.images) actions.setImages(m.id, o.images); actions.setSync(m.id, true, o); const y = fresh(); setSw(syncSw, !!y && y.sync.on); setSw(imgSw, y ? y.sync.images : o.images); });
  } });
  const imgSw = switchEl({ checked: m.sync.images, label: "Include images in what syncs to " + m.name, onChange: (v) => { actions.setImages(m.id, v); fresh(); } });
  put(body, h("p", { class: "srvd-head" }, h("span", { class: "dot " + statusDotClass(m) }), h("b", null, statusText(m))),
    row("Address", m.baseUrl || "not known yet"), row("Version", m.version || "unknown"), row("Protocol level", m.level ? String(m.level) + (m.minLevel ? " (accepts " + m.minLevel + " and up)" : "") : "unknown"),
    m.problem ? h("p", { class: "srvd-p ls-bad" }, m.problem) : m.note ? h("p", { class: "srvd-hint" }, m.note) : null,
    row("Live chats", ok ? String(liveCount(m)) : "unknown while not connected"), row("SSH hosts", m.sshHosts.length ? m.sshHosts.join(", ") : "none"),
    h("h3", { class: "srvd-h" }, "Sync"),
    h("div", { class: "msync" }, h("span", { class: "grow" }, "Copy this computer's session records to " + m.name),
      syncSw),
    h("div", { class: "msync" }, h("span", { class: "grow" }, "Include images"), imgSw),
    h("p", { class: "srvd-hint" }, "One way: " + m.name + " can read the copies, never run them. Off until you switch it on, then automatic. Switching it off leaves the copies already there. Images can't be checked for secrets."),
    syncLine, h("div", { class: "msync" }, resume));
  fresh();
  const dlg = modal({ title: m.name, body, foot: [ok || m.status === "revoked" ? null : button("Reconnect", { variant: "primary", onClick: () => { actions.retry(m.id); dlg.close(); } }), button("Close", { onClick: () => dlg.close() })] });
}

/** The dialog before Sync goes on: three short lines and the details behind More (lib/machines.js syncConfirm), the 30-day backfill (off unless ticked here)
 *  and Include images (as the Server has it now). yes({ backfill, images }) runs only on its button; the caller applies images when it changed. */
export function confirmSync(m, yes) {
  const c = syncConfirm(m);
  let backfill = false, images = !!m.sync.images;
  const back = switchEl({ checked: false, label: "Also send the last 30 days", onChange: (v) => { backfill = !!v; } });
  const img = switchEl({ checked: images, label: "Include images", onChange: (v) => { images = !!v; } });
  const more = h("details", { class: "use-more srvd-more" }, h("summary", null, "More"), ...c.more.map((t) => h("p", { class: "srvd-p" }, t)));
  const dlg = modal({ title: c.title, body: h("div", { class: "srvd" }, ...c.lines.map((t) => h("p", { class: "srvd-p" }, t)), more,
      h("div", { class: "msync" }, h("span", { class: "grow" }, "Also send the last 30 days"), back), h("div", { class: "msync" }, h("span", { class: "grow" }, "Include images"), img)),
    foot: [button("Cancel", { onClick: () => dlg.close() }), button(c.ok, { variant: "primary", onClick: () => { dlg.close(); yes({ backfill, images }); } })] });
  return dlg;
}
