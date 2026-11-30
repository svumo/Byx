// The sidebar's machine groups (Byx Desktop with a Linked Server): Chats and Projects each split per machine, This computer first, then each Linked
// Server in the person's Machines order (sidebar layout machineOrder, ui/sidebarMachines.js orderMachines). One head for every group, in both sections:
// the fold chevron, a computer or server icon, the name, the count and a tag (the PC's name on This computer, once known; "Server" on a Server).
// Each section keeps which groups are folded in this browser, by machine id (This computer is lib/machines.js LOCAL_ID, never a Server's id).
// With no Linked Server (and on a Server's own Web console) there are no groups: ui/sidebar.js draws both sections as before.
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { tag } from "../components.js";
import { byxText } from "../lib/brand.js";
import { LOCAL_ID } from "../lib/machines.js";
import { orderMachines } from "./sidebarMachines.js";

export const LOCAL_NAME = "This computer";

/** Groups only on Byx Desktop with switching on and at least one Linked Server. @param {{ switching?: boolean, machines?: unknown[] }} st */
export const machineGrouping = (st) => !!st.switching && Array.isArray(st.machines) && st.machines.length > 0;

/** The groups in order: This computer, then the Linked Servers in the saved Machines order. @param {{ id: string, name: string }[]} machines @param {string[]} [order] */
export function machineList(machines, order) {
  return [{ id: LOCAL_ID, name: LOCAL_NAME, local: true }, ...orderMachines(machines || [], order).map((m) => ({ id: m.id, name: m.name, local: false }))];
}

/** Which groups of one section are folded, kept in this browser under `key` (a list of machine ids). */
export function foldMemory(key) {
  let closed = new Set();
  try { const v = JSON.parse(localStorage.getItem(key) || "[]"); if (Array.isArray(v)) closed = new Set(v.map(String)); } catch { /* all open */ }
  return {
    open: (/** @type {string} */ id) => !closed.has(id),
    flip(/** @type {string} */ id) { if (closed.has(id)) closed.delete(id); else closed.add(id); try { localStorage.setItem(key, JSON.stringify([...closed])); } catch { /* not kept */ } },
  };
}

/**
 * One group's head (both sections use it). g: { id, name, local }; count: what the group holds; what: "chats" or "projects"; open; flip(); pcName: this
 * computer's name as the desktop shell reports it (empty while unknown: no tag then, as the name already says This computer; build choice).
 */
export function machineHead(g, { count, what, open, flip, pcName = "" }) {
  const label = g.local ? pcName : "Server";
  return h("div", { class: "sb-mgroup sb-mgroup--" + (g.local ? "local" : "server") + " sb-mgroup--" + what, dataset: { machine: g.id } },
    h("button", { class: "srv-hid sb-mgroup-h", type: "button", "aria-expanded": String(open), title: (open ? "Fold away the " + what + " on " : "Show the " + what + " on ") + g.name, onClick: flip },
      icon("chevron", 13), icon(g.local ? "desktop" : "server", 14), h("span", { class: "srv-hid-t" }, g.name),
      h("span", { class: "sb-mgroup-n", "aria-label": count + " " + what }, String(count)),
      label ? tag(g.local ? byxText(label) : label, { title: g.local ? "This computer: these " + what + " are here" : "A Linked Server: these " + what + " are there" }) : null));
}

/** The line under an open group that holds nothing. */
export const machineNone = (g, what) => h("p", { class: "sbe sb-mgroup-none" }, "No " + what + " on " + g.name + " yet");
