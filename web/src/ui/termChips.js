// The chips under a terminal chat's composer (ui/termView.js): the model, the permission mode, the account (which opens "carry this chat on
// in a new chat") and, at full size, the project. Each change goes to the server as one v2_term_* message.
import { clear, put } from "../lib/dom.js";
import { projColor, projName } from "../lib/projColor.js";
import { icon } from "../lib/icons.js";
import { chip, menu } from "../components.js";
import { modelItems, modeItems, modelChipLabel, modeLabel, changeBlocked, modelMessage, modeMessage, changeNote, carryOnItems, carryOnMessage } from "../lib/termControls.js";
import { accountList, modelKind } from "../lib/accounts.js";
import { baseName, accountColor } from "../lib/group.js";

/** v: the chat view's shared state and actions (viewContext in termView.js). composer: its chipsEl is the row this draws. */
export function createTermChips(v, { composer }) {
  let carrying = null;                                               // { rid, id }: a "carry on in a new chat" waiting for the server
  function draw(s) {
    const acct = s.account || "";
    if (!v.changed("chips", [v.narrow.matches, s.model, s.permissionMode, s.status, acct, s.cwd])) return;
    const c = composer.chipsEl; clear(c);
    const kind = modelKind(acct), flag = kind === "copilot" || kind === "codex";      // Copilot and Codex take the model as a launch flag: a change restarts the terminal
    const modelWhy = changeBlocked("model", s.status, kind), modeWhy = changeBlocked("mode", s.status, kind);
    put(c,
      chip({ label: [modelChipLabel(s.model, kind), " ", icon("chevron", 12)], title: modelWhy || (flag ? "Change the model (the terminal restarts and the conversation carries on)" : "Change the model (typed into the terminal as /model)"), onClick: (e) => (modelWhy ? v.flash("err", modelWhy) : openModelMenu(e.currentTarget, s)) }),
      chip({ label: [modeLabel(s.permissionMode), " ", icon("chevron", 12)], title: modeWhy || "Change the permission mode (the terminal restarts and the conversation carries on)", onClick: (e) => (modeWhy ? v.flash("err", modeWhy) : openModeMenu(e.currentTarget, s)) }),
      acct ? chip({ label: [acct, " ", icon("chevron", 12)], dot: accountColor(acct), title: "The " + v.who(s) + " account this chat runs on, for good. Open to carry the chat on in a NEW chat on another account", onClick: (e) => openCarryMenu(e.currentTarget, s) })
        : chip({ label: "account unknown", title: "The server did not say which account this terminal runs on", disabled: true }),
      v.narrow.matches || v.compact ? null : chip({ label: baseName(s.cwd) || "Home", title: s.cwd, disabled: true, dot: projColor(s.cwd), dotTitle: projName(s.cwd) || null }));     // on a phone the project is already under the title; a split window has it in its bar
  }

  // A new chat on an account the person picks (the same one, or another of their own), started with a note of the last turns and the newest compaction summary.
  // Only when pressed; the old chat is not touched. Works the same for Claude, Copilot and Codex chats, in either direction (server: terminal-bridge.js opCarryOn).
  function openCarryMenu(anchor, s) {
    menu(anchor, carryOnItems(accountList(), s.account), (it) => carryOn(s, it.value));
  }
  function carryOn(s, account) {
    if (carrying) return v.flash("err", "A new chat is already starting. One moment.");
    const rid = "carry-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
    carrying = { rid, id: v.id() };
    v.flash("", "Starting a new chat on " + account + "…");
    if (!v.ws.send(carryOnMessage(v.id(), account, rid))) { carrying = null; v.flash("err", "Not connected to the server. Try again in a moment."); }
  }
  function openModelMenu(anchor, s) {
    const kind = modelKind(s.account || "");
    menu(anchor, [{ title: "Model" }, ...modelItems(s.model, kind)], async (it) => {
      if (it.value === s.model) return;
      v.flash("", "Switching to " + it.label + "…");
      const r = await v.call(modelMessage(v.id(), it.value), "", kind === "copilot" || kind === "codex" ? 60000 : undefined);
      if (r) v.flash("", changeNote(r, it.label));
    });
  }
  function openModeMenu(anchor, s) {
    menu(anchor, [{ title: "Permission mode" }, ...modeItems(s.permissionMode, v.getState().termModes, modelKind(s.account || ""))], async (it) => {
      if (it.value === s.permissionMode) return;
      v.flash("", "Restarting in " + it.label + " mode…");
      const r = await v.call(modeMessage(v.id(), it.value), "", 60000);                           // stop, resume, wait until Claude is ready again
      if (r) v.flash("", changeNote(r, it.value));
    });
  }

  // The server's answer to a carry-on: v2_term_created opens the new chat, v2_term_error says why it did not start. Both return true when the message was the carry-on's.
  function created(m) {
    if (!carrying || !m || m.rid !== carrying.rid) return false;
    carrying = null; const id = m.terminal && m.terminal.id;
    if (id) v.nav("#/sessions/" + encodeURIComponent(id)); else v.flash("err", "The server did not say which chat it started.");
    return true;
  }
  function failed(m) {
    if (!(carrying && m && m.rid === carrying.rid)) return false;
    carrying = null; v.flash("err", m.error || "Could not start the new chat.");
    return true;
  }
  return { draw, created, failed };
}
