// The Linked Servers in the sidebar's Servers section (Server switching, layout A; ui/sidebarServers.js draws This computer and its ssh hosts first).
// Each Server row: its status dot, the "needs you" count (amber) or its live chats, the sync state, and the (i) with its details and the Sync switch.
// Its ssh hosts (the ones that Server's engine reaches) sit under it. Nothing here contacts a Server: the rows draw what lib/machines.js holds.
import { h, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { modal, button, switchEl } from "../components.js";
import { reachable, needsCount, liveCount, statusText, statusDotClass, syncText, machineOf } from "../lib/machines.js";

export const LINKED_TITLE = "Servers";      // the section's title with Server switching on (ui/sidebarServers.js): This computer and the Linked Servers
export const LINK_NOTE = { note: "Link a Server: pairing from the Server's Web console is not built yet." };      // under + Add

/** box: the Servers block. list: the Linked Servers (lib/machines.js). actions: { list(), retry(id), setSync(id, on) } (app.js). */
export function drawLinked(box, list, actions) {
  for (const m of list) {
    const ok = reachable(m), n = needsCount(m), live = liveCount(m);
    const meta = !ok ? h("span", { class: "srv-cap" }, m.status === "reconnecting" ? "retrying" : m.status === "revoked" ? "revoked" : "offline")
      : n ? h("span", { class: "srv-needs", title: n + (n === 1 ? " chat needs" : " chats need") + " you" }, String(n))
      : h("span", { class: "srv-n" + (live ? " srv-n--live" : ""), title: live + " live" }, String(live));
    const sync = h("span", { class: "srv-sync" + (m.sync.on ? " on" : ""), title: syncText(m) }, icon("refresh", 12));
    box.append(h("div", { class: "srv-row srv-mrow" + (ok ? "" : " srv-mrow--off") },
      h("div", { class: "srv srv--static", title: m.name + " · " + statusText(m) + " · " + syncText(m) }, icon("server", 15), h("span", { class: "srv-t" }, m.name), sync, meta, h("span", { class: "dot " + statusDotClass(m), title: statusText(m) }), h("span", { class: "srv-n" })),      // the empty srv-n keeps the dot clear of the (i), as on the SSH host rows
      h("button", { class: "srv-i", type: "button", "aria-label": "Details for " + m.name, title: "Details, Sync and connection", onClick: (e) => { e.preventDefault(); showMachineDetail(m.id, actions); } }, icon("info", 14))));
    for (const a of m.sshHosts) box.append(h("div", { class: "srv-row srv-row--in" }, h("div", { class: "srv srv--static srv-ssh", title: "SSH host reached from " + m.name }, icon("flow", 13), h("span", { class: "srv-t" }, a), h("span", { class: "dot " + (ok ? "dot--live" : "dot--stopped") }), h("span", { class: "srv-n" }))));
  }
}

/** The (i) of a Linked Server: its connection, version and protocol level, and the Sync switch (off by default). actions.list() reads the machine afresh. */
export function showMachineDetail(id, actions) {
  const m = machineOf(actions.list(), id);
  if (!m) return;
  const row = (k, v) => h("div", { class: "srvd-r" }, h("span", { class: "srvd-k" }, k), h("span", { class: "srvd-v" }, v));
  const ok = reachable(m);
  const syncLine = h("p", { class: "srvd-hint" }, syncText(m));
  const body = h("div", { class: "srvd" });
  put(body, h("p", { class: "srvd-head" }, h("span", { class: "dot " + statusDotClass(m) }), h("b", null, statusText(m))),
    row("Address", m.baseUrl || "not known yet"), row("Version", m.version || "unknown"), row("Protocol level", m.level ? String(m.level) + (m.minLevel ? " (accepts " + m.minLevel + " and up)" : "") : "unknown"),
    row("Live chats", ok ? String(liveCount(m)) : "unknown while not connected"), row("SSH hosts", m.sshHosts.length ? m.sshHosts.join(", ") : "none"),
    h("h3", { class: "srvd-h" }, "Sync"),
    h("div", { class: "msync" }, h("span", { class: "grow" }, "Copy this computer's session records to " + m.name),
      switchEl({ checked: m.sync.on, label: "Sync session records to " + m.name, onChange: (v) => { actions.setSync(m.id, v); const x = machineOf(actions.list(), m.id); syncLine.textContent = x ? syncText(x) : ""; } })),
    h("p", { class: "srvd-hint" }, "One way: " + m.name + " can read the copies, never run them. Off until you switch it on, then automatic. Switching it off leaves the copies already there."),
    syncLine);
  const dlg = modal({ title: m.name, body, foot: [ok || m.status === "revoked" ? null : button("Reconnect", { variant: "primary", onClick: () => { actions.retry(m.id); dlg.close(); } }), button("Close", { onClick: () => dlg.close() })] });
}
