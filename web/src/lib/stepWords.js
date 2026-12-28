// The words of one step of a job, and of a job nobody described (pure, unit-tested in node). With Learning on: a sentence another source gave, else Claude's
// description, else built-in words that say what was done (never why, and never a line of code). A shell command is read by lib/commandWords.js.
import { kindOf, isScript, mcpOf, nameOf, nowText, pathsOf, line } from "./activityRows.js";
import { V, commandActions, nameOfPath, named, plainWords, siteName } from "./commandWords.js";

const inputOf = (s) => (s && s.input && typeof s.input === "object" ? s.input : {});

/** The short label: what the call was, with the file, command or words it was about. */
export function shortLabel(s) {
  const about = line(inputOf(s).description);
  if (isScript(s)) return about || "Ran a script";
  if (s.name === "AskUserQuestion" || s.name === "ask_user") return "Asked you a question";
  if (s.name === "ExitPlanMode") return "Proposed a plan";
  const kind = kindOf(s), name = () => nameOf(s, kind);
  if (kind === "mcp") return mcpOf(s).server + ": " + name();
  if (kind === "run") return about || "Ran " + name();
  if (kind === "read") return "Read " + name();
  if (kind === "edit") return "Edited " + name();
  if (kind === "find") return "Searched for " + name();
  if (kind === "web") return "Web: " + name();
  if (kind === "agent") return "Agent: " + name();
  return (s.name || "Tool") + (s.label ? " " + s.label : "");
}

const act = (rank, v, obj) => ({ rank, v: V[v], obj });
const onFiles = (rank, v, key, files, say) => ({ rank, v: V[v], key, files, say });
const WAITING = { BashOutput: ["check", "on a running command"], read_bash: ["check", "on a running command"], read_powershell: ["check", "on a running command"], KillShell: ["stop", "a running command"], stop_bash: ["stop", "a running command"], stop_powershell: ["stop", "a running command"], write_stdin: ["send", "input to a running command"], write_bash: ["send", "input to a running command"], write_powershell: ["send", "input to a running command"], TodoWrite: ["change", "its to-do list"] };

/** A call as actions (lib/commandWords.js): what it did, whatever tool it was. */
export function actionsOf(s) {
  const i = inputOf(s);
  if (isScript(s)) return [act(1, "run", "a script")];
  if (s.name === "AskUserQuestion" || s.name === "ask_user") return [{ rank: 1, easy: true, v: ["Asked", "Asking", "ask"], obj: "you a question" }];
  if (s.name === "ExitPlanMode") return [{ rank: 1, easy: true, v: ["Proposed", "Proposing", "propose"], obj: "a plan" }];
  if (Object.hasOwn(WAITING, s.name)) return [act(s.name.startsWith("read") || s.name === "BashOutput" ? 2 : 0, ...WAITING[s.name])];
  const kind = kindOf(s), files = () => pathsOf(s);
  if (kind === "run") {
    let cmd = i.command != null ? i.command : i.cmd, ps = /powershell|pwsh/i.test(s.name) ? true : /bash|zsh/i.test(s.name) || Array.isArray(cmd) ? false : null;
    if (Array.isArray(cmd)) cmd = /^(ba|z)?sh$/.test(cmd[0]) && /^-l?c$/.test(cmd[1] || "") ? cmd[2] : cmd.map((x) => "'" + String(x).replace(/'/g, "'\\''") + "'").join(" ");
    const got = commandActions(cmd, ps);
    return got.length ? got : [{ unknown: "" }];
  }
  if (kind === "read") return [s.name === "view_image" ? onFiles(2, "look", "picture", files(), (f) => (f.length ? "the picture " + named(f) : "a picture")) : onFiles(2, "read", "read", files(), (f) => (f.length > 1 ? named(f) : f.length ? "the file " + nameOfPath(f[0]) : "a file"))];
  if (kind === "edit") {
    const write = s.name === "Write" || s.name === "create";
    return [onFiles(0, write ? "wrote" : "change", write ? "write" : "edit", files(), (f) => (f.length > 1 ? (write ? "" : "parts of ") + named(f) : (write ? "the file " : "part of ") + (f.length ? nameOfPath(f[0]) : "a file")))];
  }
  if (kind === "find") {
    const p = plainWords(i.pattern || i.query);
    if (s.name === "Glob" || s.name === "glob") return [act(2, "search", "for files by name")];
    return [act(2, "search", "the files for " + (p ? "“" + p + "”" : "matching lines"))];
  }
  if (kind === "web") return [i.query ? act(2, "search", "the web" + (plainWords(i.query) ? " for “" + plainWords(i.query) + "”" : "")) : act(2, "read", "a web page" + (i.url ? " on " + siteName(i.url) : ""))];
  if (kind === "agent") return [act(1, "start", "a helper agent on a task")];
  if (kind === "mcp") {
    const m = mcpOf(s), words = plainWords(String(m.tool || "").replace(/[_-]+/g, " "));
    const changing = /(create|update|delete|remove|send|write|add|set|merge|push|post|edit|reply|publish|deploy|restart)/i.test(words);
    return [{ ...act(changing ? 0 : 1, "used", String(m.server).replace(/[_-]+/g, " ") + (words ? " (" + words + ")" : "")), hard: changing }];
  }
  if (s.name === "Skill") return [act(2, "load", "a set of instructions")];
  return [act(1, "used", /^[\w.-]{1,40}$/.test(s.name || "") ? "the " + s.name + " tool" : "a tool")];
}

const TENSE = { running: 1, done: 0 };      // failed, stopped and no result: "Tried to", nothing says it happened
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const small = (s) => s.charAt(0).toLowerCase() + s.slice(1);

/**
 * Actions in one line. list: [{ action, state }] in the order they happened. Two are named: first what is hard to undo (a delete, a force push, a change online or on another
 * computer), then other changes, then what runs something unknown, then what reads. The rest are counted in up to three groups: what is known to be hard to undo, what may
 * change something (every change that is not known to be easily undone, and everything that runs), and what is known to be harmless. { text, generic (nothing in it was understood) }.
 */
export function sentence(list) {
  const merged = new Map(), unknown = [];
  list.forEach(({ action: x, state = "done" }, n) => {
    const tense = Object.hasOwn(TENSE, state) ? TENSE[state] : 2;
    if (x.unknown !== undefined) { unknown.push({ name: x.unknown, tense, n, hard: !!x.hard }); return; }
    const key = tense + "|" + x.v[0] + "|" + (x.key ? x.key : x.obj) + "|" + (x.suffix || "");
    const had = merged.get(key);
    if (!had) merged.set(key, { ...x, tense, n, files: x.files && [...x.files] });
    else { if (x.hard) had.hard = true; if (!x.easy) had.easy = false; if (x.files) for (const f of x.files) { if (!had.files.includes(f)) had.files.push(f); } }
  });
  const items = [...merged.values()].map((x) => ({ rank: x.rank, n: x.n, tense: x.tense, v: x.v, obj: (x.say ? x.say(x.files) : x.obj) + (x.suffix || ""), count: 1, hard: x.hard || x.v === V.del, harmless: x.rank === 2 || !!x.easy }));
  for (const tense of [0, 1, 2]) for (const risky of [true, false]) {
    const u = unknown.filter((x) => x.tense === tense && x.hard === risky); if (!u.length) continue;
    const names = [...new Set(u.map((x) => x.name).filter(Boolean))].slice(0, 3);
    const obj = u.length === 1 ? "a command" + (names.length ? " with " + names[0] : "") : u.length + " commands" + (names.length ? " (" + names.join(", ") + ")" : "");
    items.push({ rank: 1, n: u[0].n, tense, v: V.run, obj, count: u.length, hard: risky, generic: true });
  }
  if (!items.length) return { text: "", generic: true };
  const picked = [...items].sort((x, y) => !!y.hard - !!x.hard || x.rank - y.rank || x.n - y.n).slice(0, 2);
  const words = (x) => (x.tense === 2 ? "Tried to " + x.v[2] : x.v[x.tense]) + " " + x.obj;
  let text = words(picked[0]);
  if (picked[1]) text += (picked[1].n >= picked[0].n ? ", then " : ", and ") + small(words(picked[1]));
  const left = { undo: 0, may: 0, harmless: 0 };
  for (const x of items) if (!picked.includes(x)) left[x.harmless ? "harmless" : x.hard && !x.generic ? "undo" : "may"] += x.count;
  if (left.undo) text += ", and " + left.undo + " more change" + (left.undo === 1 ? " that is" : "s that are") + " hard to undo";
  if (left.may) text += ", and " + left.may + " more thing" + (left.may === 1 ? "" : "s") + " that may change something";
  if (left.harmless) text += ", and " + left.harmless + " more thing" + (left.harmless === 1 ? "" : "s");
  return { text: capital(text), generic: picked.every((x) => x.generic) };
}

/** A call in words, for its state: { text, generic }. */
export const describe = (s, state = "done") => sentence(actionsOf(s).map((action) => ({ action, state })));

/** The words of several steps together: the line of a job nobody described. items: as activityRows.js itemOf. */
export const describeAll = (items) => sentence(items.flatMap((i) => actionsOf(i.step).map((action) => ({ action, state: i.state })))).text;

/** A step's line. Learning off: what runs now while it runs, else the short label. On: a sentence another source gave (extra), Claude's description, the built-in words. */
export function stepText(item, { learning = false, extra = "" } = {}) {
  const s = item.step;
  if (!learning) return (item.state === "running" && nowText(s)) || shortLabel(s);
  return extra || line(inputOf(s).description) || describe(s, item.state).text;
}
