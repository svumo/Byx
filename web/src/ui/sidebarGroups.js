// The sidebar's groups (ui/sidebar.js): a project's head (fold, new chat, reorder by buttons or drag), the section moves of Reorder mode,
// and the two folders at the bottom: Earlier chats (read-only history) and Archived (with one-tap clean-up of old stopped chats).
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { statusDot, menu } from "../components.js";
import { PROJECT_COLORS, setProjectColor, colorMap, normPath, customColors } from "../lib/sidebarPrefs.js";
import { projColor } from "../lib/projColor.js";
import { EARLIER_ROUTE, earlierHash, earlierTitle, filterEarlierChats } from "../lib/earlierChats.js";
import { RULES, termKey, earlierKey, setArchived, archivedChats, visibleEarlier, archivedEarlier, staleTermKeys, staleEarlierKeys, OLD_DAYS } from "../lib/archive.js";
import { sectionOrder, moveSection, dropSection } from "../lib/layout.js";
import { baseName, sessionTitle, relTime, shiftKey, moveBefore } from "../lib/group.js";

/** sb: the sidebar's state and actions (createSidebar in sidebar.js). */
// "Custom colour…": the browser's own colour picker, opened beside the project's row. The colour is kept when the picker closes on a choice.
function pickColor(anchor, start, onPick) {
  const r = anchor.getBoundingClientRect();
  const inp = h("input", { type: "color", value: start, "aria-label": "Custom colour", tabindex: "-1", style: { position: "fixed", left: r.left + "px", top: r.bottom + "px", width: "1px", height: "1px", opacity: "0", border: "0", padding: "0" } });
  const done = () => { inp.remove(); };
  inp.addEventListener("change", () => { onPick(inp.value); done(); });
  inp.addEventListener("blur", () => setTimeout(done, 0));
  document.body.append(inp);
  if (typeof inp.showPicker === "function") { try { inp.showPicker(); return; } catch { /* not allowed here: fall back to a click */ } }
  inp.click();
}

export function createSidebarGroups(sb) {
  let secDrag = null, dragKey = null;                                               // what is being dragged: a section, a project
  let archOpen = false;                                                             // the "Archived" group at the bottom: folded until opened
  let earlierOpen = false, earlierAll = false;                                              // the "Earlier chats" group: folded until opened (the choice is kept in this browser)
  try { earlierOpen = localStorage.getItem("byx.v2.earlierOpen") === "1"; } catch { /* no storage: folded */ }

  // Sections (Servers, Projects, Earlier chats, Archived): in Reorder mode each head shows up/down buttons and can be dragged onto another. The order is saved with the sidebar layout.
  const secOrder = () => sectionOrder(sb.layout().sectionOrder);
  const secMove = (id, label) => h("span", { class: "ph-move sec-move" },
    h("button", { class: "pm pm--up sec-up", type: "button", "aria-label": "Move the " + label + " section up", title: "Move the " + label + " section up", onClick: () => sb.setLayout({ sectionOrder: moveSection(secOrder(), sb.visibleSecs(), id, -1) }) }, icon("chevron", 15)),
    h("button", { class: "pm sec-dn", type: "button", "aria-label": "Move the " + label + " section down", title: "Move the " + label + " section down", onClick: () => sb.setLayout({ sectionOrder: moveSection(secOrder(), sb.visibleSecs(), id, 1) }) }, icon("chevron", 15)));
  function dragSection(head, id) {
    if (!sb.reorder() || sb.q()) return head;
    head.draggable = true; head.classList.add("sec--movable");
    head.addEventListener("dragstart", (e) => { secDrag = id; head.classList.add("ph--drag"); try { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", id); } catch { /* ignore */ } });
    head.addEventListener("dragend", () => { secDrag = null; head.classList.remove("ph--drag"); sb.scroll.querySelectorAll(".ph--over").forEach((x) => x.classList.remove("ph--over")); });
    head.addEventListener("dragover", (e) => { if (secDrag && secDrag !== id) { e.preventDefault(); head.classList.add("ph--over"); } });
    head.addEventListener("dragleave", () => head.classList.remove("ph--over"));
    head.addEventListener("drop", (e) => { e.preventDefault(); head.classList.remove("ph--over"); if (secDrag && secDrag !== id) sb.setLayout({ sectionOrder: dropSection(secOrder(), secDrag, id) }); secDrag = null; });
    return head;
  }

  // orderKeys: the project keys in screen order when this head can be moved (null for the non-project folders at the bottom).
  function projectHead(g, count, open, orderKeys) {
    const move = (keys) => sb.setLayout({ order: keys });
    const ph = h("div", { class: "ph" + (orderKeys ? " ph--movable" : "") },
      h("button", { class: "ph-name", type: "button", "aria-expanded": String(open), onClick: () => { const c = new Set(sb.layout().collapsed); if (c.has(g.key)) c.delete(g.key); else c.add(g.key); sb.setLayout({ collapsed: [...c] }); } },
        h("span", { class: "dot dot--sq", title: g.name, style: { background: g.project ? projColor(g.path) : "var(--tx3)" } }), h("span", { class: "ph-t" }, g.name)),
      sb.reorder() && orderKeys
        ? h("span", { class: "ph-move" },
          h("button", { class: "pm pm--up", type: "button", "aria-label": "Move " + g.name + " up", disabled: orderKeys[0] === g.key, onClick: () => move(shiftKey(orderKeys, g.key, -1)) }, icon("chevron", 15)),
          h("button", { class: "pm", type: "button", "aria-label": "Move " + g.name + " down", disabled: orderKeys[orderKeys.length - 1] === g.key, onClick: () => move(shiftKey(orderKeys, g.key, 1)) }, icon("chevron", 15)))
        : [h("span", { class: "pc" }, String(count)),
          g.project ? h("button", { class: "pl", type: "button", "aria-label": "New chat in " + g.name, title: "New chat in " + g.name, onClick: () => sb.newChat(g.path) }, icon("plus", 14)) : null]);
    // right click (or the context-menu key): pick the project's colour. It is used wherever the project shows (projColor), and fills the dot of its running chats.
    if (g.project && g.path) ph.addEventListener("contextmenu", (e) => {
      e.preventDefault(); const cur = colorMap(sb.layout()).get(normPath(g.path)) || "";
      const set = (hex) => sb.setLayout(setProjectColor(sb.layout(), g.path, hex || null));
      menu(ph, [{ title: g.name + ": colour" }, ...PROJECT_COLORS.map((c) => ({ label: c.name, value: c.hex, dot: c.hex, selected: cur === c.hex })),
        ...customColors(sb.layout()).map((c) => ({ label: "Custom", hint: c, value: c, dot: c, selected: cur === c })),
        { label: "Custom colour…", value: "?", hint: "pick any colour" }, { label: "Default", value: "", hint: "the theme colour", selected: !cur }],
        (it) => (it.value === "?" ? pickColor(ph, cur || "#46d6c8", set) : set(it.value)));
    });
    if (orderKeys && !sb.q()) {       // mouse: drag a project onto another to put it there
      ph.draggable = true;
      ph.addEventListener("dragstart", (e) => { dragKey = g.key; ph.classList.add("ph--drag"); try { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", g.name); } catch { /* ignore */ } });
      ph.addEventListener("dragend", () => { dragKey = null; ph.classList.remove("ph--drag"); sb.scroll.querySelectorAll(".ph--over").forEach((x) => x.classList.remove("ph--over")); });
      ph.addEventListener("dragover", (e) => { if (dragKey && dragKey !== g.key) { e.preventDefault(); ph.classList.add("ph--over"); } });
      ph.addEventListener("dragleave", () => ph.classList.remove("ph--over"));
      ph.addEventListener("drop", (e) => { e.preventDefault(); ph.classList.remove("ph--over"); if (dragKey && dragKey !== g.key) move(moveBefore(orderKeys, dragKey, g.key)); dragKey = null; });
    }
    return ph;
  }

  // Earlier chats: the read-only history of the old chats, folded away until opened. Searching opens it when something matches.
  function drawEarlier(st, route, box) {
    const all = visibleEarlier(st.earlierChats || [], sb.layout().archived); if (!all.length) return 0;
    const found = filterEarlierChats(all, sb.q()); if (sb.q() && !found.length) return 0;
    const open = sb.q() ? true : earlierOpen, FIRST = 12, shown = open ? (earlierAll || sb.q() ? found : found.slice(0, FIRST)) : [];
    box.append(dragSection(h("div", { class: "ph ph--earlier" },
      h("button", { class: "ph-name", type: "button", "aria-expanded": String(open), onClick: () => { earlierOpen = !earlierOpen; try { localStorage.setItem("byx.v2.earlierOpen", earlierOpen ? "1" : "0"); } catch { /* ignore */ } sb.redraw(); } },
        h("span", { class: "dot dot--sq", style: { background: "var(--tx3)" } }), h("span", { class: "ph-t" }, "Earlier chats")),
      sb.reorder() ? secMove("earlier", "Earlier chats") : h("span", { class: "pc" }, String(found.length))), "earlier"));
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
    const open = archOpen;
    box.append(dragSection(h("div", { class: "ph ph--archive" },
      h("button", { class: "ph-name", type: "button", "aria-expanded": String(open), onClick: () => { archOpen = !archOpen; sb.redraw(); } },
        h("span", { class: "dot dot--sq", style: { background: "var(--tx3)" } }), h("span", { class: "ph-t" }, "Archived")),
      sb.reorder() ? secMove("archive", "Archived") : h("span", { class: "pc" }, String(n))), "archive"));
    if (!open) return;
    if (sweep) box.append(h("button", { class: "sb-more sb-sweep", type: "button", title: "Stopped chats nobody has touched for " + OLD_DAYS + " days. They are hidden, not deleted.", onClick: () => sb.setLayout({ archived: setArchived(sb.layout().archived || [], [...sweepT, ...sweepP], true) }) },
      "Archive " + sweep + " old chat" + (sweep === 1 ? "" : "s") + " (stopped, over " + OLD_DAYS + " days)"));
    box.append(h("p", { class: "sb-rule" }, RULES.chats));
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
