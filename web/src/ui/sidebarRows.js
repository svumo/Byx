// A chat's row in the sidebar (ui/sidebar.js): its status dot, title and when, the button that opens it beside the current chat, and the
// box that archives it (or restores it). Earlier and archived chats use the same archive box. A chat on a Linked Server (s.loc, lib/machines.js remoteRows) carries
// a location tag in place of the time (only "needs you" still shows), is dimmed while its Server is not connected (the tag says why), and has no archive
// box (archiving is this computer's).
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { isMulti, allIds as muxAll } from "../lib/mux.js";
import { termKey, setArchived } from "../lib/archive.js";
import { statusOf, sessionTitle, relTime, statusWord } from "../lib/group.js";
import { chatDot } from "../lib/projColor.js";
import { isTermId } from "../lib/termData.js";
import { setDragChat } from "../lib/dragChat.js";
import { locTag } from "./remoteChat.js";
import { openProjectPicker } from "./projectPicker.js";

/** Chats' one list: the machine tag is the server icon alone, its name in the tooltip, so the title keeps the room (build choice). */
const oneTag = (loc) => h("span", { class: "loc loc--icon" + (loc.reach ? "" : " loc--off"), title: "On " + loc.name + (loc.reach ? "" : " (not connected)"), "aria-label": "On " + loc.name }, icon("server", 12));

/** sb: the sidebar's state and actions (createSidebar in sidebar.js): store, layout(), setLayout, openBeside and setChatProject are used here. */
export function createSidebarRows(sb) {
  // The little box on a row that puts the chat away (or brings it back). Inside a link, so it must not follow it.
  const archBtn = (keys, on, what) => h("button", { class: "srow-x", type: "button", title: (on ? "Archive " : "Restore ") + what, "aria-label": (on ? "Archive " : "Restore ") + what,
    onClick: (e) => { e.preventDefault(); e.stopPropagation(); sb.setLayout({ archived: setArchived(sb.layout().archived || [], keys, on) }); } }, icon(on ? "archive" : "undo", 14));

  /** opts.square: draw the project square in that colour in place of the status dot (the Chats by recent rows, spec 5.6.2). opts.inServer: the row sits in its
   *  Server's group in Chats, whose head names the Server, so the row has no location tag. opts.oneList: Chats' one list, where a Server's row
   *  carries both its machine tag and its time. */
  function sessionRow(s, route, opts = {}) {
    const on = route.dest === "sessions" && route.id === s.id, st = statusOf(s), w = statusWord(st);
    const loc = s.loc || null;
    // in its Server's group (Chats) a row says what that Server's own Chats says (running, needs you, else how long ago); elsewhere the location tag stands in for it
    const meta = loc && !opts.inServer && !opts.oneList && !(loc.reach && st === "needs") ? "" : w ? w.word : relTime(s.lastAt || s.started);
    const mx = sb.store.get().mux, inSplit = isMulti(mx) && muxAll(mx).includes(s.id);
    // dragged into the split view: onto a window's tab row it becomes a tab there, onto a side of a window it opens there (ui/mux.js)
    const row = h("a", { class: "srow" + (opts.square ? " srow--rec" : "") + (on ? " on" : "") + (inSplit ? " srow--split" : "") + (st === "ready" ? " srow--ready" : "") + (loc && !loc.reach ? " srow--dim" : ""), title: loc ? sessionTitle(s) + " · on " + loc.name + (loc.reach ? "" : " (last copy, read only)") : st === "ready" ? sessionTitle(s) + ": finished, waiting for you to view it" : null, href: "#/sessions/" + encodeURIComponent(s.id), "aria-current": on ? "page" : null, draggable: "true",
      onDragstart: (e) => { e.stopPropagation(); setDragChat(s.id); try { e.dataTransfer.setData("application/x-byx-chat", s.id); e.dataTransfer.effectAllowed = "copyMove"; } catch { /* ignore */ } },
      onDragend: () => setDragChat("") },
      opts.square ? h("span", { class: "psq", "aria-hidden": "true", style: { background: opts.square } }) : chatDot(st, s), h("span", { class: "srow-t" }, sessionTitle(s)), loc && !opts.inServer ? (opts.oneList ? oneTag(loc) : locTag(loc)) : null, meta === "" ? null : h("span", { class: "srow-m" + (w ? " " + w.cls : "") }, meta),
      inSplit ? null : h("button", { class: "srow-x srow-split", type: "button", title: "Open beside the current chat", "aria-label": "Open " + sessionTitle(s) + " beside the current chat", onClick: (e) => { e.preventDefault(); e.stopPropagation(); sb.openBeside(s.id); } }, icon("layout", 14)),
      st === "running" || st === "needs" || loc ? null : sb.archBtn([termKey(s.id)], true, sessionTitle(s)));
    // right click (or the context-menu key) on a terminal chat: put it in another project, from a small searchable list of projects with their colours
    // On a touch screen a long press does the same (iOS Safari never sends contextmenu for a link), and the tap that ends it does not open the chat.
    if (sb.setChatProject && isTermId(s.id)) {
      const pick = (at) => openProjectPicker({ at, projects: sb.store.get().projects || [], current: s.project || "", title: "Move \u201c" + sessionTitle(s) + "\u201d to", onPick: (name) => sb.setChatProject(s.id, name) });
      let hold = 0, held = 0;
      row.addEventListener("contextmenu", (e) => {
        e.preventDefault(); if (held && Date.now() - held < 800) return;      // the long press below already opened it
        const r = row.getBoundingClientRect(); pick(e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : { x: r.left + 16, y: r.bottom });
      });
      const stopHold = () => { clearTimeout(hold); hold = 0; };
      row.addEventListener("touchstart", (e) => {
        if (e.touches.length !== 1) return stopHold();
        const t = e.touches[0], at = { x: t.clientX, y: t.clientY };
        stopHold(); hold = setTimeout(() => { hold = 0; held = Date.now(); pick(at); }, 550);
      }, { passive: true });
      row.addEventListener("touchmove", stopHold, { passive: true });
      row.addEventListener("touchend", (e) => { stopHold(); if (held && Date.now() - held < 2000) { e.preventDefault(); held = 0; } });
      row.addEventListener("touchcancel", stopHold, { passive: true });
    }
    return row;
  }
  return { archBtn, sessionRow };
}
