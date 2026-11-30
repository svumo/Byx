#!/usr/bin/env node
"use strict";
// One-off check for the R3 stylesheet split (kept for the review; delete once the redesign has landed).
//   node scripts/r3-css-split-check.js [git ref, default origin/feat/redesign]     (needs npm run web:install for postcss)
// Old cascade: tokens, components, app, screens, security, memory, web, usage (main.js), then term (ui/termView.js), read from the ref.
// New cascade: the stylesheets web/src/main.js imports, in order, read from the working tree.
// It compares two stylesheets. Same rules (at-rule context + selector + declarations), same order within each selector,
// and no reordered pair of rules that could fight over one element (same property, same specificity, same importance, a shared class/id/tag on the subject).
const fs = require("fs"), path = require("path");
const postcss = require(path.join(process.cwd(), "web/node_modules/postcss"));
const cp = require("child_process");
const ref = process.argv[2] || "origin/feat/redesign";
const OLD = ["tokens", "components", "app", "screens", "security", "memory", "web", "usage", "term"];
const A = OLD.map((f) => cp.execFileSync("git", ["show", ref + ":web/src/" + f + ".css"], { encoding: "utf8", maxBuffer: 1 << 26 })).join("\n");
const NEW = [...fs.readFileSync(path.join(process.cwd(), "web/src/main.js"), "utf8").matchAll(/^import "\.\/([\w-]+\.css)";/gm)].map((m) => m[1]);
const B = NEW.map((f) => fs.readFileSync(path.join(process.cwd(), "web/src", f), "utf8")).join("\n");
function flat(css) {
  const out = [];
  const walk = (node, ctx) => node.each((n) => {
    if (n.type === "rule") {
      const decls = []; n.each((d) => { if (d.type === "decl") decls.push({ p: d.prop.toLowerCase(), v: d.value, imp: !!d.important }); });
      const inKey = ctx.some((c) => c.startsWith("@keyframes"));
      out.push({ ctx: ctx.join(" | "), sel: n.selector, decls, key: ctx.join(" | ") + " :: " + n.selector, body: decls.map((d) => d.p + ":" + d.v + (d.imp ? "!" : "")).join(";"), inKey, i: out.length });
    } else if (n.type === "atrule") {
      if (n.nodes) walk(n, ctx.concat("@" + n.name + " " + n.params));
      else out.push({ ctx: ctx.join(" | "), sel: "@" + n.name + " " + n.params, decls: [], key: ctx.join(" | ") + " :: @" + n.name + " " + n.params, body: "", inKey: false, i: out.length });
    }
  });
  walk(postcss.parse(css), []);
  return out;
}
const a = flat(A), b = flat(B);
const sig = (r) => r.key + " {" + r.body + "}";
const count = (xs) => { const m = new Map(); for (const x of xs) m.set(sig(x), (m.get(sig(x)) || 0) + 1); return m; };
const ca = count(a), cb = count(b); const missing = [], extra = [];
for (const [k, n] of ca) if ((cb.get(k) || 0) < n) missing.push(k);
for (const [k, n] of cb) if ((ca.get(k) || 0) < n) extra.push(k);
// order within each selector key
const byKey = (xs) => { const m = new Map(); for (const x of xs) { if (!m.has(x.key)) m.set(x.key, []); m.get(x.key).push(x.body); } return m; };
const ka = byKey(a), kb = byKey(b); const orderDiff = [];
for (const [k, v] of ka) { const w = kb.get(k) || []; if (v.join("\u0001") !== w.join("\u0001")) orderDiff.push(k); }
// position of each before-rule in the after list (match the n-th occurrence of a signature to the n-th)
const occ = new Map(); const posB = new Map();
b.forEach((r, j) => { const s = sig(r); if (!occ.has(s)) occ.set(s, []); occ.get(s).push(j); });
const used = new Map(); a.forEach((r) => { const s = sig(r); const k = used.get(s) || 0; used.set(s, k + 1); const l = occ.get(s); if (l && l[k] !== undefined) posB.set(r.i, l[k]); });
function splitTop(s, chars) { const out = []; let d = 0, cur = ""; for (const ch of s) { if (ch === "(" || ch === "[") d++; if (ch === ")" || ch === "]") d--; if (d === 0 && chars.includes(ch)) { out.push(cur); cur = ""; } else cur += ch; } out.push(cur); return out.map((x) => x.trim()).filter(Boolean); }
function spec(sel) {
  let s = sel.replace(/::?(before|after|placeholder|selection|first-line|first-letter|marker|backdrop|-webkit-[\w-]+|-moz-[\w-]+)\b(\([^)]*\))?/g, (m) => " PE ");
  let ids = 0, cls = 0, tags = 0;
  s = s.replace(/:where\([^()]*(\([^()]*\))*[^()]*\)/g, "");
  s = s.replace(/:(not|is|has)\(((?:[^()]|\([^()]*\))*)\)/g, (m, f, inner) => { const best = splitTop(inner, ",").map(spec).sort((x, y) => cmp(y, x))[0] || [0,0,0]; ids += best[0]; cls += best[1]; tags += best[2]; return ""; });
  ids += (s.match(/#[\w-]+/g) || []).length;
  cls += (s.match(/\.[\w-]+/g) || []).length + (s.match(/\[[^\]]*\]/g) || []).length + (s.replace(/\(.*?\)/g, "").match(/:[\w-]+/g) || []).length;
  tags += (s.replace(/\[[^\]]*\]/g, "").replace(/\(.*?\)/g, "").match(/(^|[\s>+~(])[a-zA-Z][\w-]*/g) || []).length + (sel.match(/::?(before|after|placeholder|selection|marker|backdrop|-webkit-[\w-]+)/g) || []).length;
  return [ids, cls, tags];
}
function cmp(x, y) { for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; }
function subject(sel) {
  const parts = splitTop(sel.replace(/\s*([>+~])\s*/g, " "), " "); const last = parts[parts.length - 1] || "";
  const pe = (last.match(/::?(before|after|placeholder|selection|marker|backdrop|-webkit-[\w-]+)/) || [""])[0].replace(/^::?/, "");
  const bare = last.replace(/:(not|is|has|where)\((?:[^()]|\([^()]*\))*\)/g, "");
  return { pe, cls: (bare.match(/\.[\w-]+/g) || []), ids: (bare.match(/#[\w-]+/g) || []), tag: ((bare.match(/^[a-zA-Z][\w-]*/) || [""])[0]).toLowerCase() };
}
let STATE = new Set();
function compounds(sel) { return splitTop(sel.replace(/\s*([>+~])\s*/g, " "), " ").map((c) => c.replace(/:(not|is|has|where)\((?:[^()]|\([^()]*\))*\)/g, "")); }
function ident(sel) { const cs = compounds(sel); for (let k = cs.length - 1; k >= 0; k--) { const id = (cs[k].match(/[.#][\w-]+/g) || []).filter((c) => !STATE.has(c)); if (id.length) return { id, depth: cs.length - 1 - k }; } return { id: [], depth: -1 }; }
function sameEl(x, y, sx, sy) {
  if (x.pe !== y.pe) return false;
  if (x.tag && y.tag && x.tag !== y.tag) return false;
  if (x.ids.length && y.ids.length && x.ids[0] !== y.ids[0]) return false;
  const ix = ident(sx), iy = ident(sy);
  if (!ix.id.length || !iy.id.length) return "loose";
  if (ix.depth === 0 && iy.depth === 0) return ix.id.some((c) => iy.id.includes(c)) ? "shared" : "weak";
  if (ix.id.some((c) => iy.id.includes(c))) return "shared";
  return "weak";
}
const fam = (p) => p.startsWith("--") ? p : p;
function propClash(p, q) {
  if (p === q) return true; if (p.startsWith("--") || q.startsWith("--")) return false;
  if (p.startsWith(q + "-") || q.startsWith(p + "-")) return true;
  if (p.startsWith("border") && q.startsWith("border")) return true;
  const box = ["inset", "top", "right", "bottom", "left"]; if (box.includes(p) && box.includes(q) && (p === "inset" || q === "inset")) return true;
  const g = (s) => /^(row-gap|column-gap|gap)$/.test(s); if (g(p) && g(q)) return true;
  const pl = (s) => /^(place|align|justify)-(items|content|self)$/.test(s); if (pl(p) && pl(q) && (p.startsWith("place") || q.startsWith("place")) && p.split("-")[1] === q.split("-")[1]) return true;
  if ((p === "all") || (q === "all")) return true;
  return false;
}
{ const with_ = new Map(); for (const r of a) for (const s of splitTop(r.sel, ",")) { const cs = compounds(s); for (const c of cs) { const cl = c.match(/\.[\w-]+/g) || []; for (const k of cl) { if (!with_.has(k)) with_.set(k, new Set()); for (const o of cl) if (o !== k) with_.get(k).add(o); } } }
  for (const [k, v] of with_) if (v.size >= 4 && !/^\.(app|sidebar|panel|log|dock|mwin|tchat|page)/.test(k)) STATE.add(k); }
const clashes = { shared: [], loose: [], weak: [] };
const rules = a.filter((r) => !r.inKey && r.decls.length && posB.has(r.i));
for (let x = 0; x < rules.length; x++) for (let y = x + 1; y < rules.length; y++) {
  const r = rules[x], s = rules[y];
  if (posB.get(r.i) < posB.get(s.i)) continue;          // same relative order: nothing to check
  const props = []; for (const d of r.decls) for (const e of s.decls) if (d.imp === e.imp && propClash(d.p, e.p)) props.push(d.p + "/" + e.p);
  if (!props.length) continue;
  for (const sx of splitTop(r.sel, ",")) for (const sy of splitTop(s.sel, ",")) {
    if (cmp(spec(sx), spec(sy)) !== 0) continue;
    const k = sameEl(subject(sx), subject(sy), sx, sy); if (!k) continue;
    clashes[k].push("[" + r.ctx + "] " + sx + "  <->  [" + s.ctx + "] " + sy + "  (" + [...new Set(props)].join(",") + ")");
  }
}
const uniq = (xs) => [...new Set(xs)];
const res = { before: a.length, after: b.length, missing, extra, orderDiff, moved: a.filter((r, k) => k > 0).length, shared: uniq(clashes.shared), loose: uniq(clashes.loose), weak: uniq(clashes.weak).length, weakList: uniq(clashes.weak), state: [...STATE] };
console.log("old " + ref + ": " + OLD.join(", ") + "\nnew: " + NEW.join(", "));
console.log(JSON.stringify({ rulesBefore: res.before, rulesAfter: res.after, missing: missing, extra: extra, orderWithinSelector: orderDiff }, null, 1));
console.log("Reordered pairs that share a property, a specificity and a subject class (read each: a pair in two areas that never nest is no change):\n" + res.shared.join("\n"));
process.exit(missing.length || extra.length || orderDiff.length ? 1 : 0);
