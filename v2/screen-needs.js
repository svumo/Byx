"use strict";
// What a terminal is waiting for, read off its screen: Claude's own question forms (AskUserQuestion), plan approval and permission menus. The hooks do not
// announce all of them, and none of them carries the options, so the bridge reads the emulator's rows (terms.screenLines, v2/dialog.js) and turns them into
// the `needs` object the chat shows. Split out of v2/terminal-bridge.js so a new kind of dialog changes this file and not the bridge.
//
//   const sn = createScreenNeeds({ terms, now, formOpts, formHoldMs, log });
//   sn.newState()           the per-terminal state the bridge keeps on its watcher (w.scr)
//   sn.scan(w, t)           look at the screen: two reads in a row confirm a dialog, two misses end it; keeps terminals.js's needs flag equal to what the screen shows
//   sn.needsOf(w, t)        the `needs` object for a terminal that needs the person (null when it does not)
//   sn.page(t)              the dialog on the screen right now (v2/dialog.js shape) or null
//   sn.listShown(w, t)     the answers a page without signatures shows, for its bare number (null: not certain)
//   sn.dialogOf(w, t)       { options:[{ n, label, choice }] } for a plain numbered answer, or null
//   sn.questionsOf(w)       the questions of a pending AskUserQuestion, from the transcript
//   sn.ioFor(t)             rows / write / sleep for v2/form-answer.js (keys go in as a person's would, keeping the needs flag)
//   sn.answered(w, t)       the dialog was answered: forget it and do not look again for a moment
//   sn.arm(w)               a page of a form was answered from the chat: when the review page comes up with every question answered, Submit is pressed once by itself
//   sn.stalled(w, t, why)   typing an answer did not get through: the card says why and offers the Terminal tab (the need is kept until the person or Claude moves on)
// `w` is the bridge's watcher for the terminal: it supplies w.scr (state), w.norm (the transcript normaliser, for the pending call) and, with no emulator, w.dialog / w.needsKey.
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const DIALOG = require("./dialog");
const { aboutRequest } = require("./about-request");      // is this dialog the held request's?
const { surveyForm, submitReview, FormError } = require("./form-answer");
const { classify, parseDialog } = require("./raw-dialog");
const PERM = require("../server/terminal-perm");
const { pressAnswer } = require("./press");
const { startupPrompt } = require("./startup-prompt");
const { isHomeFolder } = require("./files");

const SCREEN_KINDS = new Set(["question", "review", "plan"]);
// Permission menus are read off the screen too, for every tool: the dialog is the source of truth for the answers. Codex has no other sign of one. Claude Code and Copilot
// keep an input box under their own text and take it away for a dialog, so a numbered list in the text is never taken for a menu (v2/dialog.js livePermission).
const PERMISSION_WAIT = /permission|approv/i;
const PERMISSION_ASK = /^(?:do you want to|would you like to)\b/i;
const TERMINAL_ONLY = "This menu can't be shown here. Answer it in the terminal.";
const sleepReal = (ms) => new Promise((r) => setTimeout(r, ms));
const str = (v, n) => (typeof v === "string" ? v : "").replace(/\s+/g, " ").trim().slice(0, n);
const sameText = (a, b) => { a = str(a, 400).toLowerCase(); b = str(b, 400).toLowerCase(); return !!a && !!b && (a.startsWith(b) || b.startsWith(a)); };
const optOut = (o) => ({ n: o.n, label: o.label, description: o.description || "", choice: classify(o.label), checked: o.checked == null ? undefined : o.checked, other: o.other || undefined, chat: o.chat || undefined });
const formQuestion = (d) => ({ question: str(d.question, 400), header: str(d.header || (d.tabs[0] && d.tabs[0].label), 40), multiSelect: !!d.multi,
  options: d.options.filter((o) => !o.other && !o.chat).map((o) => ({ label: str(o.label, 120), description: str(o.description, 300) })) });
const newState = () => ({ d: null, at: 0, sig: "", cand: "", seen: 0, miss: 0, hold: 0, busy: false, last: null, has: false, form: null, tried: false, st: null, stCand: "", stSeen: 0, stMiss: 0, stAt: 0, auto: 0, stall: null, stallSeen: false, told: "", toldOld: -Infinity });
const LIST_SETTLE_MS = 2000;      // for this long after a list of answers was replaced, a press may still have been meant for the old one
const AUTO_MS = 60000;      // a page answered from the chat arms the review page for this long

// The newest AskUserQuestion / ExitPlanMode call that has no result yet, from the transcript: clean question text, option descriptions and all the questions at once
function pendingCall(w, name) {
  if (!w.norm) return null;
  const items = w.norm.items();
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]; if (it.type !== "message" || it.role !== "assistant" || it.sidechain) continue;
    for (let j = it.blocks.length - 1; j >= 0; j--) { const b = it.blocks[j]; if (b.type === "tool_use" && b.name === name && b.status === "running") return b; }
  }
  return null;
}
// ---- the plan behind a plan-approval dialog. Claude Code often calls ExitPlanMode with {} (the plan is the file it wrote under <config folder>/plans), and some sessions call
// it from inside a REPL tool: so the plan comes, in this order, from the pending ExitPlanMode call, from a literal plan:'...' in a running REPL call, or from that plan file.
// Only a .md file inside the plans folder of this terminal's own Claude config folder is ever read (never through a symlink that leaves it), at most PLAN_MAX characters.
const PLAN_MAX = 20000;
const planIO = {      // overridable in tests: where a plan file is read from
  real: (p) => fs.realpathSync(p),
  read: (p) => { const fd = fs.openSync(p, "r"); try { const buf = Buffer.alloc(PLAN_MAX * 4 + 4); const n = fs.readSync(fd, buf, 0, buf.length, 0); return buf.toString("utf8", 0, n); } finally { fs.closeSync(fd); } },
  mtime: (p) => { const st = fs.statSync(p); return st.mtimeMs + ":" + st.size; },
  list: (dir) => fs.readdirSync(dir).filter((n) => /\.md$/i.test(n)).map((n) => { const p = path.join(dir, n); return { p, ms: fs.statSync(p).mtimeMs }; }),      // the .md files directly inside the plans folder, with their age
};
const PLAN_FRESH_MS = 6 * 3600 * 1000;      // the newest file of the plans folder is only taken as the plan when it was written this recently
/** The JS string literal ('...', "..." or a `...` with no ${}) that starts at code[i], decoded; null when it is not a plain literal. */
function literalAt(code, i) {
  const q = code[i]; if (q !== "'" && q !== '"' && q !== "`") return null;
  let out = "";
  for (let j = i + 1; j < code.length; j++) {
    const c = code[j];
    if (c === q) return out;
    if (q === "`" && c === "$" && code[j + 1] === "{") return null;
    if (c !== "\\") { if (c === "\n" && q !== "`") return null; out += c; continue; }
    const e = code[++j];
    if (e === "n") out += "\n"; else if (e === "t") out += "\t"; else if (e === "r") out += "\r";
    else if (e === "u" && /^[0-9a-fA-F]{4}$/.test(code.slice(j + 1, j + 5))) { out += String.fromCharCode(parseInt(code.slice(j + 1, j + 5), 16)); j += 4; }
    else if (e === "\n") continue;
    else if (e !== undefined) out += e;
  }
  return null;
}
const IDENT = /^[A-Za-z_$][\w$]*/;
/** The plain literal a variable is given in the code ('const plan = `...`;'): the last one that is a plain literal, null when there is none. */
function literalOfVar(code, name) {
  if (!IDENT.test(name) || IDENT.exec(name)[0] !== name) return null;
  const re = new RegExp("(?:const|let|var)\\s+" + name.replace(/\$/g, "\\$") + "\\s*=\\s*", "g");
  let m, out = null;
  while ((m = re.exec(code))) { const lit = literalAt(code, m.index + m[0].length); if (lit !== null) out = lit; }
  return out;
}
/** The plain literal at code[i], or the literal a variable named at code[i] holds (a bare name, up to a comma, a closing brace or the end of the arguments). */
function valueAt(code, i) {
  const lit = literalAt(code, i); if (lit !== null) return lit;
  const id = IDENT.exec(code.slice(i)); if (!id || !/^\s*[,})]/.test(code.slice(i + id[0].length))) return null;
  return literalOfVar(code, id[0]);
}
// Claude Code with Code Mode on calls it as 'const plan = `...`; await write(file, plan); await tools.ExitPlanMode({plan})': the plan is a variable, not a literal.
const planOfCode = (code) => {
  code = String(code || "");
  const m = /ExitPlanMode\s*\(\s*\{\s*["']?plan["']?\s*(?=[:,}])/.exec(code); if (!m) return null;
  const i = m.index + m[0].length;
  if (code[i] === ":") return valueAt(code, i + 1 + /^\s*/.exec(code.slice(i + 1))[0].length);
  return literalOfVar(code, "plan");        // {plan} : the shorthand
};
/** The text of the plain literal that starts at code[i], decoded, read up to its end or, for a code that was cut, up to the end of the code; a template literal stops at the first ${. "" when it is not a literal. */
function openLiteralAt(code, i) {
  const q = code[i]; if (q !== "'" && q !== '"' && q !== "`") return "";
  let out = "";
  for (let j = i + 1; j < code.length; j++) {
    const c = code[j];
    if (c === q) return out;
    if (q === "`" && c === "$" && code[j + 1] === "{") return out;
    if (c !== "\\") { if (c === "\n" && q !== "`") return out; out += c; continue; }
    const e = code[++j];
    if (e === "n") out += "\n"; else if (e === "t") out += "\t"; else if (e === "r") out += "\r";
    else if (e === "u" && /^[0-9a-fA-F]{4}$/.test(code.slice(j + 1, j + 5))) { out += String.fromCharCode(parseInt(code.slice(j + 1, j + 5), 16)); j += 4; }
    else if (e === "\n") continue;
    else if (e !== undefined) out += e;
  }
  return out;
}
const WRITE_FIRST_ARG = /\b(?:write|edit)\s*\(\s*(?:'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\$]|\\.)*`|[\w$.]+)\s*,\s*(?=['"`])/g;
/**
 * The start of the plan in a REPL call the transcript cut short (it keeps only 4000 characters of a long input): the text of a plain literal that is assigned to plan
 * (const / let / var), or is the content of write(path, ...) or tools.Write({content: ...}). It reads up to the end of the code and stops at the first ${. null when there is none.
 * Only used to recognise the plan file of this chat (planFile): literalAt and planOfCode still read the complete literals.
 */
function openingOfCode(code) {
  code = String(code || "");
  const found = [];
  const add = (m, at) => { const text = openLiteralAt(code, at); if (text) found.push({ at: m.index, text }); };
  let m;
  const assign = /\b(?:const|let|var)\s+plan\s*=\s*(?=['"`])/g;
  while ((m = assign.exec(code))) add(m, m.index + m[0].length);
  const wr = new RegExp(WRITE_FIRST_ARG.source, "g");
  while ((m = wr.exec(code))) add(m, m.index + m[0].length);
  const tw = /\btools\.Write\s*\(\s*\{[^{}]*?\bcontent["']?\s*:\s*(?=['"`])/g;
  while ((m = tw.exec(code))) add(m, m.index + m[0].length);
  return found.length ? found.sort((a, b) => a.at - b.at)[found.length - 1].text : null;
}
const OPENING_BODY = 200, OPENING_MIN = 40;
/**
 * What a plan starts with, for comparing a file with what the screen or a cut REPL call shows: the first heading (its '#' removed; text with no '#' heading starts at its first
 * line, as Claude Code draws the plan) and about 200 characters after it. Whitespace is collapsed, list and box marks (-, *, 1., │, ╌), emphasis marks and a cut mark '…' are dropped, lower-cased.
 */
function openingOf(text) {
  const lines = String(text || "").replace(/…\s*$/, "").split(/\r?\n/).map((l) => ({ h: /^\s{0,3}#{1,6}\s+\S/.test(l), t: l.replace(/^\s{0,3}#{1,6}\s+/, "").replace(/[│┃╌─|*`]/g, "").replace(/^\s*(?:[-•]|\d+[.)])\s+/, "").replace(/\s+/g, " ").trim() })).filter((l) => l.t);
  if (!lines.length) return "";
  const first = Math.max(0, lines.findIndex((l) => l.h));
  const rest = lines.slice(first + 1).map((l) => l.t).join(" ").slice(0, OPENING_BODY).trim();
  return (lines[first].t + (rest ? " " + rest : "")).toLowerCase();
}
/** The shorter opening is the start of the longer one and is at least 40 characters (or they are the same): a lone "# Plan" never matches another file that also starts "# Plan". */
function sameOpening(a, b) {
  if (!a || !b) return false;
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  return l.startsWith(s) && (s.length >= OPENING_MIN || s.length === l.length);
}
/** The file paths a REPL call writes to with write(...), edit(...), tools.Write({file_path}) or tools.Edit({file_path}) when they are plain literals (or a variable holding one), last one first. */
function pathsOfCode(code) {
  code = String(code || "");
  const found = [], re = /(?:\b(?:write|edit)|\btools\.(?:Write|Edit))\s*\(\s*(?:\{[^{}]*?file_path["']?\s*:\s*)?/g;
  let m;
  while ((m = re.exec(code))) { const v = valueAt(code, m.index + m[0].length); if (v) found.push(v); }
  return found.reverse();
}
const planTitleOf = (plan) => { const m = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/m.exec(String(plan || "")); return m ? str(m[1], 120) : ""; };
/** Main-thread tool_use blocks of the transcript, newest first. */
function* blocksNewestFirst(w) {
  if (!w.norm) return;
  const items = w.norm.items();
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]; if (it.type !== "message" || it.role !== "assistant" || it.sidechain) continue;
    for (let j = it.blocks.length - 1; j >= 0; j--) if (it.blocks[j].type === "tool_use") yield it.blocks[j];
  }
}
/** The file paths the transcript wrote to, newest first: Write/Edit calls, and the write()/edit() calls inside REPL calls (Code Mode). */
function* planPathsNewestFirst(w) {
  for (const b of blocksNewestFirst(w)) {
    if (b.name === "Write" || b.name === "Edit") { const fp = b.input && b.input.file_path; if (typeof fp === "string" && fp) yield fp; }
    else if (b.name === "REPL") yield* pathsOfCode(b.input && b.input.code);
  }
}
/** The real path of fp when it is a .md file inside the plans folder (links resolved), else null. */
function insidePlans(plans, fp) {
  if (!/\.md$/i.test(fp)) return null;
  let real; try { real = planIO.real(path.resolve(fp)); } catch { return null; }      // the file is gone, or a link that does not lead anywhere
  const rel = path.relative(plans, real);
  return !rel || rel.startsWith("..") || path.isAbsolute(rel) || !/\.md$/i.test(real) ? null : real;
}
const PLAN_CACHE_MAX = 16;
function readPlan(real, cache) {
  const files = cache.files || (cache.files = new Map()), key = real + "|" + planIO.mtime(real);
  let text = files.get(key);
  if (text === undefined) { if (files.size >= PLAN_CACHE_MAX) files.clear(); text = planIO.read(real).slice(0, PLAN_MAX); files.set(key, text); }
  return text;
}
// The transcript keeps only the start of a long tool input (MAX_INPUT_STR in src/terminals/transcript/base.ts), so in a long REPL call the write() of the plan file and the ExitPlanMode
// call can be cut off. Then the plan is looked for among the fresh .md files of the plans folder itself. Two chats on one account share that folder, so the newest file alone is not
// proof: a file is taken only when it is proven to be this chat's (see planFile). The same checks apply: only inside the plans folder, .md, no link out.
function newestPlan(plans, now) {
  let files; try { files = planIO.list(plans); } catch { return []; }
  return files.filter((f) => now - f.ms <= PLAN_FRESH_MS).sort((a, b) => b.ms - a.ms).map((f) => f.p);
}
/**
 * The plan text of this chat from its plans folder, or "". In order: a path the transcript wrote to (Write/Edit, or write() in a REPL call); then, for a cut transcript, the newest fresh
 * file that the evidence proves is this chat's: its name is the one in the dialog footer (evidence.file, compared by name only, never as a path), or its opening matches the plan literal
 * of the cut REPL call (evidence.code) or the plan on the screen (evidence.head). With no proof the answer is "" (the card shows the dialog and its choices, with no plan text).
 */
function planFile(w, dir, cache, now = Date.now(), evidence = {}) {
  if (!dir) return "";
  let plans; try { plans = planIO.real(path.join(dir, "plans")); } catch { return ""; }
  for (const fp of planPathsNewestFirst(w)) {
    const real = insidePlans(plans, fp); if (!real) continue;
    try { return readPlan(real, cache); } catch { return ""; }
  }
  const wanted = [evidence.code, evidence.head].map(openingOf).filter(Boolean);
  if (!evidence.file && !wanted.length) return "";
  for (const fp of newestPlan(plans, now)) {
    const real = insidePlans(plans, fp); if (!real) continue;
    try {
      const text = readPlan(real, cache);
      if (path.basename(real) === evidence.file || (wanted.length && wanted.some((o) => sameOpening(o, openingOf(text))))) return text;
    } catch { /* unreadable: the next one */ }
  }
  return "";
}

function questionsOf(w) {
  const b = pendingCall(w, "AskUserQuestion"), qs = b && b.input && Array.isArray(b.input.questions) ? b.input.questions : null;
  if (!qs || !qs.length || qs.length > 4) return null;
  const out = qs.map((q) => ({ question: str(q && q.question, 400), header: str(q && q.header, 40), multiSelect: !!(q && q.multiSelect),
    options: (Array.isArray(q && q.options) ? q.options : []).slice(0, 8).map((o) => ({ label: str(o && o.label, 120), description: str(o && o.description, 300) })).filter((o) => o.label) }));
  return out.every((q) => q.question && q.options.length >= 2) ? out : null;
}

function createScreenNeeds({ terms, now = Date.now, formOpts = {}, formHoldMs = 1500, sleep = sleepReal, log = () => {}, onChange = () => {}, configDirOf = () => null, signedInOf = () => false }) {      // signedInOf(t): the terminal's account already holds a login (the setup card's words)      // configDirOf(t): the Claude config folder of the terminal's account (its plans folder is read for a plan approval)
  const rowsOf = (t) => (t.p && typeof terms.screenLines === "function" ? terms.screenLines(t.id) : null);
  // keys go to the PTY exactly as a person's would, but keep terminals.js's needs flag: the form is still open until the last key
  const ioFor = (t) => ({ rows: () => terms.screenLines(t.id), sleep, write: (k) => terms.write(t.id, k, { keepNeeds: true }) });
  const page = (t) => { const rows = typeof terms.screenLines === "function" ? terms.screenLines(t.id) : null; return rows ? DIALOG.parseScreen(rows) : null; };

  // Is this parsed menu a permission prompt to show? A hook or a notification that says one is up settles it; without that (a restart, a held request handed
  // back) it has to look like one: a tool's question ("Do you want to ...?"), a plain "Yes" first and a "No". "Switch model?" and the like are not one.
  function isPermission(w, t, d, rows) {
    if (w.cli === "codex") return true;
    if (t.waitingReady || !DIALOG.livePermission(rows, d)) return false;
    const q = startupPrompt(rows, { quietMs: 0, started: false, cli: w.cli }); if (q && q.id === "trust") return false;      // the trust question's words left on the screen are not a permission
    if (t.needsInput && PERMISSION_WAIT.test(String(t.needsInput.type)) && !/^screen_/.test(String(t.needsInput.type))) return true;      // (a flag this file set proves nothing)
    const asks = DIALOG.promptRows(rows).map((r) => r.replace(/^[\s│┃|]+/, "")).filter(Boolean).slice(-4).some((r) => PERMISSION_ASK.test(r));      // (the question may wrap)
    return (asks || PERMISSION_ASK.test(d.question)) && (d.garbled || /^yes$/i.test(d.options[0].label)) && d.options.some((o) => /^no\b/i.test(o.label));
  }
  // What a press is checked against: the same request (or, with none held, the same words above the answers) and the same answers.
  const sigOf = (held, d, rows) => crypto.createHash("sha1").update(JSON.stringify([held ? held.rid : DIALOG.promptText(rows), d.options.map((o) => DIALOG.squash(o.label))])).digest("hex").slice(0, 16);
  const idOf = (d, rows) => (d.kind === "plan" ? "plan" : d.kind === "permission" ? "perm:" + sigOf(null, d, rows) : "form");             // a form keeps one identity across its pages
  const optionsOn = (d) => (d.unsafe ? [] : d.options.map((o) => ({ n: o.n, label: o.label, choice: classify(o.label) })));
  const choicesOf = (options) => ["allow_once", "allow_task", "deny"].filter((c) => options.some((o) => o.choice === c));
  /** The permission dialog on the screen now with its answers and signature, or null. With a held request, only that request's own dialog. */
  function prompt(w, t, held = null) {
    const rows = typeof terms.screenLines === "function" ? terms.screenLines(t.id) : null;
    if (!rows) return null;
    const d = DIALOG.parseScreen(rows);
    if (!d || d.kind !== "permission" || (held && d.garbled) || (held ? !DIALOG.livePermission(rows, d) || !aboutRequest(held, rows) : !isPermission(w, t, d, rows))) return null;
    return { options: optionsOn(d), sig: sigOf(held, d, rows), question: d.question, unsafe: !!d.unsafe };
  }
  const sigOfScreen = (t) => { const rows = terms.screenLines(t.id), d = rows && DIALOG.parseScreen(rows); return d ? sigOf(null, d, rows) : ""; };
  const screenFields = (p) => ({ options: p.options, choices: choicesOf(p.options), screen: true, sig: p.sig, ...(p.unsafe ? { terminalOnly: true, note: TERMINAL_ONLY } : {}) });

  /** Press answer n of the menu the person saw (sig), by arrows and Enter (v2/press.js). held: the request it must still be about. text: typed into that answer's field
   *  before Enter. esc: Esc instead (a denial on Copilot and Codex). One answer at a time, and "ok" only once the menu is gone. -> pressAnswer's result. */
  async function press(w, t, held, n, sig, { text = "", esc = false } = {}) {
    const s = w.scr, io = ioFor(t);
    if (s.busy) return "busy";
    let start = null;
    const look = () => {
      const rows = io.rows(), d = rows ? DIALOG.parseScreen(rows) : null;
      if (!d || d.unsafe || (held && !(DIALOG.livePermission(rows, d) && aboutRequest(held, rows)))) return null;
      if (!start) start = { kind: d.kind, text: DIALOG.promptText(rows) };
      return { sig: sigOf(held, d, rows), cursor: d.cursor };
    };
    let gone = 0;
    const ended = () => {
      const rows = io.rows(); if (!rows) return false;
      if (held) { const now = terms.permRequest(t.id); if (now && now.rid !== held.rid) return true; }      // the next request is already held: this one is over
      const d = DIALOG.parseScreen(rows);
      if (d) return d.cursor != null && (d.kind !== start.kind || DIALOG.promptText(rows) !== start.text);      // the next dialog
      if (DIALOG.movedOn(rows)) return true;
      if (!w.cli && !w.cop) return false;
      gone = rows.some((l) => l.trim()) ? gone + 1 : 0;      // Codex and Copilot draw other input boxes: the menu gone for a few reads is the proof
      return gone >= 5;
    };
    s.busy = true; s.stall = null;
    const closed = async () => { for (const t0 = now(); ;) { if (ended()) return "ok"; if (now() - t0 > (formOpts.timeoutMs != null ? formOpts.timeoutMs : 5000)) return "unconfirmed"; await sleep(formOpts.pollMs != null ? formOpts.pollMs : 40); } };
    try {
      if (esc) { const at = look(); if (!at || at.sig !== sig) return "changed"; io.write("\x1b"); return await closed(); }
      const r = await pressAnswer({ look, ended, write: io.write, sleep }, { n, sig, enter: !text }, { ...formOpts, now });
      if (r !== "ok" || !text) return r;
      io.write(text); await sleep(formOpts.typeMs != null ? formOpts.typeMs : 120); io.write("\r");
      return await closed();
    }
    finally { s.busy = false; }
  }
  /** After a press: wait until a message can be typed. Claude Code: its input box, empty (text of the person's in it must not be glued to a note). */
  async function inputReady(w, t) {
    const limit = formOpts.timeoutMs != null ? formOpts.timeoutMs : 5000;
    for (const t0 = now(); ;) {
      const rows = typeof terms.screenLines === "function" ? terms.screenLines(t.id) : null;
      if (rows && (w.cli || w.cop ? !DIALOG.parseScreen(rows) : DIALOG.inputEmpty(rows))) return true;
      if (now() - t0 > limit) return false;
      await sleep(formOpts.pollMs != null ? formOpts.pollMs : 40);
    }
  }

  function surveyDialog(w, t) {
    const s = w.scr; s.busy = true;
    surveyForm(ioFor(t), formOpts)
      .then((pages) => { if (pages) s.form = pages.map((p) => ({ question: str(p.question, 400), header: str(p.header, 40), multiSelect: !!p.multiSelect, options: p.options.map((o) => ({ label: str(o.label, 120), description: str(o.description, 300) })) })); })
      .catch((e) => log("terminal bridge: " + w.id + ": reading the form: " + e.message))
      .finally(() => { s.busy = false; s.cand = ""; s.seen = 0; });      // the card shows after two more reads of the page it is back on
  }

  // Claude's own question forms and plan approval are found on the screen. Two reads in a row confirm a dialog and two misses end it, so a half-painted frame
  // never shows or hides a card. While a form is being filled in, or just after an answer, nothing is scanned.
  function scan(w, t) {
    if (t.source === "login") return;      // a sign-in terminal (the CLI's own sign-in command): the person answers it in the Terminal tab, there is no chat to raise a card in
    const s = w.scr, rows = rowsOf(t);
    s.has = !!rows;
    if (s.stall) { if (t.needsInput) s.stallSeen = true; else if (s.stallSeen) { s.stall = null; s.stallSeen = false; } }      // someone else moved on (a key in the Terminal tab, a hook): the error is over
    if (s.busy || now() < s.hold) return;
    const d = !rows ? null : rows === s.rows ? s.last : DIALOG.parseScreen(rows); s.last = d; s.rows = rows;      // the same rows (v2/screen.js: unchanged screen) read the same: no parse
    // A terminal that has not started its session yet can be stopped at a question of Claude Code's own (trust this folder, try the fullscreen display, ...); so can one
    // whose first message is still waiting to be typed (terminals.js waitReady: t.waitingReady), when the question comes after the session started (the Code Mode question).
    // Two reads in a row confirm it and two misses end it, like the dialogs below. Byx never answers these by itself: the card tells the person to use the Terminal tab, except the trust question, which has two buttons that answer it on a click (bridge/ops.ts).
    const starting = !!rows && ((t.status === "starting" && !t.sessionStarted) || !!t.waitingReady);
    const sp0 = starting ? startupPrompt(rows, { quietMs: now() - (t.lastOutAt || now()), started: !!t.sessionStarted, cli: w.cli, signedIn: signedInOf(t) === true }) : null;
    const sp = sp0 && (!t.sessionStarted || sp0.id === "menu" || sp0.id === "waiting") ? sp0 : null;      // after SessionStart only a live menu or prompt, not words left on the screen
    if (sp) { if (s.stCand === sp.id) s.stSeen++; else { s.stCand = sp.id; s.stSeen = 1; } s.stMiss = 0; if (s.stSeen >= 2) { if (!s.st || s.st.id !== sp.id) s.stAt = now(); s.st = sp; } else if (s.st) s.st = sp; }
    else { s.stCand = ""; s.stSeen = 0; if (s.st && (++s.stMiss >= 2 || !starting)) { s.st = null; s.stMiss = 0; } }
    if (d && (SCREEN_KINDS.has(d.kind) || (d.kind === "permission" && !sp && isPermission(w, t, d, rows)))) {
      const sig = idOf(d, rows);
      if (s.cand === sig) s.seen++; else { s.cand = sig; s.seen = 1; }
      s.miss = 0;
      if (s.seen >= 2) {
        const fresh = !s.d || s.sig !== sig;
        // Claude writes its AskUserQuestion call to the transcript only after it is answered, so the whole form is read off the screen: a one-question form is
        // its own page; a form with several questions is paged through once (Right to the last tab, Left back) before the card shows.
        if (d.kind === "question" && fresh && !s.tried && d.tabs.length >= 2 && d.tabs.every((x) => !x.done) && !questionsOf(w)) { s.tried = true; surveyDialog(w, t); return; }
        if (fresh) { s.at = now(); s.sig = sig; if (d.kind === "question" && d.tabs.length < 2 && !s.form) s.form = [formQuestion(d)]; }
        s.d = d;
        if (stallElsewhere(t, s.stall, d, rows)) { s.stall = null; s.stallSeen = false; if (t.needsInput && t.needsInput.type === "screen_stalled") terms.clearNeeds(t.id, { screenOnly: true }); }
        if (d.kind === "review" && s.auto && now() < s.auto) { autoSubmit(w, t); return; }
      } else if (s.d) s.d = d;
    } else {
      s.cand = ""; s.seen = 0;
      if (s.d && ++s.miss >= 2) { s.d = null; s.sig = ""; s.form = null; s.tried = false; }
    }
    // terminals.js's flag is what every other reader looks at: keep it equal to what the screen shows
    if (s.d && s.d.kind === "permission" && t.needsInput && /^screen_/.test(String(t.needsInput.type)) && t.needsInput.at !== s.at) terms.clearNeeds(t.id, { screenOnly: true });      // another prompt than the one flagged: its own time
    if (s.d) terms.flagNeeds(t.id, { type: "screen_" + s.d.kind, message: s.d.question || "", at: s.at });          // only sets it when the hooks have not already
    else if (s.st) terms.flagNeeds(t.id, { type: "screen_startup", message: s.st.title, at: s.stAt });
    else if (s.stall) terms.flagNeeds(t.id, { type: "screen_stalled", message: s.stall.msg, at: s.stall.at });      // typing the answer failed and the screen shows nothing readable: the need stays, with the reason
    else terms.clearNeeds(t.id, { screenOnly: true });                                                         // only a flag the screen set: a hook's own flag is the hooks' to clear
  }

  function planOf(w, t, d) {
    const pb = pendingCall(w, "ExitPlanMode");
    if (pb && pb.input && typeof pb.input.plan === "string" && pb.input.plan.trim()) return pb.input.plan.slice(0, PLAN_MAX);
    for (const b of blocksNewestFirst(w)) {
      if (b.name !== "REPL" || b.status !== "running") continue;
      const p = planOfCode(b.input && b.input.code); if (p && p.trim()) return p.slice(0, PLAN_MAX);
    }
    const repl = blocksNewestFirst(w).find((b) => b.name === "REPL" && b.status === "running");
    const evidence = { head: d && d.planHead, code: repl ? openingOfCode(repl.input && repl.input.code) : null, file: d && d.planFile };      // what the screen and the cut call say about which plan this is
    return planFile(w, configDirOf(t), w.scr.planCache || (w.scr.planCache = {}), now(), evidence);
  }
  // The list of answers a page was last told (told), and when the one before it went (toldOld). A page from before protocol level 12 answers with the number alone, so this is what its number means.
  /** The answers that go through the hook of a held request (while its dialog is not read, or not certainly its own), with a signature: this request and these words. "Don't ask
   *  again this session" is only among them where no dialog can be read at all: else the terminal's own words say what is allowed, once they are certain. */
  function hookList(t, held) {
    const options = PERM.optionsOf({ ...held, canAlways: held.canAlways && !rowsOf(t) });
    return { options, sig: crypto.createHash("sha1").update(JSON.stringify(["hook", held.rid, options.map((o) => o.label)])).digest("hex").slice(0, 16) };
  }
  const heldOf = (t) => (typeof terms.permRequest === "function" ? terms.permRequest(t.id) : null);
  const listKey = (t, n) => (!n || n.kind !== "permission" ? "" : n.sig || JSON.stringify([(heldOf(t) || {}).rid || "", n.options.map((o) => [o.n, o.label])]));
  /** For a bare number: { options, sig? } the page shows, null when that is not certain (the screen has another list by now, or this one replaced another so
   *  recently that the press may have been meant for that), undefined when no permission prompt is involved. */
  function listShown(w, t) {
    const n = needsFrom(w, t), key = listKey(t, n), s = w.scr;
    if (!key && !s.told) return undefined;
    return key === s.told && now() - s.toldOld >= (formOpts.listSettleMs != null ? formOpts.listSettleMs : LIST_SETTLE_MS) ? { options: n.options, sig: n.sig } : null;
  }
  function needsOf(w, t) {
    const n = needsFrom(w, t), key = listKey(t, n), s = w.scr;
    if (key !== s.told) { if (s.told) s.toldOld = now(); s.told = key; }
    if (n && s.stall) { const rows = rowsOf(t), d = rows && DIALOG.parseScreen(rows); if (!stallElsewhere(t, s.stall, d, rows)) n.stalled = s.stall.msg; }
    return n;
  }
  function needsFrom(w, t) {
    if (!t.needsInput) return null;
    const hookKind = /elicit|question/i.test(String(t.needsInput.type)) ? "question" : "permission";
    const base = { message: String(t.needsInput.message || ""), at: t.needsInput.at };
    const held = typeof terms.permRequest === "function" ? terms.permRequest(t.id) : null;      // whatever flagged it, a held request is what the answer will go to, so it is what the card must show
    if (held) w.scr.lastHeld = held;      // handed back with its dialog still up: the card goes on describing it
    if (held) {      // the PermissionRequest hook is holding it for the chat. Claude Code draws its own dialog beside the hook: its answers are the card's, the tool's input comes from the hook
      const p = prompt(w, t, held);
      const safe = () => { const list = hookList(t, held), options = list.options.map((o) => ({ n: o.n, label: o.label, choice: o.choice })); return { options, choices: choicesOf(options), sig: list.sig }; };      // until the dialog is read
      return { ...base, kind: "permission", via: "hook", notes: true, question: base.message, ...(p ? screenFields(p) : safe()), tool: held.tool, preview: held.preview,
        ...(held.input ? { input: held.input } : {}), ...(held.inputCut ? { inputCut: true } : {}), ...(held.cwd ? { cwd: held.cwd } : {}) };
    }
    if (w.scr.has && w.scr.st && String(t.needsInput.type) === "screen_startup") {      // Claude Code is stopped at its own question before the chat started: say so, in words, and point at the Terminal tab
      const st = w.scr.st;
      const out = { ...base, kind: "startup", prompt: st.id, question: st.title, message: st.message, screen: st.screen, options: [], choices: [] };
      if (st.id === "trust") { out.cwd = String(t.cwd || ""); out.home = isHomeFolder(t.cwd); }      // the folder the question is about, and whether it is the home folder (the card warns before a click)
      return out;
    }
    if (w.scr.has) {                                                    // read from the screen
      const d = w.scr.d || w.scr.last;
      if (d && d.kind === "question") {
        const qs = questionsOf(w) || w.scr.form, first = qs && sameText(qs[0].question, d.question) && d.tabs.every((x) => !x.done) ? qs : null;
        return { ...base, kind: "question", question: d.question, options: d.options.map(optOut), choices: [], page: { header: d.header, multi: d.multi, tabs: d.tabs, cursor: d.cursor, submitRow: d.submitRow }, form: first ? { questions: first } : null };
      }
      if (d && d.kind === "review") return { ...base, kind: "review", question: d.question, options: d.options.map((o) => ({ n: o.n, label: o.label, choice: /^submit/i.test(o.label) ? "allow_once" : /^cancel/i.test(o.label) ? "deny" : null })), choices: [], review: { answers: d.answers, warning: d.warning } };
      if (d && d.kind === "permission") {
        const p = prompt(w, t);
        if (p) {
          const rows = terms.screenLines(t.id), was = w.scr.lastHeld, about = was && aboutRequest(was, rows), dialog = DIALOG.promptLines(rows);
          return { ...base, kind: "permission", notes: true, question: p.question, ...screenFields(p), ...(dialog ? { dialog } : {}),
            ...(about ? { tool: was.tool, ...(was.input ? { input: was.input } : {}), ...(was.inputCut ? { inputCut: true } : {}), ...(was.cwd ? { cwd: was.cwd } : {}) } : {}) };
        }
      } else if (d && d.kind === "plan") {
        const options = d.garbled ? [] : d.options.map((o) => ({ n: o.n, label: o.label, choice: classify(o.label) }));
        const out = { ...base, kind: d.kind, question: d.question, options, choices: choicesOf(options), ...(d.garbled ? { terminalOnly: true, note: TERMINAL_ONLY } : {}) };
        if (d.kind === "plan") { const plan = planOf(w, t, d); if (plan) { out.plan = plan; out.planTitle = planTitleOf(plan) || undefined; } }
        return out;
      }
      return { ...base, kind: hookKind, question: "", options: [], choices: [] };      // the hook fired, the screen does not show it (yet)
    }
    const key = (t.outTotal || 0) + ":" + t.needsInput.at;              // no emulator: the raw bytes still give the question, but a press cannot be checked, so no answers are offered
    if (w.needsKey !== key) { w.needsKey = key; w.dialog = parseDialog(String(t.buf || "").slice(-8000)); }
    const d = w.dialog;
    return { ...base, kind: hookKind, question: d ? d.question : "", options: [], choices: [], terminalOnly: true, note: TERMINAL_ONLY };
  }

  // The numbered menu a plain answer ("allow_once", "option 2" ...) is pressed against, or null when the question is not on the screen.
  function dialogOf(w, t) {
    if (w.scr.has) { const rows = terms.screenLines(t.id), sd = DIALOG.parseScreen(rows); return sd && !sd.unsafe && (sd.kind !== "permission" || isPermission(w, t, sd, rows)) ? { options: sd.options.map((o) => ({ n: o.n, label: o.label, choice: classify(o.label) })) } : null; }
    return null;      // no emulator: nothing can be pressed safely
  }

  // A screen-found dialog is over once it is answered: forget it, and do not look again for a moment (the old frame is still on the screen for a little)
  const answered = (w, t) => { const s = w.scr; s.d = null; s.sig = ""; s.form = null; s.tried = false; s.auto = 0; s.stall = null; s.stallSeen = false; if (s.told) s.toldOld = now(); s.told = ""; s.hold = now() + formHoldMs; terms.clearNeeds(t.id, { screenOnly: true }); };

  // Typing an answer into the form did not get through (the screen did not follow, the review page was refused ...). The need stays, now carrying the reason, so the chat shows
  // an error and the way out (the Terminal tab) instead of a card that waits for ever. It ends when the person or Claude moves on (terminals.js clears the flag on a key or a hook).
  // It belongs to the prompt that was up when the answer was given (on: read before the keys went in, as the scan rests meanwhile; rid: its held request).
  function stalled(w, t, why) {
    const s = w.scr; s.stall = { msg: str(why, 300) || "the answer did not go through", at: now(), on: s.d ? s.sig : s.st ? "startup" : "", rid: (s.lastHeld || {}).rid || "" };
    terms.flagNeeds(t.id, { type: "screen_stalled", message: s.stall.msg, at: s.stall.at });
    s.stallSeen = !!t.needsInput;
  }
  /** The dialog on the screen (d) is another prompt than the one the stall is about. With nothing readable, or nothing known about either, it is not said to be. */
  function stallElsewhere(t, stall, d, rows) {
    if (!stall) return false;
    const held = heldOf(t);
    if (stall.rid && held) return held.rid !== stall.rid;
    return !!d && !!stall.on && idOf(d, rows) !== stall.on;
  }
  // A page of a form was answered from the chat: the review page that comes next is submitted by itself, once, when every question has an answer on it (no warning, nothing empty).
  const arm = (w) => { w.scr.auto = now() + AUTO_MS; };
  function autoSubmit(w, t) {
    const s = w.scr; s.busy = true; s.auto = 0; s.stall = null;
    submitReview(ioFor(t), formOpts)
      .then(() => { answered(w, t); terms.clearNeeds(t.id); })
      .catch((e) => { log("terminal bridge: " + w.id + ": submitting the review page: " + e.message); stalled(w, t, e instanceof FormError ? e.message : "the answers could not be submitted"); })
      .finally(() => { s.busy = false; s.cand = ""; s.seen = 0; try { onChange(w); } catch { /* nothing to tell */ } });
  }

  return { newState, scan, needsOf, page, prompt, hookList, listShown, press, inputReady, sigOfScreen, dialogOf, questionsOf, ioFor, answered, arm, stalled };
}

module.exports = { createScreenNeeds, planOfCode, planIO, openingOfCode, openingOf, sameOpening };
