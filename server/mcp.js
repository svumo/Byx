"use strict";
// MCP servers, one place. The list lives in one JSON file (BYX_MCP, default ~/.byx/mcp.json; an `mcpServers` map, the same shape Claude Code's .mcp.json uses) and is read by:
//   - the Library page (what exists and what each one needs; read-only),
//   - forTerminal(): builds a per-terminal config for `claude --mcp-config <file> --strict-mcp-config` with only the allowed tools pre-approved.
// Secrets never live in the file: values are ${NAME} references. Claude Code expands them from the terminal's environment when it starts the
// server, so this module only ever reports the NAMES (and whether each is set), never a value.
const fs = require("fs"), path = require("path");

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
/** Names of the ${VAR} references a definition uses (names only). required: leave out a name every use of which carries a default (${NAME:-x}), since nothing has to set it. */
function envRefs(def, { required = false } = {}) {
  const seen = new Set();
  for (const s of strings(def)) for (const m of s.matchAll(ENV_REF)) if (!required || !m[0].includes(":-")) seen.add(m[1]);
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
 * What a terminal needs for the MCP tools wired to it.
 *   tools: [{ server, allow: [tool, ...] }]  (allow blank = every tool of that server)
 * -> { mcp: { mcpServers }, allowed: ["mcp__server" | "mcp__server__tool", ...], servers: [names] }
 * Throws (noRetry) when a wired server is not in the file or is missing an environment variable, so the start fails at once with a clear reason
 * instead of starting a terminal that cannot reach its tool.
 */
function forTerminal(file, tools, env = process.env) {
  const all = readServers(file), mcpServers = {}, allowed = [], servers = [];
  for (const t of tools || []) {
    const name = String(t.server || ""); if (!NAME.test(name)) throw noRetry("bad MCP server name on this terminal: " + name.slice(0, 40));
    const def = all[name]; if (!def) throw noRetry("MCP server '" + name + "' is wired to this terminal but is not in " + file + ". Add it to that file or remove it from this terminal.");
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

// ---- Secrets in a definition (moved here from library.js, which still exports redactServer): what is hidden when one is shown, and what becomes a reference when one is copied.
const SECRETISH = /(key|token|secret|passw|auth|bearer|cookie|credential)/i;
const SECRET_VALUE = /^(sk-|ghp_|gho_|xox[abp]-|eyJ|AKIA|AIza|Bearer\s)/;
const URL_LOGIN = /\/\/[^/@\s]+@/, URL_LOGIN_ALL = /\/\/[^/@\s]+@/g;
const looksSecretValue = (v) => typeof v === "string" && (SECRET_VALUE.test(v) || (v.length >= 24 && /^[\w.\-+/=]+$/.test(v) && /\d/.test(v) && /[A-Za-z]/.test(v)));

/** A copy that is safe to show: env and header VALUES are always hidden; args and url parts are hidden when they look secret. */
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
      return a.replace(URL_LOGIN_ALL, "//•••@");                                               // a url with a login in it (a database address): the login is never shown
    });
  }
  return o;
}

/**
 * A definition that is safe to write into a file other people or other tools read: secret env and header values become ${VAR} references
 * (Byx and Claude Code both expand them; "Bearer " stays in front). A secret in the args or in the url cannot be referenced, so such a server is refused.
 * -> { def, needsEnv: [names] } or { problem: "<why, in words>", code: "secret-in-args" | "secret-in-url" }. The values it replaces are dropped: never returned, never logged.
 */
function portable(def) {
  const d = JSON.parse(JSON.stringify(def || {})), needsEnv = [];
  const ref = (name) => { const v = name.toUpperCase().replace(/[^A-Z0-9_]/g, "_"); if (!needsEnv.includes(v)) needsEnv.push(v); return "${" + v + "}"; };
  for (const k of ["env", "headers"]) {
    if (!d[k] || typeof d[k] !== "object") continue;
    for (const [name, val] of Object.entries(d[k])) {
      if (typeof val === "string" && /\$\{[^}]+\}/.test(val)) continue;                       // already a reference
      if (SECRETISH.test(name) || looksSecretValue(val)) d[k][name] = /^Bearer\s/i.test(String(val)) ? "Bearer " + ref(name) : ref(name);
    }
  }
  if (Array.isArray(d.args) && JSON.stringify(redactServer(d).args) !== JSON.stringify(d.args)) return { code: "secret-in-args", problem: "it has a secret in its command-line arguments, which cannot be referenced from an environment variable. Add this one by hand." };
  if (typeof d.url === "string" && (redactServer(d).url !== d.url)) return { code: "secret-in-url", problem: "its url contains a secret. Add this one by hand." };
  return { def: d, needsEnv };
}

// ---- Adopt (v2/setup-mcp.js) copies a server out of an account's own config, where a secret can sit anywhere. Its rule is stricter than portable's:
//   env and header values   a reference unless the value is clearly not a secret (see plainValue), whatever its name; a value that mixes text with a ${NAME} is judged
//                           by its text, so a login or a token beside a reference does not get through
//   command, args, url,     never copied when they hold a url with a login, a url query secret, a token-like piece, or a value after a flag whose name says
//   headersHelper           secret (-p and --pwd included): such a server is refused, because nothing there can be turned into a reference
const SECRET_NAME = /(key|token|secret|pass|pwd|auth|bearer|cookie|credential|dsn|conn|sid|session|private|cert|salt|sign)/i;
const SAFE_HEADER = /^(accept(-[a-z]+)?|content-type|user-agent)$/i;
const ANY_REF = /\$\{[^}]*\}/g, ONLY_REF = /^\s*(Bearer\s+)?\$\{[^}]+\}\s*$/i;
const QUERY_SECRET = /[?&][^=&]*(key|token|secret|auth|pass|pwd|sig|session|sid)[^=&]*=[^&]/i;
// a piece of text that reads as a token: a known prefix, a run of 16 or more letters and digits together, or 24 or more characters with four digits or more
const tokenish = (p) => SECRET_VALUE.test(p) || (/\d/.test(p) && /[A-Za-z]/.test(p) && /^[\w.\-+~%]+$/.test(p)
  && (p.split(/[-_.+~%]/).some((x) => x.length >= 16 && /\d/.test(x) && /[A-Za-z]/.test(x)) || (p.length >= 24 && (p.match(/\d/g) || []).length >= 4)));
/** Text that holds a secret: a url login, a secret in a url's query, or a token-like piece. A ${NAME} reference is not text. */
function secretText(v) {
  if (typeof v !== "string") return false;
  const s = v.replace(ANY_REF, " ");
  return URL_LOGIN.test(s) || QUERY_SECRET.test(s) || s.split(/[\s/\\:@?&,;'"=<>()[\]{}|]+/).some((p) => p && tokenish(p));
}
const harmless = (v) => /^(\d{1,6}|true|false)$/i.test(v) || ONLY_REF.test(v);
/** A command line (a list of words) that holds a secret. */
function secretArgs(list) {
  return list.some((a, i) => {
    a = String(a); const prev = String(i ? list[i - 1] : "");
    if (secretText(a)) return true;
    if (/^-{1,2}[\w-]+$/.test(prev) && (SECRET_NAME.test(prev) || /^-[pP]$/.test(prev)) && !/^-/.test(a) && !harmless(a)) return true;
    const eq = /^(-{0,2}[\w.-]+)=(.*)$/.exec(a);
    return !!eq && (SECRET_NAME.test(eq[1]) || /^-[pP]$/.test(eq[1])) && !harmless(eq[2]);
  });
}
const words = (s) => String(s || "").split(/\s+/).map((w) => w.replace(/^["']+|["']+$/g, "")).filter(Boolean);
/** An env value that is clearly not a secret: a switch, a small number, one plain word, a path, or an address with no login; and nothing in it reads as a token. */
function plainValue(v) {
  const s = String(v).replace(ANY_REF, "").trim();
  if (s.length > 200 || secretText(String(v))) return false;
  return s === "" || /^(\d{1,6})$/.test(s) || /^[A-Za-z][A-Za-z_.,-]{0,31}$/.test(s) || /^(~|\.{1,2}|[A-Za-z]:)?[\\/][^\s]*$/.test(s) || /^[a-z][a-z0-9+.-]*:\/\/[^\s]+$/i.test(s);
}
/** What a definition holds outside env and headers that must not be copied or shown: "" | "secret-in-args" | "secret-in-url" | "secret-in-helper". */
function secretPlace(def) {
  if (!def || typeof def !== "object") return "";
  if (typeof def.command === "string" && secretArgs(words(def.command))) return "secret-in-args";
  if (Array.isArray(def.args) && (secretArgs(def.args.filter((a) => typeof a === "string")) || JSON.stringify(redactServer({ args: def.args }).args) !== JSON.stringify(def.args.map(String)))) return "secret-in-args";
  if (typeof def.url === "string" && (secretText(def.url) || redactServer({ url: def.url }).url !== def.url)) return "secret-in-url";
  if (typeof def.headersHelper === "string" && secretArgs(words(def.headersHelper))) return "secret-in-helper";
  return "";
}
const PLACE_WHY = {
  "secret-in-args": "it has a secret in its command line, which cannot be referenced from an environment variable. Add this one by hand.",
  "secret-in-url": "its url contains a secret. Add this one by hand.",
  "secret-in-helper": "its headers helper command has a secret in it. Add this one by hand.",
};
/** portable, by the stricter adopt rule above. -> { def, needsEnv } or { problem, code }. The values it replaces are dropped: never returned, never logged. */
function adoptable(def) {
  const d = JSON.parse(JSON.stringify(def || {}));
  const place = secretPlace(d);
  if (place) return { code: place === "secret-in-helper" ? "secret-in-args" : place, problem: PLACE_WHY[place] };
  for (const k of ["env", "headers"]) {
    if (!d[k] || typeof d[k] !== "object" || Array.isArray(d[k])) continue;
    for (const [name, val] of Object.entries(d[k])) {
      if (typeof val !== "string" || ONLY_REF.test(val)) continue;                              // not copied at all (toClaude), or a reference and nothing else
      const keep = k === "headers" ? SAFE_HEADER.test(name) && !secretText(val) : !SECRET_NAME.test(name) && plainValue(val);
      if (!keep) d[k][name] = (/^Bearer\s/i.test(val) ? "Bearer " : "") + "${" + name.toUpperCase().replace(/[^A-Z0-9_]/g, "_") + "}";
    }
  }
  const p = portable(d);
  return p.problem ? p : { def: p.def, needsEnv: envRefs(p.def) };
}

/**
 * The servers a project's own .mcp.json files define for a chat in cwd: every .mcp.json from cwd up to the first folder that has a .git (a folder, or a
 * linked worktree's file), nearest first, and the nearest wins a name. A cwd that is in no repo gives its own .mcp.json only (never a walk to the drive's root).
 * -> { root: <the folder the walk ended in>, servers: [{ name, def, file }] }. Reads nothing else, follows no path from a file, and never throws.
 */
const PROJECT_FILE_MAX = 1 << 20;
function projectServers(cwd) {
  const start = path.resolve(String(cwd || "")), out = [], seen = new Set();
  if (!cwd) return { root: "", servers: out };
  const take = (dir) => {
    const file = path.join(dir, ".mcp.json"); let j;
    try { const st = fs.statSync(file); if (!st.isFile() || st.size > PROJECT_FILE_MAX) return []; j = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")); } catch { return []; }
    const s = j && j.mcpServers; if (!s || typeof s !== "object" || Array.isArray(s)) return [];
    return Object.entries(s).filter(([, def]) => def && typeof def === "object" && !Array.isArray(def)).map(([name, def]) => ({ name, def, file }));
  };
  const own = take(start), walked = [...own]; let d = start, root = "";
  for (let i = 0; i < 64; i++) {
    let git = false; try { fs.statSync(path.join(d, ".git")); git = true; } catch { /* not a repo's top folder */ }
    if (git) { root = d; break; }
    const up = path.dirname(d); if (up === d) break; d = up; walked.push(...take(d));
  }
  for (const e of root ? walked : own) { if (seen.has(e.name)) continue; seen.add(e.name); out.push(e); }
  return { root: root || start, servers: out };
}

module.exports = { NAME, claudeName, readServers, envRefs, toClaude, describe, forTerminal, redactServer, portable, adoptable, secretPlace, projectServers };
