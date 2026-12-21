// What the panel's tabs show for one terminal chat (Overview, Files, Browser, Chats): shared by the right-hand panel and by each split window, so a window's
// tabs are the same screens as the panel's. Each instance owns its own persistent Overview state, Files and Browser elements.
// Tab ids stay what they were saved as (context, files, web, terminals) so every chat's saved tab choices and layouts keep working; "process" (now the end of
// the Overview) draws the Overview for a layout saved before.
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { baseName } from "../lib/group.js";
import { statusDot } from "../components.js";
import { otherChatRow } from "../lib/detailsView.js";
import { createFiles } from "./files.js";
import { localNet } from "../lib/net.js";
import { createWebView } from "./webview.js";
import { createOverview } from "./overview.js";

/**
 * opts.web: { send, on } (the live browser's socket); opts.onChange: called when a tab's own state changes (redraw). opts.net: where the chat runs (lib/net.js;
 * a chat on a Linked Server: its Files and Stop go there). opts.actions: lib/panelActions.js (compact, carry on, new chat here, copy); none = those buttons do not show.
 */
export function createTabContent({ openAttach, useFile, web: webIO, onChange = () => {}, net = localNet, actions = null, refreshAttach } = {}) {
  const web = webIO ? createWebView({ ...webIO, onChange }) : null;          // the live browser's tab: one persistent element, like the Files tab
  const files = createFiles({ useFile, net });          // one persistent element: it keeps its folder and preview while its host redraws
  const overview = createOverview({ openAttach, refreshAttach, actions, net, web, onChange });
  let chatNote = { id: "", text: "" }, starting = false, lastTab = "";      // lastTab: the tab drawn last (the Files tab reads its changes again when it comes into view)

  // Chats (was Terminals): the other chats in this folder, running first; the whole row opens the chat (a stopped one opens on its Resume); then New chat in this folder.
  function chatsTab(body, session, td) {
    const others = (td && (td.folder || td.siblings)) || [];
    const open = (t) => { location.hash = "#/sessions/" + encodeURIComponent(t.id); };
    const box = h("div", { class: "ov" }, h("div", { class: "ov-h" }, h("span", null, "Other chats in this folder"), others.length ? h("span", { class: "ov-h-n" }, String(others.length)) : null));
    if (others.length) box.append(h("div", { class: "ov-list" }, ...others.map((t) => {
      const r = otherChatRow(t);
      return h("a", { class: "chrow", href: "#/sessions/" + encodeURIComponent(t.id), onClick: (e) => { e.preventDefault(); open(t); } },
        statusDot(r.dot, r.sub), h("span", { class: "chrow-m" }, h("b", null, t.name), h("small", { class: r.tone ? "chrow-s chrow-s--" + r.tone : "chrow-s" }, r.sub)), h("span", { class: "chrow-c" }, icon("chevron", 14)));
    })));
    else box.append(h("div", { class: "empty-note" }, "No other chat in " + (baseName(session.cwd) || "this folder") + "."));
    if (actions && session.cwd) box.append(h("button", { type: "button", class: "btn ov-wide", disabled: starting, onClick: async () => {
      starting = true; chatNote = { id: session.id, text: "" }; onChange();
      const r = await actions.newChat(session);
      starting = false; chatNote = { id: session.id, text: r.ok ? "" : r.error }; onChange();
    } }, icon("plus", 14), starting ? "Starting…" : "New chat in this folder"));
    if (chatNote.id === session.id && chatNote.text) box.append(h("div", { class: "ov-note ov-note--err", role: "status" }, chatNote.text));
    box.append(h("div", { class: "empty-note" }, "Chats that share this folder can see each other's file changes."));
    body.append(box);
  }

  // What one tab shows, drawn into `body`. session: a terminal chat as termAsSession() makes it. td: termPanel.js terminalPanelData().
  function renderTab(tab, body, st, session, td) {
    const was = lastTab; lastTab = tab;
    if (!session) { body.append(h("div", { class: "empty-note" }, "Open a chat to see what it can use and what it is running.")); return; }
    if (tab === "context" || tab === "process") overview.render(body, st, session, td);
    else if (tab === "files") { files.show(session.id, { status: session.status, fresh: was !== "files" }); body.append(files.el); }
    else if (tab === "web") {
      if (web) { web.show(session.id, st.conn); body.append(web.el); } else body.append(h("div", { class: "empty-note" }, "The live browser is not available here."));
    } else if (tab === "terminals") chatsTab(body, session, td);
  }

  return { renderTab, web, files };
}
