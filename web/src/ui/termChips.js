// The chips under a terminal chat's composer (ui/termView.js): Agent | Plan (full size), the model and the permission mode. On a phone and in a
// split window also the account (which opens "carry this chat on in a new chat", termHead.js createCarryOn); on a desktop the account chip is in the
// header (spec 6.3). Each change goes to the server as one v2_term_* message.
import { clear, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { chip, menu, segmented } from "../components.js";
import { modelItems, modeItems, accountModes, modelChipLabel, modeLabel, changeBlocked, changeWaits, modelMessage, modeMessage, changeNote } from "../lib/termControls.js";
import { modelKind } from "../lib/accounts.js";
import { accountColor } from "../lib/group.js";

/** v: the chat view's shared state and actions (viewContext in termView.js). composer: its chipsEl is the row this draws. */
export function createTermChips(v, { composer }) {
  const lastAgent = new Map();      // terminal id -> its last mode that was not plan (Agent goes back to it; R9)
  // The rows of the mode menu for a chat. A chat on a Linked Server (v.accounts is set) runs on that Server's account, which this computer's account table knows nothing about (the same
  // name can be another kind here): no kind is looked up for it, and it is offered exactly the modes that Server lists for the account (v2_term_list accounts[].modes).
  const modeRows = (s) => {
    const st = (v.getState && v.getState()) || {}, own = accountModes(st.termAccounts, s.account || "");
    return modeItems(s.permissionMode, own || st.termModes, v.accounts ? "" : modelKind(s.account || ""), own);
  };
  // Agent | Plan (spec 5.6 item 12): Plan is the plan permission mode, Agent the mode it had before. A change goes through today's mode change (the terminal
  // restarts in the new mode and the conversation carries on); while a turn runs it is refused with today's words.
  function planSeg(s, kind, modeWhy) {
    const plan = s.permissionMode === "plan";
    if (!plan && s.permissionMode) lastAgent.set(v.id(), s.permissionMode);
    const seg = segmented({ options: [{ value: "agent", label: "Agent", title: "Agent: works on the task (" + modeLabel(lastAgent.get(v.id()) || "default") + ")" }, { value: "plan", label: "Plan", title: "Plan: reads and plans, changes nothing" }],
      value: plan ? "plan" : "agent", label: "Agent or Plan", onChange: async (x) => {
        if (modeWhy) { seg.setValue(plan ? "plan" : "agent"); v.flash("err", modeWhy); return; }
        const want = x === "plan" ? "plan" : lastAgent.get(v.id()) || "default";
        v.flash("", (changeWaits(s.status) ? "Switching to " : "Restarting in ") + modeLabel(want) + " mode…");
        const r = await v.call(modeMessage(v.id(), want), "", 60000);
        if (r) { v.flash("", changeNote(r, want)); seg.setValue((r.mode || want) === "plan" ? "plan" : "agent"); }      // the mode it is really in (an ack that says it is not available leaves it where it was)
        else seg.setValue(plan ? "plan" : "agent");
      } });
    seg.classList.add("c-plan");
    return modeRows(s).some((m) => m.value === "plan") ? seg : null;
  }
  function draw(s) {
    const acct = s.account || "";
    if (!v.changed("chips", [v.narrow.matches, s.model, s.permissionMode, s.status, acct, s.cwd])) return;
    const c = composer.chipsEl; clear(c);
    const kind = modelKind(acct), flag = kind === "copilot" || kind === "codex";      // Copilot and Codex take the model as a launch flag: a change restarts the terminal
    const waits = changeWaits(s.status);      // working, waiting on an answer or starting: the change is taken now and goes in as soon as it can (v2/term-restarts.js queue)
    const modelWhy = waits ? "" : changeBlocked("model", s.status, kind), modeWhy = waits ? "" : changeBlocked("mode", s.status, kind);
    put(c,
      v.narrow.matches || v.compact ? null : planSeg(s, kind, modeWhy),      // the mini form (phone, split window) keeps the mode chip only
      chip({ label: [modelChipLabel(s.model, kind), " ", icon("chevron", 12)], title: modelWhy || (flag ? "Change the model (the terminal restarts and the conversation carries on)" : "Change the model (typed into the terminal as /model)"), onClick: (e) => (modelWhy ? v.flash("err", modelWhy) : openModelMenu(e.currentTarget, s)) }),
      chip({ label: [modeLabel(s.permissionMode), " ", icon("chevron", 12)], title: modeWhy || "Change the permission mode (the terminal restarts and the conversation carries on)", onClick: (e) => (modeWhy ? v.flash("err", modeWhy) : openModeMenu(e.currentTarget, s)) }),
      !(v.narrow.matches || v.compact) ? null      // a desktop has the account chip in the header (termHead.js)
        : acct ? chip({ label: [acct, " ", icon("chevron", 12)], dot: accountColor(acct), title: "The " + v.who(s) + " account this chat runs on, for good. Open to carry the chat on in a NEW chat on another account", onClick: (e) => v.carry.open(e.currentTarget, s) })
        : chip({ label: "account unknown", title: "The server did not say which account this terminal runs on", disabled: true }));
    // no project tag: the project is in the header (desktop), under the title (phone) or in the window bar (split), and the concept's composer has none (R9)
  }

  function openModelMenu(anchor, s) {
    const kind = modelKind(s.account || "");
    menu(anchor, [{ title: "Model" }, ...modelItems(s.model, kind)], async (it) => {
      if (it.value === s.model) return;
      v.flash("", changeWaits(s.status) ? "Queued: " + it.label + " after this turn…" : "Switching to " + it.label + "…");
      const r = await v.call(modelMessage(v.id(), it.value), "", kind === "copilot" || kind === "codex" ? 60000 : undefined);
      if (r) v.flash("", changeNote(r, it.label));
    });
  }
  function openModeMenu(anchor, s) {
    menu(anchor, [{ title: "Permission mode" }, ...modeRows(s)], async (it) => {
      if (it.value === s.permissionMode) return;
      v.flash("", (changeWaits(s.status) ? (it.value === "bypassPermissions" && s.status === "needs_you" ? "Allowing the request and switching to " : "Switching to ") : "Restarting in ") + it.label + " mode…");
      const r = await v.call(modeMessage(v.id(), it.value), "", 60000);                           // stop, resume, wait until Claude is ready again
      if (r) v.flash("", changeNote(r, it.value));
    });
  }

  return { draw };
}
