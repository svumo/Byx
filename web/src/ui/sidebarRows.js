// A chat's row in the sidebar (ui/sidebar.js): its status dot, title and when, the button that opens it beside the current chat, and the
// box that archives it (or restores it). Earlier and archived chats use the same archive box. A chat on a Linked Server (s.loc, lib/machines.js remoteRows) carries
// a location tag in place of the time (only "needs you" still shows), is dimmed while its Server is not connected (the tag says why), and has no archive
// box (archiving is this computer's).
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { isMulti, allIds as muxAll, previewOf, chatOf } from "../lib/mux.js";
import { rowSub } from "../lib/chatList.js";
import { termKey, setArchived } from "../lib/archive.js";
import { isPinned } from "../lib/pins.js";
import { statusOf, sessionTitle, relTime, statusWord, chatName, renameChat, sessionProject } from "../lib/group.js";
import { menu, modal, button } from "../components.js";
import { markPreview, dropPreview } from "../lib/preview.js";
import { chatDot } from "../lib/projColor.js";
import { isTermId } from "../lib/termData.js";
import { folderIssue } from "../lib/newChatModels.js";
import { setDragChat } from "../lib/dragChat.js";
import { locTag } from "./remoteChat.js";
import { SIDE_MAX, splitWork, agentQuery } from "../lib/agents.js";
import { openProjectPicker } from "./projectPicker.js";
import { readSpaces, addSpace, moveChat, spaceOf, chatKey, SPACE_NAME_MAX } from "../lib/spaces.js";

/** Chats' one list: the machine tag is the server icon alone, its name in the tooltip, so the title keeps the room (build choice). */
const oneTag = (loc) => h("span", { class: "loc loc--icon" + (loc.reach ? "" : " loc--off"), title: "On " + loc.name + (loc.reach ? "" : " (not connected)"), "aria-label": "On " + loc.name }, icon("server", 12));

/** Does el show the keyboard's focus (:focus-visible)? */
const byKeyboard = (el) => { try { return !!el && el.matches(":focus-visible"); } catch { return false; } };

/** sb: the sidebar's state and actions (createSidebar in sidebar.js): store, layout(), setLayout, pinChat, openBeside and setChatProject are used here. */
export function createSidebarRows(sb) {
  // Archiving a chat also unpins it, in the same save ("t:<id>" in the archive list is "<id>" in the pins). Restoring does not pin it again.
  const archive = (keys, on) => {
    const patch = { archived: setArchived(sb.layout().archived || [], keys, on) };
    const pins = sb.layout().pinned || [], left = on ? pins.filter((id) => !keys.includes(termKey(id))) : pins;
    if (left.length !== pins.length) patch.pinned = left;
    sb.setLayout(patch);
  };
  // The little box on a row that puts the chat away (or brings it back). Inside a link, so it must not follow it.
  const archBtn = (keys, on, what) => h("button", { class: "srow-x", type: "button", title: (on ? "Archive " : "Restore ") + what, "aria-label": (on ? "Archive " : "Restore ") + what,
    onClick: (e) => { e.preventDefault(); e.stopPropagation(); archive(keys, on); } }, icon(on ? "archive" : "undo", 14));

  // The sub-agents of a running chat, indented under its row: up to 3 by name, more than that as one line that unfolds. Jobs are not listed here.
  const unfoldedAgents = new Set();
  function withAgents(row, s, route) {
    const list = splitWork(s.work).agents.filter((a) => a.canOpen);
    if (!list.length) return row;
    const links = list.map((a) => h("a", { class: "sagent" + (route.id === s.id && route.agent === a.id ? " on" : ""), href: "#/sessions/" + encodeURIComponent(s.id) + agentQuery(a.id), title: a.name }, h("span", { class: "dot dot--running", "aria-hidden": "true" }), h("span", { class: "sagent-t" }, a.name)));
    const box = h("div", { class: "sagents" });
    if (list.length > SIDE_MAX) {
      const inner = h("div", { class: "sagents-in", hidden: !unfoldedAgents.has(s.id) }, ...links);
      const fold = h("button", { class: "sagent sagent-fold", type: "button", "aria-expanded": String(unfoldedAgents.has(s.id)), onClick: () => { const open = inner.hidden; inner.hidden = !open; fold.setAttribute("aria-expanded", String(open)); if (open) unfoldedAgents.add(s.id); else unfoldedAgents.delete(s.id); } }, list.length + " sub-agents");
      box.append(fold, inner);
    } else box.append(...links);
    const both = document.createDocumentFragment(); both.append(row, box); return both;
  }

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
    const row = h("a", { "data-chat": chatKey(s), class: "srow" + (opts.square ? " srow--rec" : "") + (on ? " on" : "") + (inSplit ? " srow--split" : "") + (st === "ready" ? " srow--ready" : "") + (loc && !loc.reach ? " srow--dim" : ""), title: loc ? sessionTitle(s) + " · on " + loc.name + (loc.reach ? "" : " (last copy, read only)") : st === "ready" ? sessionTitle(s) + ": finished, waiting for you to view it" : null, href: "#/sessions/" + encodeURIComponent(s.id), "aria-current": on ? "page" : null, draggable: "true",
      onDragstart: (e) => { e.stopPropagation(); setDragChat(s.id); try { e.dataTransfer.setData("application/x-byx-chat", s.id); e.dataTransfer.effectAllowed = "copyMove"; } catch { /* ignore */ } },
      onDragend: () => setDragChat("") },
      opts.square ? h("span", { class: "psq", "aria-hidden": "true", style: { background: opts.square } }) : chatDot(st, s), h("span", { class: "srow-t" }, sessionTitle(s)), loc && !opts.inServer ? (opts.oneList ? oneTag(loc) : locTag(loc)) : null, meta === "" ? null : h("span", { class: "srow-m" + (w ? " " + w.cls : "") }, meta),
      inSplit ? null : h("button", { class: "srow-x srow-split", type: "button", title: "Open beside the current chat", "aria-label": "Open " + sessionTitle(s) + " beside the current chat", onClick: (e) => { e.preventDefault(); e.stopPropagation(); sb.openBeside(s.id); } }, icon("layout", 14)),
      st === "running" || st === "needs" || loc ? null : sb.archBtn([termKey(s.id)], true, sessionTitle(s)));
    wire(row, s, { loc, inSplit, st });
    return withAgents(row, s, route);
  }
  /** What every chat row does (sessionRow and listRow): one click previews, a double click keeps, right click or a long press opens its menu. */
  function wire(row, s, { loc, inSplit, st }) {
    // One click opens it in preview (lib/preview.js; the next one click replaces it), a double click keeps it. Ctrl or Shift click is the browser's own.
    row.addEventListener("click", (e) => { if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || (e.target && e.target.closest && e.target.closest(".srow-x"))) return; markPreview(s.id); });
    row.addEventListener("dblclick", (e) => { if (e.target && e.target.closest && e.target.closest(".srow-x")) return; e.preventDefault(); dropPreview(); if (sb.keepChat) sb.keepChat(s.id); });
    // Right click (or the context-menu key, or a long press on a touch screen: iOS Safari never sends contextmenu for a link, and the tap that ends it does not open the chat)
    const pick = (at) => chatMenu(row, s, at, { loc, inSplit, st });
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
  /**
   * A row of the chat list (the redesign's Running / Needs you / Recent groups): the status dot in the project's colour, two lines (the title; the project, the
   * status and what runs: "demo · Running · 1 sub-agent", lib/chatList.js rowSub, then "in a tab" while the chat is open in a tab), and the time. Archive and
   * the rest are in its menu (right click, a long press, or the ... button). opts.project: the project's name ("" for none).
   */
  function listRow(s, route, opts = {}) {
    const on = route.dest === "sessions" && route.id === s.id, st = statusOf(s), loc = s.loc || null;
    const mx = sb.store.get().mux, inTab = muxAll(mx).some((c) => chatOf(c) === s.id), inSplit = isMulti(mx) && inTab;      // inTab: open in a tab, also the only one
    const subCls = st === "running" ? " run" : st === "needs" ? " needs" : st === "failed" ? " failed" : st === "ready" ? " ready" : "";
    const more = h("button", { class: "srow-x srow-more", type: "button", "aria-haspopup": "menu", title: "More: archive, rename, move", "aria-label": "More for " + sessionTitle(s),
      "aria-expanded": "false",
      onClick: (e) => { e.preventDefault(); e.stopPropagation(); const r = more.getBoundingClientRect(); more.setAttribute("aria-expanded", "true"); chatMenu(more, s, { x: r.left, y: r.bottom }, { loc, inSplit, st, onClose: () => more.setAttribute("aria-expanded", "false") }); } }, icon("dots", 16));      // shown while its menu is open (sidebar.css)
    const pinned = isPinned(sb.layout().pinned, chatKey(s)), pinWords = (pinned ? "Unpin " : "Pin ") + sessionTitle(s);
    const pin = h("button", { class: "srow-x srow-pin" + (pinned ? " on" : ""), type: "button", title: pinWords, "aria-label": pinWords,
      onClick: (e) => { e.preventDefault(); e.stopPropagation(); sb.pinChat(s, !pinned, byKeyboard(pin) ? pin : null); } }, icon("pin", 16));      // with a mouse it shows on hover, on touch always (sidebar.css)
    const row = h("a", { "data-chat": chatKey(s), class: "srow srow--two" + (on ? " on" : "") + (inSplit ? " srow--split" : "") + (st === "ready" ? " srow--ready" : "") + (loc && !loc.reach ? " srow--dim" : ""), href: "#/sessions/" + encodeURIComponent(s.id), "aria-current": on ? "page" : null, draggable: "true",
      title: loc ? sessionTitle(s) + " · on " + loc.name + (loc.reach ? "" : " (last copy, read only)") : null,
      onDragstart: (e) => { e.stopPropagation(); setDragChat(s.id); try { e.dataTransfer.setData("application/x-byx-chat", s.id); e.dataTransfer.effectAllowed = "copyMove"; } catch { /* ignore */ } },
      onDragend: () => setDragChat("") },
      chatDot(st, s),
      h("span", { class: "srow-t" }, sessionTitle(s)), h("span", { class: "srow-sub" + subCls }, rowSub(s, opts.project || "") + (inTab ? " · in a tab" : "")),      // open in the split view: said in words (a tab icon by the title read like an "add to a tab" button)
      h("span", { class: "srow-ic" }, loc ? oneTag(loc) : null, pinned ? h("span", { class: "srow-pinned", "aria-hidden": "true" }, icon("pin", 14)) : null),
      h("span", { class: "srow-m" }, relTime(s.lastAt || s.started)),
      pin, more);      // a grid (sidebar.css): the dot, the title over the second line, the icons, the time, the ... button
    wire(row, s, { loc, inSplit, st });
    return withAgents(row, s, route);
  }
  /** A chat's menu: New chat, Open beside, Keep, Rename, Move to project, Move to space, Archive (or Restore), Copy session id. */
  function chatMenu(anchor, s, at, { loc, inSplit, st, onClose }) {
    const store = sb.store.get(), r = store.route || {}, cur = r.dest === "sessions" ? r.id : "", inPreview = previewOf(store.mux, cur) === s.id;
    const key = termKey(s.id), archived = (sb.layout().archived || []).includes(key), busy = st === "running" || st === "needs";
    const sid = s.sid || s.id;
    // New chat: in this chat's project folder and in its Space when it has one. A chat that is in no listed project (under Other folders, an Earlier chat) keeps its own folder when the server would start a chat there (folderIssue), else it starts in the default folder.
    // A chat on a Linked Server starts on that Server, in its project of that name (its folders are its own).
    const projects = store.projects || [], here = s.loc ? null : sessionProject(s, projects), own = !s.loc && s.cwd && !folderIssue(s.cwd, projects) ? s.cwd : "";
    const folder = s.loc ? s.project || "" : here && here.path ? here.path : own, inSpace = spaceOf(sb.layout().spaces || [], chatKey(s));
    const pinned = isPinned(sb.layout().pinned, chatKey(s));
    menu(anchor, [
      { label: "New chat", value: "new" },
      { label: "Open beside", value: "beside", disabled: inSplit || cur === s.id, hint: inSplit ? "Already open" : cur === s.id ? "On screen" : "" },
      { label: "Keep", value: "keep", disabled: !inPreview, hint: inPreview ? "stop the preview" : "Kept" },
      pinned ? { label: "Unpin", value: "unpin" } : { label: "Pin", value: "pin" },
      { label: "Rename", value: "rename" },
      { label: "Move to project", value: "project", disabled: !(sb.setChatProject && isTermId(s.id)), hint: sb.setChatProject && isTermId(s.id) ? "\u25b8" : "On its machine" },
      { label: "Move to space", value: "space", hint: "\u25b8" },
      archived ? { label: "Restore", value: "restore" } : { label: "Archive", value: "archive", disabled: busy || !!loc, hint: busy ? "Still working" : loc ? "On its machine" : "" },
      { label: "Copy session id", value: "copy", hint: s.sid ? "" : "this chat's id" },
    ], (it) => {
      if (it.value === "new") sb.newChat(folder, { ...(inSpace ? { space: inSpace } : {}), ...(s.loc ? { on: s.loc.id } : {}) });
      else if (it.value === "beside") sb.openBeside(s.id);
      else if (it.value === "keep") sb.keepChat && sb.keepChat(s.id);
      else if (it.value === "pin" || it.value === "unpin") sb.pinChat(s, it.value === "pin", byKeyboard(anchor) ? anchor : null);      // the menu gave the focus back to its anchor
      else if (it.value === "rename") renameAsk(s);
      else if (it.value === "project") openProjectPicker({ at, projects: store.projects || [], current: s.project || "", title: "Move \u201c" + sessionTitle(s) + "\u201d to", onPick: (name) => sb.setChatProject(s.id, name), onCreate: sb.createProject });
      else if (it.value === "space") spaceAsk(anchor, s, at);
      else if (it.value === "archive" || it.value === "restore") archive([key], it.value === "archive");
      else if (it.value === "copy") { try { navigator.clipboard.writeText(sid).catch(() => {}); } catch { /* no clipboard */ } }
    }, { at, onClose });
  }
  /** "Move to space": the spaces, No space, New space. A Linked Server's chat too: the choice is saved on this engine only. */
  function spaceAsk(anchor, s, at) {
    const saved = () => sb.layout().spaces || [], key = chatKey(s), cur = spaceOf(saved(), key);
    const move = (entries, id) => sb.setLayout({ spaces: moveChat(entries, key, id) });
    menu(anchor, [{ title: "Move to space" }, ...readSpaces(saved()).spaces.map((x) => ({ label: x.name, value: "s:" + x.id, check: x.id === cur })),
      { label: "No space", value: "none", check: !cur }, { label: "New space", value: "new" }], (it) => {
      if (it.value === "new") askSpaceName("New space", "", (name) => { const r = addSpace(saved(), name); if (r.id) move(r.entries, r.id); });
      else move(saved(), it.value === "none" ? "" : it.value.slice(2));
    }, { at });
  }
  /** The small name box for a new or renamed space (a space's Rename in ui/sidebarSpaces.js uses it too). */
  function askSpaceName(title, value, onSave) {
    const input = h("input", { class: "ft-in", type: "text", value, maxlength: String(SPACE_NAME_MAX), "aria-label": "Space name", placeholder: "Space name" });
    const go = () => { if (!input.value.trim()) return input.focus(); dlg.close(); onSave(input.value); };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); go(); } });
    const dlg = modal({ title, body: h("div", { class: "ft-ask" }, input), foot: [button("Cancel", { onClick: () => dlg.close() }), button("Save", { variant: "primary", onClick: go })] });
    setTimeout(() => { input.focus(); input.select(); }, 0);
  }
  function renameAsk(s) {
    const own = s.name || sessionTitle({ ...s, id: "" });
    const input = h("input", { class: "ft-in", type: "text", value: chatName(s.id) || own, maxlength: "120", "aria-label": "Chat name", placeholder: own });
    const go = () => { dlg.close(); sb.setLayout({ names: renameChat(sb.layout().names, s.id, input.value.trim() === own ? "" : input.value) }); };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); go(); } });
    const dlg = modal({ title: "Rename chat", body: h("div", { class: "ft-ask" }, input, h("p", { class: "ft-hint" }, "Empty puts back its own name.")), foot: [button("Cancel", { onClick: () => dlg.close() }), button("Save", { variant: "primary", onClick: go })] });
    setTimeout(() => { input.focus(); input.select(); }, 0);
  }
  return { archBtn, sessionRow, listRow, askSpaceName };
}
