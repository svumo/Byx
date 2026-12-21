// The project colour menu for Memory's projects: the same menu as the sidebar's project heads (ui/colourMenu.js). The colour is saved in the sidebar layout
// (lib/sidebarPrefs.js setProjectColor) and shows wherever the project does (lib/projColor.js).
import { colourMenu } from "./colourMenu.js";
import { colorMap, normPath, setProjectColor, customColors } from "../lib/sidebarPrefs.js";

/** Open the colour menu for a project. layout: the sidebar layout now; setLayout(patch) saves it. */
export function projectColourMenu(anchor, { name, path, layout, setLayout, at } = {}) {
  if (!path) return false;
  const lay = layout || {}, cur = colorMap(lay).get(normPath(path)) || "";
  colourMenu(anchor, { title: name + ": colour", current: cur, customs: customColors(lay), onSet: (hex) => setLayout(setProjectColor(lay, path, hex || null)), at });
  return true;
}
