// The sidebar's destinations (ui/sidebar.js): Fleet with its badge ("N live · M working", or amber "N need you"), Library and Memory, and the handle
// under them that tucks the list away (its height is kept in this browser). Security moved to Settings (spec 6.9). Entries that only a private engine has
// come in through `extra` and each shows only when lib/features.js featureOn() says so (spec 4): public Byx passes none.
// Byx Desktop: a Linked Server's own pages (st.serverNav, lib/serverPages.js serverNav: already through featureOn for that Server and its switch) come after them,
// each with the Server's own name for it and its badge (amber for "need").
import { h, clear } from "../lib/dom.js";
import { isLive, statusOf } from "../lib/group.js";
import { navHeight, dragNav } from "../lib/layout.js";
import { featureOn } from "../lib/features.js";

export const NAV = [
  { dest: "fleet", label: "Fleet", icon: "server" },
  { dest: "library", label: "Library", icon: "book" },
  { dest: "memory", label: "Memory", icon: "folder" },
];

export const NAV_H_KEY = "byx.v2.sidebar.navH";                  // the destinations list's height, kept in this browser
export const FLEET_STATE_KEY = "byx.v2.fleet.state";             // Fleet's own state filter (ui/fleet.js reads it): the live badge sets it

/** The Fleet badge's words: amber "N need you" when any chat waits on you (build choice: Tasks is private, so Fleet says it), else "N live · M working". */
/** st: the sidebar's state (st.sessions: the chat rows). */
export function fleetBadge(st) {
  const own = st.sessions.filter((s) => !s.loc);      // this computer's chats only: a Linked Server's rows carry loc and are not counted, as in Fleet's "This computer · N live"
  const running = own.filter((s) => s.running).length, alive = own.filter(isLive).length;
  const needs = own.filter((s) => statusOf(s) === "needs").length;
  if (needs) return { text: needs + " need" + (needs === 1 ? "s" : "") + " you", kind: "need", alive, running, needs };
  return { text: alive + " live" + (running ? " \u00b7 " + running + " working" : ""), kind: alive ? "live" : "", alive, running, needs };
}

/** extra: [{ dest, label, icon, gate, before? }] private destinations, each drawn only when featureOn(gate, st.gate). */
export function createSidebarNav({ extra = [] } = {}) {
  const navEl = h("nav", { class: "sb-nav", "aria-label": "Destinations" });
  // The handle under the destinations: drag it up to tuck them away (the first one stays, so there is always something to pull back down), drag it down to bring them back.
  const navGrip = h("div", { class: "sb-grip", role: "separator", "aria-orientation": "horizontal", tabindex: "0", "aria-label": "Resize the destinations list", title: "Drag up to tuck the destinations away, down to bring them back (double click toggles)" }, h("span", { class: "sb-grip-pill" }));
  let navSaved = null; try { const v = parseFloat(localStorage.getItem(NAV_H_KEY)); if (Number.isFinite(v)) navSaved = v; } catch { /* no storage: all showing */ }
  const navMetrics = () => { const first = navEl.firstElementChild, pad = parseFloat(getComputedStyle(navEl).paddingTop) || 0; return { full: navEl.scrollHeight, min: first ? Math.round(pad + first.offsetHeight + 6) : 0, row: first ? first.offsetHeight + 2 : 36 }; };
  function paintNav(v) { navEl.style.maxHeight = v == null ? "" : v + "px"; navEl.classList.toggle("sb-nav--short", v != null); navGrip.setAttribute("aria-valuenow", String(v == null ? navEl.scrollHeight : v)); }      // v: px, or null for all of it
  function setNav(v) {      // the person's choice: kept in this browser
    navSaved = v; paintNav(v);
    try { if (v == null) localStorage.removeItem(NAV_H_KEY); else localStorage.setItem(NAV_H_KEY, String(v)); } catch { /* ignore */ }
  }
  let gy = 0, gh = 0, gdrag = false, glive = null;
  navGrip.addEventListener("pointerdown", (e) => { if (e.button != null && e.button !== 0) return; e.preventDefault(); try { navGrip.setPointerCapture(e.pointerId); } catch { /* ignore */ } gy = e.clientY; gh = navEl.getBoundingClientRect().height; glive = navSaved; gdrag = true; navGrip.classList.add("rz--drag"); });
  navGrip.addEventListener("pointermove", (e) => { if (!gdrag) return; const m = navMetrics(); glive = dragNav(gh, e.clientY - gy, m.min, m.full); paintNav(glive); });
  const gend = (e) => { if (!gdrag) return; gdrag = false; navGrip.classList.remove("rz--drag"); try { navGrip.releasePointerCapture(e.pointerId); } catch { /* ignore */ } setNav(glive); };
  navGrip.addEventListener("pointerup", gend); navGrip.addEventListener("pointercancel", gend);
  navGrip.addEventListener("dblclick", () => { const m = navMetrics(); setNav(navSaved == null ? m.min : null); });
  navGrip.addEventListener("keydown", (e) => {
    const m = navMetrics(), cur = navSaved == null ? m.full : navHeight(navSaved, m.min, m.full) ?? m.full;
    const next = e.key === "ArrowUp" ? dragNav(cur, -m.row, m.min, m.full) : e.key === "ArrowDown" ? dragNav(cur, m.row, m.min, m.full) : e.key === "Home" ? null : e.key === "End" ? m.min : undefined;
    if (next === undefined) return; e.preventDefault(); setNav(next);
  });

  function navItem(n, st, route) {
    const b = n.dest === "fleet" ? fleetBadge(st) : null, text = b ? b.text : "";
    // The badge is its own link (a link inside a link is not valid): it opens Fleet already filtered to live agents. Fleet reads this key for its state filter.
    const badge = b && b.kind ? h("a", { class: "nbadge nbadge--live", href: "#/fleet", "data-kind": b.kind, title: b.kind === "need" ? text + ". Show them in Fleet" : b.alive + " running or resting on this machine. Show them in Fleet", "aria-label": text + ". Show live agents in Fleet",
      onClick: () => { try { localStorage.setItem(FLEET_STATE_KEY, "live"); } catch { /* no storage: Fleet opens as it was */ } } },
      h("span", { class: b.kind !== "need" && b.running ? "dot dot--running" : "dot", style: { background: b.kind === "need" ? "var(--warn)" : "var(--live)" } }), text) : null;
    const on = route.dest === n.dest || (n.also || []).includes(route.dest);
    const link = h("a", { class: "nav-item" + (on ? " on" : ""), href: "#/" + n.dest, "aria-current": on ? "page" : null }, h("span", { class: "nav-label" }, n.label));      // text only, as the concept (icons stay in NAV for other lists)
    return badge ? h("div", { class: "nav-wrap" }, link, badge) : link;
  }

  // A Linked Server's page: its name, which Server when pages of several show, and its badge (its own link, to the badge's page).
  function serverItem(x, route) {
    const on = route.dest === "srv" && route.id === x.machine && route.sub === x.page;
    const link = h("a", { class: "nav-item nav-item--srv" + (on ? " on" : ""), href: x.href, title: x.title, "aria-current": on ? "page" : null }, h("span", { class: "nav-label" }, x.label), x.sub ? h("span", { class: "nav-sub" }, x.sub) : null);
    const b = x.badge;
    if (!b) return link;
    return h("div", { class: "nav-wrap nav-wrap--srv" }, link, h("a", { class: "nbadge" + (b.kind ? " nbadge--live" : ""), href: x.badgeHref || x.href, "data-kind": b.kind || null, title: b.text + " · " + x.title, "aria-label": b.text + ". Open " + x.title },
      b.kind ? h("span", { class: "dot", style: { background: b.kind === "need" ? "var(--warn)" : "var(--live)" } }) : null, b.text));
  }

  /** The destinations on screen: the public ones, with each private one the gate allows put before the one it names (or first). */
  const entries = (st) => {
    const list = NAV.slice();
    for (const x of extra) if (featureOn(x.gate, st.gate)) { const at = list.findIndex((n) => n.dest === x.before); list.splice(at < 0 ? 0 : at, 0, x); }
    return list;
  };
  // Rebuilt on every draw: the badge counts the live chats. The saved height is applied against what the list holds now (it can be more or fewer rows than when it was saved).
  function draw(st, route) {
    const keepTop = navEl.scrollTop; clear(navEl); entries(st).forEach((n) => navEl.append(navItem(n, st, route))); (st.serverNav || []).forEach((x) => navEl.append(serverItem(x, route)));
    if (!gdrag) { const m = navMetrics(); paintNav(m.full ? navHeight(navSaved, m.min, m.full) : navSaved); navEl.scrollTop = keepTop; }
  }
  return { navEl, navGrip, draw };
}
