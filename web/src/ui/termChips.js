// The chips under a terminal chat's composer (ui/termView.js): Agent | Plan (full size), the model and the permission mode. On a phone and in a
// split window also the account (which opens "carry this chat on in a new chat", termHead.js createCarryOn); on a desktop the account chip is in the
// header (spec 6.3). Each change goes to the server as one v2_term_* message.
import { clear, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { chip, keptChip, menu, segmented } from "../components.js";
import { chatModeItems, modelChipLabel, modeLabel, changeBlocked, changeWaits, modelMessage, modeMessage, changeNote } from "../lib/termControls.js";
import { modelKind } from "../lib/accounts.js";
import { modelsFor } from "../lib/newChatModels.js";
import { listFor, askList, fallbackList, pressed, pickOf, sameModel } from "../lib/modelList.js";
import { openModelMenu as openPicker } from "./modelMenu.js";
import { accountColor } from "../lib/group.js";

/** v: what it uses of the chat view's state and actions (made in termView.js): id, key, who, session, accounts, modelLink, narrow, compact, changed, call, flash, carry. composer: its chipsEl is the row this draws. */
export function createTermChips(v, { composer }) {
  const lastAgent = new Map();      // chat key -> its last mode that was not plan (Agent goes back to it; R9)
  const modelChip = keptChip();      // one element for good: the model menu hangs from it, and the chips are redrawn while it is open
  // The rows of the mode menu for a chat (termControls.js chatModeItems): on a Linked Server (v.accounts is set) that Server's own list for the chat's account decides when it sent one.
  const modeRows = (s) => { const e = v.session; return chatModeItems(s.permissionMode, e ? e.modes() : undefined, e ? e.accounts() : undefined, s.account || "", !!v.accounts, modelKind(s.account || "")); };
  // Agent | Plan (spec 5.6 item 12): Plan is the plan permission mode, Agent the mode it had before. A change goes through today's mode change (the terminal
  // restarts in the new mode and the conversation carries on); while a turn runs it is refused with today's words.
  function planSeg(s, kind, modeWhy) {
    const plan = s.permissionMode === "plan";
    if (!plan && s.permissionMode) lastAgent.set(v.key(), s.permissionMode);
    const seg = segmented({ options: [{ value: "agent", label: "Agent", title: "Agent: works on the task (" + modeLabel(lastAgent.get(v.key()) || "default") + ")" }, { value: "plan", label: "Plan", title: "Plan: reads and plans, changes nothing" }],
      value: plan ? "plan" : "agent", label: "Agent or Plan", onChange: async (x) => {
        if (modeWhy) { seg.setValue(plan ? "plan" : "agent"); v.flash("err", modeWhy); return; }
        const want = x === "plan" ? "plan" : lastAgent.get(v.key()) || "default";
        v.flash("", (changeWaits(s.status) ? "Switching to " : "Restarting in ") + modeLabel(want) + " mode…");
        const r = await v.call(modeMessage(v.id(), want), "", 60000);
        if (r) { v.flash("", changeNote(r, want, s.permissionMode)); seg.setValue((r.mode || want) === "plan" ? "plan" : "agent"); }      // the mode it is really in (an ack that says it is not available leaves it where it was)
        else seg.setValue(plan ? "plan" : "agent");
      } });
    seg.classList.add("c-plan");
    return modeRows(s).some((m) => m.value === "plan") ? seg : null;
  }
  function draw(s) {
    const acct = s.account || "";
    const link = v.modelLink ? v.modelLink() : null, list = link ? listFor(link.origin, acct) : null; askList(link, acct);
    if (!v.changed("chips", [v.narrow.matches, modelChipLabel(s.model, modelKind(acct), list), s.model, s.picked, s.permissionMode, s.status, acct, s.cwd])) return;
    const c = composer.chipsEl; clear(c);
    const kind = modelKind(acct), flag = kind === "copilot" || kind === "codex";      // Copilot and Codex take the model as a launch flag: a change restarts the terminal
    const waits = changeWaits(s.status);      // working, waiting on an answer or starting: the change is taken now and goes in as soon as it can (v2/term-restarts.js queue)
    const modelWhy = waits ? "" : changeBlocked("model", s.status, kind), modeWhy = waits ? "" : changeBlocked("mode", s.status, kind);
    put(c,
      v.narrow.matches || v.compact ? null : planSeg(s, kind, modeWhy),      // the mini form (phone, split window) keeps the mode chip only
      modelChip({ label: [modelChipLabel(s.model, kind, list, pickOf(s, kind)), " ", icon("chevron", 12)], title: modelWhy || (flag ? "Change the model (the terminal restarts and the conversation carries on)" : "Change the model (typed into the terminal as /model)"), onClick: (at) => (modelWhy ? v.flash("err", modelWhy) : openModelMenu(at, s)) }),
      chip({ label: [modeLabel(s.permissionMode), " ", icon("chevron", 12)], title: modeWhy || "Change the permission mode (the terminal restarts and the conversation carries on)", onClick: (e) => (modeWhy ? v.flash("err", modeWhy) : openModeMenu(e.currentTarget, s)) }),
      !(v.narrow.matches || v.compact) ? null      // a desktop has the account chip in the header (termHead.js)
        : acct ? chip({ label: [acct, " ", icon("chevron", 12)], dot: accountColor(acct), title: "The " + v.who(s) + " account this chat runs on, for good. Open to carry the chat on in a NEW chat on another account", onClick: (e) => v.carry.open(e.currentTarget, s) })
        : chip({ label: "account unknown", title: "The server did not say which account this terminal runs on", disabled: true }));
    // no project tag: the project is in the header (desktop), under the title (phone) or in the window bar (split), and the concept's composer has none (R9)
  }

  function openModelMenu(anchor, s) {
    const kind = modelKind(s.account || ""), link = v.modelLink ? v.modelLink() : null, pick = pickOf(s, kind);
    openPicker(anchor, { link, account: s.account || "", fallback: modelsFor(kind), current: pick, running: s.model, onPick: async (id, name) => {
      const list = (link && listFor(link.origin, s.account || "")) || fallbackList(modelsFor(kind)), value = pressed(list, pick, id), label = value === id ? name : name + " (1M)";
      if (value === pick && (pick === "auto" || sameModel(list, pick, s.model))) return;      // when the tool moved off the pick by itself, picking it again goes back to it
      v.flash("", changeWaits(s.status) ? "Queued: " + label + " after this turn…" : "Switching to " + label + "…");
      const r = await v.call(modelMessage(v.id(), value), "", kind === "copilot" || kind === "codex" ? 60000 : undefined);
      if (r) v.flash("", changeNote(r, label));
    } });
  }
  function openModeMenu(anchor, s) {
    menu(anchor, [{ title: "Permission mode" }, ...modeRows(s)], async (it) => {
      if (it.value === s.permissionMode) return;
      v.flash("", (changeWaits(s.status) ? (it.value === "bypassPermissions" && s.status === "needs_you" ? "Allowing the request and switching to " : "Switching to ") : "Restarting in ") + it.label + " mode…");
      const r = await v.call(modeMessage(v.id(), it.value), "", 60000);                           // stop, resume, wait until Claude is ready again
      if (r) v.flash("", changeNote(r, it.value, s.permissionMode));
    });
  }

  return { draw, forget: (/** @type {string} */ key) => { lastAgent.delete(key); } };
}
