// The permission / question card of a terminal chat (ui/termView.js): one button per numbered line of the dialog on the screen,
// the question form, the plan and review blocks, deny with a note, and a card that stops spinning when Claude does not react.
import { h, clear } from "../lib/dom.js";
import { questionCard, planBlock, reviewBlock, startupBlock, stalledBlock, trustDoneLine } from "./termForm.js";
import { relTime } from "../lib/group.js";
import { pendingTool, inputPreview, needsView, answerMessage, formMessage, trustMessage } from "../lib/termData.js";

const STALL_MS = 20000;                            // an answer the server took but Claude has not reacted to: the card stops spinning and offers the Terminal tab

/** v: the chat view's shared state and actions (viewContext in termView.js). needsHost: the box above the composer. */
export function createTermNeeds(v, { needsHost }) {
  const answering = new Map();                       // needs.at -> n pressed
  const trusted = new Map();                         // needs.at -> "yes" | "no": the folder-trust answer the server took (the card folds into one line)
  const stalls = new Map();                          // needs.at -> why an answer sent from this page did not get through (the server's own reason is nv.stalled)
  const folded = new Set();                          // needs.at -> the plan was folded by the person
  let needsSig = "";
  function draw(s) {
    const nv = needsView(s.status === "needs_you" ? s.needs : null, v.who(s));
    if (nv && nv.kind === "startup" && s.needsLogin) nv.title = "This " + v.who(s) + " account is not signed in";      // the tool's own sign-in screen: it is the startup card, with a clearer title
    if (nv && nv.answerable) nv.title = "Trust this folder?";      // the folder itself is next to it on the title line
    const isForm = !!(nv && nv.kind === "question" && nv.form);       // a form keeps its card while it is being sent: the selection must stay visible
    const asks = !!nv && (nv.kind === "question" || nv.kind === "plan" || nv.kind === "review" || nv.kind === "startup");     // Claude's own questions: the pending tool is the question itself, not worth a line
    const sig = nv ? JSON.stringify([s.needs.at, nv.kind, nv.buttons.map((b) => b.n + b.label), isForm ? nv.form.questions.map((q) => q.question + "|" + q.options.map((o) => o.label).join(",")) : 0, nv.plan ? nv.plan.length : 0, nv.planTitle || "", nv.kind === "plan" && v.planFb() && v.planFb().at === s.needs.at ? v.planFb().n : 0, nv.review ? nv.review.answers.map((a) => a.answer) : 0, nv.stalled || stalls.get(s.needs.at) || "", trusted.get(s.needs.at) || 0, isForm ? 0 : answering.get(s.needs.at) || 0, !asks && v.doc().items.length ? (pendingTool(v.doc().items) || {}).id : ""]) : "";
    if (sig === needsSig) return; needsSig = sig;
    clear(needsHost); if (!nv) return;
    const at = s.needs.at, sent = answering.get(at), why = nv.stalled || stalls.get(at) || "", tool = asks ? null : nv.held ? { name: nv.held.tool, label: "" } : pendingTool(v.doc().items), prev = nv.held ? nv.held.preview : tool ? inputPreview(tool) : "";      // held by the hook: the request itself says what is being asked
    // A sent answer that Claude never reacts to must not spin for ever: after STALL_MS the card unlocks with an error and the Terminal tab; a failed send says why on the card too.
    const redraw = () => { needsSig = ""; draw(v.summary() || s); };
    const failed = (why) => { answering.delete(at); trusted.delete(at); stalls.set(at, why); redraw(); };
    if (nv.answerable && trusted.has(at) && !why) { needsHost.append(trustDoneLine(trusted.get(at), nv.cwd)); return; }      // the answer is in: one line, "Folder trusted", until the chat takes over
    const armStall = () => setTimeout(() => { const cur = v.summary(); if (answering.has(at) && cur && cur.status === "needs_you" && cur.needs && cur.needs.at === at) failed(v.who(cur) + " has not reacted after " + STALL_MS / 1000 + " seconds."); }, STALL_MS);
    const pickDigit = async (n, note) => { stalls.delete(at); answering.set(at, n); redraw(); const r = await v.call(answerMessage(v.id(), n, note)); if (!r) failed(v.lastErr() || "the answer was not sent"); else armStall(); return !!r; };
    // Deny with a note: pressing the Deny line ends the prompt (Claude Code returns to its normal input), so the note goes in as the next message. It is queued first
    // and sent by the queue once Claude is idle, like any follow-up; if the denial itself fails the note is taken back out.
    const denyNote = (n, sentNow) => {
      const input = h("input", { type: "text", class: "tneeds-note", placeholder: "Or tell " + v.who(s) + " what to do instead", maxlength: "2000", "aria-label": "Note to send to " + v.who(s) + " with the denial", disabled: !!sentNow });
      const go = h("button", { type: "button", class: "btn btn--danger", disabled: true }, "Deny and send note");
      const submit = async () => {
        const text = input.value.trim(); if (!text || go.disabled) return;
        if (nv.via === "hook") { go.disabled = true; await pickDigit(n, text); return; }       // the hook hands the reason to Claude with the denial: nothing to queue
        const q = v.queue.add(v.id(), { text, images: [] }); if (!q.ok) return v.flash("err", q.error);
        go.disabled = true; v.drawQueue();
        if (!(await pickDigit(n))) { v.queue.cancel(v.id(), q.item.qid); v.drawQueue(); }
      };
      input.addEventListener("input", () => { go.disabled = !input.value.trim() || !!sentNow; });
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } });
      go.addEventListener("click", submit);
      return h("div", { class: "tneeds-note-row" }, input, go);
    };
    let body;
    if (isForm) {
      const fc = questionCard({ form: nv.form, sent, onTerminal: () => v.setTab("term"), onSubmit: async (answers) => {
        stalls.delete(at); answering.set(at, "form"); fc.lock("Typing your answer into the terminal…");
        const r = await v.call(formMessage(v.id(), answers, nv.form.page), "", 45000);       // up to a few seconds a question: each key waits for the screen to follow
        if (!r) { answering.delete(at); fc.unlock(); stalls.set(at, v.lastErr() || "the answer was not sent"); redraw(); } else armStall();
      } });
      if (sent) fc.lock("Sent. Waiting for " + v.who(s) + " to carry on.");
      body = fc.el;
    } else if (nv.kind === "startup") {
      // the folder-trust question: a click on one of its two buttons types the answer into the terminal (the server re-checks the screen first); a refusal shows the reason and the Terminal tab
      // The page reacts before the server does: the buttons already read "Trusting…" (termForm.js), and answering redraws the chat too, which shows the first message as "sending…" (termView.js).
      const redrawAll = () => { needsSig = ""; v.redraw(); };
      const onTrust = async (answer) => { stalls.delete(at); answering.set(at, answer); redrawAll(); const r = await v.call(trustMessage(v.id(), answer), "", 20000); if (!r) { failed(v.lastErr() || "the answer was not sent"); v.redraw(); } else { trusted.set(at, answer); armStall(); redrawAll(); } };
      body = startupBlock(nv, { onTerminal: () => v.setTab("term"), onTrust, sent });
    }
    else if (nv.kind === "plan" && nv.onScreen) {
      const fb = v.planFb(), on = fb && fb.at === at ? fb.n : 0;
      body = planBlock(nv, { sent, fb: on, folded: folded.has(at), onPick: pickDigit, onFeedback: (n) => v.setPlanFb({ at, n }), onBack: () => v.setPlanFb(null), onFold: (f) => { if (f) folded.add(at); else folded.delete(at); } });
    }
    else if (nv.kind === "review" && nv.onScreen) body = reviewBlock(nv, { sent, onPick: pickDigit });
    else if (nv.onScreen) {
      const row = h("div", { class: "tneeds-b" }, ...nv.buttons.map((b) => h("button", { type: "button", class: "btn" + (b.primary ? " btn--primary" : "") + (b.danger ? " btn--danger" : ""), title: b.title, disabled: !!sent, onClick: () => pickDigit(b.n) },
        h("span", { class: "mono nkey" }, String(b.n)), b.label)));
      body = nv.denyN ? h("div", { class: "tneeds-w" }, row, denyNote(nv.denyN, sent)) : row;
    }
    else body = h("div", { class: "tneeds-b" }, h("span", { class: "tneeds-m" }, "The options could not be read from the screen. Answer it in the Terminal tab."), h("button", { class: "btn", type: "button", onClick: () => v.setTab("term") }, "Open Terminal"));
    if (why) body = h("div", { class: "tneeds-w" }, stalledBlock(why, { onTerminal: isForm ? null : () => v.setTab("term") }), nv.onScreen ? body : null);       // the reason first (the question card has its own Terminal button), then the options if there are any
    const card = h("div", { class: "tneeds " + (isForm ? "qform" : "ask") + (nv.kind === "plan" ? " plan" : ""), role: "group", "aria-label": v.who(s) + " needs you", dataset: { kind: nv.kind } },      // [.ask] warn for a permission, plan, review or startup; [.qform] info for a question form (spec 6.3)
      h("div", { class: "tneeds-h askh" }, h("span", { class: "dot dot--needs" }), h("b", null, nv.title), nv.answerable && nv.cwd ? h("code", { class: "mono tneeds-path", title: nv.cwd }, nv.cwd) : null, h("span", { class: "grow" }), h("span", { class: "tneeds-t" }, at ? relTime(at) === "now" ? "just now" : relTime(at) + " ago" : "")),
      nv.message && !isForm && !nv.answerable ? h("div", { class: "tneeds-m askm" }, nv.message) : null,
      tool ? h("div", { class: "tneeds-tool" }, h("span", { class: "lbl" }, tool.name), tool.label ? h("span", { class: "tlab" }, tool.label) : null) : null,
      prev && tool && prev !== tool.label ? h("pre", { class: "tneeds-pre" }, h("code", null, prev)) : null,
      body,
      sent && !isForm && !nv.answerable ? h("div", { class: "tneeds-m" }, "Sent " + sent + ". Waiting for " + v.who(s) + " to carry on.") : null);
    needsHost.append(card);
  }
  // Another chat, or none: the card of the one before must not stay.
  function reset() { clear(needsHost); needsSig = ""; }
  /** The person has clicked an answer on the card that is up for this chat now (the server may not have taken it yet). */
  const answered = (s) => !!(s && s.needs && answering.has(s.needs.at));
  return { draw, reset, answered };
}
