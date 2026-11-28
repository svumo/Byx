// What the panel's tabs show for one terminal chat (Context, Files, Browser, Process, Terminals): shared by the right-hand panel and by each multiplexer window,
// so a window's tabs are the same screens as the panel's. Each instance owns its own persistent Files and Browser elements.
import { h, clear } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { baseName, duration, sessionProject, accountColor } from "../lib/group.js";
import { resolveView, chatAliases } from "../lib/ticks.js";
import { modeLabel } from "../lib/termControls.js";
import { statusInfo } from "../lib/termData.js";
import { attachOffered } from "../lib/termPanel.js";
import { usageView } from "../lib/termSpend.js";
import { meter, armedButton } from "../components.js";
import { terminalAction, forgetSynced } from "../lib/data.js";
import { transportMode } from "../lib/transport.js";
import { createFiles } from "./files.js";
import { createWebView } from "./webview.js";
import { accountKind, toolFull } from "../lib/accounts.js";

/** opts.web: { send, on } (the live browser's socket); opts.onChange: called when the browser tab's own state changes. */
export function createTabContent({ openAttach, useFile, web: webIO, onChange = () => {} } = {}) {
  const web = webIO ? createWebView({ ...webIO, onChange }) : null;          // the live browser's tab: one persistent element, like the Files tab
  const files = createFiles({ useFile });          // one persistent element: it keeps its folder and preview while its host redraws
  const section = (title, icn, color, empty) => h("section", { class: "psec" },
    h("div", { class: "psec-h" }, h("span", { class: "psec-i", style: { color } }, icon(icn, 15)), h("span", { class: "sec-title" }, title)),
    h("div", { class: "empty-note" }, empty));
  // Terminate: ONE persistent section. The panel redraws every second and clears its panes, so a fresh button each time would lose its armed state before the second click.
  const killNote = h("div", { class: "empty-note" }), killBox = h("div", { class: "kill-box" }), killSec = h("section", { class: "psec psec--kill" }, h("div", { class: "psec-h" }, h("span", { class: "sec-title" }, "Session")), killBox, killNote);
  let killFor = "", killAlive = null;
  function killSection(session) {
    const alive = session.alive !== false;
    if (killFor !== session.id || killAlive !== alive) {         // rebuilt only when the chat or its running state changes
      killFor = session.id; killAlive = alive; clear(killBox);
      killNote.textContent = alive ? "Ends the terminal process for this chat. The chat stays in the sidebar and can be resumed." : "This session is not running.";
      if (alive) killBox.append(armedButton({ label: "Terminate session", confirmLabel: "Click again to terminate", onConfirm: async () => {
        const id = session.id, r = await terminalAction("kill", id);
        if (killFor === id && !(r && r.ok)) killNote.textContent = (r && r.error) || "Could not terminate this session.";
      } }));
      // Byx Desktop with Sync: the copy of this chat on the Linked Servers goes too (a tombstone on each; sync-desktop.js forget). Asked, never automatic.
      if (transportMode() === "desktop") killBox.append(armedButton({ label: "Delete synced copies", confirmLabel: "Click again to delete them on your Servers", onConfirm: async () => {
        const id = session.id, r = await forgetSynced(id);
        if (killFor === id) killNote.textContent = r && r.ok ? (r.deleting ? "Deleting the copy on " + r.deleting + " Server" + (r.deleting === 1 ? "" : "s") + ". This chat is not synced again." : "No Server has a copy. This chat is not synced again.") : (r && r.error) || "Could not delete the synced copies.";
      } }));
    }
    return killSec;
  }
  const kv = (k, v, mono) => h("div", { class: "kv" }, h("span", null, k), h("b", { class: mono ? "mono" : null }, v || "none"));

  // Usage and cost of this chat: the context window, the tokens the whole session used, and what they would cost at API list prices (local estimate from the chat's own transcript; the numbers come with the chat: v2/term-spend.js).
  function usageSection(st, session, acc) {
    const ts = st.termStats, v = usageView(ts ? ts.stats : null, { id: session.id, statsFor: ts ? ts.id : "" });
    const sec = h("section", { class: "psec psec-use" }, h("div", { class: "psec-h" }, h("span", { class: "sec-title" }, "Usage and cost")));
    if (v.state === "loading") { sec.append(h("div", { class: "empty-note" }, "Loading this chat's usage…")); return sec; }
    if (v.context) sec.append(h("div", { class: "kv" }, h("span", null, "Context"), h("b", { class: "use-ctx" }, meter(v.context.pct, { small: true }), h("span", null, v.context.text))));
    if (v.cost) sec.append(h("div", { class: "kv" }, h("span", null, "Cost"), h("b", { title: v.cost.title, class: "use-cost" }, v.cost.text)));
    if (v.tokens != null) sec.append(h("div", { class: "kv" }, h("span", null, "Tokens used"), h("b", null, v.tokens)));
    for (const r of v.rows) sec.append(h("div", { class: "kv kv--sub" }, h("span", null, r.label), h("b", null, r.value)));
    if (v.models.length) { sec.append(h("div", { class: "use-sub" }, "By model")); for (const m of v.models) sec.append(h("div", { class: "kv kv--sub" }, h("span", null, m.label), h("b", null, m.value))); }
    for (const t of v.notes) sec.append(h("div", { class: "empty-note use-note" }, t));
    return sec;
  }

  // What one tab shows, drawn into `body`. session: a terminal chat as termAsSession() makes it. td: { siblings } from termPanel.js terminalPanelData().
  function renderTab(tab, body, st, session, td) {
    if (!session) { body.append(h("div", { class: "empty-note" }, "Open a chat to see what it can use and what it is running.")); return; }
    const proj = sessionProject(session, st.projects), acct = { acc: session.acc || "" };           // the terminal's own account (termAsSession)
    if (tab === "context") {
      body.append(h("section", { class: "psec" }, h("div", { class: "psec-h" }, h("span", { class: "sec-title" }, "This chat")),
        kv("Folder", baseName(session.cwd) || "Home"), kv("Path", session.cwd, true), proj ? kv("Project", proj.name + (proj.branch ? " · " + proj.branch : "")) : null,
        kv("Model", session.model), kv("Mode", modeLabel(session.mode)),
        h("div", { class: "kv" }, h("span", null, "Account"), h("b", null, h("span", { class: "dot", style: { background: accountColor(acct.acc), marginRight: "6px" } }), acct.acc || "unknown")),
        kv("PID", session.pid && session.alive !== false ? String(session.pid) : "not running", true)));      // the terminal's process id (also on the Process tab)
      body.append(usageSection(st, session, acct.acc));
      // What this chat has, from the attach model (closest level wins), with the picker one click away. A terminal chat can tick things too (saved under chat:<id>).
      const rows = resolveView(st.attach, { project: proj ? proj.name : null, chats: chatAliases(session) }).filter((r) => r.state !== "excluded");
      const canAttach = attachOffered(session) && openAttach;
      const attached = (type, title, icn, color, empty) => {
        const mine = rows.filter((r) => r.type === type);
        const sec = h("section", { class: "psec" }, h("div", { class: "psec-h" }, h("span", { class: "psec-i", style: { color } }, icon(icn, 15)), h("span", { class: "sec-title" }, title), h("span", { class: "grow" }),
          canAttach ? h("button", { class: "linkbtn", type: "button", onClick: () => openAttach(session, type) }, "+ Attach") : null));
        if (!mine.length) sec.append(h("div", { class: "empty-note" }, empty));
        for (const r of mine) sec.append(h("div", { class: "pk-line" }, h("span", { class: "dot", style: { background: color } }), h("span", { class: "pk-line-t" }, r.id), h("small", null, r.state === "inherited" ? (r.source === "everywhere" ? "everywhere" : r.source.replace(/^project:/, "")) : "this chat")));
        return sec;
      };
      body.append(attached("skill", "Skills", "bolt", "var(--skill)", "None attached."));
      body.append(section("Projects", "folder", "var(--proj)", proj ? proj.name + " is the project of this chat." : "This folder is not a saved project."));
    } else if (tab === "files") {
      files.show(session.id); body.append(files.el);
    } else if (tab === "web") {
      if (web) { web.show(session.id, st.conn); body.append(web.el); } else body.append(h("div", { class: "empty-note" }, "The live browser is not available here."));
    } else if (tab === "process") {
      const status = session.alive === false ? "Stopped" : statusInfo(session.status).label;
      body.append(h("section", { class: "psec" }, h("div", { class: "psec-h" }, h("span", { class: "sec-title" }, "Process")),
        kv("PID", session.pid ? String(session.pid) : "", true), kv("Status", status),
        kv("Started", session.started ? new Date(session.started).toLocaleTimeString() : ""), kv("Up for", session.started ? duration(Date.now() - session.started) : ""),
        kv("Kind", toolFull(accountKind(session.account || "")) + " terminal")),
        killSection(session));
    } else if (tab === "terminals") {
      // This chat's own process first, then the other live terminals in the same folder (what else is running there).
      const line = (t, me) => h("div", { class: "pk-line" }, h("span", { class: "dot dot--" + statusInfo(t.status).dot }), h("span", { class: "pk-line-t" }, (me ? "This chat" : t.name) + (t.account ? " · " + t.account : "")), h("small", { class: "mono" }, t.pid ? "pid " + t.pid : "no process"));
      body.append(h("section", { class: "psec" }, h("div", { class: "psec-h" }, h("span", { class: "sec-title" }, "In this folder")),
        line({ name: session.name, status: session.status, account: session.account, pid: session.pid }, true),
        ...((td && td.siblings) || []).map((t) => h("a", { class: "pk-line pk-link", href: "#/sessions/" + encodeURIComponent(t.id) }, h("span", { class: "dot dot--" + statusInfo(t.status).dot }), h("span", { class: "pk-line-t" }, t.name + (t.account ? " · " + t.account : "")), h("small", { class: "mono" }, t.pid ? "pid " + t.pid : "no process"))),
        td && td.siblings && td.siblings.length ? null : h("div", { class: "empty-note" }, "No other terminal is running in " + (baseName(session.cwd) || "this folder") + ".")));
    }
  }

  return { renderTab, web, files };
}
