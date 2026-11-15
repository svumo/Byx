// Right-hand panel of the Sessions screen (340px, collapsible): real session facts and what is attached to the chat.
import { h, clear } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { baseName, duration, projectOf, accountColor, chatAccount } from "../lib/group.js";
import { resolveView, chatAliases } from "../lib/ticks.js";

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

  function draw(st, session) {
    last = { st, session };
    clear(tabs);
    for (const [id, label] of TABS) tabs.append(h("button", { type: "button", role: "tab", class: "ptab" + (tab === id ? " on" : ""), "aria-selected": String(tab === id), onClick: () => { tab = id; draw(st, session); } }, label));
    clear(body);
    if (!session) { body.append(h("div", { class: "empty-note" }, "Open a chat to see what it can use and what it is running.")); return; }
    const proj = projectOf(session.cwd, st.projects), acct = chatAccount(st.chatAcc, session);
    if (tab === "context") {
      body.append(h("section", { class: "psec" }, h("div", { class: "psec-h" }, h("span", { class: "sec-title" }, "This chat")),
        kv("Folder", baseName(session.cwd) || "Home"), kv("Path", session.cwd, true), proj ? kv("Project", proj.name + (proj.branch ? " · " + proj.branch : "")) : null,
        kv("Model", session.model), kv("Mode", session.mode === "plan" ? "Plan (read-only)" : "Agent"),
        h("div", { class: "kv", title: acct.known ? "" : "Not started from v2: this is the server's global account and may be wrong when several accounts run." }, h("span", null, "Account"), h("b", null, h("span", { class: "dot", style: { background: accountColor(acct.acc), marginRight: "6px" } }), (acct.acc || "unknown") + (acct.known ? "" : " (unconfirmed)")))));
      // What this chat has, from the attach model (closest level wins), with the picker one click away. Terminal chats are never sent notes.
      const rows = resolveView(st.attach, { project: proj ? proj.name : null, chats: chatAliases(session) }).filter((r) => r.state !== "excluded");
      const canAttach = !session.term && openAttach;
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
      if (session.term) body.append(h("div", { class: "empty-note" }, "This chat runs in a terminal, so attach notes are not sent to it."));
    } else if (tab === "process") {
      body.append(h("section", { class: "psec" }, h("div", { class: "psec-h" }, h("span", { class: "sec-title" }, "Process")),
        kv("PID", session.pid ? String(session.pid) : "", true), kv("Status", session.alive === false ? "Stopped" : session.running ? "Running" : "Idle"),
        kv("Started", session.started ? new Date(session.started).toLocaleTimeString() : ""), kv("Up for", session.started ? duration(Date.now() - session.started) : ""),
        kv("Kind", session.term ? "Claude Code terminal" : "pi session")));
    } else if (tab === "terminals") {
      body.append(h("div", { class: "empty-note" }, "Terminals for this chat appear here once Fleet is built. The existing Terminals screen is still at /."));
    } else {
      body.append(h("div", { class: "empty-note" }, "Browsers started by this chat appear here in a later phase."));
    }
  }
  return { el, draw, redraw() { if (last) draw(last.st, last.session); } };
}
