"use strict";
// Whose dialog is on the screen? A permission request held by the hook and the dialog Claude Code draws for it are two separate things; the card may only offer the dialog's
// answers as the request's when they are certainly the same, or a press would approve something the person was not shown.
//
//   matchRequest(req, rows) -> "yes"    proven: every part of the request is in the dialog, and nothing in the dialog's own block is left over
//                              "maybe"  the default: it may be this request's, but something is not on the screen, is cut, or is not accounted for
//                              "no"     another request's dialog, or nothing in it says whose it is
// "maybe" keeps the hook's own answers on the card (they reach this request whatever the screen shows); once such a dialog is gone the hook is handed back as after a "yes".
//
// What proves a request, by tool (test/v2-about-request.test.js has the same table). An argument that is not named here and has a value makes it a "maybe".
//   Bash, PowerShell, REPL     the dialog's command is the command, line for line, and nothing more (description, timeout and run_in_background do not change what is allowed)
//   Edit, MultiEdit            the whole path, and changed rows that turn the old text into the new one with none missing and none left over
//   Write                      the whole path, and rows that are the whole content
//   Read, LS                   Read(<the whole path>)
//   WebFetch                   the rows "url: ..." and "prompt: ..."
//   Skill                      the title Use skill "name"?
//   WebSearch                  Web Search("<the query>"), nothing else asked for but the standard mode; or as Agent
//   Agent                      the description as the only text, when it is the only argument; else as below
//   Glob, Grep, an MCP tool,   its name (an MCP tool: its server too) with every argument next to its key, as name(key: value, ...) or in rows "key: value"
//     any other tool
//   NotebookEdit               never: its dialog is not known
// A whole path: absolute, from home, or from the request's folder (cwd); without cwd a relative path proves nothing.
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

/** The dialog's numbered rows, blank ones too -> { out: [{ sign, forms, parts, gap }], whole }: parts are the rows as drawn; gap: unchanged lines before it are left out ("..."); whole: nothing of the diff is cut off. */
function readDiff(rows, signed) {
  const from = rows.findIndex((r) => DOTS.test(r)), body = rows.slice(from + 1), out = [];
  let g = 0, cur = null, closed = false, more = from < 0, gap = false;
  for (const [i, r] of body.entries()) {
    if (DOTS.test(r)) { closed = true; break; }
    if (MORE.test(r) || /^\s*(?:\.\.\.|…)\s*$/.test(r)) { if (MORE.test(r)) { more = true; if (cur) cur.cut = true; } cur = null; gap = true; continue; }
    if (!g) { const m = /^\s*\d+(?= |$)/.exec(r); if (!m) { if (r.trim()) more = true; continue; } g = m[0].length; }
    if (/^\s*\d+$/.test(r.slice(0, g)) && (r[g] === " " || r[g] === undefined)) {
      const sign = signed && /[+-]/.test(r[g + 1] || "") ? r[g + 1] : " ", s = r.slice(g + (signed ? 2 : 1));
      out.push(cur = { sign, forms: [s, s], parts: [s], cut: false, gap }); gap = false;
    } else if (cur && r.trim() && /^\s*$/.test(r.slice(0, g))) { const c = r.slice(g + 1); cur.parts.push(c); cur.forms = [cur.forms[0] + c, cur.forms[1] + c.replace(/^\s*[+-]/, "")]; }
    else if (r.trim()) { cur = null; more = true; }
    if (i === body.length - 1 && cur) cur.cut = true;
  }
  return { out, whole: closed && !more };
}
/** The dialog's numbered rows -> [{ sign, forms }]: forms are the ways the line may read when it wrapped (a wrapped row may or may not repeat its sign). cut: the row's end is not shown. */
function diffRows(rows, signed) {
  return readDiff(rows, signed).out.map((x) => ({ sign: x.sign, cut: x.cut || /…\s*$/.test(x.forms[0]), forms: [...new Set(x.forms.map((f) => squash(f.replace(/…\s*$/, ""))))] })).filter((x) => x.forms[0]);
}
const isLine = (row, q) => row.forms.some((f) => f === q || (row.cut && q.startsWith(f)));

/** Could the diff's rows be this edit's? false: a changed row that none of its lines has, so another edit of the file. */
function editCanBe(rows, edits, created) {
  const R = diffRows(rows, !created).filter((r) => created || r.sign !== " "), removed = R.filter((r) => r.sign === "-").flatMap((r) => r.forms);
  const lines = edits.map((e) => ({ "-": linesOf(e.old).map(squash), "+": linesOf(e.new).map(squash) }));
  return R.every((r) => lines.some((x) => {
    const l = x[created ? "+" : r.sign], last = l.length - 1, old = x["-"], swap = old.length === 1 && old[0];
    return l.some((q, i) => q && (isLine(r, q) || r.forms.some((f) => (i === 0 && last === 0 ? f.includes(q) : i === 0 ? f.endsWith(q) : i === last ? f.startsWith(q) : false))))
      || (r.sign === "+" && swap && removed.some((f) => f.includes(swap) && r.forms.includes(f.split(swap).join(x["+"].join("")))));
  }));
}
const writeCanBe = (rows, content, created) => { const l = linesOf(content).map(squash).filter(Boolean); return diffRows(rows, !created).every((r) => r.sign === "-" || l.some((q) => isLine(r, q))); };

// ---- The proof. Everything below answers true only when nothing in the request and nothing in the dialog's block is left over.

/**
 * The text is on the rows from row i on, line for line and space for space (a text with tabs: runs of spaces count as one, a terminal draws tabs as spaces).
 * A line may go on in the next row only where it did not fit: "ls" over "rm x" is two commands, not "ls rm x" wrapped. width: the dialog's, from its rules.
 * tail: what may follow the text on its last row. indented: the lines are indented as in the text. -> the row after it, or -1.
 */
function eat(rows, i, text, width, { tail = null, indented = true } = {}) {
  let indent = null;
  for (const line of linesOf(text)) {
    if (!line.trim()) continue;
    const tabs = line.includes("\t"), flat = (s) => (tabs ? s.replace(/\s+/g, " ") : s).trim(), want = flat(line);
    while (i < rows.length && !rows[i].trim()) i++;
    if (i >= rows.length) return -1;
    if (!tabs && indented) { const d = rows[i].search(/\S/) - line.search(/\S/); if (indent === null) indent = d; else if (d !== indent) return -1; }
    for (let pos = 0; ;) {
      const r = i < rows.length ? flat(rows[i]) : ""; if (!r) return -1;
      if (!want.startsWith(r, pos)) return tail && r.startsWith(want.slice(pos)) && tail.test(r.slice(want.length - pos)) ? i + 1 : -1;
      pos += r.length; i++;
      if (pos >= want.length) break;
      while (want[pos] === " ") pos++;
      if (!(rows[i - 1].length + 1 + /^\S*/.exec(want.slice(pos))[0].length >= width - 4)) return -1;      // the next word had room on that row: not a wrap
    }
  }
  return i;
}
const isAll = (rows, text, width, how) => { const end = str(text).trim() ? eat(rows, 0, text, width, how) : -1; return end >= 0 && rows.slice(end).every((r) => !r.trim()); };

/** The ways Claude Code may write this path: whole, from home, from the request's folder. */
function pathForms(file, cwd) {
  const slash = (s) => s.replace(/\\/g, "/"), f = slash(file), out = [f], home = /^(?:\/(?:home|Users)\/[^/]+|\/root|[A-Za-z]:\/Users\/[^/]+)(?=\/)/.exec(f);
  if (home) out.push("~" + f.slice(home[0].length));
  if (cwd && /^(?:\/|[A-Za-z]:)/.test(f)) {
    const a = slash(cwd).replace(/\/+$/, "").split("/"), b = f.split("/"); let n = 0; while (n < a.length && n < b.length - 1 && a[n] === b[n]) n++;
    if (n) { const rel = "../".repeat(a.length - n) + b.slice(n).join("/"); out.push(rel, "./" + rel); }
  }
  return [...new Set(out.flatMap((x) => (/^[A-Za-z]:|\\/.test(file) ? [x, x.replace(/\//g, "\\")] : [x])))];
}

/** One numbered row of a diff is exactly this line; where it wrapped, a space may be gone and the sign may be repeated. */
function rowIs(row, line) {
  const tabs = line.includes("\t"), flat = (s) => (tabs ? s.replace(/\s+/g, " ") : s).trimEnd(), want = flat(line);
  const from = (k, pos) => {
    if (k === row.parts.length) return pos === want.length;
    if (!k) { const p = flat(row.parts[0]); return want.startsWith(p) && from(1, p.length); }
    while (want[pos] === " ") pos++;
    const c = row.parts[k].trim();
    return [c, c.replace(/^[+-]\s*/, "")].some((p) => p && want.startsWith(p, pos) && from(k + 1, pos + p.length));
  };
  return from(0, 0);
}
/** From row k on, the rows that turn lines a into lines b -> every row it can end before. A line that stays has its own row, except where the diff leaves lines out: at its top, its end and its gaps. */
function turns(ops, k, a, b) {
  const seen = new Set(), ends = new Set(), todo = [[0, 0, k]];
  while (todo.length) {
    const [i, j, n] = todo.pop(), key = i + " " + j + " " + n; if (seen.has(key)) continue; seen.add(key);
    if (i === a.length && j === b.length) { if (ops.slice(k, n).some((r) => r.sign !== " ")) ends.add(n); continue; }
    const op = ops[n], stays = i < a.length && j < b.length && a[i] === b[j];
    if (stays && (!n || !op || op.gap)) todo.push([i + 1, j + 1, n]);
    if (!op) continue;
    if (op.sign === " ") { if (stays && rowIs(op, a[i])) todo.push([i + 1, j + 1, n + 1]); }
    else if (op.sign === "-" ? i < a.length && rowIs(op, a[i]) : j < b.length && rowIs(op, b[j])) todo.push(op.sign === "-" ? [i + 1, j, n + 1] : [i, j + 1, n + 1]);
  }
  return ends;
}
/** An edit may start and end in the middle of a line, and the rows are whole lines: what can stand before and after it there. */
function around(ops, a, b) {
  const pairs = new Map([["", ["", ""]]]), before = new Set([""]), after = new Set([""]), add = (p, q) => { if (pairs.size < 200) pairs.set(p + "\n" + q, [p, q]); };
  for (const op of ops) for (const l of op.sign === "-" ? [a] : op.sign === "+" ? [b] : [a, b]) {
    const t = op.parts.join(""), first = l[0], last = l.at(-1);
    if (l.length === 1 && first) for (let i = t.indexOf(first); i >= 0; i = t.indexOf(first, i + 1)) add(t.slice(0, i), t.slice(i + first.length));
    if (l.length > 1) { if (t.endsWith(first)) before.add(t.slice(0, t.length - first.length)); if (t.startsWith(last)) after.add(t.slice(last.length)); }
  }
  for (const p of before) for (const q of after) add(p, q);
  return [...pairs.values()];
}
/** The changed rows are these edits, each made (once, unless it replaces all), and nothing else. */
function editProven(rows, edits) {
  const { out, whole } = readDiff(rows, true), ops = out;
  if (!whole || !ops.length || !edits.length || edits.length > 6) return false;
  const E = edits.map((e) => { const a = linesOf(e.old), b = linesOf(e.new); return { all: e.all, ways: around(ops, a, b).map(([p, q]) => [a, b].map((l) => l.map((x, i) => (i ? "" : p) + x + (i === l.length - 1 ? q : "")))) }; });
  const seen = new Set();
  const go = (k, used) => {
    if (k === ops.length) return used === (1 << E.length) - 1;
    if (seen.has(k + " " + used)) return false; seen.add(k + " " + used);
    if (ops[k].sign === " " && go(k + 1, used)) return true;      // an unchanged line around the edit
    return E.some((e, n) => (e.all || !(used & (1 << n))) && e.ways.some(([a, b]) => [...turns(ops, k, a, b)].some((end) => go(end, used | (1 << n)))));
  };
  return go(0, 0);
}
/** The rows are the whole new text. */
function writeProven(rows, content, created) {
  const { out, whole } = readDiff(rows, !created), now = out.filter((r) => r.sign !== "-"), l = linesOf(content); if (l.length > 1 && !l.at(-1)) l.pop();
  return whole && !!str(content) && now.length === l.length && now.every((r, i) => rowIs(r, l[i]));
}

const plainName = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
/** A value as code, lists and objects with a space after each comma and colon (sp) or without. */
const asCode = (v, sp) => (Array.isArray(v) ? "[" + v.map((x) => asCode(x, sp)).join(sp ? ", " : ",") + "]" : v && typeof v === "object" ? "{" + Object.entries(v).map(([k, x]) => JSON.stringify(k) + (sp ? ": " : ":") + asCode(x, sp)).join(sp ? ", " : ",") + "}" : JSON.stringify(v));

function proven(req, at, width) {
  const given = req.input, name = req.tool.toLowerCase(), mcp = /^mcp__(.+?)__(.+)$/.exec(req.tool);
  if (!given || typeof given !== "object" || req.inputCut) return false;
  const rows = at.map((r) => r.replace(/^\s*[│┃]\s?|\s*[│┃]\s*$/g, "").trimEnd()), t = rows.findIndex((r) => r.trim()), title = rows[t].trim();
  const from = rows.findIndex((r) => DOTS.test(r)), to = rows.findLastIndex((r) => DOTS.test(r)), ask = rows.findLastIndex((r) => /^\s*(?:do you want|would you like) to\b/i.test(r));
  if (from >= 0 && to === from) return false;      // one end of the block is not on the screen
  const block = from >= 0 ? rows.slice(from + 1, to) : rows.slice(t + 1, ask < 0 ? rows.length : ask), head = rows.slice(t, from >= 0 ? from : t + 1).filter((r) => r.trim());
  const only = (...names) => Object.entries(given).every(([k, v]) => names.includes(k) || v == null || v === "" || v === false), is = (text, how) => isAll(block, text, width, how);
  if (name === "bash" || name === "powershell" || name === "repl") {
    const key = name === "repl" ? "code" : "command", text = str(given[key]), about = str(given.description);
    if (title.toLowerCase() !== (name === "repl" ? "repl" : name + " command") || !only(key, "description", "timeout", "run_in_background")) return false;
    return is(text) || (from < 0 && !!text.trim() && !!about.trim() && (is(text + "\n" + about) || is(about + "\n" + text)));
  }
  const file = str(given.file_path), forms = (p) => pathForms(p, str(req.cwd));
  if (!mcp && (name === "edit" || name === "multiedit" || name === "write")) {
    const created = /^create file$/i.test(title);
    if (!file || from < 0 || !/^(?:edit|create|overwrite|write) file$/i.test(title) || !forms(file).some((p) => isAll(head.slice(1), p, width))) return false;
    if (name === "write") return only("file_path", "content") && writeProven(rows, given.content, created);
    const list = name === "multiedit" ? given.edits : [given];
    if (!only("file_path", ...(name === "edit" ? ["old_string", "new_string", "replace_all"] : ["edits"])) || !Array.isArray(list) || !list.every((e) => e && typeof e.old_string === "string" && typeof e.new_string === "string")) return false;
    return created ? list.length === 1 && !list[0].old_string && writeProven(rows, list[0].new_string, true) : editProven(rows, list.map((e) => ({ old: e.old_string, new: e.new_string, all: e.replace_all === true })));
  }
  if (name === "notebookedit") return false;
  if (name === "read" || name === "ls") { const key = name === "read" ? "file_path" : "path", p = str(given[key]); return !!p && only(key) && forms(p).some((x) => is(req.tool + "(" + x + ")")); }
  if (name === "skill") return only("skill") && title === 'Use skill "' + given.skill + '"?';
  const keys = Object.keys(given), alone = name === "websearch" ? "query" : name === "agent" || name === "task" ? "description" : "";
  if (alone && only(alone) && plainName(title) === name && is(str(given[alone]))) return true;
  // Claude Code 2.1 draws a search as Web Search("the query"). It does not show the mode, so only the default one is proven.
  if (name === "websearch" && only("query", "mode") && (given.mode == null || given.mode === "standard") && /^tool use$/i.test(title) && [JSON.stringify(str(given.query)), '"' + str(given.query) + '"'].some((q) => is("Web Search(" + q + ")"))) return true;
  // every argument next to its key. A path, and an address, may be written in more than one way
  const searches = name === "glob" || name === "grep", tool = mcp ? mcp[2] : req.tool, full = plainName(mcp ? mcp[1] + mcp[2] : tool);
  let ways = [given];
  if (searches && str(given.path)) ways = forms(given.path).map((path) => ({ ...given, path }));
  if (name === "webfetch" && /^https?:\/\/[^/?#]+$/i.test(str(given.url))) ways.push({ ...given, url: given.url + "/" });
  const headed = head.some((r) => plainName(r.replace(/\(MCP\)\s*$/, "")) === full) || (name === "webfetch" && /^fetch\b/i.test(title));
  if (!keys.length) return headed && block.every((r) => !r.trim());
  for (const args of ways) for (const sp of [true, false]) {
    const code = keys.map((k) => k + ": " + asCode(args[k], sp));
    if (headed && (is(code.join("\n"), { indented: false }) || (keys.every((k) => !/[\r\n]/.test(str(args[k]))) && is(keys.map((k, n) => (str(args[k]) ? k + ": " + args[k] : code[n])).join("\n"), { indented: false })))) return true;
    for (const called of searches ? [tool, "Search"] : [tool]) for (const [n, r] of rows.entries()) {
      const p = r.indexOf(called + "("); if (p < 0) continue;
      const before = r.slice(0, p).trim().replace(/\s*-$/, ""); if (before ? !mcp || plainName(before) !== plainName(mcp[1]) : mcp && !headed) continue;
      if (eat([" ".repeat(p) + r.slice(p), ...rows.slice(n + 1)], 0, called + "(" + code.join(", ") + ")", width, { tail: /^\s*(?:\(MCP\))?$/ }) >= 0) return true;
    }
  }
  return false;
}

/** Could this dialog be the request's at all? */
function canBe(req, at) {
  const tool = req.tool, name = tool.toLowerCase(), label = str(req.label), i = req.input && typeof req.input === "object" ? req.input : {};
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool), run = /^(?:bash|powershell|repl)$/.test(name);
  // The dialog's title names the kind of tool for a command and for files: a command that greps for TOKEN is not the Grep that looks for it.
  const title = (at.find((r) => r.trim()) || "").trim(), KIND = [[/^(?:bash|powershell) command\b/i, run], [/^(?:edit|create|overwrite|write) file\b/i, /^(?:edit|multiedit|write)$/.test(name)], [/^read file\b/i, !/^(?:edit|multiedit|write|notebookedit)$/.test(name) && !mcp]];
  if (KIND.some(([re, ok]) => re.test(title) && !ok)) return false;
  if (run) { const text = str(i.command) || str(i.code) || label; return !!squash(text) && squash(at.join("\n")).includes(squash(linesOf(text).find((x) => x.trim())).slice(0, 200)); }
  const file = str(i.file_path) || str(i.notebook_path);
  if (!mcp && file) {
    if (!pathShown(at, file)) return false;
    const created = at.some((r) => /^\s*Create file\s*$/.test(r));
    if (req.inputCut) return true;
    if (name === "write") return writeCanBe(at, i.content, created);
    if (name === "edit" || name === "multiedit") return editCanBe(at, (Array.isArray(i.edits) ? i.edits : [i]).filter((e) => e && typeof e === "object").map((e) => ({ old: str(e.old_string), new: str(e.new_string) })), created);
    return true;
  }
  if (!mcp && (name === "glob" || name === "grep" || name === "ls")) return str(i.pattern) ? wordShown(at, i.pattern) : str(i.path) ? pathShown(at, i.path) : !!label && wordShown(at, label);
  if (!mcp && str(i.url)) return wordShown(at, str(i.url).trim().replace(/^\w+:\/\//, "").split(/[/?#]/)[0]);
  if (name === "skill" && str(i.skill)) return wordShown(at, i.skill);
  const main = mcp ? "" : name === "websearch" ? str(i.query) : name === "agent" || name === "task" ? str(i.description) : "";
  if (main) return valueShown(at, main);
  const named = wordShown(at, mcp ? mcp[2] : tool);
  return named || (!mcp && [...Object.values(i), ...(req.input ? [] : [label])].some((v) => typeof v === "string" && squash(v) && valueShown(at, v)));
}
function matchRequest(req, rows) {
  const at = promptRows(rows), r = { ...req, tool: str(req && req.tool) }; if (!at.length || !canBe(r, at)) return "no";
  const rule = Math.max(0, ...rows.map((x) => str(x).trimEnd()).filter((x) => /^\s*[─━╌]{6,}$/.test(x)).map((x) => x.length));
  return proven(r, at, rule || Infinity) ? "yes" : "maybe";
}
/** The dialog on these rows is certainly this request's. Only the dialog itself counts: the chat above it may name the same command. */
const aboutRequest = (req, rows) => matchRequest(req, rows) === "yes";

module.exports = { matchRequest, aboutRequest };
