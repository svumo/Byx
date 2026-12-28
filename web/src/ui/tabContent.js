// What the panel's tabs show for one terminal chat (Overview, Files, Browser, Chats): shared by the right-hand panel and by each split window, so a window's
// tabs are the same screens as the panel's. Each instance owns its own persistent Overview state, Files and Browser elements.
// Tab ids stay what they were saved as (context, files, web, terminals) so every chat's saved tab choices and layouts keep working (lib/mux.js reads a saved
// "process" tab, now the end of the Overview, as "context").
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { baseName } from "../lib/group.js";
import { statusDot } from "../components.js";
import { otherChatRow } from "../lib/detailsView.js";
import { createFiles } from "./files.js";
import { localNet } from "../lib/net.js";
import { terminalAction } from "../lib/data.js";
import { createWebView } from "./webview.js";
import { createOverview } from "./overview.js";

/**
 * opts.web: { send, on } (the live browser's socket); opts.onChange: called when a tab's own state changes (redraw). opts.net: where the chat runs (lib/net.js;
 * a chat on a Linked Server: its Files and Stop go there). opts.actions: lib/panelActions.js (compact, carry on, new chat here, copy); none = those buttons do not show.
 */
const SEEN_MS = 2500;

export function createTabContent({ openAttach, useFile, web: webIO, onChange = () => {}, net = localNet, actions = null, refreshAttach, onAgent, now = () => Date.now() } = {}) {
  const web = webIO ? createWebView({ ...webIO, onChange }) : null;          // the live browser's tab: one persistent element, like the Files tab
  const files = createFiles({ useFile, net });          // one persistent element: it keeps its folder and preview while its host redraws
  const overview = createOverview({ openAttach, refreshAttach, actions, net, web, onChange, onAgent });
  let chatNote = { id: "", text: "" }, starting = false;
  // What each pane or window body drew last and when: the Files tab reads its changes again when it comes into view in that body. A body that drew Files
  // within SEEN_MS is still showing it (the panel redraws about once a second); a longer gap means it was away (a split window on its chat, the panel closed).
  const seen = new WeakMap();

  // Chats (was Terminals): the other chats in this folder, running first; the whole row opens the chat (a stopped one resumes, then opens); then New chat in this folder.
  function chatsTab(body, session, td) {
    const others = (td && (td.folder || td.siblings)) || [];
    const open = (t) => { location.hash = "#/sessions/" + encodeURIComponent(t.id); };
    // A stopped chat starts again first, then opens (one press, as before the redesign); a refusal says why and stays here.
    const resume = async (t) => {
      const r = net.remote ? await net.postJson("/api/terminals/resume", { id: t.id }) : await terminalAction("resume", t.id);
      if (!r || r.ok === false) { chatNote = { id: session.id, text: (r && r.error) || "Could not start " + t.name + " again." }; onChange(); return; }
      open(t);
    };
    const box = h("div", { class: "ov" }, h("div", { class: "ov-h" }, h("span", null, "Other chats in this folder"), others.length ? h("span", { class: "ov-h-n" }, String(others.length)) : null));
    if (others.length) box.append(h("div", { class: "ov-list" }, ...others.map((t) => {
      const r = otherChatRow(t);
      const stopped = t.status === "stopped";
      return h("a", { class: "chrow", href: "#/sessions/" + encodeURIComponent(t.id), title: stopped ? "Resume this chat and open it" : null, onClick: (e) => { e.preventDefault(); if (stopped) resume(t); else open(t); } },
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
    const prev = seen.get(body), at = now(); seen.set(body, { tab, at });
    const fresh = !prev || prev.tab !== "files" || at - prev.at > SEEN_MS;
    if (!session) { body.append(h("div", { class: "empty-note" }, "Open a chat to see what it can use and what it is running.")); return; }
    if (tab === "context") overview.render(body, st, session, td);
    else if (tab === "files") { files.show(session.id, { status: session.status, fresh }); body.append(files.el); }
    else if (tab === "web") {
      if (web) { web.show(session.id, st.conn); body.append(web.el); } else body.append(h("div", { class: "empty-note" }, "The live browser is not available here."));
    } else if (tab === "terminals") chatsTab(body, session, td);
  }

  return { renderTab, web, files };
}
