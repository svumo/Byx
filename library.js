// Read-only catalogue of skills / commands / agents / MCP servers / plugins that were migrated but are NOT installed.
// Nothing here installs, enables or executes anything. It only lists what is on disk under the library root so it shows up in the UI.
const fs = require("fs"), path = require("path");
const { isInside } = require("./paths");

const SAFE = /^(?!\.{1,2}$)[\w.~@-]{1,120}$/; // item names are directory/file names we created; never accept anything else ("." and ".." included)
const MAX_TEXT = 200 * 1024;
// where each kind of item lives inside a project, for pi and for Claude Code (checked against pi's docs: skills.md, mcp.md, prompt-templates.md, pi-subagents agents.md)
const TARGETS = {
  pi: { skills: ".pi/skills", commands: ".pi/prompts", agents: ".pi/agents", mcp: ".pi/mcp.json" },
  claude: { skills: ".claude/skills", commands: ".claude/commands", agents: ".claude/agents", mcp: ".mcp.json" },
};
const SECRETISH = /(key|token|secret|passw|auth|bearer|cookie|credential)/i;
const SECRET_VALUE = /^(sk-|ghp_|gho_|xox[abp]-|eyJ|AKIA|AIza|Bearer\s)/;

function frontmatter(text) {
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
const firstHeading = (t) => { const m = /^#\s+(.+)$/m.exec(t); return m ? m[1].trim() : ""; };
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

function readJson(f) { try { return JSON.parse(fs.readFileSync(f, "utf8").replace(/^﻿/, "")); } catch { return null; } }
function dirSize(d) {
  let files = 0, bytes = 0;
  (function walk(p) { for (const e of fs.readdirSync(p, { withFileTypes: true })) { const f = path.join(p, e.name); if (e.isDirectory()) walk(f); else { files++; try { bytes += fs.statSync(f).size; } catch {} } } })(d);
  return { files, bytes };
}

// Redact anything that could be a credential. Env and header VALUES are always hidden; args are hidden when they look secret.
function redactServer(s) {
  if (!s || typeof s !== "object") return s;
  const o = { ...s };
  for (const k of ["env", "headers"]) if (o[k] && typeof o[k] === "object") o[k] = Object.fromEntries(Object.keys(o[k]).map((n) => [n, "•••"]));
  if (typeof o.url === "string") o.url = o.url.replace(/([?&][^=&]*(key|token|secret|auth)[^=&]*=)[^&]*/gi, "$1•••").replace(/\/\/[^/@\s]+@/, "//•••@");
  if (Array.isArray(o.args)) {
    o.args = o.args.map((a, i, arr) => {
      a = String(a);
      const prev = String(arr[i - 1] || "");
      if (SECRET_VALUE.test(a)) return "•••";
      if (/^-{1,2}[\w-]+$/.test(prev) && SECRETISH.test(prev)) return "•••";
      const eq = /^(-{0,2}[\w.-]+)=(.*)$/.exec(a);
      if (eq && SECRETISH.test(eq[1])) return eq[1] + "=•••";
      return a;
    });
  }
  return o;
}

function createLibrary(root) {
  const R = path.resolve(root);
  const has = () => fs.existsSync(R);
  const prov = () => readJson(path.join(R, "_provenance.json")) || {};
  // strictly inside <root>/<kind>/ (never the kind folder itself, never outside it)
  const within = (p, kind) => { const b = path.join(R, kind) + path.sep; return path.resolve(p).startsWith(b) && path.resolve(p) !== b.slice(0, -1); };

  function skills() {
    const base = path.join(R, "skills"); if (!fs.existsSync(base)) return [];
    const P = prov().skills || {};
    return fs.readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory() && SAFE.test(e.name)).map((e) => {
      const dir = path.join(base, e.name), md = path.join(dir, "SKILL.md");
      let text = ""; try { text = fs.readFileSync(md, "utf8"); } catch {}
      const fm = frontmatter(text), sz = dirSize(dir);
      return { type: "skill", id: e.name, name: fm.name || e.name, description: clip(fm.description || firstHeading(text) || "", 400), sources: (P[e.name] || []).map((x) => x.tag), files: sz.files, bytes: sz.bytes };
    }).sort((a, b) => a.name.localeCompare(b.name));
  }
  function mdKind(kind) {
    const base = path.join(R, kind); if (!fs.existsSync(base)) return [];
    const P = prov()[kind] || {};
    return fs.readdirSync(base, { withFileTypes: true }).filter((e) => e.isFile() && SAFE.test(e.name) && /\.md$/i.test(e.name)).map((e) => {
      let text = ""; try { text = fs.readFileSync(path.join(base, e.name), "utf8"); } catch {}
      const fm = frontmatter(text);
      return { type: kind === "commands" ? "command" : "agent", id: e.name, name: fm.name || e.name.replace(/\.md$/i, "").replace(/__/g, "/"), description: clip(fm.description || firstHeading(text) || "", 400), sources: (P[e.name] || []).map((x) => x.tag), files: 1, bytes: Buffer.byteLength(text) };
    }).sort((a, b) => a.name.localeCompare(b.name));
  }
  function mcp() {
    const base = path.join(R, "mcp"); if (!fs.existsSync(base)) return [];
    const out = [];
    for (const f of fs.readdirSync(base)) {
      if (!SAFE.test(f) || !f.endsWith(".json")) continue;
      const j = readJson(path.join(base, f)); const set = (j && j.mcpServers) || {};
      const group = f.replace(/\.json$/, "");
      for (const [name, def] of Object.entries(set)) out.push({ type: "mcp", id: group + "::" + name, name, description: (def && (def.url || [def.command].concat(def.args || []).join(" "))) ? clip(String(redactServer(def).url || [def.command].concat(redactServer(def).args || []).join(" ")), 160) : "", sources: [group], server: redactServer(def) });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name) || a.sources[0].localeCompare(b.sources[0]));
  }
  function plugins() {
    const base = path.join(R, "plugins"); if (!fs.existsSync(base)) return [];
    const out = [];
    for (const tag of fs.readdirSync(base)) {
      if (!SAFE.test(tag)) continue;
      const inst = readJson(path.join(base, tag, "installed_plugins.json"));
      const names = inst ? Object.keys(inst.plugins || inst) : [];
      for (const n of names) out.push({ type: "plugin", id: tag + "::" + n, name: n.split("@")[0], description: n.includes("@") ? "from " + n.split("@")[1] : "", sources: [tag] });
      const mk = readJson(path.join(base, tag, "known_marketplaces.json"));
      for (const n of Object.keys(mk || {})) out.push({ type: "marketplace", id: tag + "::mk::" + n, name: n, description: "marketplace", sources: [tag] });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  function scan() {
    if (!has()) return { ok: true, root: R, exists: false, installed: false, counts: {}, items: [] };
    const items = [...skills(), ...mdKind("commands"), ...mdKind("agents"), ...mcp(), ...plugins()];
    const counts = {}; for (const i of items) counts[i.type] = (counts[i.type] || 0) + 1;
    return { ok: true, root: R, exists: true, installed: false, counts, items };
  }

  // Full text of one item (SKILL.md / command / agent). MCP and plugins have no text; their summary is already in scan().
  function read(type, id) {
    id = String(id || "");
    if (type === "skill") {
      if (!SAFE.test(id)) return { ok: false, error: "bad name" };
      const dir = path.join(R, "skills", id);
      if (!within(dir, "skills") || !fs.existsSync(dir)) return { ok: false, error: "not found" };
      const files = []; (function walk(p, rel) { for (const e of fs.readdirSync(p, { withFileTypes: true })) { if (e.isDirectory()) walk(path.join(p, e.name), rel + e.name + "/"); else files.push(rel + e.name); } })(dir, "");
      let text = ""; try { text = fs.readFileSync(path.join(dir, "SKILL.md"), "utf8"); } catch {}
      return { ok: true, text: text.slice(0, MAX_TEXT), truncated: text.length > MAX_TEXT, files: files.slice(0, 200), sources: ((prov().skills || {})[id] || []) };
    }
    if (type === "command" || type === "agent") {
      const kind = type === "command" ? "commands" : "agents";
      if (!SAFE.test(id)) return { ok: false, error: "bad name" };
      const f = path.join(R, kind, id);
      if (!within(f, kind) || !fs.existsSync(f)) return { ok: false, error: "not found" };
      const text = fs.readFileSync(f, "utf8");
      return { ok: true, text: text.slice(0, MAX_TEXT), truncated: text.length > MAX_TEXT, files: [id], sources: ((prov()[kind] || {})[id] || []) };
    }
    return { ok: false, error: "unsupported type" };
  }
  // ---------------------------------------------------------------------------------------------------------------------
  // Add to project / delete. These are the ONLY writes in this module.
  // install(): copies one library item into a project folder (never overwrites). remove(): deletes it from the library only.
  // ---------------------------------------------------------------------------------------------------------------------
  const writeJson = (f, o) => fs.writeFileSync(f, JSON.stringify(o, null, 2) + "\n");
  const saveProv = (p) => writeJson(path.join(R, "_provenance.json"), p);
  const stripDup = (id) => id.replace(/~\d+$/, "");                 // "access~2" -> "access" (the folder name inside a project)
  const splitMcp = (id) => { const i = String(id).indexOf("::"); return i < 0 ? null : [id.slice(0, i), id.slice(i + 2)]; };
  const inside = (base, p) => isInside(p, base, { allowEqual: false });   // strictly below base: never base itself
  const looksSecretValue = (v) => typeof v === "string" && (SECRET_VALUE.test(v) || (v.length >= 24 && /^[\w.\-+/=]+$/.test(v) && /\d/.test(v) && /[A-Za-z]/.test(v)));

  // Turn a stored MCP definition into one that is safe to write into a repo: secret env/header values become ${VAR} references
  // (pi and Claude Code both expand them). Secrets in args or the url cannot be referenced, so those servers are refused.
  function portableServer(def) {
    const d = JSON.parse(JSON.stringify(def || {})), needsEnv = [];
    const ref = (name) => { const v = name.toUpperCase().replace(/[^A-Z0-9_]/g, "_"); if (!needsEnv.includes(v)) needsEnv.push(v); return "${" + v + "}"; };
    for (const k of ["env", "headers"]) {
      if (!d[k] || typeof d[k] !== "object") continue;
      for (const [name, val] of Object.entries(d[k])) {
        if (typeof val === "string" && /\$\{[^}]+\}/.test(val)) continue;                       // already a reference
        if (SECRETISH.test(name) || looksSecretValue(val)) d[k][name] = /^Bearer\s/i.test(String(val)) ? "Bearer " + ref(name) : ref(name);
      }
    }
    if (Array.isArray(d.args) && JSON.stringify(redactServer(d).args) !== JSON.stringify(d.args)) return { problem: "it has a secret in its command-line arguments, which cannot be referenced from an environment variable. Add this one by hand." };
    if (typeof d.url === "string" && (redactServer(d).url !== d.url)) return { problem: "its url contains a secret. Add this one by hand." };
    return { def: d, needsEnv };
  }

  function install(type, id, projectPath, target) {
    if (!Object.prototype.hasOwnProperty.call(TARGETS, target)) return { ok: false, error: "unknown target" }; // not "constructor"/"__proto__"
    const T = TARGETS[target];
    id = String(id || "");
    const P = path.resolve(projectPath);
    if (!fs.existsSync(P) || !fs.statSync(P).isDirectory()) return { ok: false, error: "project folder not found" };
    const rel = (p) => path.relative(P, p).replace(/\\/g, "/");
    if (type === "skill") {
      if (!SAFE.test(id)) return { ok: false, error: "bad name" };
      const src = path.join(R, "skills", id); if (!inside(path.join(R, "skills"), src) || !fs.existsSync(src)) return { ok: false, error: "not found" };
      const dest = path.join(P, T.skills, stripDup(id)); if (!inside(P, dest)) return { ok: false, error: "bad destination" };
      if (fs.existsSync(dest)) return { ok: false, error: "already in this project: " + rel(dest) };
      fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.cpSync(src, dest, { recursive: true, errorOnExist: true });
      return { ok: true, path: rel(dest) };
    }
    if (type === "command" || type === "agent") {
      const kind = type === "command" ? "commands" : "agents";
      if (!SAFE.test(id)) return { ok: false, error: "bad name" };
      const src = path.join(R, kind, id); if (!inside(path.join(R, kind), src) || !fs.existsSync(src)) return { ok: false, error: "not found" };
      // pi wants flat files; Claude Code turns sub-folders into namespaces, so give "a__b.md" back its folder there
      const file = target === "claude" && kind === "commands" ? id.split("__").join(path.sep) : id.split("__").join("-");
      const dest = path.join(P, T[kind], file); if (!inside(P, dest)) return { ok: false, error: "bad destination" };
      if (fs.existsSync(dest)) return { ok: false, error: "already in this project: " + rel(dest) };
      fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(src, dest);
      return { ok: true, path: rel(dest) };
    }
    if (type === "mcp") {
      const sp = splitMcp(id); if (!sp || !SAFE.test(sp[0])) return { ok: false, error: "bad name" };
      const j = readJson(path.join(R, "mcp", sp[0] + ".json")); const def = j && j.mcpServers && j.mcpServers[sp[1]];
      if (!def) return { ok: false, error: "not found" };
      const pj = portableServer(def); if (pj.problem) return { ok: false, error: "Not added: " + pj.problem };
      const name = sp[1].replace(/[^A-Za-z0-9_-]/g, "_");
      const dest = path.join(P, T.mcp); if (!inside(P, dest)) return { ok: false, error: "bad destination" };
      let cfg = {}; if (fs.existsSync(dest)) { cfg = readJson(dest); if (!cfg || typeof cfg !== "object") return { ok: false, error: rel(dest) + " is not valid JSON; fix it first" }; }
      cfg.mcpServers = cfg.mcpServers || {};
      if (Object.keys(cfg.mcpServers).some((k) => k.toLowerCase() === name.toLowerCase())) return { ok: false, error: "already in this project: " + name + " in " + rel(dest) };
      cfg.mcpServers[name] = pj.def; fs.mkdirSync(path.dirname(dest), { recursive: true }); writeJson(dest, cfg);
      return { ok: true, path: rel(dest), needsEnv: pj.needsEnv, note: target === "pi" ? "Pi reads project MCP servers only after you trust the project." : "" };
    }
    return { ok: false, error: "this kind of item cannot be added to a project" };
  }

  function remove(type, id) {
    id = String(id || ""); const p = prov();
    if (type === "skill") {
      if (!SAFE.test(id)) return { ok: false, error: "bad name" };
      const dir = path.join(R, "skills", id); if (!inside(path.join(R, "skills"), dir) || !fs.existsSync(dir)) return { ok: false, error: "not found" };
      fs.rmSync(dir, { recursive: true, force: true }); if (p.skills) { delete p.skills[id]; saveProv(p); } return { ok: true };
    }
    if (type === "command" || type === "agent") {
      const kind = type === "command" ? "commands" : "agents";
      if (!SAFE.test(id)) return { ok: false, error: "bad name" };
      const f = path.join(R, kind, id); if (!inside(path.join(R, kind), f) || !fs.existsSync(f)) return { ok: false, error: "not found" };
      fs.rmSync(f, { force: true }); if (p[kind]) { delete p[kind][id]; saveProv(p); } return { ok: true };
    }
    if (type === "mcp") {
      const sp = splitMcp(id); if (!sp || !SAFE.test(sp[0])) return { ok: false, error: "bad name" };
      const f = path.join(R, "mcp", sp[0] + ".json"); const j = readJson(f);
      if (!j || !j.mcpServers || !(sp[1] in j.mcpServers)) return { ok: false, error: "not found" };
      delete j.mcpServers[sp[1]];
      if (Object.keys(j.mcpServers).length) writeJson(f, j); else { fs.rmSync(f, { force: true }); if (p.mcp) { delete p.mcp[sp[0] + ".json"]; saveProv(p); } }
      return { ok: true };
    }
    if (type === "plugin" || type === "marketplace") {
      const parts = String(id).split("::"); const tag = parts[0]; if (!SAFE.test(tag)) return { ok: false, error: "bad name" };
      const isMk = type === "marketplace"; const file = path.join(R, "plugins", tag, isMk ? "known_marketplaces.json" : "installed_plugins.json");
      const name = isMk ? parts.slice(2).join("::") : parts.slice(1).join("::"); const j = readJson(file);
      const holder = j && (!isMk && j.plugins ? j.plugins : j);
      if (!holder || !(name in holder)) return { ok: false, error: "not found" };
      delete holder[name]; writeJson(file, j); return { ok: true };
    }
    return { ok: false, error: "unsupported type" };
  }
  return { scan, read, install, remove, root: R };
}

module.exports = { createLibrary, redactServer, frontmatter, TARGETS };
