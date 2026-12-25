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
  const hint = http || (def && def.command) ? safeHint(def) : "";      // a command line is shown default-deny: a word that is not clearly harmless is dots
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
const URL_LOGIN = /[\\/]{2}[^\\/@\s]+@/, URL_LOGIN_ALL = /([\\/]{2})[^\\/@\s]+@/g;      // \\ too: a browser and Node read https:\\user:pw@host as a login
const looksSecretValue = (v) => typeof v === "string" && (SECRET_VALUE.test(v) || (v.length >= 24 && /^[\w.\-+/=]+$/.test(v) && /\d/.test(v) && /[A-Za-z]/.test(v)));
// A flag's name that says the word after it is a secret, beyond the names above: --pw, --db-pw, --cred, --otp, and as a whole word --pin, --pat, --psk, --jwt. (Only asked of a flag or of NAME=value on a
// command line, never of an env variable's name: "pw" sits inside too many harmless ones.)
const FLAG_ALSO = /(pw|cred|otp|pswd)/i, FLAG_PIN = /(^|[-_.])(pin|pat|psk|jwt|mfa|sas)($|[-_.])/i;
const flagAlso = (n) => FLAG_ALSO.test(n) || FLAG_PIN.test(n);

/** A copy that is safe to show: env and header VALUES are always hidden; args and url parts are hidden when they look secret. A ${NAME} reference after a secret flag is no value, so it stays. */
function redactServer(s) {
  if (!s || typeof s !== "object") return s;
  const o = { ...s };
  for (const k of ["env", "headers"]) if (o[k] && typeof o[k] === "object") o[k] = Object.fromEntries(Object.keys(o[k]).map((n) => [n, "•••"]));
  if (typeof o.url === "string") o.url = o.url.replace(/([?&#][^=&#]*(key|token|secret|auth|pw|pass|cred|otp)[^=&#]*=)[^&#]*/gi, "$1•••").replace(URL_LOGIN_ALL, "$1•••@");
  if (Array.isArray(o.args)) {
    o.args = o.args.map((a, i, arr) => {
      a = String(a);
      const prev = String(arr[i - 1] || "");
      if (SECRET_VALUE.test(a)) return "•••";
      if (/^-{1,2}[\w-]+$/.test(prev) && (SECRETISH.test(prev) || flagAlso(prev))) return ONLY_REF.test(a) ? a : "•••";
      const eq = /^(-{0,2}[\w.-]+)=(.*)$/.exec(a);
      if (eq && (SECRETISH.test(eq[1]) || flagAlso(eq[1]))) return ONLY_REF.test(eq[2]) ? a : eq[1] + "=•••";
      return a.replace(URL_LOGIN_ALL, "$1•••@");                                               // a url with a login in it (a database address): the login is never shown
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
  const line = typeof d.command === "string" ? words(d.command) : [];      // a command typed as one line is judged as its arguments are
  if ((Array.isArray(d.args) && JSON.stringify(redactServer(d).args) !== JSON.stringify(d.args)) || (line.length > 1 && JSON.stringify(redactServer({ args: line }).args) !== JSON.stringify(line))) return { code: "secret-in-args", problem: "it has a secret in its command-line arguments, which cannot be referenced from an environment variable. Add this one by hand." };
  if (typeof d.url === "string" && (redactServer(d).url !== d.url)) return { code: "secret-in-url", problem: "its url contains a secret. Add this one by hand." };
  const helper = typeof d.headersHelper === "string" ? words(d.headersHelper) : [];      // the headers helper is a command line too, judged as one
  if (helper.length && JSON.stringify(redactServer({ args: helper }).args) !== JSON.stringify(helper)) return { code: "secret-in-helper", problem: PLACE_WHY["secret-in-helper"] };
  return { def: d, needsEnv };
}

// ---- Adopt (v2/setup-mcp.js) copies a server out of an account's own config, where a secret can sit anywhere. Its rule is stricter than portable's:
//   env and header values   a reference unless the value is clearly not a secret (see plainValue), whatever its name; a value that mixes text with a ${NAME} is judged
//                           by its text, so a login or a token beside a reference does not get through
//   args                    the word after a long flag whose name says secret (--pw x, --api-key=x) becomes a reference named after the flag (flagRefs)
//   command, args, url,     never copied when they hold a url with a login, a url query secret, a token-like piece, or a value after a short flag that says
//   headersHelper           secret (-p): such a server is refused, because nothing there can be given a name
const SECRET_NAME = /(key|token|secret|pass|pwd|auth|bearer|cookie|credential|dsn|conn|sid|session|private|cert|salt|sign)/i;
const SAFE_HEADER = /^(accept(-[a-z]+)?|content-type|user-agent)$/i;
const ANY_REF = /\$\{[^}]*\}/g, ONLY_REF = /^\s*(Bearer\s+)?\$\{[^}]+\}\s*$/i;
const QUERY_SECRET = /[?&#][^=&#]*(key|token|secret|auth|pass|pwd|pw|cred|otp|sig|session|sid)[^=&#]*=[^&#]/i;      // in the query, and after the # as well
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
/** Does a flag's name (or the NAME of NAME=value on a command line) say that its value is a secret? */
const secretFlag = (n) => SECRET_NAME.test(n) || flagAlso(n);
/** A command line (a list of words) that holds a secret. */
function secretArgs(list) {
  return list.some((a, i) => {
    a = String(a); const prev = String(i ? list[i - 1] : "");
    if (secretText(a)) return true;
    if (/^-{1,2}[\w-]+$/.test(prev) && (secretFlag(prev) || /^-[pP]$/.test(prev)) && !/^-/.test(a) && !harmless(a)) return true;
    const eq = /^(-{0,2}[\w.-]+)=(.*)$/.exec(a);
    return !!eq && (secretFlag(eq[1]) || /^-[pP]$/.test(eq[1])) && !harmless(eq[2]);
  });
}
/** The words of a command typed as one line. Quoted text is one word ("two words" after a flag is one value, never a value and a harmless word). With a quote
 *  that never closes nothing says where a value ends: the first word, then the rest as one word, which no rule calls harmless. */
function words(s) {
  const t = String(s || "").trim(), strip = (w) => w.replace(/^["']+|["']+$/g, "");
  const TOKEN = /(?:[^\s"']+|"[^"]*"|'[^']*')+/g;
  if (!t.replace(TOKEN, "").trim()) return (t.match(TOKEN) || []).map(strip).filter(Boolean);      // every quote closes
  const first = /^\S+/.exec(t), rest = first ? t.slice(first[0].length).trim() : "";
  return first ? [strip(first[0]), rest].filter(Boolean) : [];
}

// ---- A secret after a long flag can be given a name, as an env secret can: --pw x becomes --pw ${PW}, --api-key=x becomes --api-key=${API_KEY}. Claude Code fills
// a reference in the arguments from the chat's environment, as it does in env. Only where the flag itself names the value:
//   a long flag (two letters or more) whose name ends in the secret's own word (namesSecret), then a word that is no flag; or the same flag with =value
//   never after a switch (--no-auth, --skip-token-check): the word after one is not its value, so it is judged on its own (and refused when unclear)
//   never a short flag (-p x), a word on its own, an address with a login, or a command typed as one line: nothing there says what to call it
const LONG_FLAG = /^-{1,2}([A-Za-z][\w-]+)$/, LONG_FLAG_EQ = /^(-{1,2}([A-Za-z][\w-]+))=([\s\S]*)$/;
const SWITCH_FLAG = /^-{1,2}(no|not|skip|disable|enable|allow|deny|use|with|without|require|ignore|force|insecure|show|hide|print|log|check|verify)[-_]/i;
// The flag names that are given a reference: the last word of the name is the secret itself (--pw, --db-password, --api-key, --access-token). A name that only
// holds such a word (--max-tokens, --key-file, --keyboard, --pwd, --session-id) is not: its value stays dots and the server is refused, as before.
const NAMES_SECRET = /^(pw|pass|passwd|password|passphrase|token|secret|key|apikey|auth|credential|credentials|cred|creds|otp|pin|bearer)$/i;
const namesSecret = (flag) => NAMES_SECRET.test(String(flag).replace(/^-+/, "").split(/[-_.]/).pop());
// A value that is plainly no secret is not swapped for a variable either (--auth true, --token none, --key /home/you/.ssh/id): it stays, is shown as dots, and refuses the server.
const NOT_A_SECRET = /^(true|false|yes|no|on|off|none|null|auto|default)$/i, noSecret = (v) => v === "" || NOT_A_SECRET.test(v) || /[\\/]/.test(v);
const envName = (n) => String(n).toUpperCase().replace(/[^A-Z0-9_]/g, "_");
/** def with every such value replaced. -> { def, n: how many values became a reference }. The values are dropped: never returned, never logged. */
function flagRefs(def) {
  if (!def || typeof def !== "object" || !Array.isArray(def.args)) return { def, n: 0 };
  const taken = new Set(envRefs(def)), given = new Map(); let n = 0;      // given: a name -> the value it stands for here (two values never share a name)
  for (const k of ["env", "headers"]) if (def[k] && typeof def[k] === "object") for (const name of Object.keys(def[k])) taken.add(envName(name));
  const nameFor = (flag, value) => {
    const base = envName(flag.replace(/^-+/, "")).replace(/^_+/, "");
    for (let i = 0; base && i < 50; i++) {      // NAME, then NAME_ARG, NAME_ARG_2 ...: never a name the server already uses for something else, never one name for two values
      const name = i === 0 ? base : base + "_ARG" + (i > 1 ? "_" + i : "");
      if (taken.has(name)) continue;
      if (!given.has(name)) { given.set(name, value); return name; }
      if (given.get(name) === value) return name;
    }
    return "";
  };
  const args = def.args.map((a, i) => {
    if (typeof a !== "string") return a;
    const prev = i && typeof def.args[i - 1] === "string" ? def.args[i - 1] : "", eq = LONG_FLAG_EQ.exec(a);
    let name = "";
    if (eq && namesSecret(eq[2])) { if (ONLY_REF.test(eq[3]) || noSecret(eq[3]) || !(name = nameFor(eq[2], eq[3]))) return a; n++; return eq[1] + "=${" + name + "}"; }
    if (LONG_FLAG.test(prev) && namesSecret(prev) && !SWITCH_FLAG.test(prev) && !/^-/.test(a) && !ONLY_REF.test(a) && !noSecret(a)) { if (!(name = nameFor(prev, a))) return a; n++; return "${" + name + "}"; }
    return a;
  });
  return { def: { ...def, args }, n };
}

// ---- A command line, default-deny. The rules above look for what reads as a secret; a plain password reads as nothing (-pWinter2026!, a bare word after -k,
// admin:password, a word with punctuation). So what is SHOWN of a command line, and what Adopt will copy, is turned around: a word passes only when it is
// clearly harmless, and every other word is dots on the page and refuses the adopt.
//   a flag           -x, --long-name, and a few one-dash words tools use (-jar, -cp, -classpath, -stdio)
//   a plain word     letters only (serve, stdio), a number, true/false, a ${NAME} reference, a lower-case package or file name (files-mcp, @scope/pkg@1.2, lint.js),
//                    a path, an address with no login and no query, host:port
//   --name=value     when the name does not say secret and the value is a plain word; NAME=value the same
//   after -x         only what cannot be a password: a path with a slash in it, a port, true/false, a reference, an env NAME after -e, a module after -m.
//                    The flags known to take no value (-y, -i, -q, -v) are passed over: the word after them is judged as a plain word.
const FLAG_WORD = /^(-[A-Za-z]|--[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*|-(?:jar|cp|classpath|stdio)|-(?:NoProfile|NoLogo|NonInteractive|ExecutionPolicy|File))$/;      // the last group: PowerShell's own switches, as a headers helper is often started (whole words only, in PowerShell's own spelling)
const SHORT_FLAG = /^-[A-Za-z]$/, NO_VALUE_FLAG = /^-[yiqv]$/;
const PATH_WORD = /^(?:(?:~|\.{1,2}|[A-Za-z]:)?[\\/][\w .@~+()\\/-]*|[\w.@~+-]+(?:[\\/][\w.@~+-]+)+(?:[\\/]|:[a-z0-9][a-z0-9._-]{0,39})?)$/;
const PACKAGE_WORD = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:@(?:\d+(?:\.[a-z0-9-]+)+|latest|next|beta|alpha|canary|rc|dev|nightly))?$/;      // a version or a dist-tag after @, never any word (name@word is how a login reads too)
const ADDRESS_WORD = /^[a-z][a-z0-9+.-]*:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?(?:\/[\w.~%+\/-]*)?$/i;
function plainWord(a) {
  if (typeof a !== "string" || !a || a.length > 300 || secretText(a)) return false;
  if (ONLY_REF.test(a) || /^(\d{1,6}|true|false)$/i.test(a) || /^[A-Za-z]{1,40}$/.test(a)) return true;
  if (a.length <= 120 && PACKAGE_WORD.test(a)) return true;
  return PATH_WORD.test(a) || ADDRESS_WORD.test(a) || /^[A-Za-z0-9.-]{1,80}:\d{1,5}$/.test(a);
}
// A value's word that mixes letters and digits and nothing else (hunter2, p4ssw0rd): after a flag or NAME= it is as likely a password as a name, so it is not shown.
const mixedWord = (v) => /[A-Za-z]/.test(v) && /\d/.test(v) && /^[\w-]+$/.test(v);
function harmlessWord(word, prev) {
  const a = String(word), p = String(prev || "");
  // after a flag whose name says secret: a reference and nothing else. Also when the word looks like a flag itself (--password --hunter2), unless the flag is a switch.
  if (/^-{1,2}[\w-]+$/.test(p) && secretFlag(p) && !(SWITCH_FLAG.test(p) && FLAG_WORD.test(a))) return ONLY_REF.test(a);
  if (FLAG_WORD.test(a)) return true;
  if (/^-/.test(a)) { const eq = /^(--[A-Za-z][\w-]*)=(.*)$/.exec(a); return !!eq && (secretFlag(eq[1]) ? ONLY_REF.test(eq[2]) : plainWord(eq[2]) && !mixedWord(eq[2])); }      // -pValue, -x=value and the like: never
  if (/^--[A-Za-z][\w-]*$/.test(p) && mixedWord(a)) return false;
  if (SHORT_FLAG.test(p) && !NO_VALUE_FLAG.test(p)) {
    if (ONLY_REF.test(a) || /^(\d{1,5}|true|false)$/i.test(a)) return true;
    if (p === "-e" && /^[A-Z][A-Z0-9_]{0,79}$/.test(a)) return true;
    if (p === "-m" && /^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)*$/.test(a)) return true;
    return /[\\/]/.test(a) && PATH_WORD.test(a) && !secretText(a);
  }
  const eq = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(a);
  if (eq) return secretFlag(eq[1]) ? ONLY_REF.test(eq[2]) : eq[2] === "" || (plainWord(eq[2]) && !mixedWord(eq[2]));
  return plainWord(a);
}
/** A command line as it may be shown: [word | "•••"]. list: the command's words, then the arguments. */
const DOTS = "\u2022\u2022\u2022";
const argvShown = (list) => list.map((w, i) => (harmlessWord(w, i ? list[i - 1] : "") ? String(w) : DOTS));
/** Is this word a name with a reference as its whole value (Authorization:${AUTH_HEADER}, API_KEY=${KEY})? The value is a reference, so there is nothing in it to copy. */
const NAMED_REF = /^[A-Za-z][\w-]{0,60}[:=]\s*(Bearer\s+)?\$\{[A-Za-z_][A-Za-z0-9_]*\}$/i;
/**
 * What "Add to project" has to ask about before it copies a definition as it is: the words of the command line, and of the headers helper, that the rule above
 * would show as dots and that are not a reference. Nothing here says such a word is a secret, and nothing says it is not (a bare password looks like any word).
 * -> { count, line: [word | dots], helper: [word | dots] }. Never a value: a word that is asked about is dots here too.
 */
function unclearWords(def) {
  // every word is judged, however long the line is; only what is handed back is cut short
  const judge = (list) => list.map((w, i) => (harmlessWord(w, i ? list[i - 1] : "") || NAMED_REF.test(String(w)) ? String(w).slice(0, 300) : DOTS));
  const line = judge(argvOf(def)), helper = judge(def && typeof def.headersHelper === "string" ? words(def.headersHelper) : []);
  return { count: line.concat(helper).filter((w) => w === DOTS).length, line: line.slice(0, 200), helper: helper.slice(0, 200) };
}
/** The words of a definition's command line: the command (one typed as a whole line is split) and its arguments. */
const argvOf = (def) => [...words(def && typeof def.command === "string" ? def.command : ""), ...(def && Array.isArray(def.args) ? def.args.filter((a) => typeof a === "string") : [])];
/** Does a definition's command line hold a word that is not clearly harmless? Adopt refuses such a server: the word cannot be told from a password. */
const argvUnclear = (def) => { const list = argvOf(def); return list.some((w, i) => !harmlessWord(w, i ? list[i - 1] : "")); };
/** The hint of a server that is safe to show anywhere: an address's host, or the command line with every word that is not clearly harmless as dots. */
function safeHint(def) {
  if (!def || typeof def !== "object") return "";
  if (typeof def.url === "string" && def.url) { try { return new URL(def.url).host; } catch { return "bad url"; } }
  return argvShown(argvOf(def)).join(" ").slice(0, 80);
}
/** A definition as the page may see it (the Library's list): only the fields a server has, env and header values as dots, the command line word by word by the
 *  rule above (safeHint's), and an address that holds a secret cut down to its host. Never a value. */
function shownServer(def) {
  if (!def || typeof def !== "object") return null;
  const o = {}, dots = (m) => (m && typeof m === "object" && !Array.isArray(m) ? Object.fromEntries(Object.keys(m).map((n) => [n, "\u2022\u2022\u2022"])) : undefined);
  if (typeof def.type === "string" && /^[a-z-]{1,20}$/.test(def.type)) o.type = def.type;
  if (typeof def.command === "string") {
    const cmd = words(def.command), args = Array.isArray(def.args) ? def.args.filter((a) => typeof a === "string") : null, shown = argvShown(args ? cmd.concat(args) : cmd);
    o.command = shown.slice(0, cmd.length).join(" "); if (args) o.args = shown.slice(cmd.length);
  }
  if (typeof def.url === "string") {
    // an address: where it is, never a login, and never what comes after ? or #; one that reads as holding a secret is cut down to its host
    try { const u = new URL(def.url); o.url = u.protocol + "//" + u.host + (secretPlace({ url: def.url }) ? "/\u2022\u2022\u2022" : u.pathname + (u.search || u.hash ? "?\u2022\u2022\u2022" : "")); } catch { o.url = "\u2022\u2022\u2022"; }
  }
  if (typeof def.headersHelper === "string") o.headersHelper = argvShown(words(def.headersHelper)).join(" ");
  for (const k of ["env", "headers"]) { const d = dots(def[k]); if (d) o[k] = d; }
  return o;
}
/** An env value that is clearly not a secret: a switch, a small number, one plain word, a path, or an address with no login; and nothing in it reads as a token. */
function plainValue(v) {
  const s = String(v).replace(ANY_REF, "").trim();
  if (s.length > 200 || secretText(String(v))) return false;
  return s === "" || /^(\d{1,6})$/.test(s) || /^[A-Za-z][A-Za-z_.,-]{0,31}$/.test(s) || /^(~|\.{1,2}|[A-Za-z]:)?[\\/][^\s]*$/.test(s) || /^[a-z][a-z0-9+.-]*:\/\/[^\s]+$/i.test(s);
}
/** An address as a browser reads it: does it carry a login? One that cannot be read at all cannot be judged, so it counts as one. */
const urlLogin = (s) => { try { const u = new URL(s); return !!(u.username || u.password); } catch { return true; } };
/** What a definition holds outside env and headers that must not be copied or shown: "" | "secret-in-args" | "secret-in-url" | "secret-in-helper". */
function secretPlace(def) {
  if (!def || typeof def !== "object") return "";
  if (typeof def.command === "string" && secretArgs(words(def.command))) return "secret-in-args";
  if (Array.isArray(def.args) && (secretArgs(def.args.filter((a) => typeof a === "string")) || JSON.stringify(redactServer({ args: def.args }).args) !== JSON.stringify(def.args.map(String)))) return "secret-in-args";
  if (typeof def.url === "string" && (secretText(def.url) || redactServer({ url: def.url }).url !== def.url || urlLogin(def.url))) return "secret-in-url";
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
  const d = flagRefs(JSON.parse(JSON.stringify(def || {}))).def;      // first: what a flag names becomes a reference; what is left is judged as before
  const place = secretPlace(d);
  if (place) return { code: place === "secret-in-helper" ? "secret-in-args" : place, problem: PLACE_WHY[place] };
  // default-deny for the command line: a word that is not clearly harmless may be a plain password, and nothing there can be turned into a reference
  const web = typeof d.url === "string" && !!d.url;      // as toClaude reads it: an address is what gets copied, or else the command line is
  if (!web && argvUnclear(d)) return { code: "secret-in-args", problem: "its command line has a value Byx cannot tell from a password, and nothing there can be turned into a reference. Add this one by hand." };
  // the headers helper is a command line too, so it goes through the same rule (it is copied for an address only: toClaude)
  if (web && typeof d.headersHelper === "string" && argvShown(words(d.headersHelper)).includes(DOTS)) return { code: "secret-in-args", problem: "its headers helper command has a value Byx cannot tell from a password, and nothing there can be turned into a reference. Add this one by hand." };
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

/** GET /api/v2/mcp: the servers in file() with their transport, the environment variable names each needs and which of them this server lacks. Never a value.
 *  A Read only device gets how many there are: no file, names, commands, addresses or variables. The empty list is for a console that does not know this answer. */
const mcpRoutes = (file) => (api) => {
  const rows = (f) => Object.entries(readServers(f)).map(([name, def]) => describe(name, def, process.env));
  const readOnly = (c) => c.send(200, { ok: true, device: true, access: "read", servers: [], counts: { servers: Object.keys(readServers(file())).length } });
  api.get("/api/v2/mcp", { readOnly }, (c) => { const f = file(); return c.send(200, { ok: true, file: f, servers: rows(f) }); });
};

module.exports = { NAME, claudeName, readServers, envRefs, toClaude, describe, forTerminal, redactServer, portable, adoptable, secretPlace, projectServers, harmlessWord, argvShown, argvOf, argvUnclear, safeHint, flagRefs, shownServer, unclearWords, commandWords: words, mcpRoutes };
