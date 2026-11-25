#!/usr/bin/env node
"use strict";
// Sums a .cpuprofile (scripts/load-test.js --prof) by function: self time and total time, top 30 of each, with file and line. node scripts/load-prof.js <file.cpuprofile> [n]
const fs = require("fs"), path = require("path");
const [file, nArg] = process.argv.slice(2), N = Number(nArg) || 30;
const p = JSON.parse(fs.readFileSync(file, "utf8")), byId = new Map(p.nodes.map((n) => [n.id, n])), parent = new Map();
for (const n of p.nodes) for (const c of n.children || []) parent.set(c, n.id);
const self = new Map(), total = new Map(), name = (n) => { const f = n.callFrame; return (f.functionName || "(anon)") + " " + (f.url ? path.basename(f.url) + ":" + (f.lineNumber + 1) : ""); };
let all = 0;
p.samples.forEach((id, i) => {
  const dt = (p.timeDeltas[i] || 0) / 1000; all += dt;
  const n = byId.get(id); self.set(name(n), (self.get(name(n)) || 0) + dt);
  const seen = new Set(); for (let x = id; x != null; x = parent.get(x)) { const k = name(byId.get(x)); if (seen.has(k)) continue; seen.add(k); total.set(k, (total.get(k) || 0) + dt); }
});
const top = (m) => [...m].sort((a, b) => b[1] - a[1]).slice(0, N).map(([k, v]) => (v / all * 100).toFixed(1).padStart(5) + "%  " + v.toFixed(0).padStart(7) + " ms  " + k).join("\n");
// The longest stretches without an idle sample (the event loop blocked): their length and the stack seen most in them.
const stretches = []; let cur = null;
p.samples.forEach((id, i) => {
  const dt = (p.timeDeltas[i] || 0) / 1000, n = byId.get(id), idle = n.callFrame.functionName === "(idle)";
  if (idle) { if (cur) { stretches.push(cur); cur = null; } return; }
  if (!cur) cur = { ms: 0, stacks: new Map() };
  cur.ms += dt; const st = []; for (let x = id; x != null && st.length < 8; x = parent.get(x)) st.push(name(byId.get(x))); const k = st.join(" < "); cur.stacks.set(k, (cur.stacks.get(k) || 0) + dt);
});
if (cur) stretches.push(cur);
const longest = stretches.sort((a, b) => b.ms - a.ms).slice(0, 8).map((s) => s.ms.toFixed(0).padStart(7) + " ms  " + [...s.stacks].sort((a, b) => b[1] - a[1])[0][0]).join("\n");
process.stdout.write("longest busy stretches:\n" + longest + "\n\n");
process.stdout.write("profile: " + all.toFixed(0) + " ms\n\nself:\n" + top(self) + "\n\ntotal:\n" + top(total) + "\n");
