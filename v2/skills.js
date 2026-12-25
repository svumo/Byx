"use strict";
// Skill discovery for the Library: ~/.claude*/skills/<name>/SKILL.md (one folder per Claude profile) and
// <project>/.claude/skills/<name>/SKILL.md for each project the server lists. Read-only; only name, description and where it was found
// are returned (never absolute paths or the skill body).
const fs = require("fs"), path = require("path");
const FM = require("../src/lib/frontmatter.ts");

// The front matter of a SKILL.md (src/lib/frontmatter.ts with its defaults: > and | block scalars, quotes removed in matching pairs).
const parseFrontmatter = (text) => FM.parseFrontmatter(text);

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

/** GET /api/v2/skills: the skills found, looked for again after 10 seconds. projects: () => [{ name, path }]. */
function skillRoutes({ home, projects, hiddenProjects = () => new Set() }) {
  let cache = { at: 0, v: [] };
  const skills = () => { if (Date.now() - cache.at > 10000) cache = { at: Date.now(), v: discoverSkills({ home, projects: projects() }) }; return cache.v; };
  // A Read only device is told that a skill is in an account's folder, not which: the folder's name is the login's (root stays, empty, for a console that reads it). A project it is not told of (v2/index.js hiddenProjects) is left out, and a skill that is only there.
  const reduced = (list, gone = hiddenProjects()) => list.map((s) => ({ ...s, sources: [...(s.sources.some((x) => x.kind === "user") ? [{ kind: "user", root: "" }] : []), ...s.sources.filter((x) => x.kind !== "user" && !gone.has(x.root))] })).filter((s) => s.sources.length);
  const add = (api) => { api.get("/api/v2/skills", { readOnly: (c) => c.send(200, { ok: true, skills: reduced(skills()) }) }, (c) => c.send(200, { ok: true, skills: skills() })); };
  return Object.assign(add, { shown: (gone) => new Set(reduced(skills(), gone).map((s) => s.id)) });      // the ids a Read only device is told, gone: hiddenProjects()
}

module.exports = { discoverSkills, parseFrontmatter, skillRoutes };
