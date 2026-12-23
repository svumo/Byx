// The sidebar's destinations (ui/sidebar.js): one row of icon tiles with a count badge each (the redesign's chat list): Fleet (the chats that need you, amber, else the
// ones working, green), Library and Memory. Security moved to Settings (spec 6.9). Entries that only a private engine has come in through `extra` and each shows
// only when lib/features.js featureOn() says so (spec 4): public Byx passes none. Byx Desktop: a Linked Server's own pages (st.serverNav, lib/serverPages.js
// serverNav: already through featureOn for that Server and its switch) come before them, as on that Server, each with the Server's own name and icon for it and its badge's number.
import { h, clear } from "../lib/dom.js";
import { isLive, statusOf } from "../lib/group.js";
import { icon, hasIcon } from "../lib/icons.js";
import { featureOn, localFlowsOn } from "../lib/features.js";

export const NAV = [
  { dest: "fleet", label: "Fleet", icon: "desktop" },
  { dest: "library", label: "Library", icon: "book" },
  { dest: "memory", label: "Memory", icon: "brain" },
];

// This computer's own Workflows, shown while their switch is on (lib/features.js localFlowsOn): a gate apart from a private engine's entries in `extra`.
export const FLOWS_NAV = { dest: "flows", label: "Workflows", icon: "flow" };

export const FLEET_STATE_KEY = "byx.v2.fleet.state";             // Fleet's own state filter (ui/fleet.js reads and sets it)

/** The Fleet badge's words: amber "N need you" when any chat waits on you (build choice: Tasks is private, so Fleet says it), else "N live · M working". */
/** st: the sidebar's state (st.sessions: the chat rows). */
export function fleetBadge(st) {
  const own = st.sessions.filter((s) => !s.loc);      // this computer's chats only: a Linked Server's rows carry loc and are not counted, as in Fleet's "This computer · N live"
  const running = own.filter((s) => s.running).length, alive = own.filter(isLive).length;
  const needs = own.filter((s) => statusOf(s) === "needs").length;
  if (needs) return { text: needs + " need" + (needs === 1 ? "s" : "") + " you", kind: "need", alive, running, needs };
  return { text: alive + " live" + (running ? " \u00b7 " + running + " working" : ""), kind: alive ? "live" : "", alive, running, needs };
}

/** A destination's count badge: { n, kind: "need" (amber) | "live" (green) | "", title }, or null. Fleet: the chats that need you, else the ones working (its
 *  words stay in the title: "5 live · 2 working"). An extra entry gives its own (count(st)); a Linked Server's page: the number its badge starts with. */
export function navCount(n, st) {
  if (n.dest === "fleet") {
    const b = fleetBadge(st);
    if (b.kind === "need") return { n: b.needs, kind: "need", title: b.text };
    return b.running ? { n: b.running, kind: "live", title: b.text } : b.alive ? { n: 0, kind: "", title: b.text } : null;
  }
  if (typeof n.count === "function") return n.count(st) || null;
  return null;
}

/** A Linked Server page's badge as a count bubble: the number a count starts with ("2 need you" -> 2, "3" -> 3), 0 for words that only begin with a digit ("5h 41%"). */
export const badgeCount = (text) => { const m = /^\s*(\d+)(?=\s|$)/.exec(String(text || "")); return m ? +m[1] : 0; };

/** extra: [{ dest, label, icon, gate, before?, also?, count? }] private destinations, each drawn only when featureOn(gate, st.gate); count(st): the entry's own badge. */
export function createSidebarNav({ extra = [] } = {}) {
  // One row of icon tiles (Fleet, Library, Memory), each with its count badge. The row is short, so it has no handle to tuck it away.
  const navEl = h("nav", { class: "sb-nav sb-nav--tiles", "aria-label": "Destinations" });
  const badge = (c) => (c && c.n ? h("span", { class: "nav-n", "data-kind": c.kind || null, "aria-hidden": "true" }, c.n > 99 ? "99+" : String(c.n)) : null);
  function navItem(n, st, route) {
    const c = navCount(n, st), on = route.dest === n.dest || (n.also || []).includes(route.dest);
    const say = c && c.title ? n.label + ": " + c.title : c && c.n ? n.label + ": " + c.n : n.label;
    return h("a", { class: "nav-item nav-tile" + (on ? " on" : ""), href: "#/" + n.dest, "aria-current": on ? "page" : null, title: say, "aria-label": say, "data-dest": n.dest },
      h("span", { class: "nav-ic", "aria-hidden": "true" }, icon(n.icon || "dots", 20)), h("span", { class: "nav-label" }, n.label), badge(c));
  }
  // A Linked Server's page: its name, which Server in the title, and its badge's number.
  function serverItem(x, route) {
    const on = route.dest === "srv" && route.id === x.machine && route.sub === x.page, b = x.badge, k = b ? badgeCount(b.text) : 0;
    const say = x.label + (x.sub ? " (" + x.sub + ")" : "") + (b ? ": " + b.text : "");
    return h("a", { class: "nav-item nav-tile nav-item--srv" + (on ? " on" : ""), href: x.href, title: say + " · " + x.title, "aria-label": say, "aria-current": on ? "page" : null },
      h("span", { class: "nav-ic", "aria-hidden": "true" }, icon(hasIcon(x.icon) ? x.icon : "server", 20)), h("span", { class: "nav-label" }, x.label), badge(k > 0 ? { n: k, kind: b.kind === "need" ? "need" : b.kind ? "live" : "" } : null));
  }
  /** The destinations on screen: the public ones, with each private one the gate allows put before the one it names (or first). */
  const entries = (st) => {
    const list = localFlowsOn(st) ? [...NAV, FLOWS_NAV] : NAV.slice();
    for (const x of extra) if (featureOn(x.gate, st.gate)) { const at = list.findIndex((n) => n.dest === x.before); list.splice(at < 0 ? 0 : at, 0, x); }
    return list;
  };
  // Rebuilt on every draw: the badges count the live chats.
  function draw(st, route) {
    clear(navEl); (st.serverNav || []).forEach((x) => navEl.append(serverItem(x, route))); entries(st).forEach((n) => navEl.append(navItem(n, st, route)));
  }
  return { navEl, draw };
}
