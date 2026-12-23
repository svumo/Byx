"use strict";
// Whose dialog is on the screen? A permission request held by the hook and the dialog Claude Code draws for it are two separate things; the card may only offer the dialog's
// answers as the request's when they are certainly the same, or a press would approve something the person was not shown.
//
//   matchRequest(req, rows) -> "yes"    everything that identifies the request is in the dialog, and nothing in it speaks against it
//                              "maybe"  the dialog names the same tool, file or page, but not enough of the request is on the screen (a hunk too long to fit, for example)
//                              "no"     another request's dialog, or nothing in it says whose it is
// "maybe" keeps the hook's own answers on the card (they reach this request whatever the screen shows); once such a dialog is gone the hook is handed back as after a "yes".
//
// What identifies a request, by tool (test/v2-about-request.test.js has the same table):
//   Bash, PowerShell, REPL     every line of the command or code, each as a line of its own, and no other line in the dialog's command
//   Edit, MultiEdit            the file, and the diff's rows: all of them are this edit's lines, and one is a line that really differs between old and new;
//                              a one-line edit inside a longer row: the removed row with the edit made is the added row
//   Write                      the file, and the numbered rows: all new rows are lines of the content
//   NotebookEdit               the file and every line of the new source
//   Read                       the file (its folders too, as far as they are shown), in a dialog titled Read
//   Glob, Grep, LS             the pattern, and the folder when there is one (a folder alone: with the tool's name)
//   WebFetch                   the whole address (the site alone is a "maybe")
//   WebSearch, Skill, Agent    the query; the skill's name in quotes; the description
//   an MCP tool                its name and every text argument
//   any other tool             every text argument; with none, the tool's name
// A dialog titled as a command, or as a change to a file, is never another kind of tool's.
const { promptRows, squash } = require("./dialog");

const str = (v) => (typeof v === "string" ? v : "");
const linesOf = (s) => str(s).split(/\r?\n/);
const MORE = /^\s*[↑↓]\s*\d+\s+more\s+lines?\b/i, DOTS = /^\s*╌{6,}\s*$/;
const AFTER = /^(?:[\w%&=#-]|[?.]\w|\/\S)/, BEFORE = /[\w.%-]$/;      // the word goes on: "far.txt" is not in "far.txt.bak", nor in "afar.txt"

/** One short text (a name, an address, a query) is on the rows as whole words; wrapped over rows it only has to be there. */
function wordShown(rows, value) {
  const v = str(value).trim(), sq = squash(v); if (!sq) return false;
  let whole = false, inside = false;
  for (const r of rows) for (let i = r.indexOf(v); i >= 0; i = r.indexOf(v, i + 1)) { if (BEFORE.test(r.slice(0, i)) || AFTER.test(r.slice(i + v.length))) inside = true; else whole = true; }
  return whole || (!inside && squash(rows.join("\n")).includes(sq));
}
/** Every line of a text is a line of the dialog: a row, or rows in a row where it wraps. */
function linesShown(rows, text) {
  const R = rows.map(squash), want = linesOf(text).map(squash).filter(Boolean);
  return !!want.length && want.every((w) => R.some((first, i) => { let s = first; for (let j = i; s && w.startsWith(s); s += R[++j]) { if (s === w) return true; if (j + 1 >= R.length) return false; } return false; }));
}
/** The dialog's command is this command and nothing more. Between its two dotted rules only the command counts; a dialog without rules has the description under (or over) it. */
function commandOnly(rows, text, description) {
  const bare = (s) => str(s).replace(/\s+/g, ""), all = (R) => R.map((r) => bare(r.replace(/^\s*[│┃]|[│┃]\s*$/g, ""))).join("");      // (squash would drop a pipe, which is part of a command)
  const from = rows.findIndex((r) => DOTS.test(r)), to = rows.findLastIndex((r) => DOTS.test(r)), cmd = bare(text), about = bare(description);
  if (from >= 0) return to > from && all(rows.slice(from + 1, to)) === cmd;
  const title = rows.findIndex((r) => r.trim()), ask = rows.findLastIndex((r) => /^\s*(?:do you want|would you like) to\b/i.test(r)), body = all(rows.slice(title + 1, ask < 0 ? rows.length : ask));
  return body === cmd || (!!about && (body === cmd + about || body === about + cmd));
}
/** A text argument: one line as words, more as lines. */
const valueShown = (rows, v) => (linesOf(v).filter((l) => l.trim()).length > 1 ? linesShown(rows, v) : wordShown(rows, v));

/** The file or folder is named, and wherever its folders are shown too they are the request's ("../x", "~/x" and a bare name are fine; b/index.js is not a/index.js). */
function pathShown(rows, file) {
  const slash = (s) => s.replace(/\\/g, "/"), want = slash(str(file)).replace(/\/+$/, "").toLowerCase(), name = want.split("/").pop();
  let link = false;      // "This will modify <where a link leads> via a symlink": another path on purpose
  const R = rows.map((r) => slash(r).toLowerCase()).filter((r) => { if (/^\s*this will modify /.test(r)) link = true; const skip = link; if (/via a symlink/.test(r)) link = false; return !skip; });
  if (!name || !wordShown(R, name)) return false;
  for (const r of R) for (let i = r.indexOf(name); i >= 0; i = r.indexOf(name, i + 1)) {
    const before = /[^\s"'`(]*$/.exec(r.slice(0, i))[0]; if (!before.includes("/")) continue;
    const folders = before.replace(/^(?:~|…|\.{1,3})(?=\/)(?:\/\.\.(?=\/))*/, "");      // from here, from home, or cut: the rest has to be the end of the path
    if (!("/" + want).endsWith(folders + name)) return false;
  }
  return true;
}

/** The dialog's numbered rows -> [{ sign, forms }]: forms are the ways the line may read when it wrapped (a wrapped row may or may not repeat its sign). cut: the row's end is not shown. */
function diffRows(rows, signed) {
  const from = rows.findIndex((r) => DOTS.test(r)), body = rows.slice(from + 1), out = [];
  let g = 0, cur = null;
  for (const [i, r] of body.entries()) {
    if (DOTS.test(r)) break;
    if (MORE.test(r) || /^\s*(?:\.\.\.|…)\s*$/.test(r)) { if (cur && MORE.test(r)) cur.cut = true; cur = null; continue; }
    if (!g) { const m = /^\s*\d+(?= |$)/.exec(r); if (!m) continue; g = m[0].length; }
    if (/^\s*\d+$/.test(r.slice(0, g)) && (r[g] === " " || r[g] === undefined)) {
      const sign = signed && /[+-]/.test(r[g + 1] || "") ? r[g + 1] : " ", s = r.slice(g + (signed ? 2 : 1));
      out.push(cur = { sign, forms: [s, s], cut: false });
    } else if (cur && r.trim() && /^\s*$/.test(r.slice(0, g))) { const c = r.slice(g + 1); cur.forms = [cur.forms[0] + c, cur.forms[1] + c.replace(/^\s*[+-]/, "")]; }
    else if (r.trim()) cur = null;
    if (i === body.length - 1 && cur) cur.cut = true;
  }
  return out.map((x) => ({ sign: x.sign, cut: x.cut || /…\s*$/.test(x.forms[0]), forms: [...new Set(x.forms.map((f) => squash(f.replace(/…\s*$/, ""))))] })).filter((x) => x.forms[0]);
}
const isLine = (row, q) => row.forms.some((f) => f === q || (row.cut && q.startsWith(f)));

/** Every n rows in a row, as one text (an edit can turn one line into several). */
const runs = (rows, n) => rows.slice(0, Math.max(0, rows.length - n + 1)).flatMap((_, i) => rows.slice(i, i + n).reduce((texts, r) => texts.flatMap((t) => r.forms.map((f) => t + f)).slice(0, 8), [""]));
/** A row with the edit made in it: at each place the old text is, and at all of them. */
function madeIn(row, old, next) {
  const out = []; if (!old) return out;
  for (let i = row.indexOf(old); i >= 0; i = row.indexOf(old, i + 1)) out.push(row.slice(0, i) + next + row.slice(i + old.length));
  if (out.length > 1) out.push(row.split(old).join(next));
  return out;
}
/** The rows of an edit's diff against its old and new text. An edit may start or end in the middle of a line, and the diff shows whole lines. */
function matchEdit(rows, edits, created) {
  const R = diffRows(rows, !created).filter((r) => created || r.sign !== " "); if (!R.length) return "maybe";
  const sides = edits.map((e) => {
    const [a, b] = [e.old, e.new].map((s) => { const l = linesOf(s).map(squash); return { l, whole: l.length > 1 && !l.at(-1) }; });
    const only = (x, y) => { const left = y.slice(); return new Set(x.filter((q) => { const i = left.indexOf(q); if (i >= 0) left.splice(i, 1); return i < 0 && q; })); };
    let da = only(a.l, b.l), db = only(b.l, a.l); if (!da.size && !db.size) { da = new Set(a.l.filter(Boolean)); db = new Set(b.l.filter(Boolean)); }      // moved lines, or only spaces changed
    return { "-": { ...a, differs: da }, "+": { ...b, differs: db }, swap: a.l.length === 1 && a.l[0] ? [a.l[0], b.l.join("")] : null };
  });
  const removed = R.filter((r) => r.sign === "-").flatMap((r) => r.forms), signed = (sign) => R.filter((r) => r.sign === sign);
  for (const s of sides) {      // a one-line old or new text may be a part of its row: does a removed row, with the edit made, give the added one?
    const a = s["-"].l, b = s["+"].l; if (a.length > 1 && b.length > 1) continue;
    const added = new Set(runs(signed("+"), b.length));
    s.fits = runs(signed("-"), a.length).some((f) => madeIn(f, a.join(""), b.join("")).some((x) => added.has(x)));
  }
  let sure = false, unproven = false;
  for (const r of R) {
    let mine = false, loose = false;
    for (const s of sides) {
      const { l, whole, differs } = s[created ? "+" : r.sign], last = l.length - 1;
      l.forEach((q, i) => {
        if (!q) return;
        const part = r.forms.some((f) => (i === 0 && last === 0 ? f.includes(q) : i === 0 ? f.endsWith(q) : i === last && !whole ? f.startsWith(q) : false));
        if (part && last === 0 && !isLine(r, q) && !created && !s.fits) { loose = true; return; }      // the words are in the row, but the row is not this edit's
        if (isLine(r, q) || part) { mine = true; if (differs.has(q)) sure = true; }
      });
      if (r.sign === "+" && s.swap && removed.some((f) => f.includes(s.swap[0]) && r.forms.includes(f.split(s.swap[0]).join(s.swap[1])))) mine = sure = true;
    }
    if (!mine && loose) unproven = true;
    else if (!mine) return "no";      // a changed line this edit does not have: another edit of the file
  }
  return sure && !unproven ? "yes" : "maybe";
}
function matchWrite(rows, content, created) {
  const all = diffRows(rows, !created), R = all.filter((r) => r.sign !== "-"), l = linesOf(content).map(squash).filter(Boolean);
  if (R.some((r) => !l.some((q) => isLine(r, q)))) return "no";
  return R.some((r) => created || r.sign === "+") ? "yes" : "maybe";      // only removed lines, or none: the new text is off the screen
}

function matchRequest(req, rows) {
  const at = promptRows(rows), tool = str(req && req.tool), name = tool.toLowerCase(), given = req && req.input && typeof req.input === "object" ? req.input : null, label = str(req && req.label);
  if (!at.length) return "no";
  const i = given || {}, cut = !!(req && req.inputCut), yes = (ok) => (ok ? (cut ? "maybe" : "yes") : null);
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool), run = /^(?:bash|powershell|repl)$/.test(name);
  // The dialog's title names the kind of tool for a command and for files: a command that greps for TOKEN is not the Grep that looks for it.
  const title = (at.find((r) => r.trim()) || "").trim(), KIND = [[/^(?:bash|powershell) command\b/i, run], [/^(?:edit|create|overwrite|write) file\b/i, /^(?:edit|multiedit|write)$/.test(name)], [/^read file\b/i, !/^(?:edit|multiedit|write|notebookedit)$/.test(name) && !mcp]];
  if (KIND.some(([re, ok]) => re.test(title) && !ok)) return "no";
  if (run) {
    const text = str(i.command) || str(i.code) || label;
    return yes(linesShown(at, text) && commandOnly(at, text, i.description)) || (squash(text) && squash(at.join("\n")).includes(squash(linesOf(text).find((x) => x.trim())).slice(0, 200)) ? "maybe" : "no");
  }
  const file = str(i.file_path) || str(i.notebook_path);
  if (!mcp && file) {
    if (!pathShown(at, file)) return "no";
    const created = at.some((r) => /^\s*Create file\s*$/.test(r));
    if (name === "write") return cut ? "maybe" : matchWrite(at, i.content, created);
    if (name === "edit" || name === "multiedit") {
      const edits = (Array.isArray(i.edits) ? i.edits : [i]).filter((e) => e && typeof e === "object").map((e) => ({ old: str(e.old_string), new: str(e.new_string) }));
      return cut ? "maybe" : matchEdit(at, edits, created);
    }
    if (name === "notebookedit") return yes(linesShown(diffRows(at, true).length ? at.map((r) => r.replace(/^\s*\d+ [ +-]/, "")) : at, i.new_source)) || "maybe";
    return yes(name === "read" ? /^read\b/i.test(title) : wordShown(at, tool)) || "maybe";
  }
  if (!mcp && (name === "glob" || name === "grep" || name === "ls")) {
    const p = str(i.path), pat = str(i.pattern), a = !pat || wordShown(at, pat), b = !p || pathShown(at, p);
    if (!pat && p) return b ? yes(wordShown(at, tool)) || "maybe" : "no";
    return pat ? yes(a && b) || (a ? "maybe" : "no") : yes(!!label && wordShown(at, label)) || "no";
  }
  if (!mcp && str(i.url)) {
    const url = str(i.url).trim().replace(/^\w+:\/\//, "").replace(/\/$/, "");
    return yes(wordShown(at, url)) || (wordShown(at, url.split(/[/?#]/)[0]) ? "maybe" : "no");
  }
  if (name === "skill" && str(i.skill)) return yes(wordShown(at, '"' + i.skill + '"')) || (wordShown(at, i.skill) ? "maybe" : "no");
  const main = mcp ? "" : name === "websearch" ? str(i.query) : name === "agent" || name === "task" ? str(i.description) : "";
  if (main) return yes(valueShown(at, main)) || "no";
  const named = wordShown(at, mcp ? mcp[2] : tool), values = Object.values(given || {}).filter((v) => v != null && v !== ""), texts = values.filter((v) => typeof v === "string" && squash(v));
  if (!given && label) return (mcp ? named : true) && valueShown(at, label) ? "yes" : named ? "maybe" : "no";
  const shown = texts.filter((v) => valueShown(at, v));
  if (mcp && !named) return "no";
  if (texts.length ? shown.length === texts.length : named && !values.length) return yes(true);
  return named || shown.length ? "maybe" : "no";
}
/** The dialog on these rows is certainly this request's. Only the dialog itself counts: the chat above it may name the same command. */
const aboutRequest = (req, rows) => matchRequest(req, rows) === "yes";

module.exports = { matchRequest, aboutRequest };
