// The sidebar's Spaces section (ui/sidebar.js): the person's own groups of chats (lib/spaces.js), from any folder or none. A head with the + that makes one,
// a row per space that folds open to its chats, and each row's menu (New chat, Colour, Rename, Delete). Nothing else in the sidebar changes with it: Chats and Projects show
// every chat as before. Which rows are open is kept in this browser.
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { menu } from "../components.js";
import { isMulti, allIds as muxAll } from "../lib/mux.js";
import { recentChats, projectCut, PROJECT_MAX } from "../lib/group.js";
import { readSpaces, addSpace, renameSpace, deleteSpace, setSpaceColor, chatKey, SPACE_NAME_MAX } from "../lib/spaces.js";
import { customColors } from "../lib/sidebarPrefs.js";
import { colourMenu, backWhenGone, standIn, rowBy } from "./colourMenu.js";

export const SPACES_OPEN_KEY = "byx.v2.sidebar.spacesOpen";      // the ids of the spaces folded open
export const SPACE_HINT_KEY = "byx.v2.sidebar.spaceHintSeen";    // the hint below was shown once: the first press of +
export const SPACE_HINT = "Right-click a chat \u203a Move to space.";

/** sb: the sidebar's state and actions (createSidebar in sidebar.js). rows: ui/sidebarRows.js (a chat's row and the name box). */
export function createSidebarSpaces(sb, rows) {
  let opened = new Set(); try { const v = JSON.parse(localStorage.getItem(SPACES_OPEN_KEY) || "[]"); if (Array.isArray(v)) opened = new Set(v); } catch { /* all folded */ }
  const keepOpened = () => { try { localStorage.setItem(SPACES_OPEN_KEY, JSON.stringify([...opened])); } catch { /* not kept */ } };
  const unfolded = new Set();      // spaces whose other chats are shown (this visit)
  let adding = false, hint = false;
  const saved = () => sb.layout().spaces || [];

  const input = h("input", { class: "sb-newproj-in sb-newspace-in", type: "text", name: "space-name", placeholder: "New space name", autocomplete: "off", maxlength: String(SPACE_NAME_MAX), "aria-label": "New space name" });
  const stop = () => { adding = false; input.value = ""; };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); stop(); sb.redraw(); }
    else if (e.key === "Enter") {
      e.preventDefault();
      const r = addSpace(saved(), input.value);
      if (!r.id) return;
      stop(); sb.setLayout({ spaces: r.entries });
    }
  });

  function toggleAdding() {
    if (adding) { stop(); return sb.redraw(); }
    adding = true;
    try { if (!localStorage.getItem(SPACE_HINT_KEY)) { hint = true; localStorage.setItem(SPACE_HINT_KEY, "1"); } } catch { /* no storage: no hint */ }
    sb.toggles.unfold("spaces"); sb.redraw(); input.focus();
  }

  function rowMenu(anchor, sp, at) {
    // the dots button is hidden (display: none) unless its row is hovered or has focus, so once the first menu has taken the pointer and the focus it measures as an empty rect: the colour menu and its picker hang off the row.
    // The row can be replaced before Colour is picked (a redraw), so its rect is taken now, and the live row is looked up again by the space's id when it is needed.
    const rowEl = anchor.closest(".ph") || anchor, rect = rowEl.getBoundingClientRect();
    const live = () => rowBy("data-space", sp.id);
    const gone = () => document.body.querySelector(".sb-sec--spaces .sec-toggle");      // deleted while a menu is open: the focus goes to the section's head
    const exists = () => readSpaces(saved()).spaces.some((s) => s.id === sp.id);
    menu(anchor, [{ label: "New chat", value: "new" }, { label: "Colour", value: "colour", hint: "folder icon" }, { label: "Rename", value: "rename" }, { label: "Delete", value: "delete", hint: "chats stay", arm: "Click again to delete" }], (it) => {
      if (it.value === "new") return sb.newChat("", { space: sp.id });      // the folder list opens at once (a Space has no folder of its own)
      if (it.value === "rename") return rows.askSpaceName("Rename space", sp.name, (name) => sb.setLayout({ spaces: renameSpace(saved(), sp.id, name) }));
      if (it.value === "colour") return colourMenu(live() || (document.body.contains(rowEl) ? rowEl : standIn(rect)), { title: sp.name + ": colour", current: sp.color || "", customs: customColors(sb.layout()), at, live, gone, onSet: (hex) => { if (exists()) sb.setLayout({ spaces: setSpaceColor(saved(), sp.id, hex || null) }); } });      // nothing to save for a deleted space, and no redraw to take the focus off the section's head
      opened.delete(sp.id); keepOpened();
      sb.setLayout({ spaces: deleteSpace(saved(), sp.id) });
    }, { at, back: () => (exists() ? null : backWhenGone(gone)) });
  }

  /** Fill the section's block. chats: the ones a space may show; colourOf: chat id -> its project's colour. */
  function draw(box, route, { chats, colourOf }) {
    const { spaces, chatSpace } = readSpaces(saved());
    const head = h("div", { class: "sb-sec sb-sec--spaces" }, sb.toggles.secToggle("spaces", "Spaces", spaces.length),
      h("span", { class: "sb-sec-tools" }, sb.reorder() ? sb.groups.secMove("spaces", "Spaces")
        : h("button", { class: "sb-plus", type: "button", "aria-label": "New space", title: "New space", onClick: toggleAdding }, icon("plus", 15))));
    // right click (or the context-menu key) on the head, the collapser included: New space, as its + does
    head._menu = sb.reorder() ? [] : [{ label: "New space", icon: "plus", run: () => { if (!adding) toggleAdding(); } }];      // the sidebar's section menu (ui/sidebar.js) puts it first
    box.append(sb.groups.dragSection(head, "spaces"));
    if (!sb.toggles.open("spaces")) return;
    if (adding) box.append(h("div", { class: "sb-newproj sb-newspace" }, h("div", { class: "sb-newproj-row" }, input,
      h("button", { class: "iconbtn sb-newproj-x", type: "button", "aria-label": "Cancel new space", title: "Cancel (Esc)", onClick: () => { stop(); sb.redraw(); } }, icon("x", 14))),
      h("span", { class: "sb-newproj-m" }, "Enter to create, Esc to cancel")));
    // the hint goes once a chat is in a space; with no space and no name box the section is only its head
    if (hint && !chatSpace.size && (adding || spaces.length)) box.append(h("p", { class: "sbe sb-space-hint" }, SPACE_HINT));
    const r = sb.store.get().mux, openIds = [route.dest === "sessions" ? route.id : "", ...(isMulti(r) ? muxAll(r) : [])];
    for (const sp of spaces) {
      const mine = recentChats(chats.filter((s) => chatSpace.get(chatKey(s)) === sp.id)).all;
      const open = opened.has(sp.id);
      // the saved colour goes on the row as --sp and sidebar.css draws the icon from it (as saved in a dark theme, darkened in a light one); no colour: no variable, and the theme's own rule stays
      const row = h("div", { class: "ph ph--space", "data-space": sp.id, "data-colour": sp.color || null, style: sp.color ? { "--sp": sp.color } : null },
        h("button", { class: "ph-name", type: "button", "aria-expanded": String(open), title: sp.name, onClick: () => { if (!opened.delete(sp.id)) opened.add(sp.id); keepOpened(); sb.redraw(); } },
          icon("folders", 14), h("span", { class: "ph-t" }, sp.name)),
        h("span", { class: "pc" }, String(mine.length)),
        h("button", { class: "pl", type: "button", "aria-label": "Options for " + sp.name, title: "New chat, colour, rename or delete", "aria-haspopup": "menu", onClick: (e) => rowMenu(e.currentTarget, sp) }, icon("dots", 14)));
      row.addEventListener("contextmenu", (e) => { e.preventDefault(); e.stopPropagation(); rowMenu(row, sp, e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : undefined); });
      box.append(row);
      if (!open) continue;
      // a project's cut-off: the first 3 (and the one on screen, and any that needs you), the rest behind "N more"
      const cut = projectCut(mine, { max: PROJECT_MAX, openIds }), all = unfolded.has(sp.id);
      const kids = h("div", { class: "sb-tree sb-tree--space" }); if (mine.length) box.append(kids);      // the chats hang from the space's icon by tree lines (sidebar.css)
      (all ? mine : cut.shown).forEach((s) => kids.append(rows.sessionRow(s, route, { square: colourOf.get(s.id) || "var(--tx3)", oneList: true })));
      if (cut.hidden > 0) kids.append(h("button", { class: "sb-more sb-fold", type: "button", "aria-expanded": String(all), "aria-label": all ? "Show fewer chats in " + sp.name : "Show " + cut.hidden + " more chats in " + sp.name, onClick: () => { if (!unfolded.delete(sp.id)) unfolded.add(sp.id); sb.redraw(); } },
        all ? "Show fewer" : cut.hidden + " more"));
      if (!mine.length) box.append(h("p", { class: "sbe" }, "No chats yet"));
    }
  }

  return { draw, typing: () => adding && document.activeElement === input, refocus: () => input.focus() };
}
