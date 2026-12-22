"use strict";
// Where each tool's model list comes from (v2/model-lists.js caches it). Claude: Claude Code's own catalogue file in its config folder, read only. Codex and Copilot: the official
// program's listing command, run without a shell, in a cleaned environment and an empty folder. No prompt is sent and no login file is opened.
const fs = require("fs"), path = require("path"), cp = require("child_process");

const ID = /^[\w.:/@\-]{1,100}$/;
const PACKAGES = { codex: "@openai/codex", copilot: "@github/copilot" };
const SECTION = { main: "current", overflow: "older", deprecated: "deprecated" };
const ALIASES = ["sonnet", "fable", "opus", "haiku"];
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const text = (v, n = 80) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, n) : "");

/** Is version `need` newer than `have`? An unknown version on either side: no. */
function newer(need, have) {
  const p = (v) => { const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(v || "")); return m ? m.slice(1).map(Number) : null; };
  const a = p(need), b = p(have); if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

/** The newest <config dir>/cache/model-catalog/<organisation id>-*-cc.json. Files are never merged. Throws when there is none or its shape changed. */
function claudeCatalog({ dir, orgId, version = null }) {
  if (!orgId || !/^[\w-]{8,80}$/.test(orgId)) throw new Error("no organisation for this login");
  const folder = path.join(dir, "cache", "model-catalog");
  let best = null;
  for (const n of fs.readdirSync(folder)) {
    if (!n.startsWith(orgId + "-") || !n.endsWith("-cc.json") || n.startsWith("tok-")) continue;
    try {
      const f = path.join(folder, n); if (fs.statSync(f).size > 4 << 20) continue;
      const j = JSON.parse(fs.readFileSync(f, "utf8"));
      if (!best || (+j.fetchedAt || 0) > (+best.fetchedAt || 0)) best = j;
    } catch { /* a half-written file */ }
  }
  const cfg = best && best.catalog && best.catalog.config;
  if (!cfg || !Array.isArray(cfg.models)) throw new Error("no model catalogue");
  const models = [];
  for (const m of cfg.models) {
    const id = m && text(m.id, 100), section = m && SECTION[m.section];
    if (!id || !ID.test(id) || !section) continue;
    const need = text(m.min_claude_code_version, 20);
    const why = m.disabled === true ? "No longer offered by Claude Code" : newer(need, version) ? "Needs Claude Code " + need + " or newer" : "";
    models.push({ id, label: text(m.name) || id, group: "", section, ...(why ? { disabled: true, why } : {}) });
  }
  if (!models.length) throw new Error("the model catalogue lists nothing");
  const targets = cfg.provider_alias_targets || {};
  const defaults = ALIASES.map((a) => {
    const to = text(targets[a] && targets[a].default, 100), m = models.find((x) => x.id === to);
    return { id: a, label: m ? m.label : cap(a), group: "", section: "current", ...(to ? { resolves: to } : {}), ...(m && m.disabled ? { disabled: true, why: m.why } : {}) };
  });
  return { defaults, models, asOf: +best.fetchedAt || 0 };      // asOf: when Claude Code itself fetched it, which can be long before Byx read the file
}

const AUTO = Object.freeze({ id: "auto", label: "Auto", group: "", section: "current" });

/** `codex debug models` (JSON): the listed ones, by priority. */
function codexModels(out) {
  const j = JSON.parse(out), arr = Array.isArray(j) ? j : j && j.models;
  if (!Array.isArray(arr)) throw new Error("unexpected answer");
  const models = arr.filter((m) => m && m.visibility === "list" && ID.test(String(m.slug || m.id || ""))).sort((a, b) => (+a.priority || 0) - (+b.priority || 0))
    .map((m) => ({ id: String(m.slug || m.id), label: text(m.display_name) || String(m.slug || m.id), group: "", section: "current" }));
  if (!models.length) throw new Error("no models listed");
  return { defaults: [AUTO], models };
}

const maker = (id) => (/^claude/i.test(id) ? "Claude" : /^(gpt|o\d)/i.test(id) ? "GPT" : /^gemini/i.test(id) ? "Gemini" : /^grok/i.test(id) ? "Grok" : "Other");
const GROUPS = ["Claude", "GPT", "Gemini", "Grok", "Other"];
/** `claude-sonnet-5.5` -> "Claude Sonnet 5.5", "gpt-6.2-sol" -> "GPT-6.2 Sol". */
function prettyName(id) {
  const parts = String(id).split("-");
  if (/^gpt$/i.test(parts[0]) && parts[1]) return ["GPT-" + parts[1], ...parts.slice(2).map(cap)].join(" ");
  return parts.map(cap).join(" ");
}

/** `copilot help config`: only the quoted names listed under the `model` setting. */
function copilotModels(out) {
  const lines = String(out).split(/\r?\n/), ids = [];
  const start = lines.findIndex((l) => /^\s*`model`\s*:/.test(l));
  if (start < 0) throw new Error("unexpected answer");
  for (let i = start + 1; i < lines.length; i++) {
    const m = /^\s*-\s*"([^"]+)"/.exec(lines[i]);
    if (m) { if (ID.test(m[1]) && m[1] !== "auto" && !ids.includes(m[1])) ids.push(m[1]); }
    else if (/^\s*`[\w.]+`\s*:/.test(lines[i]) || (ids.length && !lines[i].trim())) break;
  }
  if (!ids.length) throw new Error("no models listed");
  const models = ids.map((id) => ({ id, label: prettyName(id), group: maker(id), section: "current" })).sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group));
  return { defaults: [AUTO], models };
}

/** [file, args] to run without a shell. A Windows .cmd shim: its npm package's own bin script, run with Node; null when that cannot be found. */
function commandFor(bin, kind, args, node = process.execPath) {
  if (!/\.(cmd|bat)$/i.test(bin)) return [bin, args];
  const near = path.dirname(bin), pkg = PACKAGES[kind];
  for (const dir of [path.join(near, "node_modules", pkg), path.join(near, "..", pkg)]) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
      if (j.name !== pkg) continue;
      const rel = typeof j.bin === "string" ? j.bin : j.bin && (j.bin[kind] || Object.values(j.bin)[0]);
      const script = rel && path.join(dir, rel);
      if (script && fs.statSync(script).isFile()) return [node, [script, ...args]];
    } catch { /* not there */ }
  }
  return null;
}

const runFile = (file, args, o) => new Promise((resolve, reject) => { cp.execFile(file, args, { ...o, encoding: "utf8" }, (e, out) => (e ? reject(e) : resolve(String(out)))); });

/** Runs one listing command. `env`: already cleaned for that tool. */
function runTool({ bin, kind, args, env, cwd, execFile = runFile }) {
  const c = commandFor(bin, kind, args);
  if (!c) return Promise.reject(new Error("the " + kind + " shim cannot be run without a shell"));
  return execFile(c[0], c[1], { env, cwd, timeout: 15000, maxBuffer: 2 << 20, windowsHide: true, shell: false });
}

module.exports = { claudeCatalog, codexModels, copilotModels, commandFor, runTool, newer, prettyName, maker, ALIASES };
