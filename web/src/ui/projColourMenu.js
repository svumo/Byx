// The project colour menu, shared by the sidebar's project heads and Memory's projects: the named colours, custom colours already in use,
// "Custom colour…" (the browser's own picker) and Default. The colour is saved in the sidebar layout (lib/sidebarPrefs.js setProjectColor) and shows
// wherever the project does (lib/projColor.js).
import { h } from "../lib/dom.js";
import { menu } from "../components.js";
import { colorMap, normPath, PROJECT_COLORS, setProjectColor, customColors } from "../lib/sidebarPrefs.js";

// "Custom colour…": the browser's own colour picker, opened beside the anchor. The colour is kept when the picker closes on a choice.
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

/** Open the colour menu for a project. layout: the sidebar layout now; setLayout(patch) saves it. */
export function projectColourMenu(anchor, { name, path, layout, setLayout, at } = {}) {
  if (!path) return false;
  const cur = colorMap(layout || {}).get(normPath(path)) || "";
  const set = (hex) => setLayout(setProjectColor(layout || {}, path, hex || null));
  menu(anchor, [{ title: name + ": colour" }, ...PROJECT_COLORS.map((c) => ({ label: c.name, value: c.hex, dot: c.hex, selected: cur === c.hex })),
    ...customColors(layout || {}).map((c) => ({ label: "Custom", hint: c, value: c, dot: c, selected: cur === c })),
    { label: "Custom colour…", value: "?", hint: "any colour" }, { label: "Default", value: "", hint: "the theme colour", selected: !cur }],
  (it) => (it.value === "?" ? pickColor(anchor, cur || "#46d6c8", set) : set(it.value)), at ? { at } : undefined);
  return true;
}
