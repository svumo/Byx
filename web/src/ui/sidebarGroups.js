// The sidebar's groups (ui/sidebar.js): a project's head (fold, new chat, reorder by buttons or drag), the section moves of Reorder mode,
// and the two folders at the bottom: Earlier chats (read-only history) and Archived (with one-tap clean-up of old stopped chats).
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { statusDot, menu, tag } from "../components.js";
import { PROJECT_COLORS, setProjectColor, colorMap, normPath, customColors } from "../lib/sidebarPrefs.js";
import { projColor } from "../lib/projColor.js";
import { EARLIER_ROUTE, earlierHash, earlierTitle, filterEarlierChats } from "../lib/earlierChats.js";
import { RULES, termKey, earlierKey, setArchived, archivedChats, visibleEarlier, archivedEarlier, staleTermKeys, staleEarlierKeys, OLD_DAYS } from "../lib/archive.js";
import { sectionOrder, moveSection, dropSection } from "../lib/layout.js";
import { baseName, sessionTitle, relTime, shiftKey, placeKey, startsHere } from "../lib/group.js";
import { dragSource, dropZone } from "../lib/pointerDrag.js";

/** sb: the sidebar's state and actions (createSidebar in sidebar.js). */
// "Custom colour…": the browser's own colour picker, opened beside the project's row. The colour is kept when the picker closes on a choice.
function pickColor(anchor, start, onPick) {
  const r = anchor.getBoundingClientRect();
  const inp = h("input", { type: "color", value: start, class: "pc-pick", "aria-label": "Custom colour", tabindex: "-1", style: { left: Math.round(r.left + 24) + "px", top: Math.round(r.bottom) + "px" } });
  const done = () => { inp.remove(); };
  inp.addEventListener("change", () => { onPick(inp.value); done(); });
  inp.addEventListener("blur", () => setTimeout(done, 0));
  document.body.append(inp);
  if (typeof inp.showPicker === "function") { try { inp.showPicker(); return; } catch { /* not allowed here: fall back to a click */ } }
  inp.click();
}

const NEW_CHAT = "new-chat";      // a menu value that is no colour

export function createSidebarGroups(sb) {
  let earlierAll = false;                                                           // Earlier chats past the first 12. Earlier chats and Archived fold like every section (sidebarToggles.js), folded by default

  // Sections (Machines, Chats, Projects, Earlier chats, Archived): a section's head is dragged (mouse) onto another head to move the section there; in
  // Reorder mode (touch, ui/sidebar.js) each head shows up/down buttons instead. The order is saved with the sidebar layout.
  const secOrder = () => sectionOrder(sb.layout().sectionOrder);
  const secMove = (id, label) => h("span", { class: "ph-move sec-move" },
    h("button", { class: "pm pm--up sec-up", type: "button", "aria-label": "Move the " + label + " section up", title: "Move the " + label + " section up", onClick: () => sb.setLayout({ sectionOrder: moveSection(secOrder(), sb.visibleSecs(), id, -1) }) }, icon("chevron", 15)),
    h("button", { class: "pm sec-dn", type: "button", "aria-label": "Move the " + label + " section down", title: "Move the " + label + " section down", onClick: () => sb.setLayout({ sectionOrder: moveSection(secOrder(), sb.visibleSecs(), id, 1) }) }, icon("chevron", 15)));
  // The parts of the sidebar that move by drag share these: the drag holds the sidebar's redraws (sidebar.js) and draws it once at the end; the
  // list scrolls when the pointer nears its edge.
  const scrollerOf = (el) => () => { for (let x = el.parentNode; x && x.nodeType === 1; x = x.parentNode) if (x.classList.contains("sb-body") || x.classList.contains("sb-scroll")) return x; return null; };
  function dragSection(head, id) {
    if (sb.q()) return head;
    dropZone(head, "section", id);    return dragSource(head, { group: "section", scope: "sidebar", payload: id, not: ".sb-sec-tools, .sb-add, .sec-move", label: () => (head.querySelector(".sec-title") || head).textContent, scroller: () => sb.scroll,
      drop: (target, key, at) => sb.setLayout({ sectionOrder: placeKey(secOrder(), key, target, at.after) }), end: () => sb.redraw() });
  }

  // The project head's square: this computer's colour for the project. A head with only a Linked Server's chats (its Server's group) takes that Server's colour
  // (the rows' pcolor, lib/machines.js remoteRows), else the theme's; a head that also has chats here keeps this computer's colour.
  const headColour = (g) => {
    if (!g.project) return "var(--tx3)";
    const rem = g.sessions.length && g.sessions.every((s) => s.loc);
    return rem ? (g.sessions.find((s) => s.pcolor) || {}).pcolor || "var(--proj)" : projColor(g.path || g.name);
  };
  // orderKeys: the project keys in screen order when this head can be moved (null for the non-project folders at the bottom).
  /** opts.inMachine: the head sits in a machine's group (ui/sidebarMachineGroups.js), whose head already says where, so it has no Server tag. */
  function projectHead(g, count, open, orderKeys, opts = {}) {
    const move = (keys) => sb.setLayout({ order: keys });
    const ph = h("div", { class: "ph" + (orderKeys ? " ph--movable" : "") },
      h("button", { class: "ph-name", type: "button", "aria-expanded": String(open), onClick: () => { const c = new Set(sb.layout().collapsed); if (c.has(g.key)) c.delete(g.key); else c.add(g.key); sb.setLayout({ collapsed: [...c] }); } },
        h("span", { class: "dot dot--sq", title: g.name, style: { background: headColour(g) } }), h("span", { class: "ph-t" }, g.name),
        sb.store.get().mode === "desktop" && !opts.inMachine && g.sessions.some((s) => s.loc) ? tag("Server", { title: "Has chats on a Linked Server" }) : null),      // Byx Desktop: this project has chats on a Linked Server
      sb.reorder() && orderKeys
        ? h("span", { class: "ph-move" },
          h("button", { class: "pm pm--up", type: "button", "aria-label": "Move " + g.name + " up", disabled: orderKeys[0] === g.key, onClick: () => move(shiftKey(orderKeys, g.key, -1)) }, icon("chevron", 15)),
          h("button", { class: "pm", type: "button", "aria-label": "Move " + g.name + " down", disabled: orderKeys[orderKeys.length - 1] === g.key, onClick: () => move(shiftKey(orderKeys, g.key, 1)) }, icon("chevron", 15)))
        : [h("span", { class: "pc" }, String(count)),
          startsHere(g) ? h("button", { class: "pl", type: "button", "aria-label": "New chat in " + g.name, title: "New chat in " + g.name, onClick: () => sb.newChat(g.path) }, icon("plus", 14)) : null]);
    // right click (or the context-menu key): New chat here, and pick the project's colour. It is used wherever the project shows (projColor), and fills the dot of its running chats.
    if (g.project && g.path) ph.addEventListener("contextmenu", (e) => {
      e.preventDefault(); const cur = colorMap(sb.layout()).get(normPath(g.path)) || "";
      const set = (hex) => sb.setLayout(setProjectColor(sb.layout(), g.path, hex || null));
      menu(ph, [...(startsHere(g) ? [{ label: "New chat", value: NEW_CHAT }] : []), { title: g.name + ": colour" }, ...PROJECT_COLORS.map((c) => ({ label: c.name, value: c.hex, dot: c.hex, selected: cur === c.hex })),
        ...customColors(sb.layout()).map((c) => ({ label: "Custom", hint: c, value: c, dot: c, selected: cur === c })),
        { label: "Custom colour…", value: "?", hint: "any colour" }, { label: "Default", value: "", hint: "the theme colour", selected: !cur }],
        (it) => (it.value === NEW_CHAT ? sb.newChat(g.path) : it.value === "?" ? pickColor(ph, cur || "#46d6c8", set) : set(it.value)));
    });
    if (orderKeys && !sb.q()) {       // mouse: drag a project onto another to put it there (above it from its top half, below it from its bottom half); touch uses Reorder
      dropZone(ph, "project", g.key);
      dragSource(ph, { group: "project", scope: "sidebar", payload: g.key, not: ".pl, .ph-move", label: () => g.name, scroller: scrollerOf(ph),
        drop: (target, key, at) => move(placeKey(orderKeys, key, target, at.after)), end: () => sb.redraw() });
    }
    return ph;
  }

  // Earlier chats: the read-only history of the old chats, folded away until opened. Searching opens it when something matches.
  function drawEarlier(st, route, box) {
    const all = visibleEarlier(st.earlierChats || [], sb.layout().archived); if (!all.length) return 0;
    const found = filterEarlierChats(all, sb.q()); if (sb.q() && !found.length) return 0;
    const open = sb.toggles.open("earlier"), FIRST = 12, shown = open ? (earlierAll || sb.q() ? found : found.slice(0, FIRST)) : [];
    box.append(dragSection(h("div", { class: "sb-sec sb-sec--earlier" }, sb.toggles.secToggle("earlier", "Earlier chats", found.length),
      sb.reorder() ? secMove("earlier", "Earlier chats") : h("span", { class: "sb-note" }, "read only")), "earlier"));
    for (const c of shown) {
      const on = route.dest === EARLIER_ROUTE && route.id === c.id;
      box.append(h("a", { class: "srow srow--earlier" + (on ? " on" : ""), href: earlierHash(c.id), "aria-current": on ? "page" : null, title: "Read-only. Open it to continue in Claude Code." },
        statusDot("stopped"), h("span", { class: "srow-t" }, earlierTitle(c)), h("span", { class: "srow-m" }, relTime(c.at)), sb.archBtn([earlierKey(c.id)], true, earlierTitle(c))));
    }
    if (open && !sb.q() && found.length > FIRST) box.append(h("button", { class: "sb-more", type: "button", "aria-expanded": String(earlierAll), onClick: () => { earlierAll = !earlierAll; sb.redraw(); } }, earlierAll ? "Show fewer earlier chats" : "Show " + (found.length - FIRST) + " more earlier chats"));
    return found.length;                                  // how many earlier chats this draw stands for (0 when nothing matched the search)
  }

  // Archived: everything put away, with one-tap clean-up for the old stopped chats. Nothing is deleted; Restore brings a chat back.
  function drawArchive(st, route, box) {
    const arch = sb.layout().archived || [], rows = st.sessions || [];
    const aT = archivedChats(rows, arch), aP = archivedEarlier(st.earlierChats || [], arch);
    const sweepT = staleTermKeys(rows, arch), sweepP = staleEarlierKeys(st.earlierChats || [], arch);
    const n = aT.length + aP.length, sweep = sweepT.length + sweepP.length;
    if (!n && !sweep) return;
    const open = !sb.toggles.closed.has("archive");      // a search does not open it: it filters nothing here
    box.append(dragSection(h("div", { class: "sb-sec sb-sec--archive" }, sb.toggles.secToggle("archive", "Archived", n),
      sb.reorder() ? secMove("archive", "Archived") : null), "archive"));
    if (!open) return;
    if (sweep) box.append(h("button", { class: "sb-more sb-sweep", type: "button", title: "Stopped chats nobody has touched for " + OLD_DAYS + " days. They are hidden, not deleted.", onClick: () => sb.setLayout({ archived: setArchived(sb.layout().archived || [], [...sweepT, ...sweepP], true) }) },
      "Archive " + sweep + " old chat" + (sweep === 1 ? "" : "s") + " (stopped, over " + OLD_DAYS + " days)"));
    box.append(h("p", { class: "sb-rule sb-rule--one" }, "Hidden, never deleted", h("span", { class: "sb-rule-i", tabindex: "0", role: "img", "aria-label": RULES.chats, title: RULES.chats }, icon("info", 13))));      // one line; the full rules on hover or focus
    // by project: the folder each chat worked in, so a project's old chats sit together (earlier chats carry their folder too)
    const proj = (cwd) => baseName(cwd || "") || "No folder", byProj = new Map();
    for (const r of aT) { const k = proj(r.cwd); (byProj.get(k) || byProj.set(k, { t: [], p: [] }).get(k)).t.push(r); }
    for (const c of aP) { const k = proj(c.cwd); (byProj.get(k) || byProj.set(k, { t: [], p: [] }).get(k)).p.push(c); }
    for (const [name, g] of [...byProj.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { sensitivity: "base" }))) {
      box.append(h("div", { class: "sb-arch-proj" }, h("span", null, name), h("small", null, String(g.t.length + g.p.length))));
      for (const r of g.t) box.append(h("a", { class: "srow srow--earlier", href: "#/sessions/" + encodeURIComponent(r.id) }, statusDot("stopped"), h("span", { class: "srow-t" }, sessionTitle(r)), h("span", { class: "srow-m" }, relTime(r.lastAt || r.started)), sb.archBtn([termKey(r.id)], false, sessionTitle(r))));
      for (const c of g.p) box.append(h("a", { class: "srow srow--earlier", href: earlierHash(c.id) }, statusDot("stopped"), h("span", { class: "srow-t" }, earlierTitle(c)), h("span", { class: "srow-m" }, relTime(c.at)), sb.archBtn([earlierKey(c.id)], false, earlierTitle(c))));
    }
    if (n > 1) box.append(h("button", { class: "sb-more", type: "button", onClick: () => sb.setLayout({ archived: setArchived(sb.layout().archived || [], [...aT.map((r) => termKey(r.id)), ...aP.map((c) => earlierKey(c.id))], false) }) }, "Restore all " + n));
  }

  return { secOrder, secMove, dragSection, projectHead, drawEarlier, drawArchive };
}
