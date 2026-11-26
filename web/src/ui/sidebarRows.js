// A chat's row in the sidebar (ui/sidebar.js): its status dot, title and when, the button that opens it beside the current chat, and the
// box that archives it (or restores it). Earlier and archived chats use the same archive box.
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { isMulti, allIds as muxAll } from "../lib/mux.js";
import { termKey, setArchived } from "../lib/archive.js";
import { statusOf, sessionTitle, relTime } from "../lib/group.js";
import { chatDot } from "../lib/projColor.js";
import { setDragChat } from "../lib/dragChat.js";

/** sb: the sidebar's state and actions (createSidebar in sidebar.js): store, layout(), setLayout and openBeside are used here. */
export function createSidebarRows(sb) {
  // The little box on a row that puts the chat away (or brings it back). Inside a link, so it must not follow it.
  const archBtn = (keys, on, what) => h("button", { class: "srow-x", type: "button", title: (on ? "Archive " : "Restore ") + what, "aria-label": (on ? "Archive " : "Restore ") + what,
    onClick: (e) => { e.preventDefault(); e.stopPropagation(); sb.setLayout({ archived: setArchived(sb.layout().archived || [], keys, on) }); } }, icon(on ? "archive" : "undo", 14));

  function sessionRow(s, route) {
    const on = route.dest === "sessions" && route.id === s.id, st = statusOf(s);
    const meta = st === "running" ? "running" : st === "needs" ? "needs you" : st === "ready" ? "ready" : st === "failed" ? "failed" : relTime(s.lastAt || s.started);
    const mx = sb.store.get().mux, inSplit = isMulti(mx) && muxAll(mx).includes(s.id);
    // dragged into the split view: onto a window's tab row it becomes a tab there, onto a side of a window it opens there (ui/mux.js)
    return h("a", { class: "srow" + (on ? " on" : "") + (inSplit ? " srow--split" : "") + (st === "ready" ? " srow--ready" : ""), title: st === "ready" ? sessionTitle(s) + ": finished, waiting for you to view it" : null, href: "#/sessions/" + encodeURIComponent(s.id), "aria-current": on ? "page" : null, draggable: "true",
      onDragstart: (e) => { e.stopPropagation(); setDragChat(s.id); try { e.dataTransfer.setData("application/x-byx-chat", s.id); e.dataTransfer.effectAllowed = "copyMove"; } catch { /* ignore */ } },
      onDragend: () => setDragChat("") },
      chatDot(st, s.cwd), h("span", { class: "srow-t" }, sessionTitle(s)), h("span", { class: "srow-m" + (st === "running" ? " run" : st === "needs" ? " needs" : st === "ready" ? " ready" : st === "failed" ? " failed" : "") }, meta),
      inSplit ? null : h("button", { class: "srow-x srow-split", type: "button", title: "Open beside the current chat", "aria-label": "Open " + sessionTitle(s) + " beside the current chat", onClick: (e) => { e.preventDefault(); e.stopPropagation(); sb.openBeside(s.id); } }, icon("layout", 14)),
      st === "running" || st === "needs" ? null : sb.archBtn([termKey(s.id)], true, sessionTitle(s)));
  }
  return { archBtn, sessionRow };
}
