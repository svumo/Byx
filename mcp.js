"use strict";
// MCP servers, one place. The list lives in one file (pi's mcp.json, `mcpServers` map, the same shape Claude Code's .mcp.json uses) and is read by:
//   - the Library page (what exists, what each one needs, which workflow steps use it),
//   - Session steps that run in a Claude Code terminal (workflow/termsession.js): the servers wired to a step are written to a per-terminal
//     config that is handed to `claude --mcp-config <file> --strict-mcp-config`, and only the tools allowed on the node are pre-approved.
// Secrets never live in the file: values are ${NAME} references. Claude Code expands them from the terminal's environment when it starts the
// server, so this module only ever reports the NAMES (and whether each is set), never a value.
const fs = require("fs");

const NAME = /^[\w.-]{1,60}$/;
const ENV_REF = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-[^}]*)?\}/g;
// Claude Code names a server's tools mcp__<server>__<tool> after replacing every character outside [A-Za-z0-9_-] with "_".
const claudeName = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, "_");

function readServers(file) {
  try { const j = JSON.parse(fs.readFileSync(file, "utf8")); const s = j && j.mcpServers; return s && typeof s === "object" && !Array.isArray(s) ? s : {}; } catch { return {}; }
}

function strings(def) {
  const out = [];
  const add = (v) => { if (typeof v === "string") out.push(v); };
  if (!def || typeof def !== "object") return out;
  add(def.url); add(def.command); add(def.headersHelper); (Array.isArray(def.args) ? def.args : []).forEach(add);
  for (const k of ["env", "headers"]) if (def[k] && typeof def[k] === "object") Object.values(def[k]).forEach(add);
  return out;
}
/** Names of the ${VAR} references a definition uses (names only). */
function envRefs(def) {
  const seen = new Set();
  for (const s of strings(def)) for (const m of s.matchAll(ENV_REF)) seen.add(m[1]);
  return [...seen];
}
/** The definition in Claude Code's format: an explicit transport, and only the fields Claude Code understands. */
function toClaude(def) {
  if (!def || typeof def !== "object") return null;
  const pick = (o) => (o && typeof o === "object" && !Array.isArray(o) ? Object.fromEntries(Object.entries(o).filter(([, v]) => typeof v === "string")) : undefined);
  if (typeof def.url === "string" && def.url) {
    const out = { type: def.type === "sse" ? "sse" : "http", url: def.url }; const h = pick(def.headers); if (h && Object.keys(h).length) out.headers = h;
    // headersHelper: a command Claude Code runs when it connects; the JSON it prints becomes the request headers, so no token is stored anywhere (an http server only)
    if (typeof def.headersHelper === "string" && def.headersHelper.trim()) out.headersHelper = def.headersHelper;
    return out;
  }
  if (typeof def.command === "string" && def.command) {
    const out = { type: "stdio", command: def.command, args: (Array.isArray(def.args) ? def.args : []).filter((a) => typeof a === "string") }; const e = pick(def.env); if (e && Object.keys(e).length) out.env = e; return out;
  }
  return null;
}
/** One row for the UI: transport, a short hint, the env names it needs and which of them this server process does not have. */
function describe(name, def, env = process.env) {
  const http = !!(def && def.url), refs = envRefs(def);
  let hint = "";
  if (http) { try { hint = new URL(def.url).host; } catch { hint = "bad url"; } } else if (def && def.command) hint = [def.command].concat(def.args || []).join(" ").slice(0, 80);
  return { name, transport: http ? "http" : "stdio", hint, needsEnv: refs, missingEnv: refs.filter((r) => !env[r]), valid: !!toClaude(def) };
}

/**
 * What a terminal needs for the MCP tools wired to one step.
 *   tools: [{ server, allow: [tool, ...] }]  (allow blank = every tool of that server)
 * -> { mcp: { mcpServers }, allowed: ["mcp__server" | "mcp__server__tool", ...], servers: [names] }
 * Throws (noRetry) when a wired server is not in the file or is missing an environment variable, so the step fails at once with a clear reason
 * instead of starting a terminal that cannot reach its tool.
 */
function forTerminal(file, tools, env = process.env) {
  const all = readServers(file), mcpServers = {}, allowed = [], servers = [];
  for (const t of tools || []) {
    const name = String(t.server || ""); if (!NAME.test(name)) throw noRetry("bad MCP server name on this step: " + name.slice(0, 40));
    const def = all[name]; if (!def) throw noRetry("MCP server '" + name + "' is wired to this step but is not in " + file + ". Add it in the Library (MCP) or remove the tool node.");
    const c = toClaude(def); if (!c) throw noRetry("MCP server '" + name + "' has no command or url");
    const miss = envRefs(def).filter((r) => !env[r]);
    if (miss.length) throw noRetry("MCP server '" + name + "' needs environment variable(s) the server does not have: " + miss.join(", "));
    const key = claudeName(name);
    if (mcpServers[key]) { /* the same server wired twice: merge the allow lists below */ } else { mcpServers[key] = c; servers.push(name); }
    const allow = (Array.isArray(t.allow) ? t.allow : []).map(String).filter((x) => /^[\w.-]{1,100}$/.test(x));
    if (allow.length) for (const a of allow) allowed.push("mcp__" + key + "__" + claudeName(a)); else allowed.push("mcp__" + key);
  }
  // a server wired once with everything and once with a list means everything
  const whole = new Set(allowed.filter((a) => !a.slice(5).includes("__")));
  return { mcp: { mcpServers }, allowed: [...new Set(allowed)].filter((a) => whole.has(a) || !whole.has(a.split("__").slice(0, 2).join("__"))), servers };
}
function noRetry(m) { return Object.assign(new Error(m), { noRetry: true }); }

module.exports = { NAME, claudeName, readServers, envRefs, toClaude, describe, forTerminal };
