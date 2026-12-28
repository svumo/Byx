"use strict";
// A demo terminal screen (demo-data.js, demo-chats.js: written at 72 columns) laid out again for the width the page's terminal really has, as the tool itself redraws after a resize:
// rules and boxes reach both edges, the status line keeps its right part at the right, prose is wrapped again, code that does not fit ends in "…".
const WRITTEN = 72;
const CODE = "\\x1b\\[[0-9;?]*[A-Za-z]", ANSI = new RegExp("(" + CODE + ")"), ALL = new RegExp(CODE, "g"), END = new RegExp("((?:" + CODE + ")*)$");
// two signs few system fonts have: they would be empty boxes in a picture
const SIGNS = { "⎿": "└", "⏵": "▸" };
const plain = (l) => l.replace(ALL, ""), width = (l) => [...plain(l)].length;
const BAR = "\x1b[48;5;237m", barred = (l) => BAR + l + "\x1b[K\x1b[0m";

/** The first n characters of a line and "…", its colours kept. */
function cut(line, n) {
  let left = n - 1;
  return line.split(ANSI).map((part, i) => { if (i % 2) return part; const chars = [...part].slice(0, left); left -= chars.length; return chars.join(""); }).join("").replace(END, "…$1");
}

/** Text wrapped between words: head before the first line, as many spaces before the others. */
function wrap(text, head, cols) {
  const out = [[]]; let used = head.length;
  for (const word of text.split(" ")) { const w = width(word); if (out[out.length - 1].length && used + w > cols) { out.push([]); used = head.length; } out[out.length - 1].push(word); used += w + 1; }
  return out.map((words, i) => (i ? " ".repeat(head.length) : head) + words.join(" "));
}

/** What a person or the tool says, over one or more written lines -> { head, text, bar, used } or null. */
function said(lines, i) {
  const bar = lines[i].startsWith(BAR), first = plain(lines[i]), m = /^( ❯ |› | > )/.exec(first) || (/^(● |• )/.exec(first) && !/^● \w+\(/.test(first) ? /^(● |• )/.exec(first) : null);
  if (!m) return null;
  const head = m[1], more = new RegExp("^ {" + head.length + "}[^\\s└-]"); let used = 1;
  while (i + used < lines.length && lines[i + used].startsWith(BAR) === bar && more.test(plain(lines[i + used]))) used++;
  if (bar) return { head, bar, used, text: lines.slice(i, i + used).map((l) => plain(l).slice(head.length).trimEnd()).join(" ") };
  // the dot keeps its colour: only what follows it is wrapped
  const dot = lines[i].indexOf(head.trim()) + head.trim().length, rest = lines[i].slice(dot).replace(/^((?:\x1b\[0m)?) /, "$1");
  return { head, bar, used, dot: lines[i].slice(0, dot), text: [rest, ...lines.slice(i + 1, i + used).map((l) => l.slice(head.length))].join(" ") };
}

/** The status line under the input box: its right part at the right edge, and fewer hints on the left when there is no room. */
function status(l, cols) {
  const [, lead, right] = /^(.*?\S) {8,}(\S.*)$/.exec(plain(l)); let left = lead;
  while (left.length + right.length + 3 > cols && / {3}| · /.test(left.trim())) left = left.replace(/(?: {3}| · )(?:(?! {3}| · ).)*$/, "");
  return "\x1b[2m" + left + " ".repeat(Math.max(1, cols - (WRITTEN - width(l)) - left.length - right.length)) + right + "\x1b[0m";
}

function line(l, cols) {
  const p = plain(l), wide = width(l), more = cols - WRITTEN;
  if (wide >= 70 && /^ ?[╭╰]?─+[╮╯]?$/.test(p)) return l.replace(/─+/, (r) => "─".repeat(r.length + more));
  if (wide >= 70 && /^ ?│.*│$/.test(p)) { if (more >= 0) return l.replace(/( +)(?=\S*│\S*$)/, (g) => g + " ".repeat(more)); return l.replace(/ +(?=\S*│\S*$)/, (g) => " ".repeat(Math.max(1, g.length + more))); }
  if (wide >= 68 && /\S {8,}\S/.test(p)) return status(l, cols);
  if (wide <= cols) return l;
  if (/\[100%\]$/.test(p)) return l.replace(/ {8,}(?=\S*\[100%\])/, (g) => " ".repeat(Math.max(1, g.length - (wide - cols))));
  return cut(l, cols);
}

/** A screen at cols columns. No line break after the last line: the tool's cursor is in its input box, so no row is left empty under it. */
function fit(screen, cols) {
  const lines = screen.replace(/[⎿⏵]/g, (c) => SIGNS[c]).replace(/(?:\r\n)+$/, "").split("\r\n"), out = [];
  for (let i = 0; i < lines.length; i++) {
    const s = said(lines, i); if (!s) { const l = line(lines[i], cols); out.push(width(l) > cols ? cut(l, cols) : l); continue; }
    const wrapped = wrap(s.text, s.head, cols - (s.bar ? 1 : 0)); i += s.used - 1;
    out.push(...wrapped.map((l, n) => (s.bar ? barred(l) : n ? l : s.dot + l.slice(s.head.trimEnd().length))));
  }
  return out.join("\r\n");
}
module.exports = { fit };
