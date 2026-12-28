// The jobs of a chat (lib/jobs.js): one plain line per job, its steps under it, and under a step its command or input and the start of its output. Everything is updated
// in place, so what the person opened, focused or scrolled stays. createTermLog (ui/termChat.js) listens once for every job's buttons. DOM nodes only, never innerHTML.
import { h, clear } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { decisionLabel, askView } from "../lib/termData.js";
import { kindOf, isScript } from "../lib/activityRows.js";
import { jobView } from "../lib/jobs.js";
import { stepText, describe } from "../lib/stepWords.js";
import { askJobSentences } from "../lib/jobSentences.js";
import { stepDiff } from "../lib/diff.js";

export function dur(ms) {
  if (ms < 10000) return (ms / 1000).toFixed(1) + "s";
  const s = Math.round(ms / 1000);      // rounded once, so no clock ever says "1m 60s"
  return s >= 3600 ? Math.floor(s / 3600) + "h " + Math.floor((s % 3600) / 60) + "m" : s >= 60 ? Math.floor(s / 60) + "m " + String(s % 60).padStart(2, "0") + "s" : s + "s";
}
export const secs = (ms) => (ms == null ? "" : dur(Math.floor(ms / 1000) * 1000).replace(/\.\ds$/, "s"));      // a running clock counts whole seconds

const PEEK_LINES = 6, PEEK_CHARS = 1500;
/** The start of an output: its first lines. */
export const peek = (text) => String(text).split("\n", PEEK_LINES).join("\n").slice(0, PEEK_CHARS);

const setText = (el, v) => { if (el.textContent !== v) el.textContent = v; };
const DIFF_CLS = { "+": "tdiff-a", "-": "tdiff-d", " ": "tdiff-c" };
function diffEl(d, shortened) {
  return h("div", { class: "tdiff", role: "group", "aria-label": "Changes" + (d.file ? " to " + d.file : "") },
    d.file ? h("div", { class: "tdiff-h" }, d.file) : null,
    shortened ? h("div", { class: "tdiff-m" }, "Shortened: only the start of this change is shown") : null,
    ...d.lines.map((l) => h("div", { class: DIFF_CLS[l.t] || "tdiff-c" }, l.t + l.s)),
    d.more ? h("div", { class: "tdiff-m" }, d.more + " more line" + (d.more > 1 ? "s" : "")) : null);
}
const linesEl = (l) => h("span", { class: "jlines" }, h("span", { class: "jadd" }, "+" + l.add), " ", h("span", { class: "jdel" }, "−" + l.del));
const block = (label, text, bad) => h("div", { class: "jio" + (bad ? " bad" : "") }, h("div", { class: "jio-h" }, label), h("pre", null, h("code", null, text)));

// What was put in: the script's code, a command, else the input as JSON.
function inputText(s, input) {
  if (typeof input === "string") return input;
  const i = input && typeof input === "object" ? input : {};
  if (isScript(s) && typeof i.code === "string") return i.code;
  const cmd = i.command != null ? i.command : i.cmd;
  if (typeof cmd === "string") return cmd;
  return Object.keys(i).length ? JSON.stringify(i, null, 2) : "";
}

// Did the page get only the start of this call's input or output?
const isShort = (s) => !!(s.truncated || (s.result && s.result.truncated));

// The inside of an opened step. rec.all: the person pressed Show all. rec.full: { input, output, cut } as the server answered, when the page's own text was shortened.
function fillBody(rec) {
  const { item, box, full } = rec, s = item.step, res = s.result, bad = !!(res && res.isError);
  clear(box);
  const ask = s.name === "AskUserQuestion" ? askView(s) : null;      // Claude's own questions and plan read as text
  if (ask) box.append(h("div", { class: "task" }, ...ask.map((q) => h("div", { class: "task-q" },
    h("div", { class: "task-t" }, q.header ? h("span", { class: "qf-chip" }, q.header) : null, q.question),
    h("div", { class: "task-o" }, ...q.options.map((o) => h("span", { class: "task-opt" + (q.answer != null && q.answer.toLowerCase().includes(o.toLowerCase()) ? " on" : "") }, o))),
    q.answer != null ? h("div", { class: "task-a" }, "→ ", h("b", null, q.answer)) : h("div", { class: "tpend" }, "Waiting for your answer")))));
  const input = full ? full.input : s.input;
  const plan = s.name === "ExitPlanMode" && input && typeof input.plan === "string" && input.plan.trim() ? input.plan : "";
  if (plan) box.append(h("div", { class: "jio" }, h("div", { class: "jio-h" }, "Plan"), h("pre", { class: "tplan" }, h("code", null, plan))));
  const diff = stepDiff(s.name, input, rec.all ? Infinity : undefined);      // the Input block is left out beside a diff, so Show all must give the whole change
  if (diff) box.append(diffEl(diff, !full && s.truncated));
  const put = !ask && !plan && !diff ? inputText(s, input) : "";
  if (put) box.append(block((isScript(s) ? "Script" : "Input") + (!full && s.truncated ? " (shortened)" : ""), put));
  const short = !full && isShort(s);
  let more = short || !!(diff && diff.more);
  if (res) {
    const got = full && full.output != null ? full.output : res.text;
    const held = got && got.trim() ? got : bad ? "(failed)" : "(no output)";
    const text = rec.all ? held : peek(held);
    if (text !== held) more = true;
    box.append(block("Output" + (bad ? " · failed" : "") + (short && res.truncated ? " (shortened)" : ""), text, bad));
  } else if (item.state !== "done") box.append(h("div", { class: "tpend" }, item.state === "noresult" ? "No result" : "Waiting for the result"));
  if (full && full.cut) box.append(h("div", { class: "jnote" }, "Cut at 1,000,000 characters: the rest is only in the session file."));
  if (short && rec.gone) box.append(h("div", { class: "jnote" }, "Shortened: the rest can't be shown here."));
  else if (short && rec.failed) box.append(h("div", { class: "jnote", role: "status" }, "Could not load the rest. This is shortened."), h("button", { class: "btn btn--sm jall", type: "button", dataset: { act: "all" } }, "Try again"));
  else if (more) box.append(h("button", { class: "btn btn--sm jall", type: "button", dataset: { act: "all" }, disabled: rec.loading ? true : null }, rec.loading ? "Loading…" : "Show all"));
}

// Show all: the held text in full, and when that was shortened, the whole of it from the server. A late answer lands on the step it was asked for, which a chat that
// has changed since no longer shows.
function showAll(rec, fullCall) {
  const s = rec.item.step;
  rec.all = true;
  if (!isShort(s) || rec.loading) return fillBody(rec);
  if (!fullCall) { rec.gone = true; return fillBody(rec); }
  rec.loading = true; rec.failed = false; fillBody(rec);
  const done = (r) => { rec.loading = false; if (r && r.ok) rec.full = r; else if (r && r.gone) rec.gone = true; else rec.failed = true; fillBody(rec); };
  Promise.resolve(fullCall(s.id)).then(done, () => done(null));
}

function makeStep(item) {
  const s = item.step, kind = isScript(s) ? "run" : kindOf(s), dec = s.result && s.result.decision !== "once" ? decisionLabel(s.result.decision) : "";      // "allowed once" on every row was noise
  const words = h("span", { class: "jstep-w" }), time = h("span", { class: "jt", "aria-live": "off" }), box = h("div", { class: "jbody", hidden: true });
  const top = h("button", { class: "jstep-top", type: "button", "aria-expanded": "false", dataset: { act: "step" } }, icon("act-" + kind, 16), words,
    item.state === "failed" ? h("span", { class: "jsr" }, "failed") : null,
    dec ? h("span", { class: "tdec" + (s.result.decision === "denied" ? " tdec--no" : "") }, dec) : null,
    item.note && item.state === "done" ? h("span", { class: "jnote" }, item.note) : null,      // what the output itself states: "6 matches" on a search
    item.lines ? linesEl(item.lines) : null, time);
  const why = h("div", { class: "jstep-x", hidden: true });
  const el = h("div", { class: "jstep" + (item.state === "failed" ? " bad" : ""), dataset: { id: s.id } }, top, why, box);
  const rec = { el, top, words, explain: why, time, box, item, open: false, all: false, full: null, loading: false, failed: false, gone: false };
  el._step = rec;
  return rec;
}

// words: { learning, extra (a sentence from lib/jobSentences.js), explain (the tool's one line, or "") }
function paintStep(rec, item, { learning = false, extra = "", explain = "" } = {}) {
  rec.item = item;
  setText(rec.words, stepText(item, { learning, extra })); rec.words.setAttribute("title", rec.words.textContent);
  setText(rec.explain, explain); rec.explain.hidden = !explain;
  setText(rec.time, item.state === "noresult" ? "No result" : item.state === "stopped" ? "Stopped" : item.state === "running" ? secs(item.time) || "running" : item.time == null ? "" : dur(item.time));
}
function openStep(rec, open) {
  rec.open = open; rec.top.setAttribute("aria-expanded", String(open)); rec.box.hidden = !open;
  if (open && !rec.box.firstChild) fillBody(rec);
}

/** One job. update(entry, { live, current, learning, who, now }) draws it; el._job.act(act, button) is what the log calls on a press. fullCall(callId): one call in full from the server
 *  (-> { ok, input, output, cut }, { gone: true } when it can't say, null when the request failed). */
export function createJob({ fullCall = null } = {}) {
  const title = h("span", { class: "job-t" }), count = h("span", { class: "job-n" }), bad = h("span", { class: "job-bad" }), note = h("span", { class: "job-n" }), side = h("span", { class: "job-n" });
  const top = h("button", { class: "job-top", type: "button", dataset: { act: "job" } }, h("span", { class: "job-dot", "aria-hidden": "true" }), title, count, bad, note, side, h("span", { class: "job-chev", "aria-hidden": "true" }, icon("chevron", 14)));
  const box = h("div", { class: "job-steps" }), el = h("div", { class: "job" }, top, box), steps = new Map();
  let learning = false, who = "", extra = null, asked = "";      // Learning, the chat's tool ("Claude", "Codex"), and the sentences another source gave for the job as it is (asked: what it was asked for)
  // picked: the person's own open or closed. touched: they opened a step, so the job does not fold by itself when its work ends.
  let picked = null, touched = false, shut = true, view = null, entry = null, ticking = false;

  const sentence = (v) => (typeof v === "string" ? v.trim().slice(0, 300) : "");
  // The job's line: Claude's description; in Learning also the sentence of a single step, or the built words as a sentence.
  function paintTitle() {
    let text = view.title;
    if (learning && !view.described) {
      const only = view.items.length === 1 ? describe(view.items[0].step) : null;
      text = sentence(extra && extra.title) || (only && only.text) || (who && view.items.length && view.state !== "running" ? who + " " + text[0].toLowerCase() + text.slice(1).replace(/, ([^,]*)$/, " and $1") : text);
    }
    setText(title, text); title.setAttribute("title", text);
  }
  function ask() {
    if (!learning) { extra = null; asked = ""; return; }
    const sig = JSON.stringify(view.items.map((i) => [i.id, i.state]));
    if (sig === asked) return;
    asked = sig; extra = null;
    if (view.state === "running") return;
    askJobSentences({ title: view.title, state: view.state }, view.items.map((i) => i.step), (v) => {
      if (sig !== asked || !learning) return;      // the job changed, or Learning went off, while it was on its way
      extra = v; paintTitle(); if (!shut) paintSteps();
    });
  }

  function paintSteps() {
    let prev = null; const keep = new Set(), seen = new Set();
    for (const item of view.items) {
      keep.add(item.id);
      let rec = steps.get(item.id);
      if (!rec || rec.item.step !== item.step || rec.item.state !== item.state) {
        const next = makeStep(item);
        if (rec) {      // what was open and focused in the old one carries over
          const focused = rec.el.contains(document.activeElement);
          next.all = rec.all; paintStep(next, item, { learning }); openStep(next, rec.open);
          rec.el.replaceWith(next.el);
          if (focused) next.top.focus();
        }
        rec = next; steps.set(item.id, rec);
      }
      const said = learning ? describe(item.step) : null, first = !!said && !seen.has(said.tool);
      if (said) seen.add(said.tool);
      paintStep(rec, item, { learning, extra: sentence(extra && extra.steps && extra.steps[item.id]), explain: first ? said.explain || "" : "" });
      const want = prev ? prev.nextSibling : box.firstChild;
      if (rec.el !== want) box.insertBefore(rec.el, want);
      prev = rec.el;
    }
    for (const [id, rec] of steps) if (!keep.has(id)) { rec.el.remove(); steps.delete(id); }
  }

  function fold() {
    const n = view.items.length;
    shut = !n || (picked != null ? picked : view.state !== "running" && !touched);
    el.classList.toggle("job--shut", shut); box.hidden = shut; top.disabled = !n;
    top.setAttribute("aria-expanded", String(!shut));
    if (!shut) paintSteps();      // steps are built when the job is first open
  }

  function update(e, { live = false, current = false, learning: on = false, who: tool = "", now = Date.now() } = {}) {
    entry = e; view = jobView(e, { live, current, now }); ticking = view.ticking; learning = on; who = tool; ask();
    if (el.getAttribute("data-state") !== view.state) { el.setAttribute("data-state", view.state); el.className = "job job--" + view.state + (shut ? " job--shut" : ""); }
    paintTitle();
    const n = view.items.length;
    setText(count, n ? n + (n === 1 ? " step" : " steps") : "");
    setText(bad, view.failed ? view.failed + " didn't work" : "");
    setText(note, view.state === "noresult" ? "No result" : view.state === "stopped" ? "Stopped" : "");
    setText(side, e.side ? "+" + e.side + " subagent" : "");
    if (e.side) side.setAttribute("title", e.side + " subagent message" + (e.side > 1 ? "s" : "") + " hidden");
    fold();
  }

  function act(what, button) {
    if (what === "job") { picked = !shut; fold(); return; }
    const step = button.closest(".jstep"), rec = step && step._step; if (!rec) return;
    touched = true;
    if (what === "step") return openStep(rec, !rec.open);
    if (what === "all") { showAll(rec, fullCall); rec.top.focus(); }
  }

  const api = { el, update, act, get ticking() { return ticking && !shut; }, get shut() { return shut; }, get entry() { return entry; } };
  el._job = api;
  return api;
}

/** The one click listener of a log, for every job in it. */
export function onJobClick(e) {
  const button = e.target && e.target.closest ? e.target.closest("[data-act]") : null, job = button && button.closest(".job");
  if (job && job._job) job._job.act(button.getAttribute("data-act"), button);
}
