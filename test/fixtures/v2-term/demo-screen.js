"use strict";
// A demo terminal screen (demo-data.js, demo-chats.js: drawn at 72 columns) laid out again for the width the page's terminal really has, as the tool itself would redraw it.
const ANSI = /(\x1b\[[0-9;?]*[A-Za-z])/;
// two signs few system fonts have: they would be empty boxes in a picture
const SIGNS = { "⎿": "└", "⏵": "▸" };
const width = (l) => [...l.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")].length;

/** The first n characters of a line, its colours kept. */
function cut(line, n) { let left = n; return line.split(ANSI).map((part, i) => { if (i % 2) return part; const chars = [...part].slice(0, left); left -= chars.length; return chars.join(""); }).join(""); }

const trim = (out) => { out[out.length - 1] = out[out.length - 1].replace(/ +((?:\x1b\[[0-9;]*[mK])*)$/, "$1"); };      // no space hanging over the edge

/** One line -> the lines it takes at cols: a rule, a box or a gap gets shorter, code and tool output end in "…", prose wraps between words. */
function line(l, cols) {
  let over = width(l) - cols; if (over <= 0) return [l];
  const gaps = (l.match(/─{4,}| {4,}/g) || []).filter((g, i) => g[0] === "─" || !l.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").startsWith(g)).sort((a, b) => b.length - a.length);
  if (gaps.length && gaps[0].length - over >= 2) return [l.replace(gaps[0], () => gaps[0].slice(over))];
  const plain = l.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
  if (/^(?: {4}| +└|│|\s*\d+ [+-])/.test(plain) || l.includes("\x1b[48;5;")) return [cut(l, cols - 1) + "…\x1b[0m"];
  const out = [""]; let used = 0;
  for (const word of l.split(/(?<= )/)) { const w = width(word); if (used && used + width(word.trimEnd()) > cols) { trim(out); out.push("  "); used = 2; } out[out.length - 1] += word; used += w; }
  trim(out); return out;
}

const fit = (screen, cols) => screen.replace(/[⎿⏵]/g, (c) => SIGNS[c]).split("\r\n").flatMap((l) => line(l, cols)).join("\r\n");
module.exports = { fit };
