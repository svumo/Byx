// The permission / question card of a terminal chat (ui/termView.js): the permission card (ui/permCard.js), the question form, the plan and review
// blocks, the startup card, and a card that stops spinning when Claude does not react.
import { h, clear } from "../lib/dom.js";
import { questionCard, planBlock, reviewBlock, startupBlock, stalledBlock, trustDoneLine } from "./termForm.js";
import { relTime } from "../lib/group.js";
import { needsView, answerMessage, formMessage, trustMessage } from "../lib/termData.js";
import { permView, doneLine } from "../lib/permView.js";
import { permCard, permDoneLine } from "./permCard.js";

const STALL_MS = 20000;                            // an answer the server took but Claude has not reacted to: the card stops spinning and offers the Terminal tab
const SWAP_MS = 500;                               // a click this soon after the answers changed was aimed at the ones before
const keyOf = (needs) => (needs.sig && needs.via !== "hook" ? needs.at + ":" + needs.sig : needs.at);
const DONE_MS = 8000;                              // how long the permission card's one line stays when the chat says nothing new

/** v: what it uses of the chat view's state and actions (made in termView.js): id, key, who, summary, doc, readOnly, call, lastErr, flash, setTab, redraw, dropDraft, queue, drawQueue, planFb, setPlanFb. needsHost: the box above the composer. */
export function createTermNeeds(v, { needsHost, composer }) {
  const answering = new Map();                       // needs.at -> n pressed
  const trusted = new Map();                         // needs.at -> "yes" | "no": the folder-trust answer the server took (the card folds into one line)
  const stalls = new Map();                          // needs.at -> why an answer sent from this page did not get through (the server's own reason is nv.stalled)
  const folded = new Set();                          // needs.at -> the plan was folded by the person
  let needsSig = "";
  let done = null;                                   // the permission answer the server took: { chat, at, text, denied, seen (the chat then), expired }
  let sending = "";                                  // the chat whose permission answer is on its way: its card stays up even when the need goes first
  // The safe answers of a held prompt give way to the terminal's own when its dialog is read: never under the pointer, and a click that lands right after is not taken.
  let shown = null, hover = false, swappedAt = 0;    // shown: { key, screen } of the permission card that is up
  // what the chat holds, cheaply: it changes when anything new arrives
  const chatSig = () => { const items = v.doc().items, last = items[items.length - 1]; return JSON.stringify([items.length, last && last.id, last && (last.blocks || []).map((b) => [b.type, b.status, (b.text || "").length])]); };
  function draw(s) {
    const chat = v.key(), perm = s.status === "needs_you" && s.needs ? s.needs : null;
    if (done && (done.chat !== chat || (perm && keyOf(perm) !== done.key) || (!perm && (done.expired || chatSig() !== done.seen)))) done = null;
    const nv = needsView(s.status === "needs_you" ? s.needs : null, v.who(s));
    if (nv && nv.kind === "startup" && s.needsLogin) nv.title = "This " + v.who(s) + " account is not signed in";      // the tool's own sign-in screen: it is the startup card, with a clearer title
    if (nv && nv.answerable) nv.title = "Trust this folder?";      // the folder itself is next to it on the title line
    const isForm = !!(nv && nv.kind === "question" && nv.form);       // a form keeps its card while it is being sent: the selection must stay visible
    if (done && !(nv && (nv.stalled || stalls.get(done.at)))) {
      composer.setReply(null);
      const sig = "done:" + done.at + done.text;
      if (sig === needsSig) return; needsSig = sig;
      clear(needsHost); needsHost.append(permDoneLine(done.text, done.denied)); return;
    }
    if (!nv && sending === chat) return;
    if (nv && nv.kind === "permission") return drawPerm(s, nv);
    composer.setReply(null);
    const sig = nv ? JSON.stringify([s.needs.at, nv.kind, nv.buttons.map((b) => b.n + b.label), isForm ? nv.form.questions.map((q) => q.question + "|" + q.options.map((o) => o.label).join(",")) : 0, nv.plan ? nv.plan.length : 0, nv.planTitle || "", nv.kind === "plan" && v.planFb() && v.planFb().at === s.needs.at ? v.planFb().n : 0, nv.review ? nv.review.answers.map((a) => a.answer) : 0, nv.stalled || stalls.get(s.needs.at) || "", trusted.get(s.needs.at) || 0, isForm ? 0 : answering.get(s.needs.at) || 0]) : "";
    if (sig === needsSig) return; needsSig = sig;
    clear(needsHost); if (!nv) return;
    const at = s.needs.at, sent = answering.get(at), why = nv.stalled || stalls.get(at) || "";
    // A sent answer that Claude never reacts to must not spin for ever: after STALL_MS the card unlocks with an error and the Terminal tab; a failed send says why on the card too.
    const { redraw, failed, armStall, pickDigit } = answerer(s, at);
    if (nv.answerable && trusted.has(at) && !why) { needsHost.append(trustDoneLine(trusted.get(at), nv.cwd)); return; }      // the answer is in: one line, "Folder trusted", until the chat takes over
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
    else body = h("div", { class: "tneeds-b" }, h("span", { class: "tneeds-m" }, "The options could not be read from the screen. Answer it in the Terminal tab."), h("button", { class: "btn", type: "button", onClick: () => v.setTab("term") }, "Open Terminal"));
    if (why) body = h("div", { class: "tneeds-w" }, stalledBlock(why, { onTerminal: isForm ? null : () => v.setTab("term") }), nv.onScreen ? body : null);       // the reason first (the question card has its own Terminal button), then the options if there are any
    const card = h("div", { class: "tneeds " + (isForm ? "qform" : "ask") + (nv.kind === "plan" ? " plan" : ""), role: "group", "aria-label": v.who(s) + " needs you", dataset: { kind: nv.kind } },      // [.ask] warn for a permission, plan, review or startup; [.qform] info for a question form (spec 6.3)
      h("div", { class: "tneeds-h askh" }, h("span", { class: "dot dot--needs" }), h("b", null, nv.title), nv.answerable && nv.cwd ? h("code", { class: "mono tneeds-path", title: nv.cwd }, nv.cwd) : null, h("span", { class: "grow" }), h("span", { class: "tneeds-t" }, at ? relTime(at) === "now" ? "just now" : relTime(at) + " ago" : "")),
      nv.message && !isForm && !nv.answerable ? h("div", { class: "tneeds-m askm" }, nv.message) : null,
      body,
      sent && !isForm && !nv.answerable ? h("div", { class: "tneeds-m" }, "Sent " + sent + ". Waiting for " + v.who(s) + " to carry on.") : null);
    needsHost.append(card);
  }
  /** How an answer is sent from the card for prompt `at`, and what happens when it does not get through. fold: the permission card's one line. */
  function answerer(s, at) {      // at: the prompt's key (a held prompt's time; a screen prompt's time and signature, so the next one is never taken for it)
    const redraw = () => { needsSig = null; draw(v.summary() || s); };      // null: draw again even when the outcome is "no card"
    const failed = (why) => { answering.delete(at); trusted.delete(at); done = null; stalls.set(at, why); redraw(); };
    const armStall = () => setTimeout(() => { const cur = v.summary(); if (answering.has(at) && cur && cur.status === "needs_you" && cur.needs && keyOf(cur.needs) === at) failed(v.who(cur) + " has not reacted after " + STALL_MS / 1000 + " seconds."); }, STALL_MS);
    const pickDigit = async (n, note, fold, seen) => {
      const id = v.id(), chat = v.key();
      stalls.delete(at); answering.set(at, n); if (fold) sending = chat; redraw();
      const r = await v.call(answerMessage(id, n, note, seen), "", 30000);      // the server presses it on the terminal's menu and waits for the prompt to close
      if (sending === chat) sending = "";
      if (!r) { failed(v.lastErr() || "the answer was not sent"); return false; }
      armStall();
      if (fold && v.key() === chat) {
        const line = done = { chat, at, ...fold, seen: chatSig(), expired: false };
        setTimeout(() => { line.expired = true; if (done === line) redraw(); }, DONE_MS);
        redraw();
      }
      return r;
    };
    return { redraw, failed, armStall, pickDigit };
  }
  /** The permission card (ui/permCard.js, lib/permView.js). With a Deny answer, the chat's composer is the note that goes with it (ui/composer.js setReply). */
  function drawPerm(s, nv) {
    const at = keyOf(s.needs), id = v.id(), chat = v.key(), who = v.who(s), sent = answering.get(at), why = nv.stalled || stalls.get(at) || "";
    const pv = permView({ needs: s.needs, items: v.doc().items, who, cwd: s.cwd || "" });
    const { redraw, failed, pickDigit } = answerer(s, at);
    const fold = (b, note) => ({ at: s.needs.at, key: at, text: doneLine(b.outcome, (pv.held && !pv.screen) || !!note, who), denied: b.outcome === "denied" });      // a denial typed into the dialog stops Claude, as in the terminal; the hook's denial or a note carries on
    const held = (label) => (pv.sig ? { label, sig: pv.sig } : {});      // an older linked server gives its list no signature: the number alone, as before
    const seen = (b) => (pv.screen ? { label: b.raw, sig: pv.sig } : pv.held ? held(b.raw) : {});
    // Deny with a note. The server denies first and then types the note as the person's own message (a note that rides with a denial is not taken for theirs). The text stays in
    // the box unless the server says it went in.
    const onNote = async (text) => {
      if (answering.has(at)) return;
      const b = pv.buttons.find((x) => x.n === pv.denyN);
      if (!pv.held && !s.needs.notes) {      // an older linked server types no note after a screen denial: it goes into the queue, and comes out again if the denial fails
        const queue = v.queue, q = queue.add(id, { text, images: [] });      // (queue: another Server's chat may be on screen by the time the answer comes)
        if (!q.ok) return v.flash("err", q.error);
        v.drawQueue();
        if (await pickDigit(b.n, "", fold(b), seen(b))) v.dropDraft(chat, text); else { queue.cancel(id, q.item.qid); v.drawQueue(); }
        return;
      }
      const r = await pickDigit(b.n, text, fold(b, text), seen(b));
      if (!r) return;
      if (r.undelivered) v.flash("err", "Denied, but your note was not sent (" + r.undelivered + "). It is still in the box."); else v.dropDraft(chat, text);
    };
    composer.setReply(pv.denyN == null || v.readOnly() ? null : { key: id + ":" + at, who, busy: !!sent, onSend: onNote });      // before the signature check: every draw keeps it current
    const sig = JSON.stringify(["perm", id, at, who, pv, why, sent || 0]);
    if (sig === needsSig) return;
    const swap = !!shown && shown.key === id + ":" + at && !shown.screen && pv.screen && !!needsHost.querySelector(".perm");
    if (swap && hover && !sent && !why) return;      // drawn when the pointer leaves the answers
    needsSig = sig; shown = { key: id + ":" + at, screen: pv.screen }; hover = false;
    if (swap) swappedAt = Date.now();
    clear(needsHost);
    const onTerminal = async () => {
      if (!pv.held || pv.screen || pv.link == null) return v.setTab("term");      // the dialog is on the terminal already
      stalls.delete(at); answering.set(at, "link"); redraw();      // held by the hook: hand the question back first, so the terminal shows it
      const r = await v.call(answerMessage(id, pv.link, "", held((s.needs.options.find((o) => o.n === pv.link) || {}).label)));
      answering.delete(at);
      if (!r) failed(v.lastErr() || "the answer was not sent"); else if (v.key() === chat) v.setTab("term");
    };
    needsHost.append(permCard(pv, { who, at, sent, why: why ? stalledBlock(why, { onTerminal: () => v.setTab("term") }) : null, onPick: (b) => { if (Date.now() - swappedAt >= SWAP_MS) pickDigit(b.n, "", fold(b), seen(b)); }, onTerminal,
      onHover: (on) => { hover = on; if (!on) v.redraw(); } }));
  }
  // Another chat, or none: the card of the one before must not stay.
  function reset() { composer.setReply(null); clear(needsHost); needsSig = ""; done = null; sending = ""; shown = null; hover = false; }
  /** The person has clicked an answer on the card that is up for this chat now (the server may not have taken it yet). */
  const answered = (s) => !!(s && s.needs && answering.has(keyOf(s.needs)));
  return { draw, reset, answered };
}
