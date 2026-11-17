// Right-hand panel of a terminal chat (340px, collapsible): real facts about the terminal and what is attached to the chat.
import { h, clear } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { baseName, duration, sessionProject, accountColor } from "../lib/group.js";
import { resolveView, chatAliases } from "../lib/ticks.js";
import { modeLabel } from "../lib/termControls.js";
import { statusInfo } from "../lib/termData.js";
import { attachOffered } from "../lib/termPanel.js";

const TABS = [["context", "Context"], ["process", "Process"], ["terminals", "Terminals"], ["browser", "Browser"]];

export function createPanel({ openAttach } = {}) {
  let tab = "context", last = null;
  const body = h("div", { class: "panel-body" });
  const tabs = h("div", { class: "panel-tabs", role: "tablist" });
  const el = h("aside", { class: "panel", "aria-label": "Session details" }, tabs, body);

  const section = (title, icn, color, empty) => h("section", { class: "psec" },
    h("div", { class: "psec-h" }, h("span", { class: "psec-i", style: { color } }, icon(icn, 15)), h("span", { class: "sec-title" }, title)),
    h("div", { class: "empty-note" }, empty));
  const kv = (k, v, mono) => h("div", { class: "kv" }, h("span", null, k), h("b", { class: mono ? "mono" : null }, v || "none"));

  // session: a terminal chat as termAsSession() makes it. td: { siblings, browser } from termPanel.js terminalPanelData().
  function draw(st, session, td) {
    last = { st, session, td };
    clear(tabs);
    for (const [id, label] of TABS) tabs.append(h("button", { type: "button", role: "tab", class: "ptab" + (tab === id ? " on" : ""), "aria-selected": String(tab === id), onClick: () => { tab = id; draw(st, session, td); } }, label));
    clear(body);
    if (!session) { body.append(h("div", { class: "empty-note" }, "Open a chat to see what it can use and what it is running.")); return; }
    const proj = sessionProject(session, st.projects), acct = { acc: session.acc || "" };           // the terminal's own account (termAsSession)
    if (tab === "context") {
      // A terminal a workflow step is running in: say so first, with a way to the run (what the step is, which run, how to see it).
      const wf = session.workflow;
      if (wf && wf.runId) body.append(h("section", { class: "psec psec-wf" }, h("div", { class: "psec-h" }, h("span", { class: "psec-i", style: { color: "var(--accl)" } }, icon("flow", 15)), h("span", { class: "sec-title" }, "Part of a workflow run")),
        kv("Workflow", wf.workflowName || wf.workflowId), kv("Step", wf.step || wf.nodeId), kv("Run", String(wf.runId).replace(/^r_/, "").slice(-8), true),
        h("a", { class: "btn", style: { marginTop: "8px", display: "inline-flex" }, href: "#/workflows/run/" + encodeURIComponent(wf.runId) }, "Open the run")));
      body.append(h("section", { class: "psec" }, h("div", { class: "psec-h" }, h("span", { class: "sec-title" }, "This chat")),
        kv("Folder", baseName(session.cwd) || "Home"), kv("Path", session.cwd, true), proj ? kv("Project", proj.name + (proj.branch ? " · " + proj.branch : "")) : null,
        kv("Model", session.model), kv("Mode", modeLabel(session.mode)),
        h("div", { class: "kv" }, h("span", null, "Account"), h("b", null, h("span", { class: "dot", style: { background: accountColor(acct.acc), marginRight: "6px" } }), acct.acc || "unknown"))));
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
      body.append(attached("workflow", "Workflows", "flow", "var(--accl)", "None attached."));
      body.append(attached("skill", "Skills", "bolt", "var(--skill)", "None attached."));
      body.append(attached("memory", "Memory", "book", "var(--tx2)", "Nothing attached."));
      body.append(section("Projects", "folder", "var(--proj)", proj ? proj.name + " is the project of this chat." : "This folder is not a saved project."));
    } else if (tab === "process") {
      const status = session.alive === false ? "Stopped" : statusInfo(session.status).label;
      body.append(h("section", { class: "psec" }, h("div", { class: "psec-h" }, h("span", { class: "sec-title" }, "Process")),
        kv("PID", session.pid ? String(session.pid) : "", true), kv("Status", status),
        kv("Started", session.started ? new Date(session.started).toLocaleTimeString() : ""), kv("Up for", session.started ? duration(Date.now() - session.started) : ""),
        kv("Kind", "Claude Code terminal")));
    } else if (tab === "terminals") {
      // This chat's own process first, then the other live terminals in the same folder (what else is running there).
      const line = (t, me) => h("div", { class: "pk-line" }, h("span", { class: "dot dot--" + statusInfo(t.status).dot }), h("span", { class: "pk-line-t" }, (me ? "This chat" : t.name) + (t.account ? " · " + t.account : "")), h("small", { class: "mono" }, t.pid ? "pid " + t.pid : "no process"));
      body.append(h("section", { class: "psec" }, h("div", { class: "psec-h" }, h("span", { class: "sec-title" }, "In this folder")),
        line({ name: session.name, status: session.status, account: session.account, pid: session.pid }, true),
        ...((td && td.siblings) || []).map((t) => h("a", { class: "pk-line pk-link", href: "#/sessions/" + encodeURIComponent(t.id) }, h("span", { class: "dot dot--" + statusInfo(t.status).dot }), h("span", { class: "pk-line-t" }, t.name + (t.account ? " · " + t.account : "")), h("small", { class: "mono" }, t.pid ? "pid " + t.pid : "no process"))),
        td && td.siblings && td.siblings.length ? null : h("div", { class: "empty-note" }, "No other terminal is running in " + (baseName(session.cwd) || "this folder") + ".")));
    } else {
      const b = td && td.browser;
      body.append(h("section", { class: "psec" }, h("div", { class: "psec-h" }, h("span", { class: "sec-title" }, "Chrome for " + (session.account || "this account"))),
        b && b.row ? [kv("Chrome", b.row.chromeOpen ? "Open" : "Closed"), kv("Claude extension", b.row.extension ? "Installed" : "Not installed"), kv("Claude login", b.row.claudeLoggedIn === true ? "Signed in" : b.row.claudeLoggedIn === false ? "Signed out" : "Unknown")] : null,
        h("div", { class: "empty-note", role: "status" }, b ? b.text : "The browser status has not loaded yet."),
        b && b.row && b.row.next ? h("div", { class: "empty-note" }, "Next: " + b.row.next) : null));
    }
  }
  return { el, draw, redraw() { if (last) draw(last.st, last.session, last.td); } };
}
