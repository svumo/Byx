"use strict";
// Skill discovery for the Library: ~/.claude*/skills/<name>/SKILL.md (one folder per Claude profile) and
// <project>/.claude/skills/<name>/SKILL.md for each project the server lists. Read-only; only name, description and where it was found
// are returned (never absolute paths or the skill body).
const fs = require("fs"), path = require("path");

function parseFrontmatter(text) {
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

function readSkillsIn(dir, label, found, { limit = 500 } = {}) {
  let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  let n = 0;
  for (const e of ents) {
    if (e.name.startsWith(".") || ++n > limit) continue;
    const d = path.join(dir, e.name);
    try { if (!fs.statSync(d).isDirectory()) continue; } catch { continue; }          // statSync follows links: shared skill folders are often symlinked
    let head; try { const fd = fs.openSync(path.join(d, "SKILL.md"), "r"); const b = Buffer.alloc(8192); const r = fs.readSync(fd, b, 0, b.length, 0); fs.closeSync(fd); head = b.toString("utf8", 0, r); } catch { continue; }
    const fm = parseFrontmatter(head), id = String(fm.name || e.name).slice(0, 120);
    let s = found.get(id);
    if (!s) { s = { id, name: id, description: String(fm.description || "").slice(0, 400), sources: [] }; found.set(id, s); }
    if (!s.description && fm.description) s.description = String(fm.description).slice(0, 400);
    if (!s.sources.some((x) => x.kind === label.kind && x.root === label.root)) s.sources.push(label);
  }
}

// -> [{ id, name, description, sources: [{ kind: "user", root: ".claude-work" } | { kind: "project", root: "example-app" }] }]
function discoverSkills({ home, projects = [] }) {
  const found = new Map();
  let names = []; try { names = fs.readdirSync(home); } catch {}
  for (const n of names.filter((x) => /^\.claude(-[\w.-]+)?$/.test(x)).sort()) readSkillsIn(path.join(home, n, "skills"), { kind: "user", root: n }, found);
  for (const p of projects) if (p && p.path && p.name) readSkillsIn(path.join(p.path, ".claude", "skills"), { kind: "project", root: p.name }, found);
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

module.exports = { discoverSkills, parseFrontmatter };
