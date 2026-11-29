// The chips under a terminal chat's composer (ui/termView.js): the model, the permission mode and, at full size, the project. On a phone and in a
// split window also the account (which opens "carry this chat on in a new chat", termHead.js createCarryOn); on a desktop the account chip is in the
// header (spec 6.3). Each change goes to the server as one v2_term_* message.
import { clear, put } from "../lib/dom.js";
import { projColor, projName } from "../lib/projColor.js";
import { icon } from "../lib/icons.js";
import { chip, menu } from "../components.js";
import { modelItems, modeItems, modelChipLabel, modeLabel, changeBlocked, modelMessage, modeMessage, changeNote } from "../lib/termControls.js";
import { modelKind } from "../lib/accounts.js";
import { baseName, accountColor } from "../lib/group.js";

/** v: the chat view's shared state and actions (viewContext in termView.js). composer: its chipsEl is the row this draws. */
export function createTermChips(v, { composer }) {
  function draw(s) {
    const acct = s.account || "";
    if (!v.changed("chips", [v.narrow.matches, s.model, s.permissionMode, s.status, acct, s.cwd])) return;
    const c = composer.chipsEl; clear(c);
    const kind = modelKind(acct), flag = kind === "copilot" || kind === "codex";      // Copilot and Codex take the model as a launch flag: a change restarts the terminal
    const modelWhy = changeBlocked("model", s.status, kind), modeWhy = changeBlocked("mode", s.status, kind);
    put(c,
      chip({ label: [modelChipLabel(s.model, kind), " ", icon("chevron", 12)], title: modelWhy || (flag ? "Change the model (the terminal restarts and the conversation carries on)" : "Change the model (typed into the terminal as /model)"), onClick: (e) => (modelWhy ? v.flash("err", modelWhy) : openModelMenu(e.currentTarget, s)) }),
      chip({ label: [modeLabel(s.permissionMode), " ", icon("chevron", 12)], title: modeWhy || "Change the permission mode (the terminal restarts and the conversation carries on)", onClick: (e) => (modeWhy ? v.flash("err", modeWhy) : openModeMenu(e.currentTarget, s)) }),
      !(v.narrow.matches || v.compact) ? null      // a desktop has the account chip in the header (termHead.js)
        : acct ? chip({ label: [acct, " ", icon("chevron", 12)], dot: accountColor(acct), title: "The " + v.who(s) + " account this chat runs on, for good. Open to carry the chat on in a NEW chat on another account", onClick: (e) => v.carry.open(e.currentTarget, s) })
        : chip({ label: "account unknown", title: "The server did not say which account this terminal runs on", disabled: true }),
      v.narrow.matches || v.compact ? null : chip({ label: baseName(s.cwd) || "Home", title: s.cwd, disabled: true, dot: projColor(s.cwd), dotTitle: projName(s.cwd) || null }));     // on a phone the project is already under the title; a split window has it in its bar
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

  return { draw };
}
