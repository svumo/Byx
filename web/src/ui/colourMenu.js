// The colour menu of a project head and of a space row (ui/sidebarGroups.js, ui/sidebarSpaces.js): the named colours, the custom ones already in use,
// "Custom colour…" (the browser's own picker) and Default. One copy, so the two menus cannot drift apart.
import { h } from "../lib/dom.js";
import { menu } from "../components.js";
import { PROJECT_COLORS } from "../lib/sidebarPrefs.js";

// "Custom colour…": the browser's own colour picker, opened beside the row. The colour is kept when the picker closes on a choice.
export function pickColor(anchor, start, onPick) {
  const r = anchor.getBoundingClientRect();
  const inp = h("input", { type: "color", value: start, class: "pc-pick", "aria-label": "Custom colour", tabindex: "-1", style: { left: Math.round(r.left + 24) + "px", top: Math.round(r.bottom) + "px" } });
  const done = () => { inp.remove(); };
  inp.addEventListener("change", () => { onPick(inp.value); done(); });
  inp.addEventListener("blur", () => setTimeout(done, 0));
  document.body.append(inp);
  if (typeof inp.showPicker === "function") { try { inp.showPicker(); return; } catch { /* not allowed here: fall back to a click */ } }
  inp.click();
}

/** The row (.ph) on the page now whose attribute is value (a Space's data-space, a project head's data-key): a redraw replaces the element, the id stays. null when it is not on the page. */
export const rowBy = (attr, value) => [...document.body.querySelectorAll(".ph")].find((r) => r.getAttribute(attr) === value) || null;

/** A stand-in for a row that has left the page: it measures as the rect the row had, so a menu or picker still opens beside where the row was. */
export const standIn = (rect) => ({ getBoundingClientRect: () => rect, contains: () => false });

/**
 * opts.back for a menu whose row may leave the page while it is open (a Space deleted on another device): gone() gives the element that takes the focus then.
 * Asked again after the event: a click outside closes the menu on pointerdown, and the mousedown that follows would leave the focus on the page.
 */
export const backWhenGone = (gone) => {
  const el = gone();
  if (el) setTimeout(() => {
    if (typeof document === "undefined") return;      // a test's page was taken down first
    const later = gone();
    if (later && (!document.activeElement || document.activeElement === document.body)) later.focus({ preventScroll: true });
  }, 0);
  return el;
};

/**
 * Open the colour menu on anchor. title: its heading; current: the colour now ("" = the default); customs: the custom colours in use;
 * onSet(hex): the pick ("" = Default); at: where to open it (a right-click's point).
 * live(): the row's element as it is now, or null. A redraw of the sidebar (a poll, a chat's status) replaces the row while the menu is open, and a replaced
 * row measures as an empty rect (the menu would land in the window's corner), so "Custom colour…" looks the row up again, and falls back to the rect it had when
 * the menu opened. The row's name button gets the focus back when the menu closes, as the row itself cannot hold it (after a keyboard pick the sidebar keeps it there through the redraw).
 * gone(): what gets the focus instead when the row has left the page.
 * lead: items above the colours, each { label, run }; run() is called when it is picked (a project head's New chat).
 */
export function colourMenu(anchor, { title, lead = [], current = "", customs = [], onSet, at, live, gone }) {
  const rect = anchor.getBoundingClientRect();
  const now = () => { const l = (live && live()) || anchor; return l && l.nodeType === 1 && document.body.contains(l) ? l : null; };      // a stand-in is not a node: contains() would throw on it
  const nameBtn = () => { const l = now(); if (l) return l.querySelector(".ph-name"); return gone ? backWhenGone(gone) : null; };
  menu(anchor, [...lead, { title }, ...PROJECT_COLORS.map((c) => ({ label: c.name, value: c.hex, dot: c.hex, selected: current === c.hex })),
    ...customs.map((c) => ({ label: "Custom", hint: c, value: c, dot: c, selected: current === c })),
    { label: "Custom colour…", value: "?", hint: "any colour" }, { label: "Default", value: "", hint: "theme", selected: !current }],
    (it) => (it.run ? it.run() : it.value === "?" ? pickColor(now() || standIn(rect), current || "#46d6c8", onSet) : onSet(it.value)), { at, back: nameBtn });
}
