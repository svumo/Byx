// A chat's tool calls as jobs (pure, unit-tested in node). A job is one script with the calls it made, or a run of neighbouring calls outside a script; a step is one
// call of a job. ui/jobList.js draws them; lib/termData.js buildTimeline sorts them with groupCalls.
import { kindOf, isScript, isInner, isRunning, isQuietStep, workOf, nowText, itemOf, pathsOf, mcpOf, line } from "./activityRows.js";

const ends = (e) => e.kind === "turn" || (e.kind === "user" && !e.midTurn);      // where a turn ends (a message Claude took while it worked does not end it: a script goes on above it)

/**
 * entries: the timeline with each call on its own ({ kind: "call", b, side? }) and a call's pictures after it ({ kind: "shots", call }). -> the same with each
 * run of calls as one job ({ kind: "tools", key, steps, script, src, side? }), placed where its first call was, its pictures right under it.
 */
export function groupCalls(entries) {
  const out = []; let turn = [];
  const flush = () => { out.push(...sortTurn(turn)); turn = []; };
  for (const e of entries) { if (ends(e)) { flush(); out.push(e); } else turn.push(e); }
  flush();
  return out;
}

function sortTurn(list) {
  const calls = list.filter((e) => e.kind === "call").map((e) => e.b);
  const linked = new Set(calls.map((b) => b.scriptId).filter(Boolean));
  const loose = calls.filter((b) => isScript(b) && !linked.has(b.id));      // an unlinked inner call joins a script only when it is the only one it can be
  const scripts = new Map(), jobOf = new Map(), out = [];
  let run = null, last = null;
  const open = (b, script) => { const j = { kind: "tools", key: "tools:" + b.id, steps: [], script, shots: [] }; out.push(j); return j; };
  for (const e of list) {
    if (e.kind === "shots") { const j = jobOf.get(e.call); if (j) j.shots.push(e); else out.push(e); continue; }
    if (e.kind !== "call") { run = null; out.push(e); continue; }      // text, thinking, a note: the run of plain calls is over
    const b = e.b;
    if (isQuietStep(b)) { if (e.side) { const j = run || last || (run = open(b, null)); j.side = (j.side || 0) + e.side; } continue; }
    let j;
    if (isScript(b)) { j = open(b, b); scripts.set(b.id, j); run = null; }
    else if (scripts.has(b.scriptId)) { j = scripts.get(b.scriptId); run = null; }
    else if (!b.scriptId && isInner(b) && loose.length === 1 && scripts.has(loose[0].id)) { j = scripts.get(loose[0].id); run = null; }
    else j = run || (run = open(b, null));
    j.steps.push(b); jobOf.set(b.id, j); last = j;
    if (e.side) j.side = (j.side || 0) + e.side;
  }
  return out.flatMap((e) => {
    if (e.kind !== "tools") return [e];
    const { shots, ...job } = e; job.src = job.steps.slice();
    return [job, ...shots];
  });
}

/** The jobs of one turn's calls (a turn without text between them). */
export const jobsOf = (steps) => groupCalls(steps.map((b) => ({ kind: "call", b }))).filter((e) => e.kind === "tools");

const descriptionOf = (s) => line(s && s.input && typeof s.input === "object" ? s.input.description : "");
const many = (n, one, more = one + "s") => n + " " + (n === 1 ? one : more);
const filesIn = (items) => new Set(items.flatMap((i) => { const p = pathsOf(i.step); return p.length ? p.map((x) => String(x).replace(/\\/g, "/")) : [i.id]; })).size;      // on Windows one file can come as C:\a\b and C:/a/b

/** "Read 3 files, ran 2 commands": words built from the steps, for a job nobody described. */
export function builtTitle(items) {
  const groups = new Map();
  for (const i of items) {
    const kind = isScript(i.step) ? "script" : kindOf(i.step), key = kind === "mcp" ? "mcp:" + mcpOf(i.step).server : kind;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(i);
  }
  const words = [...groups].map(([key, g]) => {
    const n = g.length;
    if (key === "read") return "read " + many(filesIn(g), "file");
    if (key === "edit") return "edited " + many(filesIn(g), "file");
    if (key === "run") return "ran " + many(n, "command");
    if (key === "script") return "ran " + many(n, "script");
    if (key === "find") return "ran " + many(n, "search", "searches");
    if (key === "web") return "made " + many(n, "web request");
    if (key === "agent") return "ran " + many(n, "agent");
    if (key === "other") return "used " + many(n, "tool");
    return "used " + key.slice(4) + (n > 1 ? " " + n + " times" : "");
  }).join(", ");
  return words ? words[0].toUpperCase() + words.slice(1) : "";
}

/**
 * What a job shows. live: the chat is running. current: this is the job the chat is working in (nothing after it).
 * -> { items (the steps, in order, as activityRows.js itemOf), state: "running" | "failed" | "noresult" | "stopped" | "done", failed (how many), title, described,
 * ticking }. The script is a step only when it failed, was stopped or has no listed calls: its code and output are read there.
 */
export function jobView(job, { live = false, current = false, now = Date.now() } = {}) {
  const calls = job.steps.filter((s) => s !== job.script), own = job.script ? itemOf(job.script, kindOf(job.script), live, now) : null;
  const items = job.steps.filter((s) => s !== job.script || !calls.length || own.state === "failed" || own.state === "stopped" || own.state === "noresult")
    .map((s) => (s === job.script ? own : itemOf(s, kindOf(s), live, now)));
  const is = (state) => items.some((i) => i.state === state);
  const running = is("running") || !!(own && own.state === "running") || (live && current);
  const failed = items.filter((i) => i.state === "failed").length;
  const state = running ? "running" : failed ? "failed" : is("noresult") ? "noresult" : is("stopped") ? "stopped" : "done";
  let title = descriptionOf(job.script) || (job.steps.length === 1 ? descriptionOf(job.steps[0]) : "");
  const described = !!title;
  if (!title && running) title = nowText(workOf(calls.length ? calls : job.steps.filter(isRunning))) || "";
  if (!title) title = builtTitle(calls.length ? items.filter((i) => i.step !== job.script) : items) || (running ? "Working" : job.steps.length ? "Ran 1 script" : "Messages from a subagent");
  return { items, state, failed, title, described, ticking: is("running") };
}
