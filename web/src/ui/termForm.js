// The cards for what Claude asks on its own screen, beyond a numbered permission menu: its question form (one or several questions, single or multiple choice,
// and the person's own words), the plan it wants approval for, and the review page of a longer form. The card only collects the choice; the server types it
// into the terminal (v2/form-answer.js) and checks the screen as it goes.
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { createForm, planLabel } from "../lib/termData.js";

/**
 * questionCard({ form, sent, onSubmit(answers), onTerminal }) -> { el, destroy }
 *  form: { questions: [{ question, header, multiSelect, options: [{ label, description }] }], canOther, page }
 *  sent: the answer is on its way (the card is locked). onTerminal: "answer it in the Terminal tab".
 */
export function questionCard({ form, sent, onSubmit, onTerminal }) {
  let locked = !!sent; const fm = createForm(form.questions), note = h("div", { class: "tneeds-m", hidden: true }), btn = h("button", { type: "button", class: "btn btn--primary qf-submit" }, "Send answer" + (form.questions.length > 1 ? "s" : ""));
  const sync = () => { btn.disabled = locked || !fm.complete(); };
  const blocks = form.questions.map((q, i) => {
    const multi = !!q.multiSelect, group = "qf-" + Math.random().toString(36).slice(2, 8) + "-" + i, inputs = [];
    const row = (inputEl, body, cls) => h("label", { class: "qf-opt" + (cls || "") }, inputEl, body);
    const opts = q.options.map((o, j) => {
      const inp = h("input", { type: multi ? "checkbox" : "radio", name: group, disabled: locked, "aria-label": o.label });
      inp.addEventListener("change", () => { fm.pick(i, j); refresh(); });
      inputs.push(inp);
      return row(inp, h("span", { class: "qf-t" }, h("b", null, o.label), o.description ? h("small", null, o.description) : null));
    });
    let otherInp = null, otherBox = null;
    if (form.canOther) {
      otherBox = h("input", { type: multi ? "checkbox" : "radio", name: group, disabled: locked, "aria-label": "Something else" });
      otherInp = h("input", { type: "text", class: "field qf-text", placeholder: "Something else…", maxlength: "500", disabled: locked, "aria-label": "Your own answer to: " + q.question, autocomplete: "off" });
      otherInp.addEventListener("input", () => { fm.setOther(i, otherInp.value); refresh(); });
      otherBox.addEventListener("change", () => { if (otherBox.checked) otherInp.focus(); });
      otherInp.addEventListener("focus", () => { if (!multi) otherBox.checked = true; });
      opts.push(row(otherBox, otherInp, " qf-opt--other"));
    }
    const refresh = () => {
      inputs.forEach((inp, j) => { inp.checked = fm.picked(i, j); });
      if (otherBox) otherBox.checked = !!fm.other(i).trim();
      if (otherInp && otherInp.value !== fm.other(i)) otherInp.value = fm.other(i);
      block.classList.toggle("qf-q--done", fm.done(i)); sync();
    };
    const block = h("div", { class: "qf-q", role: "group", "aria-label": q.question },
      h("div", { class: "qf-h" }, q.header ? h("span", { class: "qf-chip" }, q.header) : null, h("span", { class: "qf-n" }, multi ? "choose any" : "choose one")),
      h("div", { class: "qf-text-q" }, q.question), h("div", { class: "qf-opts" }, ...opts));
    return block;
  });
  btn.addEventListener("click", () => { if (!btn.disabled) onSubmit(fm.answers()); });
  sync();
  const el = h("div", { class: "qf" }, ...blocks, note, h("div", { class: "tneeds-b" }, btn, onTerminal ? h("button", { type: "button", class: "btn btn--ghost", onClick: onTerminal }, "Answer in Terminal") : null));
  const setLock = (on, text) => { locked = on; el.querySelectorAll("input").forEach((x) => { x.disabled = on; }); note.hidden = !text; note.textContent = text || ""; sync(); };
  return { el, lock: (text) => setLock(true, text), unlock: () => setLock(false, "") };
}

/** The answer did not get through (the server's reason, or "no reaction"): a visible error and the way out. Shown on the card instead of a spinner that waits for ever. */
export function stalledBlock(message, { onTerminal }) {
  return h("div", { class: "qf-stalled", role: "alert" },
    h("div", { class: "tneeds-m tneeds-err" }, "The answer did not go through: " + message),
    onTerminal ? h("div", { class: "tneeds-b" }, h("button", { type: "button", class: "btn", onClick: onTerminal }, "Answer in the Terminal")) : null);
}

/**
 * The plan Claude wants approved, as the Terminal dialog shows it: the plan's heading, the plan itself (open, scrolling inside the card, with a toggle to fold it), then Claude's own
 * choices as buttons (the screen's full line is the tooltip). The "Tell Claude what to change" line does not answer by itself: it calls onFeedback(n) and the person types in the composer
 * (fb = that line's number while that is going on; the buttons give way to a short note and Back, or Esc).
 * { sent, fb, folded, onPick(n), onFeedback(n), onBack(), onFold(folded) }
 */
export function planBlock(nv, { sent, fb = 0, folded = false, onPick, onFeedback = onPick, onBack = () => {}, onFold = () => {} }) {
  let det = null;
  if (nv.plan) {
    det = h("details", { class: "qf-plan-d" }, h("summary", null, folded ? "Read the plan" : "Hide the plan"), h("pre", { class: "qf-plan-text" }, h("code", null, nv.plan)));
    det.open = !folded;
    det.addEventListener("toggle", () => { det.firstChild.textContent = det.open ? "Hide the plan" : "Read the plan"; onFold(!det.open); });
  }
  const choice = (b) => h("button", { type: "button", class: "btn" + (b.primary ? " btn--primary" : ""), title: b.title || b.label, disabled: !!sent, onClick: () => (b.feedback ? onFeedback(b.n) : onPick(b.n)) }, b.label);
  return h("div", { class: "qf-plan" },
    nv.planTitle ? h("div", { class: "qf-plan-title" }, nv.planTitle) : null,
    det,
    fb ? h("div", { class: "tneeds-b qf-plan-b" }, h("span", { class: "tneeds-m" }, "Type what to change in the box below, then Send."), h("button", { type: "button", class: "btn", onClick: onBack }, "Back to the choices"))
      : h("div", { class: "tneeds-b qf-plan-b" }, ...nv.buttons.map(choice)));
}

export const HOME_WARNING = "This is your home folder, so Claude can reach all your files.";

/** Claude Code stopped at a question of its own before this chat started (trust this folder, the fullscreen display ...). Nothing here answers it for the person: what the terminal shows, and a button to the Terminal tab.
 *  The folder-trust question alone (nv.answerable) has two buttons that answer it, and only a click does. The card is tight: the folder is on its title line (ui/termNeeds.js), a home folder
 *  gets one short amber line with a warning icon, and one row holds "Trust" (primary), "No, exit" and, on the right, the Terminal tab as a quiet link. A click shows at once: the clicked button reads
 *  "Trusting…" (or "Exiting…") and both lock. sent: the answer ("yes" or "no") is already on its way, so a redraw keeps that look. */
const NL = String.fromCharCode(10);
export function startupBlock(nv, { onTerminal, onTrust, sent }) {
  if (nv.answerable && onTrust) {
    const wasNo = sent === "no";
    const yes = h("button", { class: "btn btn--primary", type: "button", disabled: !!sent, "aria-label": "Trust this folder", title: "Trust this folder" }, sent && !wasNo ? "Trusting…" : "Trust");
    const no = h("button", { class: "btn", type: "button", disabled: !!sent }, wasNo ? "Exiting…" : "No, exit");
    const pick = (answer, btn, busy) => { if (yes.disabled || no.disabled) return; yes.disabled = true; no.disabled = true; btn.textContent = busy; btn.setAttribute("aria-busy", "true"); onTrust(answer); };
    yes.addEventListener("click", () => pick("yes", yes, "Trusting…")); no.addEventListener("click", () => pick("no", no, "Exiting…"));
    return h("div", { class: "qf-startup qf-trust" },
      nv.home ? h("div", { class: "qf-trust-home", role: "note" }, h("span", { class: "qf-trust-ic", "aria-hidden": "true" }, icon("warn", 14)), h("span", null, HOME_WARNING)) : null,
      h("div", { class: "tneeds-b qf-trust-b" }, yes, no, h("span", { class: "grow" }), h("button", { class: "btn btn--ghost btn--sm qf-trust-term", type: "button", onClick: onTerminal }, "Open Terminal")));
  }
  return h("div", { class: "qf-startup" },
    nv.screen && nv.screen.length ? h("pre", { class: "tneeds-pre" }, h("code", null, nv.screen.join(NL))) : null,
    h("div", { class: "tneeds-b" }, h("button", { class: "btn btn--primary", type: "button", onClick: onTerminal }, "Open Terminal"), h("span", { class: "tneeds-m" }, "This chat carries on by itself once you have answered it there.")));
}

/** The folder-trust card after the answer was taken: one line (the folder trusted, or the chat closing). answer: "yes" | "no". */
export function trustDoneLine(answer, cwd) {
  const yes = answer === "yes";
  return h("div", { class: "tneeds ask tneeds--done", role: "status", dataset: { kind: "startup" } },
    h("span", { class: "tneeds-ok", "aria-hidden": "true" }, icon(yes ? "check" : "x", 14)),
    h("b", null, yes ? "Folder trusted" : "Not trusted. Closing the chat."),
    cwd && yes ? h("code", { class: "mono tneeds-path", title: cwd }, cwd) : null);
}

/** The review page of a longer form: each question with the answer Claude shows, then Submit / Cancel. */
export function reviewBlock(nv, { sent, onPick }) {
  const r = nv.review || { answers: [], warning: "" };
  return h("div", { class: "qf-review" },
    ...r.answers.map((a) => h("div", { class: "qf-ans" }, h("span", { class: "qf-ans-q" }, a.question), h("b", null, a.answer || "(no answer)"))),
    r.warning ? h("div", { class: "tneeds-m" }, "⚠ " + r.warning) : null,
    h("div", { class: "tneeds-b" }, ...nv.buttons.map((b) => h("button", { type: "button", class: "btn" + (b.primary ? " btn--primary" : "") + (b.danger ? " btn--danger" : ""), disabled: !!sent, onClick: () => onPick(b.n) }, h("span", { class: "mono nkey" }, String(b.n)), b.title || b.label))));
}
