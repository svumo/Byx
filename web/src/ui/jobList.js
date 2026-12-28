// The jobs of a chat (lib/jobs.js): one plain line per job, its steps under it, and under a step its command or input and the start of its output. Everything is updated
// in place, so what the person opened, focused or scrolled stays. createTermLog (ui/termChat.js) listens once for every job's buttons. DOM nodes only, never innerHTML.
import { h, clear } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { decisionLabel, askView } from "../lib/termData.js";
import { kindOf, isScript } from "../lib/activityRows.js";
import { jobView } from "../lib/jobs.js";
import { stepText, describeAll } from "../lib/stepWords.js";
import { askJobSentences, clipSentence, hasJobSentences } from "../lib/jobSentences.js";
import { stepDiff } from "../lib/diff.js";
import { LINKS_MAX } from "../lib/agents.js";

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
const pre = (cls, text) => h("pre", { class: cls }, h("code", null, text));
const LIVE_STEPS = 5;      // a job at work shows its newest steps; the ones before them are behind a button, so a job of many calls does not fill the chat. Only while nobody reads it (follow)
const LONG_MS = 5000;      // a step that took longer shows its time without being pointed at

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
  if (plan) box.append(pre("jin tplan", plan));
  const diff = stepDiff(s.name, input, rec.all ? Infinity : undefined);      // the Input block is left out beside a diff, so Show all must give the whole change
  if (diff) box.append(diffEl(diff, !full && s.truncated));
  const put = !ask && !plan && !diff ? inputText(s, input) : "";
  if (put) box.append(pre("jin", put));
  const short = !full && isShort(s);
  let more = short || !!(diff && diff.more), lines = 0;
  if (res) {
    const got = full && full.output != null ? full.output : res.text;
    const held = got && got.trim() ? got : bad ? "(failed)" : "(no output)";
    const text = rec.all ? held : peek(held);
    if (text !== held) { more = true; if (!short) lines = held.replace(/\n+$/, "").split("\n").length; }
    box.append(pre("jout" + (bad ? " bad" : ""), text));
  } else if (item.state !== "done") box.append(h("div", { class: "tpend" }, item.state === "noresult" ? "No result" : "Waiting for the result"));
  if (full && full.cut) box.append(h("div", { class: "jnote" }, "Cut at 1,000,000 characters: the rest is only in the session file."));
  if (short && rec.gone) box.append(h("div", { class: "jnote" }, "Shortened: the rest can't be shown here."));
  else if (short && rec.failed) box.append(h("div", { class: "jnote", role: "status" }, "Could not load the rest. This is shortened."), h("button", { class: "jall", type: "button", dataset: { act: "all" } }, "Try again"));
  else if (more) box.append(h("button", { class: "jall", type: "button", dataset: { act: "all" }, disabled: rec.loading ? true : null }, rec.loading ? "Loading…" : lines > PEEK_LINES ? "Show all " + lines + " lines" : "Show all"));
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
  const top = h("button", { class: "jstep-top", type: "button", "aria-expanded": "false", dataset: { act: "step" } }, icon("act-" + kind, 16), words, h("span", { class: "jstep-chev", "aria-hidden": "true" }, icon("chevron", 14)),
    item.state === "failed" ? h("span", { class: "jsr" }, "failed") : null,
    dec ? h("span", { class: "tdec" + (s.result.decision === "denied" ? " tdec--no" : "") }, dec) : null,
    item.note && item.state === "done" ? h("span", { class: "jnote" }, item.note) : null,      // what the output itself states: "6 matches" on a search
    item.lines ? linesEl(item.lines) : null, time);
  const el = h("div", { class: "jstep" + (item.state === "failed" ? " bad" : ""), dataset: { id: s.id } }, top, box);
  const rec = { el, top, words, time, box, item, open: false, all: false, full: null, loading: false, failed: false, gone: false };
  el._step = rec;
  return rec;
}

// Is this the same call saying the same thing? The Server sends a whole message again when one call of it changes, so the others come as new objects with the same content.
const content = (item) => { const s = item.step; return JSON.stringify([item.state, item.lines, item.note, s.name, s.input, s.truncated, s.result]); };
const sameCall = (a, b) => a.step === b.step ? a.state === b.state : a.state === b.state && content(a) === content(b);

// words: { learning, extra (a sentence from lib/jobSentences.js) }
function paintStep(rec, item, { learning = false, extra = "" } = {}) {
  rec.item = item;
  setText(rec.words, stepText(item, { learning, extra })); rec.words.setAttribute("title", rec.words.textContent);
  setText(rec.time, item.state === "noresult" ? "No result" : item.state === "stopped" ? "Stopped" : item.state === "running" ? secs(item.time) || "running" : item.time == null ? "" : dur(item.time));
  rec.time.className = "jt" + (item.state === "noresult" || item.state === "stopped" || item.time > LONG_MS ? " jt--long" : "");
}
function openStep(rec, open) {
  rec.open = open; rec.top.setAttribute("aria-expanded", String(open)); rec.box.hidden = !open;
  if (open && !rec.box.firstChild) fillBody(rec);
}

/** One job. update(entry, { live, current, learning, earlier, follow, now }) draws it (follow: the log is at its end, so the steps before the newest five may go); el._job.act(act, button) is what the log calls on a press. fullCall(callId): one call in full from the server
 *  (-> { ok, input, output, cut }, { gone: true } when it can't say, null when the request failed). */
export function createJob({ fullCall = null } = {}) {
  const title = h("span", { class: "job-t" }), count = h("span", { class: "job-n" }), bad = h("span", { class: "job-bad" }), note = h("span", { class: "job-n" }), side = h("span", { class: "job-n" });
  const top = h("button", { class: "job-top", type: "button", dataset: { act: "job" } }, h("span", { class: "job-dot", "aria-hidden": "true" }), title, count, h("span", { class: "job-chev", "aria-hidden": "true" }, icon("chevron", 14)), bad, note, side);
  const box = h("div", { class: "job-steps" }), links = h("div", { class: "job-agents", hidden: true }), el = h("div", { class: "job" }, top, box, links), steps = new Map();
  let onAgent = null, onAgents = null, linkSig = "";
  // "Open sub-agent" under the job whose call started one, also after it finished; a script that started several: up to 3, then the list
  function paintLinks(agents) {
    const ids = new Set(entry.steps.map((s) => s.id).concat(entry.script ? [entry.script.id] : [])), mine = agents.filter((a) => a.step && ids.has(a.step));
    const sig = mine.map((a) => a.id + ":" + a.name).join(",");
    if (sig === linkSig) return;
    linkSig = sig; clear(links); links.hidden = !mine.length;
    links.append(...mine.slice(0, LINKS_MAX).map((a) => h("button", { class: "jall jagent", type: "button", title: a.name, dataset: { act: "agent", agent: a.id } }, "Open sub-agent" + (mine.length > 1 ? ": " + a.name : ""))),
      ...(mine.length > LINKS_MAX ? [h("button", { class: "jall jagent", type: "button", dataset: { act: "agents" } }, "All " + mine.length + " sub-agents")] : []));
  }
  let learning = false, earlier = () => [], extra = null, asked = "";      // Learning, the titles above this job, and the sentences another source gave for the job as it is (asked: what it was asked for)
  // picked: the person's own open or closed. touched: they opened a step, so the job does not fold by itself when its work ends.
  // allSteps: they asked for the earlier steps of a job at work. cut: the first of the newest steps as last trimmed (its id); it moves on only while the log follows its end and
  // no step was opened, so nothing leaves the list above what the person reads.
  const before = h("button", { class: "jall jearlier", type: "button", dataset: { act: "earlier" } });
  let picked = null, touched = false, allSteps = false, cut = null, follow = true, shut = true, view = null, entry = null, ticking = false;

  // The job's line: Claude's description, else words built from the steps. In Learning: another source's sentence first, and the built words are the steps' own.
  function builtTitle() {
    if (view.described) return view.title;
    const calls = view.items.filter((i) => i.step !== entry.script), busy = calls.filter((i) => i.state === "running");
    return describeAll(view.state === "running" && busy.length ? busy : calls.length ? calls : view.items) || (view.state === "running" ? "Working" : view.title);
  }
  function paintTitle() {
    const text = learning ? clipSentence(extra && extra.title) || builtTitle() : view.title;
    setText(title, text); title.setAttribute("title", text);
  }
  function ask() {
    if (!learning) { extra = null; asked = ""; return; }
    const sig = JSON.stringify(view.items.map((i) => [i.id, i.state]));
    if (sig === asked) return;
    asked = sig; extra = null;
    if (view.state === "running" || !hasJobSentences()) return;
    askJobSentences({ title: builtTitle(), state: view.state, earlier: earlier() }, view.items.map((i) => i.step), (v) => {
      if (sig !== asked || !learning) return;      // the job changed, or Learning went off, while it was on its way
      extra = v; paintTitle(); if (!shut) paintSteps();
    });
  }

  function paintSteps() {
    let prev = null; const keep = new Set(), newest = Math.max(0, view.items.length - LIVE_STEPS), at = cut == null ? -1 : view.items.findIndex((i) => i.id === cut);
    const from = view.state !== "running" || allSteps ? 0 : at < 0 || (follow && !touched) ? newest : Math.min(at, newest);
    cut = view.items[from] ? view.items[from].id : null;
    const stays = (i) => { const r = steps.get(i.id); return i.state === "running" || !!r && (r.open || r.el.contains(document.activeElement)); };      // at work, opened or focused: it does not leave the list
    const shown = view.items.filter((i, n) => n >= from || stays(i)), hiddenN = view.items.length - shown.length;
    if (hiddenN) { setText(before, "Show " + hiddenN + " earlier step" + (hiddenN > 1 ? "s" : "")); if (box.firstChild !== before) box.insertBefore(before, box.firstChild); prev = before; }
    else if (before.parentNode) before.remove();
    for (const item of shown) {
      keep.add(item.id);
      let rec = steps.get(item.id);
      if (!rec || !sameCall(rec.item, item)) {
        const next = makeStep(item);
        if (rec) {      // what was open and focused in the old one carries over
          const focused = rec.el.contains(document.activeElement);
          next.all = rec.all; next.gone = rec.gone; paintStep(next, item, { learning }); openStep(next, rec.open);
          rec.el.replaceWith(next.el);
          if (rec.open && rec.all && !rec.gone && isShort(item.step)) showAll(next, fullCall);      // the whole of it was asked for, and it has changed since
          if (focused) next.top.focus();
        }
        rec = next; steps.set(item.id, rec);
      }
      paintStep(rec, item, { learning, extra: clipSentence(extra && extra.steps && extra.steps[item.id]) });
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

  function update(e, { live = false, current = false, learning: on = false, earlier: above = () => [], follow: end = true, now = Date.now(), agents = [], onAgent: open = null, onAgents: list = null } = {}) {
    onAgent = open; onAgents = list;
    follow = end; entry = e; view = jobView(e, { live, current, now }); ticking = view.ticking; learning = on; earlier = above; ask();
    if (el.getAttribute("data-state") !== view.state) { el.setAttribute("data-state", view.state); el.className = "job job--" + view.state + (shut ? " job--shut" : ""); }
    paintTitle();
    const n = view.items.length;
    setText(count, n ? n + (n === 1 ? " step" : " steps") : "");
    setText(bad, view.failed ? view.failed + " didn't work" : "");
    setText(note, view.state === "noresult" ? "No result" : view.state === "stopped" ? "Stopped" : "");
    setText(side, e.side ? "+" + e.side + " subagent" : "");
    if (e.side) side.setAttribute("title", e.side + " subagent message" + (e.side > 1 ? "s" : "") + " hidden");
    paintLinks(agents);
    fold();
  }

  function act(what, button) {
    if (what === "agent") { if (onAgent) onAgent(button.getAttribute("data-agent")); return; }
    if (what === "agents") { if (onAgents) onAgents(button); return; }
    if (what === "job") { picked = !shut; fold(); return; }
    if (what === "earlier") { allSteps = true; paintSteps(); const first = view.items[0] && steps.get(view.items[0].id); if (first) first.top.focus(); return; }
    const step = button.closest(".jstep"), rec = step && step._step; if (!rec) return;
    touched = true;
    if (what === "step") return openStep(rec, !rec.open);
    if (what === "all") { showAll(rec, fullCall); rec.top.focus(); }
  }

  const api = { el, update, act, get title() { return title.textContent; }, get ticking() { return ticking && !shut; }, get shut() { return shut; }, get entry() { return entry; } };
  el._job = api;
  return api;
}

/** The one click listener of a log, for every job in it. */
export function onJobClick(e) {
  const button = e.target && e.target.closest ? e.target.closest("[data-act]") : null, job = button && button.closest(".job");
  if (job && job._job) job._job.act(button.getAttribute("data-act"), button);
}
