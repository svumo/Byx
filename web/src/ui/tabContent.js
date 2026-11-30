// What the panel's tabs show for one terminal chat (Context, Files, Browser, Process, Terminals): shared by the right-hand panel and by each multiplexer window,
// so a window's tabs are the same screens as the panel's. Each instance owns its own persistent Files and Browser elements.
import { h, clear } from "../lib/dom.js";
import { baseName, sessionProject, accountColor } from "../lib/group.js";
import { resolveView, chatAliases, TYPE_LABEL } from "../lib/ticks.js";
import { modeLabel } from "../lib/termControls.js";
import { statusInfo } from "../lib/termData.js";
import { attachOffered, startedText, upFor } from "../lib/termPanel.js";
import { usageView } from "../lib/termSpend.js";
import { meter, armedButton, pill, acct as acctChip, kv as kvList, item, button } from "../components.js";
import { featureOn, gateCtx } from "../lib/features.js";
import { terminalAction, forgetSynced } from "../lib/data.js";
import { transportMode } from "../lib/transport.js";
import { createFiles } from "./files.js";
import { localNet } from "../lib/net.js";
import { createWebView } from "./webview.js";
import { accountKind, toolFull } from "../lib/accounts.js";

/** opts.web: { send, on } (the live browser's socket); opts.onChange: called when the browser tab's own state changes. opts.net: where the chat runs (lib/net.js; a chat on a Linked Server: its Files and Terminate go there). */
export function createTabContent({ openAttach, useFile, web: webIO, onChange = () => {}, net = localNet } = {}) {
  const web = webIO ? createWebView({ ...webIO, onChange }) : null;          // the live browser's tab: one persistent element, like the Files tab
  const files = createFiles({ useFile, net });          // one persistent element: it keeps its folder and preview while its host redraws
  // Terminate: ONE persistent section. The panel redraws every second and clears its panes, so a fresh button each time would lose its armed state before the second click.
  const killNote = h("div", { class: "empty-note" }), killBox = h("div", { class: "kill-box" }), killSec = h("section", { class: "psec psec--kill" }, killBox, killNote);
  let killFor = "", killAlive = null, moreOpen = false;
  function killSection(session) {
    const alive = session.alive !== false;
    if (killFor !== session.id || killAlive !== alive) {         // rebuilt only when the chat or its running state changes
      killFor = session.id; killAlive = alive; clear(killBox);
      killNote.textContent = alive ? "Press twice to confirm. Ends the terminal process for this chat; the chat stays in the sidebar and can be resumed." : "This session is not running.";
      if (alive) killBox.append(armedButton({ label: "Terminate session", confirmLabel: "Click again to terminate", onConfirm: async () => {
        const id = session.id, r = net.remote ? await net.postJson("/api/terminals/kill", { id }) : await terminalAction("kill", id);
        if (killFor === id && !(r && r.ok)) killNote.textContent = (r && r.error) || "Could not terminate this session.";
      } }));
      // Byx Desktop with Sync: the copy of this chat on the Linked Servers goes too (a tombstone on each; sync-desktop.js forget). Asked, never automatic.
      if (transportMode() === "desktop" && !net.remote) killBox.append(armedButton({ label: "Delete synced copies", confirmLabel: "Click again to delete them on your Servers", onConfirm: async () => {
        const id = session.id, r = await forgetSynced(id);
        if (killFor === id) killNote.textContent = r && r.ok ? (r.deleting ? "Deleting the copy on " + r.deleting + " Server" + (r.deleting === 1 ? "" : "s") + ". This chat is not synced again." : "No Server has a copy. This chat is not synced again.") : (r && r.error) || "Could not delete the synced copies.";
      } }));
    }
    return killSec;
  }

  // Usage and cost of this chat: the context window, the tokens the whole session used, and what they would cost at API list prices (local estimate from the chat's own transcript; the numbers come with the chat: v2/term-spend.js).
  // No polled account limit meter here in public Byx (spec 4, 6.3): Byx does not poll usage. What a chat's own transcript carries is shown, with no network call:
  // a Codex chat's rate-limit windows (OpenAI sends them with every reply; src/terminals/transcript/codex.ts), one meter row each under the context row.
  function usageSection(st, session, _acc) {      // _acc: the chat's account, kept for callers; no polled per-account meter is drawn (spec 4)
    const ts = st.termStats, v = usageView(ts ? ts.stats : null, { id: session.id, statsFor: ts ? ts.id : "" });
    const sec = h("section", { class: "psec psec-use" }, h("div", { class: "sec-title" }, "Usage and cost"));
    if (v.state === "loading") { sec.append(h("div", { class: "empty-note" }, "Loading this chat's usage…")); return sec; }
    if (v.context) sec.append(h("div", { class: "meterrow", title: v.context.text }, h("span", null, "Context"), meter(v.context.pct, { label: "Context" }), h("span", { class: "use-ctx" }, v.context.pct + "%")));
    for (const l of v.limits) sec.append(h("div", { class: "meterrow", title: l.title || null }, h("span", null, l.label), meter(l.pct, { label: l.label + " limit" }), h("span", { class: "use-ctx" }, l.text)));
    const pairs = [];
    if (v.context) pairs.push(["In context", v.context.text.replace(/^\d+% · /, "")]);
    if (v.tokens != null) pairs.push(["Tokens used", v.tokens]);
    if (v.cost) pairs.push(["Cost", h("span", { title: v.cost.title, class: "use-cost" }, v.cost.text)]);
    if (pairs.length) sec.append(kvList(pairs));
    // the per-kind token counts and the cost by model stay one click away (today's numbers, folded so the tab reads like the concept)
    if (v.rows.length || v.models.length) {
      const more = h("details", { class: "use-more" }, h("summary", null, "Token breakdown"));
      more.open = moreOpen; more.addEventListener("toggle", () => { moreOpen = more.open; });      // the tab redraws every second: the fold keeps its state
      if (v.rows.length) more.append(h("dl", { class: "kv kv--sub" }, v.rows.flatMap((r) => [h("dt", null, r.label), h("dd", null, r.value)])));
      if (v.models.length) { more.append(h("div", { class: "use-sub" }, "By model")); more.append(h("dl", { class: "kv kv--sub" }, v.models.flatMap((m) => [h("dt", null, m.label), h("dd", null, m.value)]))); }
      sec.append(more);
    }
    for (const t of v.notes) sec.append(h("div", { class: "empty-note use-note" }, t));
    return sec;
  }
  // The chat's state as a status pill (component 3): the words are the chat's own (lib/termData.js statusInfo).
  const statePill = (session) => {
    if (session.alive === false) return pill("idle", "Stopped");
    const s = session.status, k = s === "running" ? "run" : s === "needs_you" ? "need" : s === "failed" || s === "error" ? "err" : "info";
    return pill(k, s === "running" ? "Running" : statusInfo(s).label);
  };
  const muted = (t) => h("span", { class: "muted" }, t);

  // What one tab shows, drawn into `body`. session: a terminal chat as termAsSession() makes it. td: { siblings } from termPanel.js terminalPanelData().
  function renderTab(tab, body, st, session, td) {
    if (!session) { body.append(h("div", { class: "empty-note" }, "Open a chat to see what it can use and what it is running.")); return; }
    const proj = sessionProject(session, st.projects), acct = { acc: session.acc || "" };           // the terminal's own account (termAsSession)
    if (tab === "context") {
      // Session (spec 6.3): status, kind, account, model, mode, folder, started.
      body.append(h("section", { class: "psec" }, h("div", { class: "sec-title" }, "Session"), kvList([
        ["Status", statePill(session)],
        ["Kind", toolFull(accountKind(session.account || ""))],
        ["Account", acct.acc ? acctChip(acct.acc, accountColor(acct.acc)) : muted("unknown")],
        ["Model", session.model || muted("default")],
        ["Mode", modeLabel(session.mode)],
        ["Folder", h("span", { class: "mono", title: session.cwd || null }, session.cwd || "Home")],
        ["Started", startedText(session.started, session.alive !== false ? Date.now() : 0) || muted("not known")],
      ])));
      body.append(usageSection(st, session, acct.acc));
      // Attached: what this chat has, from the attach model (closest level wins), with the picker one click away. A terminal chat can tick things too (saved under chat:<id>).
      const rows = resolveView(st.attach, { project: proj ? proj.name : null, chats: chatAliases(session) }).filter((r) => r.state !== "excluded");
      const canAttach = attachOffered(session) && openAttach;
      const where = (r) => r.state === "inherited" ? (r.source === "everywhere" ? "everywhere" : r.source.replace(/^project:/, "")) : "this chat";
      const listOf = (type) => {
        const mine = rows.filter((r) => r.type === type);
        if (!mine.length) return muted("None attached");
        return h("span", { class: "att-list" }, ...mine.flatMap((r, i) => [i ? ", " : null, h("span", { class: "att-i" }, r.id), " ", muted("(" + where(r) + ")")]).filter((x) => x != null));
      };
      const gate = gateCtx({ features: st.features, mode: st.mode, linked: st.linked, switchOn: false });
      body.append(h("section", { class: "psec" }, h("div", { class: "sec-title" }, "Attached"), kvList([
        ["Skills", listOf("skill")],
        ...(featureOn("workflows", gate) ? [[TYPE_LABEL.workflow, listOf("workflow")]] : []),      // spec 4: only with the capability
        ["Memory", listOf("memory")],
        ["Project", proj ? proj.name + (proj.branch ? " · " + proj.branch : "") : muted("This folder is not a saved project")],
      ]), canAttach ? h("div", { class: "psec-act" }, button("Attach…", { size: "sm", onClick: () => openAttach(session, "skill") })) : null));
    } else if (tab === "files") {
      files.show(session.id); body.append(files.el);
    } else if (tab === "web") {
      if (web) { web.show(session.id, st.conn); body.append(web.el); } else body.append(h("div", { class: "empty-note" }, "The live browser is not available here."));
    } else if (tab === "process") {
      // Process (spec 6.3): PID, up for, status, the chat's browser, the account's sign-in, then Terminate (two presses).
      const alive = session.alive !== false, live = web ? web.liveFor(session.id) : { open: false };
      body.append(h("section", { class: "psec" }, h("div", { class: "sec-title" }, "Process"), kvList([
        ["PID", h("span", { class: "mono" }, session.pid && alive ? String(session.pid) : "not running")],
        ["Up for", alive && session.started ? upFor(Date.now() - session.started) : muted("not running")],
        ["Status", statePill(session)],
        ["Browser", live.open ? (live.paused ? "Open, you are driving" : live.busy ? "Open, the agent is driving" : "Open") : muted("Not open")],
        ["Sign-in", td && td.login ? td.login : muted("not known")],
      ])), killSection(session));
    } else if (tab === "terminals") {
      // The other terminals in this folder (spec 6.3): a running one opens, a stopped one resumes and opens.
      const others = (td && (td.folder || td.siblings)) || [];
      const sub = (t) => [t.id, t.account, t.status === "stopped" ? "closed" : statusInfo(t.status).label.toLowerCase()].filter(Boolean).join(" · ");
      const open = (t) => { location.hash = "#/sessions/" + encodeURIComponent(t.id); };
      const resume = async (t) => { const r = await terminalAction("resume", t.id); if (r && r.ok === false) return; open(t); };
      const sec = h("section", { class: "psec" }, h("div", { class: "sec-title" }, "Other terminals in this folder"));
      if (others.length) sec.append(h("div", { class: "card list" }, ...others.map((t) => item(t.name, sub(t), t.status === "stopped"
        ? button("Resume", { size: "sm", title: "Start this terminal again and open it", onClick: () => resume(t) })
        : h("a", { class: "btn sm", href: "#/sessions/" + encodeURIComponent(t.id), onClick: (e) => { e.preventDefault(); open(t); } }, "Open")))));
      else sec.append(h("div", { class: "empty-note" }, "No other terminal in " + (baseName(session.cwd) || "this folder") + "."));
      body.append(sec);
    }
  }

  return { renderTab, web, files };
}
