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

/**
 * Open the colour menu on anchor. title: its heading; current: the colour now ("" = the default); customs: the custom colours in use;
 * onSet(hex): the pick ("" = Default); at: where to open it (a right-click's point).
 */
export function colourMenu(anchor, { title, current = "", customs = [], onSet, at }) {
  menu(anchor, [{ title }, ...PROJECT_COLORS.map((c) => ({ label: c.name, value: c.hex, dot: c.hex, selected: current === c.hex })),
    ...customs.map((c) => ({ label: "Custom", hint: c, value: c, dot: c, selected: current === c })),
    { label: "Custom colour…", value: "?", hint: "any colour" }, { label: "Default", value: "", hint: "the theme colour", selected: !current }],
    (it) => (it.value === "?" ? pickColor(anchor, current || "#46d6c8", onSet) : onSet(it.value)), { at });
}
