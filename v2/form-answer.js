// Fills in Claude Code's AskUserQuestion form from the chat, key by key, the way a person would. Keys come from real runs of Claude Code 2.1.x:
//   single-select  a digit picks that row and goes on (to the next question, or sends the answer when it is the only question)
//   free text      the digit of the "Type something" row puts the cursor in its text box; type; Enter sends it / goes on
//   multi-select   a digit ticks or unticks that row in place; Right moves on (to the next question, or to the review page)
//   multi + text   arrive on the "Type something" row with Down, type (it ticks itself), Down leaves the box
//   review page    lists every answer; "1" submits (answerForm presses it by itself after the last answer; submitReview does it for a review page that is already open)
// Every step waits for the screen to show the step happened. If it does not, nothing more is sent (the form stays open for the Terminal tab).
// The review page is checked against what the person chose BEFORE "1" is sent.
const { parseScreen } = require("./dialog.js");

const RIGHT = "\x1b[C", LEFT = "\x1b[D", UP = "\x1b[A", DOWN = "\x1b[B";
class FormError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const norm = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
const same = (a, b) => { a = norm(a); b = norm(b); return !!a && !!b && (a.startsWith(b) || b.startsWith(a)); };      // the screen may show a long question cut or wrapped
const typed = (s) => String(s || "").replace(/[\x00-\x1f\x7f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 500);

/** The answers must fit the questions before a single key is sent. -> void | throws FormError("bad_answer") */
function check(questions, answers) {
  if (!Array.isArray(questions) || !questions.length || questions.length > 4) throw new FormError("bad_answer", "the form has no questions to answer");
  if (!Array.isArray(answers) || answers.length !== questions.length) throw new FormError("bad_answer", "answer every question");
  questions.forEach((q, i) => {
    const a = answers[i] || {}, picks = Array.isArray(a.picks) ? a.picks : [], text = typed(a.other), n = (q.options || []).length;
    if (!picks.every((p) => Number.isInteger(p) && p >= 0 && p < n)) throw new FormError("bad_answer", "an option is out of range in question " + (i + 1));
    if (new Set(picks).size !== picks.length) throw new FormError("bad_answer", "an option is picked twice in question " + (i + 1));
    if (!q.multiSelect && picks.length + (text ? 1 : 0) !== 1) throw new FormError("bad_answer", "pick exactly one answer for question " + (i + 1));
    if (q.multiSelect && !picks.length && !text) throw new FormError("bad_answer", "pick at least one answer for question " + (i + 1));
  });
}

/**
 * io = { rows() -> string[] | null, write(keys), sleep(ms) }
 * spec = { questions: [{ question, multiSelect, options: [{ label }] }], answers: [{ picks: [option index], other?: text }], submit?: false }
 * -> { submitted: boolean }. Throws FormError("bad_answer" | "screen_changed").
 */
async function answerForm(io, spec, opt = {}) {
  const { questions, answers } = spec, poll = opt.pollMs != null ? opt.pollMs : 40, limit = opt.timeoutMs != null ? opt.timeoutMs : 5000, now = opt.now || Date.now;
  check(questions, answers);
  const screen = () => { const r = io.rows(); return r ? parseScreen(r) : null; };
  const waitFor = async (pred) => { const t0 = now(); for (;;) { const d = screen(); if (pred(d)) return { ok: true, d }; if (now() - t0 > limit) return { ok: false, d }; await io.sleep(poll); } };
  const lost = (what) => new FormError("screen_changed", "the question on the screen is no longer what was expected (" + what + "); finish it in the Terminal tab");
  const isQ = (d) => d && d.kind === "question";
  const submit = spec.submit !== false;

  for (let i = 0; i < questions.length; i++) {
    const q = questions[i], a = answers[i], text = typed(a.other);
    const r = await waitFor((d) => isQ(d) && same(d.question, q.question) && (i === 0 || !d.tabs.length || !d.tabs[i - 1] || d.tabs[i - 1].done));
    if (!r.ok) throw lost("question " + (i + 1));
    let d = r.d;
    if (!!q.multiSelect !== d.multi) throw lost("single and multiple choice differ");
    // A digit typed while the highlight is on the free-text row goes into its box (its label is then the text): arrow up onto a listed answer first.
    const listed = (o) => !!o && (o.chat || q.options.some((x) => norm(x.label) === norm(o.label)));
    while (typeof d.cursor === "number" && d.cursor > 1 && !listed(d.options[d.cursor - 1])) {
      const from = d.cursor; io.write(UP);
      const up = await waitFor((x) => isQ(x) && x.cursor !== from);
      if (!up.ok) throw lost("the highlight did not leave the text box");
      d = up.d;
    }
    const other = d.options.find((o) => o.other);
    if (!d.multi) {
      if (text) {
        if (!other) throw lost("no free-text row");
        io.write(String(other.n));
        if (!(await waitFor((x) => isQ(x) && x.cursor === other.n)).ok) throw lost("the text box did not open");
        io.write(text); await io.sleep(opt.typeMs != null ? opt.typeMs : 120); io.write("\r");
      } else {
        const idx = a.picks[0], o = d.options[idx];
        if (!o || o.other || o.chat || norm(o.label) !== norm(q.options[idx].label)) throw lost("option " + (idx + 1) + " is not '" + q.options[idx].label + "'");
        io.write(String(idx + 1));
      }
    } else {
      const want = new Set(a.picks);
      for (let j = 0; j < q.options.length; j++) {
        const o = d.options[j], wantOn = want.has(j);
        if (!o || o.checked === null || o.other || norm(o.label) !== norm(q.options[j].label)) throw lost("option " + (j + 1) + " is not '" + q.options[j].label + "'");
        if (o.checked === wantOn) continue;
        io.write(String(j + 1));
        if (!(await waitFor((x) => isQ(x) && x.options[j] && x.options[j].checked === wantOn)).ok) throw lost("option " + (j + 1) + " did not " + (wantOn ? "tick" : "untick"));
      }
      if (text) {
        if (!other) throw lost("no free-text row");
        const cur = d.cursor; const here = typeof cur === "number" ? cur : 1;
        for (let k = here; k < other.n; k++) io.write(DOWN);
        if (!(await waitFor((x) => isQ(x) && x.cursor === other.n)).ok) throw lost("could not reach the free-text row");
        io.write(text);
        if (!(await waitFor((x) => isQ(x) && x.options[other.n - 1] && x.options[other.n - 1].checked && norm(x.options[other.n - 1].label) === norm(text))).ok) throw lost("the text did not appear");
        io.write(DOWN);                                   // leaves the text box
        await io.sleep(opt.typeMs != null ? opt.typeMs : 120);
      }
      const here = screen();      // on the Submit row (after free text) Right does nothing: Enter goes on; anywhere else Right does
      io.write(here && here.cursor === "submit" ? "\r" : RIGHT);
    }
  }
  if (!submit) return { submitted: false };
  // one single-choice question is sent by its own key: the form just closes
  if (questions.length === 1 && !questions[0].multiSelect) {
    if (!(await waitFor((d) => !isQ(d))).ok) throw lost("the answer was not accepted");
    return { submitted: true };
  }
  // after the last answer the form submits itself: the review page is checked against what was chosen, then Submit is pressed once
  await submitReview(io, opt, (review) => questions.forEach((q, i) => {
    const got = norm((review.answers[i] || {}).answer), a = answers[i];
    const wants = [...a.picks.map((p) => q.options[p].label), ...(typed(a.other) ? [typed(a.other)] : [])];
    if (!review.answers[i] || !wants.every((w) => got.includes(norm(w)))) throw lost("the review page shows '" + ((review.answers[i] || {}).answer || "nothing") + "' for question " + (i + 1));
  }));
  return { submitted: true };
}

/**
 * The review page of a form ("Review your answers" and 1. Submit answers / 2. Cancel): wait for it, check it, press Submit ONCE, and wait for it to go.
 * Nothing is pressed when the page warns that a question is unanswered, lists an empty answer, has no Submit as its first option, or when `verify(review)` (optional)
 * throws. Throws FormError("screen_changed") for each of those and when the page is still there after the key (never pressed twice: a second "1" could land on whatever
 * Claude shows next). -> { submitted: true }
 */
async function submitReview(io, opt = {}, verify) {
  const poll = opt.pollMs != null ? opt.pollMs : 40, limit = opt.timeoutMs != null ? opt.timeoutMs : 5000, now = opt.now || Date.now;
  const screen = () => { const r = io.rows(); return r ? parseScreen(r) : null; };
  const waitFor = async (pred) => { const t0 = now(); for (;;) { const d = screen(); if (pred(d)) return { ok: true, d }; if (now() - t0 > limit) return { ok: false, d }; await io.sleep(poll); } };
  const lost = (what) => new FormError("screen_changed", "the question on the screen is no longer what was expected (" + what + "); finish it in the Terminal tab");
  const rv = await waitFor((d) => d && d.kind === "review");
  if (!rv.ok) throw lost("the review page did not open");
  const review = rv.d;
  if (review.warning) throw lost("the review page says " + review.warning);
  if (!review.answers.length || review.answers.some((a) => !a.answer)) throw lost("the review page lists a question with no answer");
  if (verify) verify(review);
  if (!/submit/i.test((review.options[0] || {}).label || "")) throw lost("no Submit option on the review page");
  io.write("1");
  if (!(await waitFor((d) => !d || d.kind !== "review")).ok) throw lost("the answers were not accepted");
  return { submitted: true };
}

/**
 * Reads every page of a form that has several questions (the screen shows one at a time; Claude has not written the call to its transcript yet), by moving
 * Right through the pages and Left back to the first. Nothing is answered. -> [{ question, header, multiSelect, options: [{ label, description }], canOther }]
 * or null when the form is not freshly open on its first page. Throws FormError("screen_changed") if a page does not come up (the form is left where it is).
 */
async function surveyForm(io, opt = {}) {
  const poll = opt.pollMs != null ? opt.pollMs : 40, limit = opt.timeoutMs != null ? opt.timeoutMs : 5000, now = opt.now || Date.now;
  const screen = () => { const r = io.rows(); return r ? parseScreen(r) : null; };
  const waitFor = async (pred) => { const t0 = now(); for (;;) { const d = screen(); if (pred(d)) return d; if (now() - t0 > limit) return null; await io.sleep(poll); } };
  const first = screen();
  if (!first || first.kind !== "question" || first.tabs.length < 2 || first.tabs.some((x) => x.done)) return null;
  const page = (d, i) => ({ question: d.question, header: (d.tabs[i] && d.tabs[i].label) || d.header || "", multiSelect: d.multi, canOther: d.options.some((o) => o.other),
    options: d.options.filter((o) => !o.other && !o.chat).map((o) => ({ label: o.label, description: o.description || "" })) });
  const pages = [page(first, 0)], n = first.tabs.length;
  for (let i = 1; i < n; i++) {
    io.write(RIGHT);
    const d = await waitFor((x) => x && x.kind === "question" && !pages.some((p) => same(p.question, x.question)));
    if (!d) throw new FormError("screen_changed", "page " + (i + 1) + " of the form did not open");
    pages.push(page(d, i));
  }
  for (let i = 1; i < n; i++) io.write(LEFT);
  if (!(await waitFor((x) => x && x.kind === "question" && same(x.question, pages[0].question)))) throw new FormError("screen_changed", "could not go back to the first question");
  return pages;
}

module.exports = { answerForm, submitReview, surveyForm, FormError, check };
