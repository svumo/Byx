"use strict";
// src/lib/frontmatter.ts: the one front matter parser. Each caller's old copy is kept below, word for word, and the new parser with that caller's options
// must give the same answer on every input here (a corpus of edge cases plus generated ones).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const FM = require("../src/lib/frontmatter.ts");
const { frontmatter: libraryFm } = require("../server/library");
const { parseFrontmatter: skillsFm } = require("../v2/skills");
const { frontMatter: memoryFm } = require("../v2/claude-memory");

// ---- the copies this module replaced (library.js, v2/skills.js, v2/claude-memory.js before the move)
function oldLibrary(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const out = {};
  if (!m) return out;
  let key = null;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([\w-]+):\s*(.*)$/.exec(line);
    if (kv) { key = kv[1]; out[key] = kv[2].replace(/^["']|["']$/g, "").trim(); }
    else if (key && /^\s+\S/.test(line)) out[key] = (out[key] + " " + line.trim()).trim();
  }
  return out;
}

function oldSkills(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(String(text || ""));
  if (!m) return {};
  const lines = m[1].split(/\r?\n/), out = {};
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([\w-]+):\s*(.*)$/.exec(lines[i]);
    if (!kv) continue;
    let v = kv[2].trim();
    if (/^[>|][+-]?$/.test(v)) { const buf = []; while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) buf.push(lines[++i].trim()); v = buf.join(" "); }
    else if (v.length > 1 && ((v[0] === '"' && v.endsWith('"')) || (v[0] === "'" && v.endsWith("'")))) v = v.slice(1, -1);
    out[kv[1]] = v;
  }
  return out;
}

const one = (s, n = 200) => String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
function oldMemory(text) {
  const out = { name: "", description: "", type: "" };
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(String(text || ""));
  if (!m) return out;
  const val = (key) => { const r = new RegExp("^\\s*" + key + ":\\s*(.*)$", "m").exec(m[1]); return r ? r[1].trim().replace(/^["']|["']$/g, "") : ""; };
  out.name = one(val("name"), 120); out.description = one(val("description"), 300); out.type = one(val("type"), 20);
  return out;
}

const CORPUS = [
  null, undefined, "", "no front matter", "---\n---\n", "---\n\n---\n", "--- \nname: x\n---",
  "---\nname: ui-check\ndescription: \"Verify a UI: widths\"\nother: 'x'\n---\nbody",
  "---\r\nname: crlf\r\ndescription: two\r\n  lines\r\n---\r\nbody",
  "---\ndescription: >\n  first line\n  second line\nname: n\n---\n",
  "---\ndescription: |-\n  keep\n  going\n---",
  "---\ndescription: >+\n---",
  "---\nname: \"a\" \ndescription: 'b' \n---",
  "---\nname: \"unbalanced\ndescription: tail'\n---",
  "---\nname: \"\ndescription: '\n---",
  "---\nname: '\"mixed\"'\n---",
  "---\nname:\ndescription: d\ntype: user\n---",
  "---\nname:   \n\n   \n  later line\n---",
  "---\nname:\n---",
  "---\n  name: indented\nname: top\n---",
  "---\nname: first\nname: second\n---",
  "---\ndescription: one\n  two\n\tthree\nnot a key line\n  four\n---",
  "---\nweird line\n  orphan continuation\nname: x\n---",
  "---\nkey-with-dash: v\nkey_with_underscore: w\n9digits: z\n---",
  "---\n__proto__: p\nconstructor: c\ntoString: t\n---",
  "---\nname: a: b: c\ntype:  spaced   \n---",
  "---\nname: x\n----\nmore",
  "---\nname: x\n---trailing",
  "text\n---\nname: not at start\n---",
  "---\nname: tab\there\ndescription:\t\ttabbed\n---",
  "---\nname: \u00a0nbsp\u00a0\n---",
  "---\ntype: project\nname: \"A name\"\ndescription: >\n  folded\n---",
];
// generated: every mix of a few line shapes
const SHAPES = ["name: a", "name:", "  name: b", "description: \"q\"", "description: >", "  cont", "", "type: 'u' ", "x", "name: 'c'"];
for (let i = 0; i < 400; i++) {
  let n = i, lines = [];
  for (let k = 0; k < 4; k++) { lines.push(SHAPES[n % SHAPES.length]); n = Math.floor(n / SHAPES.length) + k * 7 + i; }
  CORPUS.push("---\n" + lines.join(i % 3 ? "\n" : "\r\n") + "\n---\nbody");
}

test("library.js reads every input the way its old copy did", () => {
  for (const t of CORPUS) assert.deepStrictEqual(libraryFm(t), oldLibrary(t), JSON.stringify(t));
});
test("v2/skills.js reads every input the way its old copy did", () => {
  for (const t of CORPUS) assert.deepStrictEqual(skillsFm(t), oldSkills(t), JSON.stringify(t));
});
test("v2/claude-memory.js reads every input the way its old copy did", () => {
  for (const t of CORPUS) assert.deepStrictEqual(memoryFm(t), oldMemory(t), JSON.stringify(t));
});

test("the options, one at a time", () => {
  const P = FM.parseFrontmatter;
  assert.deepStrictEqual(P(null), {}); assert.deepStrictEqual(P("no block"), {});
  assert.equal(FM.frontmatterBlock("---\na: 1\n---\nbody"), "a: 1"); assert.equal(FM.frontmatterBlock("body"), null);
  const folded = "---\nd: >\n  one\n  two\n---";
  assert.equal(P(folded).d, "one two", "block (default): a folded scalar is joined");
  assert.equal(P(folded, { continuation: "append" }).d, "> one two", "append: the marker stays at the front");
  assert.equal(P(folded, { continuation: "none" }).d, ">", "none: indented lines are not read");
  assert.equal(P("---\nd: plain\n  more\n---").d, "plain", "block: a plain value ignores the indented line");
  assert.equal(P("---\nd: plain\n  more\n---", { continuation: "append" }).d, "plain more");
  assert.equal(P("---\nq: \"x'\n---").q, "\"x'", "paired: mismatched quotes stay");
  assert.equal(P("---\nq: \"x'\n---", { quotes: "ends" }).q, "x");
  assert.equal(P("---\nq: \"x\"  \n---", { quotes: "ends" }).q, "x");
  assert.equal(P("---\nq: \"x\"  \n---", { quotes: "ends-raw" }).q, "x\"", "ends-raw: the trailing quote is not at the end before trimming");
  assert.deepStrictEqual(P("---\n  k: v\n---"), {}, "an indented key is not a key by default");
  assert.deepStrictEqual(P("---\n  k: v\n---", { indentedKeys: true }), { k: "v" });
  assert.equal(P("---\nk: 1\nk: 2\n---").k, "2"); assert.equal(P("---\nk: 1\nk: 2\n---", { firstWins: true }).k, "1");
  assert.deepStrictEqual(P("---\na:\n\nb: 2\n---", { emptyTakesNext: true }), { a: "b: 2", b: "2" }, "an empty value takes the next non-blank line, which is still read as its own key");
  assert.equal(Object.getPrototypeOf(P("---\na: 1\n---")), Object.prototype, "a plain object, as the callers' tests compare it");
  assert.ok(Object.isFrozen(FM.MEMORY));
});
