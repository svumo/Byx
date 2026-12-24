"use strict";
// Setup scan ("Scan my setup"): a read-only inventory of what the person already has, across every Claude Code and Codex account folder, shown as one map.
//
//   Five things are listed: skills, MCP servers, instructions / commands / agents, memory folders and project folders. Plugin skills are listed as "from plugin".
//   Each item says where it was found (sources) and carries flags: in the store, duplicate, differs, typed only, from plugin, shadows a local one, adoptable, match.
//   Two sources that are the same real folder or file (a link and what it leads to) are one copy: they are not compared, so nothing differs from itself.
//   A shared folder that several accounts already link into is reported (sharedFolders), so it can be offered as the store.
//
//   Consent. Nothing inside a login folder is read until the person presses "Scan my setup". The answer is kept in <dataDir>/setup/consent.json
//   ({ v: 1, granted, at, who }); a missing file or granted: false means off. Turning it off drops the kept inventory. It can be turned off at any time.
//
//   What is read, only after consent (docs/adr/0006-setup-scan-reads-login-folders.md): skills/*/SKILL.md and the files of a skill folder (for a content hash), plugins/installed_plugins.json and
//   the skills of an installed plugin, CLAUDE.md / AGENTS.md, commands/**/*.md, agents/*.md, the two mcpServers keys of .claude.json, the [mcp_servers.*] tables of
//   config.toml, and the notes in projects/<slug>/memory. Never opened: a tool's own login files (its credentials file, auth.json), session or transcript files, token files.
//   What leaves this module: names, descriptions, counts, sizes and content hashes. An MCP server's values never do: only the NAMES of its variables and headers,
//   a redacted hint and how many values look like a secret. An MCP hash is keyed with a random key of this process, so it tells "same or not" and nothing else.
//   Paths are answered in the short form (~/...) when they are under the home folder.
//
//   This module changes nothing but consent.json. No path ever comes from a request: every path is built here from the account table and fixed names.
//   It takes every folder as a parameter (no os.homedir(), no process.env), so a test runs it on a temp folder.
//
//   createSetupScan({ home, dataDir, accounts, found, projects, storeDir, mcpFile, memoryDir, env, log, audit, now })
//     -> { consent(), setConsent(granted, who), scan(), last(), routes(api, { readJson, sendJson, loginOf, deviceScope }) }
//   GET  /api/v2/setup                                  { ok, consent, scannedAt, inventory | null }  (the kept scan: no folder is read)
//   POST /api/v2/setup { op: "consent", granted }       { ok, consent }
//   POST /api/v2/setup { op: "scan" }                   { ok, consent, scannedAt, inventory }; 403 code "consent" while it is off
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const PLAT = require("../src/platform/index.ts");
const MCPS = require("../server/mcp");
const MEM = require("./claude-memory");
const FM = require("../src/lib/frontmatter.ts");
const { redactServer } = require("../server/library");
const { writeSecretFile } = require("../server/secure-file");

const SAFE = /^(?!\.{1,2}$)[\w.~@-]{1,120}$/;      // one path segment an item may be named (server/library.js has the same)
const KINDS = ["skill", "mcp", "instructions", "command", "agent", "memory", "folder"];
const TOOLS = ["claude", "codex"];      // the tools whose folders are scanned
const NAMED = { instructions: { claude: "CLAUDE.md", codex: "AGENTS.md" }, skills: { claude: "skills", codex: "skills" }, commands: { claude: "commands" }, agents: { claude: "agents" } };
// What adopt takes (v2/setup-adopt.js ADOPT_CAP, said again here so the map never offers an Adopt that would be refused): a skill up to 5,000 files and 200 MB, 12 folders deep.
const ADOPT_CAP = { files: 5000, bytes: 200 * 1024 * 1024 }, ADOPT_DEPTH = 12;
const CAP = { entries: 500, skillFiles: 200, skillBytes: 2 << 20, text: 64 << 10, head: 8192, json: 8 << 20, toml: 1 << 20, depth: 8, commandDepth: 3, note: 1 << 20, projects: 300 };
// What looks like a secret, by the variable's name or by the value (the rule of server/library.js portableServer, kept the same so the map and an adopt agree).
const SECRETISH = /(key|token|secret|passw|auth|bearer|cookie|credential)/i;
const SECRET_VALUE = /^(sk-|ghp_|gho_|xox[abp]-|eyJ|AKIA|AIza|Bearer\s)/;
const looksSecretValue = (v) => typeof v === "string" && (SECRET_VALUE.test(v) || (v.length >= 24 && /^[\w.\-+/=]+$/.test(v) && /\d/.test(v) && /[A-Za-z]/.test(v)));
const CODEX_MEMORY = /memor/i;      // Codex keeps what it remembers in its own files: seen by name only, never opened

const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex").toUpperCase();
const key12 = (p) => crypto.createHash("sha256").update(PLAT.pathKey(path.resolve(String(p)))).digest("hex").slice(0, 12);
const clean = (v, n) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n) : "");
const fail = (m, code) => Object.assign(new Error(m), { code });
const isObj = (o) => !!o && typeof o === "object" && !Array.isArray(o);
const under = (base, p) => { const r = path.relative(PLAT.pathKey(path.resolve(base)), PLAT.pathKey(path.resolve(p))); return !!r && !r.startsWith("..") && !path.isAbsolute(r); };      // strictly below base
const realOf = (p) => { try { return fs.realpathSync(p); } catch { return ""; } };
const lstatOf = (p) => { try { return fs.lstatSync(p); } catch { return null; } };
const statOf = (p) => { try { return fs.statSync(p); } catch { return null; } };
const tick = () => new Promise((r) => setImmediate(r));

/** The consent flag of one data folder: granted only when consent.json parses and says granted: true. */
function readConsent(dataDir) {
  try { const j = JSON.parse(fs.readFileSync(path.join(dataDir, "setup", "consent.json"), "utf8")); if (isObj(j) && j.granted === true) return { granted: true, at: Number(j.at) || 0, who: clean(j.who, 200) }; } catch { /* no file: off */ }
  return { granted: false, at: 0, who: "" };
}

/** The content hash of a folder (a skill): sha256 over the sorted lines "relative/posix/path\0<file sha>\n"; a link inside counts as "path\0link:<text>".
 *  Over 200 files or 2 MB it is not hashed: { hash: "", big: true }. Its files are still counted (names and sizes only, nothing more is read), so the map can say
 *  how big it is and whether adopt would take it: past adopt's own limit the count stops, with over: true. */
function treeHash(dir) {
  const lines = []; let files = 0, bytes = 0, links = 0, dirs = 0, big = false, over = false;
  const walk = (d, rel, depth) => {
    if (depth > ADOPT_DEPTH || ++dirs > ADOPT_CAP.files) { big = over = true; return; }
    if (depth > CAP.depth) big = true;
    let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { big = true; return; }
    for (const e of es) {
      if (over) return;
      const p = path.join(d, e.name), r = rel ? rel + "/" + e.name : e.name;
      if (e.isSymbolicLink()) { links++; if (!big) { let t = ""; try { t = String(fs.readlinkSync(p)); } catch { /* unreadable link: its name still counts */ } lines.push(r + "\0link:" + t); } }
      else if (e.isDirectory()) { walk(p, r, depth + 1); continue; }
      else if (!e.isFile()) continue;
      else {
        const st = statOf(p); if (!st) { big = true; continue; }
        files++; bytes += st.size;
        if (files > CAP.skillFiles || bytes > CAP.skillBytes) big = true;
        if (!big) { try { lines.push(r + "\0" + sha(fs.readFileSync(p))); } catch { big = true; } }
      }
      if (files + links > ADOPT_CAP.files || bytes > ADOPT_CAP.bytes) { big = over = true; return; }
    }
  };
  walk(dir, "", 0);
  if (big) return { hash: "", big: true, files, bytes, ...(over ? { over: true } : {}) };
  lines.sort();
  return { hash: sha(lines.map((l) => l + "\n").join("")), big: false, files, bytes };
}
/** One file's hash; over the cap it is not read: { hash: "", big: true }. */
function fileHash(file, max = CAP.text) {
  const st = statOf(file); if (!st || !st.isFile()) return null;
  if (st.size > max) return { hash: "", big: true, files: 1, bytes: st.size, text: "" };
  try { const b = fs.readFileSync(file); return { hash: sha(b), big: false, files: 1, bytes: b.length, text: b.toString("utf8") }; } catch { return null; }
}
function headOf(file, n = CAP.head) {
  const st = statOf(file); if (!st || !st.isFile()) return null;      // a pipe or a device would never answer
  let fd; try { fd = fs.openSync(file, "r"); const b = Buffer.alloc(n), r = fs.readSync(fd, b, 0, n, 0); return b.toString("utf8", 0, r); } catch { return null; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* closed */ } }
}
/** The names in a folder, without the hidden ones, sorted, 500 at most. */
function entriesOf(dir) {
  let es; try { es = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  return es.filter((e) => !e.name.startsWith(".")).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).slice(0, CAP.entries);
}

// ---- Codex config.toml: the [mcp_servers.<name>] tables only. Strings, arrays of strings and tables of strings are read; numbers and true/false are passed over;
// anything else in such a table makes that one server "unreadable". Nothing outside those tables is kept.
function tomlValue(s) {
  let i = 0;
  const ws = (nl) => { for (;;) { while (i < s.length && (s[i] === " " || s[i] === "\t" || (nl && (s[i] === "\n" || s[i] === "\r")))) i++; if (s[i] === "#") { while (i < s.length && s[i] !== "\n") i++; if (nl) continue; } return; } };
  const str = () => {
    if (s.startsWith('"""', i) || s.startsWith("'''", i)) return undefined;
    if (s[i] === "'") { const e = s.indexOf("'", i + 1); if (e < 0) return undefined; const v = s.slice(i + 1, e); i = e + 1; return v; }
    if (s[i] !== '"') return undefined;
    let j = i + 1; while (j < s.length && s[j] !== '"') { if (s[j] === "\\") j++; if (s[j] === "\n") return undefined; j++; }
    if (j >= s.length) return undefined;
    let v; try { v = JSON.parse(s.slice(i, j + 1)); } catch { return undefined; }
    i = j + 1; return typeof v === "string" ? v : undefined;
  };
  const bare = () => { const m = /^[A-Za-z0-9_-]+/.exec(s.slice(i)); if (!m) return undefined; i += m[0].length; return m[0]; };
  const value = () => {
    if (s[i] === '"' || s[i] === "'") { const v = str(); return v === undefined ? { bad: true } : { v }; }
    if (s[i] === "[") {
      i++; const out = [];
      for (;;) { ws(true); if (s[i] === "]") { i++; return { v: out }; } const v = str(); if (v === undefined) return { bad: true }; out.push(v); ws(true); if (s[i] === ",") { i++; continue; } if (s[i] === "]") { i++; return { v: out }; } return { bad: true }; }
    }
    if (s[i] === "{") {
      i++; const out = {};
      for (;;) { ws(false); if (s[i] === "}") { i++; return { v: out }; } const k = s[i] === '"' || s[i] === "'" ? str() : bare(); if (k === undefined) return { bad: true }; ws(false); if (s[i] !== "=") return { bad: true }; i++; ws(false); const v = str(); if (v === undefined) return { bad: true }; out[k] = v; ws(false); if (s[i] === ",") { i++; continue; } if (s[i] === "}") { i++; return { v: out }; } return { bad: true }; }
    }
    const m = /^(true|false|[+-]?[0-9][0-9_.eE+-]*)/.exec(s.slice(i)); if (m) { i += m[0].length; return { skip: true }; }
    return { bad: true };
  };
  ws(false); const r = value(); if (r.bad) return r;
  ws(false); return i < s.length && s.slice(i).trim() ? { bad: true } : r;
}
function tomlKeys(text) {      // a.b."c d" -> ["a", "b", "c d"], or null
  const out = []; let rest = text.trim();
  while (rest) {
    let m = /^"((?:[^"\\]|\\.)*)"\s*/.exec(rest); let k;
    if (m) { try { k = JSON.parse('"' + m[1] + '"'); } catch { return null; } }
    else if ((m = /^'([^']*)'\s*/.exec(rest))) k = m[1];
    else if ((m = /^([A-Za-z0-9_-]+)\s*/.exec(rest))) k = m[1];
    else return null;
    out.push(k); rest = rest.slice(m[0].length);
    if (!rest) break;
    if (rest[0] !== ".") return null;
    rest = rest.slice(1).trim(); if (!rest) return null;
  }
  return out.length ? out : null;
}
/** -> { name: { def, bad } } in Claude Code's shape (command, args, env, url, headers). */
function codexServers(text) {
  const out = Object.create(null), lines = String(text).replace(/^\uFEFF/, "").split(/\r?\n/);
  let cur = null, sub = [];
  const open = (v) => { let depth = 0, q = ""; for (let k = 0; k < v.length; k++) { const c = v[k]; if (q) { if (c === "\\" && q === '"') k++; else if (c === q) q = ""; } else if (c === '"' || c === "'") q = c; else if (c === "#") { while (k < v.length && v[k] !== "\n") k++; } else if (c === "[") depth++; else if (c === "]") depth--; } return depth > 0; };
  const put = (def, keys, v) => {
    const [a, b] = keys;
    if (keys.length === 1) {
      if (a === "command" || a === "url") { if (typeof v !== "string") return false; def[a] = v; }
      else if (a === "args") { if (!Array.isArray(v)) return false; def.args = v; }
      else if (a === "env" || a === "http_headers") { if (!isObj(v)) return false; const t = a === "env" ? "env" : "headers"; def[t] = { ...(def[t] || {}), ...v }; }
      else if (a === "env_http_headers") { if (!isObj(v)) return false; def.headers = { ...(def.headers || {}), ...Object.fromEntries(Object.entries(v).map(([k, n]) => [k, "${" + n + "}"])) }; }
      else if (a === "bearer_token_env_var") { if (typeof v !== "string") return false; def.headers = { ...(def.headers || {}), Authorization: "Bearer ${" + v + "}" }; }
      return true;      // another key (cwd, a list of tools): not part of what is shown
    }
    if (keys.length === 2 && typeof v === "string") {
      if (a === "env") { def.env = { ...(def.env || {}), [b]: v }; return true; }
      if (a === "http_headers") { def.headers = { ...(def.headers || {}), [b]: v }; return true; }
      if (a === "env_http_headers") { def.headers = { ...(def.headers || {}), [b]: "${" + v + "}" }; return true; }
    }
    return true;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("[")) {
      cur = null;
      const m = /^\[([^\[\]]+)\]\s*(?:#.*)?$/.exec(line); if (!m) continue;
      const keys = tomlKeys(m[1]); if (!keys || keys[0] !== "mcp_servers" || keys.length < 2) continue;
      cur = out[keys[1]] = out[keys[1]] || { def: {}, bad: false }; sub = keys.slice(2);
      continue;
    }
    if (!cur) continue;
    const eq = /^((?:"(?:[^"\\]|\\.)*"|'[^']*'|[A-Za-z0-9_-]+)(?:\s*\.\s*(?:"(?:[^"\\]|\\.)*"|'[^']*'|[A-Za-z0-9_-]+))*)\s*=\s*(.*)$/.exec(line);
    const keys = eq && tomlKeys(eq[1]); if (!keys) { cur.bad = true; continue; }
    let rest = eq[eq.length - 1], n = 0;
    while (open(rest) && i + 1 < lines.length && n++ < 400) rest += "\n" + lines[++i];
    const r = tomlValue(rest);
    if (r.bad) { cur.bad = true; continue; }
    if (r.skip) continue;
    if (!put(cur.def, [...sub, ...keys], r.v)) cur.bad = true;
  }
  return { ...out };
}

/** Whether one word of a command line may be shown. Hidden: what follows a header flag or a secret-named flag, a "Name: value" header, a login inside a url,
 *  NAME=value under a secret-looking name, and any word or piece of a word (between / = : ? & and the like) that looks like a secret value. */
const HEADER_FLAG = /^(-H|--headers?)$/, ONLY_REF = /^\s*(Bearer\s+)?\$\{[^}]+\}\s*$/i;
function wordHidden(word, prev) {
  const a = String(word), p = String(prev || "");
  if (HEADER_FLAG.test(p) || /^[\w-]+:\s+\S/.test(a)) return true;
  if (/^-{1,2}[\w-]+$/.test(p) && SECRETISH.test(p)) return !ONLY_REF.test(a);      // a ${NAME} reference is no value
  if (/\/\/[^/@\s]+@/.test(a) || /\b(Bearer|Basic)\s+\S/i.test(a)) return true;
  const eq = /^(-{0,2}[\w.-]+)[=:](.*)$/.exec(a);
  if (eq && SECRETISH.test(eq[1])) return !ONLY_REF.test(eq[2]);
  if (/[?&;][^=&;]*(key|token|secret|auth|passw)[^=&;]*=/i.test(a)) return true;
  if (!/[\\/]/.test(a) && looksSecretValue(a)) return true;
  return a.split(/[\s/\\=:,;?&#"'@]+/).some((piece) => SECRET_VALUE.test(piece) || looksSecretValue(piece));
}
/** What may be said about one MCP server: transport, a redacted hint, the names of its variables and headers, and how many values look like a secret.
 *  The hash is taken after every such value was replaced by a \${NAME} reference, and keyed (hmac), so no value can be worked out from it. */
function mcpFacts(def, hmacKey) {
  const c = MCPS.toClaude(def);
  if (!c) return { transport: "", hint: "", env: [], headers: [], secrets: 0, hash: "", why: "unreadable" };
  const d = JSON.parse(JSON.stringify(c)); let secrets = 0;
  for (const k of ["env", "headers"]) for (const [name, val] of Object.entries(d[k] || {})) {
    if (/\$\{[^}]+\}/.test(val)) continue;      // already a reference
    if (SECRETISH.test(name) || looksSecretValue(val)) { d[k][name] = (/^Bearer\s/i.test(val) ? "Bearer " : "") + "${" + name.toUpperCase().replace(/[^A-Z0-9_]/g, "_") + "}"; secrets++; }
  }
  // The value after a long flag whose name says secret (--pw x, --api-key=x) becomes a reference named after the flag, as adopt does it (server/mcp.js flagRefs):
  // the server is judged, counted and hashed as adopt would write it, and its command line is shown as the account has it, that value as dots.
  const fr = MCPS.flagRefs(d), d2 = fr.def; secrets += fr.n;
  // One command line, word by word: the command (a command line typed as one string is split) and the arguments, each shown only when nothing in it can be a value.
  // Default-deny (server/mcp.js harmlessWord): a word is shown only when it is clearly harmless (a flag, a package name, a path, a plain word). A plain password
  // looks like nothing, so "does it look like a secret" is not asked alone: everything else is dots, and the server is not adoptable (the adopt rule says the same).
  const lineOf = (x) => {
    const red = redactServer(x);
    const cmd = typeof x.command === "string" ? MCPS.commandWords(x.command) : [], args = Array.isArray(x.args) ? x.args.map(String) : [];
    const words = cmd.length > 1 ? cmd.concat(args) : args, lead = cmd.length > 1 ? [] : cmd;
    let hidden = Array.isArray(x.args) && JSON.stringify(red.args) !== JSON.stringify(x.args);
    const all = lead.concat(words), safe = MCPS.argvShown(all).slice(lead.length);
    const shown = words.map((w, i) => { if (safe[i] !== w || wordHidden(w, words[i - 1]) || (i >= words.length - args.length && red.args && red.args[i - (words.length - args.length)] !== w)) { hidden = true; return "•••"; } return w; });
    const leadShown = lead.map((w) => { if (MCPS.argvShown([w])[0] !== w) { hidden = true; return "•••"; } return w; });
    return { hidden, text: leadShown.concat(shown).join(" "), url: red.url };
  };
  const mine = lineOf(d), written = fr.n ? lineOf(d2) : mine;
  // the headers helper of an address is a command line too: one word of it that is not clearly harmless, and adopt refuses the server (server/mcp.js adoptable)
  const helperHidden = typeof d.url === "string" && typeof d.headersHelper === "string" && (!!MCPS.secretPlace({ headersHelper: d.headersHelper }) || MCPS.argvShown(MCPS.commandWords(d.headersHelper)).includes("\u2022\u2022\u2022"));
  const why = !d.url && written.hidden ? "secret-in-args" : typeof d.url === "string" && (mine.url !== d.url || MCPS.secretPlace({ url: d.url })) ? "secret-in-url" : helperHidden ? "secret-in-helper" : "";      // the url by adopt's own rule, so the map offers no Adopt that would be refused
  let hint = "";
  if (d.url) { try { hint = new URL(d.url).host; } catch { hint = "bad url"; } } else hint = clean(mine.text, 80);
  const canon = (o) => (Array.isArray(o) ? o.map(canon) : isObj(o) ? Object.fromEntries(Object.keys(o).sort().map((k) => [k, canon(o[k])])) : o);
  const hash = why ? "" : crypto.createHmac("sha256", hmacKey).update(JSON.stringify(canon(d2))).digest("hex").toUpperCase();
  return { transport: d.type === "stdio" ? "stdio" : d.type, hint: clean(hint, 80), env: Object.keys(d.env || {}).map((n) => clean(n, 80)), headers: Object.keys(d.headers || {}).map((n) => clean(n, 80)), secrets, hash, why };
}

function createSetupScan({ home, dataDir, accounts = () => [], found = () => [], projects = () => [], storeDir = () => "", mcpFile = () => "", memoryDir = "", env = {}, log = () => {}, audit = () => {}, now = Date.now } = {}) {
  if (!home || !dataDir) throw new Error("createSetupScan needs home and dataDir");
  const consentFile = path.join(dataDir, "setup", "consent.json");
  const hmacKey = crypto.randomBytes(32);
  let kept = null, running = null;
  const call = (f, d) => { try { const v = typeof f === "function" ? f() : f; return v == null ? d : v; } catch (e) { log("setup scan: " + String((e && e.message) || e).slice(0, 200)); return d; } };
  const show = (p) => { const a = path.resolve(String(p)), h = path.resolve(home); if (PLAT.pathKey(a) === PLAT.pathKey(h)) return "~"; return under(h, a) ? "~/" + path.relative(h, a).split(path.sep).join("/") : a; };

  const consent = () => readConsent(dataDir);
  function setConsent(granted, who = "") {
    const c = { v: 1, granted: granted === true, at: now(), who: clean(who, 200) };
    fs.mkdirSync(path.dirname(consentFile), { recursive: true });
    writeSecretFile(consentFile, JSON.stringify(c, null, 1) + "\n");
    if (!c.granted) kept = null;
    try { audit({ kind: "setup", what: c.granted ? "Allowed Byx to scan the setup in the login folders" : "Stopped Byx scanning the login folders", who: c.who, res: "ok" }); } catch { /* the audit tap never breaks a change */ }
    return consent();
  }

  // ---- one scan
  async function build() {
    const scannedAt = now(), items = new Map(), counted = { instructions: 0, memory: 0 };
    const store = String(call(storeDir, "") || ""), storeReal = store ? realOf(store) : "";
    const inStore = (real) => !!storeReal && !!real && (PLAT.pathKey(real) === PLAT.pathKey(storeReal) || under(storeReal, real));
    const storeInodes = new Set();      // the files of the store, for a hard link (what a file gets where Windows refuses symbolic links)
    const inoKey = (st) => (st && st.ino ? st.dev + ":" + st.ino : "");
    const item = (kind, name, more = {}) => {
      const id = kind + ":" + name; let it = items.get(id);
      if (!it) { it = { id, kind, name, title: name, description: "", sources: [], flags: {} }; items.set(id, it); }
      for (const [k, v] of Object.entries(more)) if (v && !it[k]) it[k] = v;
      return it;
    };
    // The state of one name: null (nothing there), or { state: own | linked | linked-other | broken, real }. lstat, readlink and realpath only.
    const stateOf = (p) => {
      const st = lstatOf(p); if (!st) return null;
      if (st.isSymbolicLink()) { const real = realOf(p); return real ? { state: inStore(real) ? "linked" : "linked-other", real } : { state: "broken", real: "" }; }
      if (st.isFile() && st.nlink > 1 && storeInodes.has(inoKey(st))) return { state: "linked", real: p };
      return { state: "own", real: p };
    };

    // Where a copy really is, as a key: two sources with the same key are ONE copy (an account's own folder and another account's link to it, two links to one folder),
    // so they are never compared with each other. A hard link is told by its file, and only when its content says the same. The key stays in this module: it is taken off each source before the inventory is answered.
    const atOf = (p, hash) => { const st = statOf(p); if (st && st.isFile() && st.nlink > 1 && st.ino) return "i:" + inoKey(st) + ":" + hash; const real = realOf(p); return real ? "p:" + PLAT.pathKey(real) : ""; };
    // What one skill folder / command / agent / instruction file says about itself.
    // A file may be opened when it is a plain file, or a link that leads to a .md file. A link to anything else (a login file, say) is listed by name and never opened.
    const mayOpen = (file) => { const st = lstatOf(file); if (!st) return false; if (!st.isSymbolicLink()) return st.isFile(); const real = realOf(file); return !!real && /\.md$/i.test(real); };
    const facts = (kind, p) => {
      if (kind === "skill") {
        if (!mayOpen(path.join(p, "SKILL.md"))) return null;
        const head = headOf(path.join(p, "SKILL.md")); if (head === null) return null;
        const fm = FM.parseFrontmatter(head), h = treeHash(p);
        return { ...h, at: atOf(p, ""), title: clean(fm.name, 120), description: clean(fm.description, 400), typedOnly: /^true$/i.test(String(fm["disable-model-invocation"] || "").trim()) };
      }
      if (!mayOpen(p)) return lstatOf(p) ? { hash: "", at: atOf(p, ""), big: false, files: 1, bytes: 0, title: "", description: "", typedOnly: false } : null;
      const h = fileHash(p); if (!h) return null;
      const fm = kind === "instructions" || h.big ? {} : FM.parseFrontmatter(h.text.slice(0, CAP.head));
      return { hash: h.hash, at: atOf(p, h.hash), big: h.big, files: 1, bytes: h.bytes, title: clean(fm.name, 120), description: clean(fm.description, 400), typedOnly: false };
    };
    // The items one container folder holds: [{ name, p }]. skills: folders with a SKILL.md; agents: *.md; commands: *.md up to three levels (a linked sub-folder is not entered).
    const listIn = (kind, dir) => {
      const out = [];
      if (kind === "skill") { for (const e of entriesOf(dir)) { const p = path.join(dir, e.name), st = statOf(p), md = st && st.isDirectory() ? statOf(path.join(p, "SKILL.md")) : null; if (md && md.isFile()) out.push({ name: e.name, p }); } return out; }
      const walk = (d, rel, depth) => { for (const e of entriesOf(d)) {
        if (out.length >= CAP.entries) return;
        const p = path.join(d, e.name), r = rel ? rel + "/" + e.name : e.name;
        if (e.isDirectory()) { if (kind === "command" && depth < CAP.commandDepth) walk(p, r, depth + 1); continue; }
        if (!/\.md$/i.test(e.name)) continue;
        const st = statOf(p); if (st && st.isFile()) out.push({ name: r, p });
      } };
      walk(dir, "", 1); return out;
    };
    const safeName = (name) => name.split("/").every((s) => SAFE.test(s));
    const who = (a) => (a.inTable ? { account: a.id } : { account: "", found: a.found });
    const push = (it, f, src) => { if (f) { if (f.title && it.title === it.name) it.title = f.title; if (f.description && !it.description) it.description = f.description; } it.sources.push(src); return src; };
    const sized = (f) => ({ hash: f.hash, ...(f.at ? { at: f.at } : {}), files: f.files, bytes: f.bytes, ...(f.big ? { big: true } : {}), ...(f.over ? { over: true } : {}), ...(f.typedOnly ? { typedOnly: true } : {}) });

    // ---- the store's own copies
    const storeHas = { skill: new Map(), command: new Map(), agent: new Map(), instructions: new Map() };
    if (storeReal) {
      for (const [kind, sub] of [["skill", "skills"], ["command", "commands"], ["agent", "agents"]]) for (const e of listIn(kind, path.join(store, sub))) {
        const f = facts(kind, e.p); if (!f) continue;
        if (kind !== "skill") storeInodes.add(inoKey(statOf(e.p)));
        storeHas[kind].set(e.name, f);
        push(item(kind, e.name), f, { where: "store", state: "store", ...sized(f) });
      }
      for (const e of entriesOf(store)) if (/^instructions(-[\w.~@-]+)?\.md$/.test(e.name)) storeInodes.add(inoKey(statOf(path.join(store, e.name))));
      const f = facts("instructions", path.join(store, "instructions.md"));
      if (f) { storeHas.instructions.set("instructions", f); push(item("instructions", "instructions"), f, { where: "store", state: "store", ...sized(f) }); }
    }

    // ---- the accounts: the ones in the table, then the folders found beside them (read-only, never adoptable)
    const table = call(accounts, []).filter((a) => a && TOOLS.includes(a.kind) && a.folder && typeof a.id === "string").map((a) => ({ id: a.id, kind: a.kind, label: clean(a.label, 60) || a.id, color: clean(a.color, 20), folder: String(a.folder), inTable: true }));
    const extra = call(found, []).filter((f) => f && TOOLS.includes(f.kind) && f.folder && !table.some((a) => PLAT.pathKey(path.resolve(a.folder)) === PLAT.pathKey(path.resolve(String(f.folder))))).map((f) => ({ id: "", found: clean(f.name, 80) || path.basename(String(f.folder)), kind: f.kind, label: clean(f.label, 60) || clean(f.name, 80), folder: String(f.folder), inTable: false }));
    const rows = [...table, ...extra];
    const projs = call(projects, []).filter((p) => p && typeof p.path === "string" && p.path && typeof p.name === "string").slice(0, CAP.projects);
    const projectName = (p) => { const hit = projs.find((x) => PLAT.pathKey(path.resolve(x.path)) === PLAT.pathKey(path.resolve(p))); return clean(hit ? hit.name : path.basename(p), 120); };

    // ---- a shared folder several accounts already link into (lstat and readlink only)
    const sharedFolders = [];
    {
      const groups = new Map();
      for (const a of table) for (const [what, names] of Object.entries(NAMED)) {
        const name = names[a.kind]; if (!name) continue;
        const dest = path.join(a.folder, name), st = lstatOf(dest); if (!st || !st.isSymbolicLink()) continue;
        let text; try { text = String(fs.readlinkSync(dest)); } catch { continue; }
        const target = path.resolve(path.dirname(dest), process.platform === "win32" ? text.replace(/^\\\\\?\\/, "") : text), dir = path.dirname(target), k = PLAT.pathKey(dir);
        if (store && (k === PLAT.pathKey(path.resolve(store)) || (storeReal && k === PLAT.pathKey(storeReal)))) continue;
        const g = groups.get(k) || { dir, accounts: new Set(), names: new Set() }; g.accounts.add(a.id); g.names.add(what); groups.set(k, g);
      }
      const storeItems = storeReal && [...storeHas.skill, ...storeHas.command, ...storeHas.agent, ...storeHas.instructions].length > 0;
      const inRepo = (dir) => { if (lstatOf(path.join(dir, ".git"))) return false; let d = path.dirname(dir); for (let i = 0; i < 64; i++) { if (lstatOf(path.join(d, ".git"))) return true; const up = path.dirname(d); if (up === d) break; d = up; } return false; };
      for (const g of groups.values()) {
        if (g.accounts.size < 2) continue;
        const why = env.BYX_SHARED ? "env" : storeItems ? "store-has-items" : inRepo(g.dir) ? "in-repo" : "";
        sharedFolders.push({ key: key12(g.dir), dir: show(g.dir), real: realOf(g.dir) || g.dir, accounts: [...g.accounts], names: [...g.names], usable: !why, why });
      }
    }
    const viaOf = (real) => { const hit = sharedFolders.find((s) => real && (PLAT.pathKey(real) === PLAT.pathKey(s.real) || under(s.real, real))); return hit ? { via: hit.key } : {}; };

    // skills, commands, agents of one account. A whole folder that is a link: its items take the link's state and are listed once per target, not once per account.
    const parentSeen = new Map();
    let work = 0; const breathe = async () => { if (++work % 20 === 0) await tick(); };      // the server answers other requests between items
    const container = async (a, kind, sub) => {
      const top = path.join(a.folder, sub), ps = stateOf(top);
      if (!ps || ps.state === "broken") return;
      if (ps.state !== "own") {
        for (const e of listIn(kind, top)) {
          const k = kind + "\n" + e.name + "\n" + PLAT.pathKey(ps.real), seen = parentSeen.get(k);
          if (seen) { if (a.inTable && !seen.accounts.includes(a.id)) seen.accounts.push(a.id); continue; }
          await breathe();
          const f = facts(kind, e.p); if (!f) continue;
          parentSeen.set(k, push(item(kind, e.name), f, { where: "account", ...who(a), accounts: a.inTable ? [a.id] : [], state: ps.state, parent: true, ...(ps.state === "linked-other" ? viaOf(ps.real) : {}), ...sized(f), adoptable: false, why: "parent-link" }));
        }
        return;
      }
      for (const e of listIn(kind, top)) {
        await breathe();
        const s = stateOf(e.p), f = s && s.state !== "broken" ? facts(kind, e.p) : null;
        if (!s || (!f && s.state !== "broken")) continue;
        // Too big for adopt (it would be refused, so the map says why and offers no Adopt): a skill past adopt's own limit, a file past 64 KB.
        const ok = safeName(e.name), tooBig = !!f && (kind === "skill" ? !!f.over : !!f.big), can = s.state === "own" && a.inTable && ok && !tooBig;
        push(item(kind, e.name), f, { where: "account", ...who(a), state: s.state, ...(s.state === "linked-other" ? viaOf(s.real) : {}), ...(f ? sized(f) : { hash: "" }), adoptable: can, why: can ? "" : s.state !== "own" ? "linked" : !a.inTable ? "not-account" : !ok ? "name" : kind === "skill" ? "too-big" : "too-big-file" });
      }
      if (kind === "skill") for (const e of entriesOf(top)) if (e.isSymbolicLink() && !statOf(path.join(top, e.name))) push(item(kind, e.name), null, { where: "account", ...who(a), state: "broken", hash: "", adoptable: false, why: "linked" });      // a skill link that leads nowhere
    };
    // Plugin skills: installed_plugins.json names each plugin's folder; one outside <folder>/plugins is not entered.
    const plugins = (a) => {
      const base = path.join(a.folder, "plugins"), f = fileHash(path.join(base, "installed_plugins.json"), CAP.json); if (!f || f.big) return;
      let j; try { j = JSON.parse(f.text.replace(/^\uFEFF/, "")); } catch { return; }
      const baseReal = realOf(base); if (!baseReal || !isObj(j) || !isObj(j.plugins)) return;
      let n = 0;
      for (const [key, v] of Object.entries(j.plugins)) for (const inst of Array.isArray(v) ? v : [v]) {
        if (++n > CAP.entries) return;
        const dir = isObj(inst) && typeof inst.installPath === "string" ? inst.installPath : ""; if (!dir || !path.isAbsolute(dir)) continue;
        const real = realOf(dir); if (!real || !under(baseReal, real)) continue;
        const plugin = clean(String(key).split("@")[0], 80);
        for (const e of listIn("skill", path.join(real, "skills"))) {
          const x = facts("skill", e.p); if (!x) continue;
          const it = item("skill", e.name);
          if (it.sources.some((s) => s.where === "plugin" && s.plugin === plugin && s.account === (a.inTable ? a.id : "") && s.hash === x.hash)) continue;      // two installed versions of one plugin
          push(it, x, { where: "plugin", ...who(a), plugin, state: "plugin", ...sized(x), adoptable: false, why: "plugin" });
        }
      }
    };
    const instructions = (a) => {
      const p = path.join(a.folder, NAMED.instructions[a.kind]), s = stateOf(p); if (!s) return;
      const f = s.state !== "broken" ? facts("instructions", p) : null; if (!f && s.state !== "broken") return;
      const tooBig = !!f && !!f.big, can = s.state === "own" && a.inTable && !!f && !tooBig;      // over 64 KB: adopt would refuse it
      counted.instructions++;
      push(item("instructions", "instructions"), null, { where: "account", ...who(a), state: s.state, file: NAMED.instructions[a.kind], ...(s.state === "linked-other" ? viaOf(s.real) : {}), ...(f ? sized(f) : { hash: "" }), adoptable: can, why: can ? "" : s.state !== "own" ? "linked" : !a.inTable ? "not-account" : tooBig ? "too-big-file" : "not-account" });
    };

    // ---- MCP servers
    const mcpSource = (name, def, src) => {
      const f = mcpFacts(def, hmacKey), okName = MCPS.NAME.test(name), can = src.where === "account" && !!src.account && !f.why && okName;
      const it = item("mcp", clean(name, 120) || "?", { description: f.hint });
      it.sources.push({ ...src, transport: f.transport, hint: f.hint, env: f.env, headers: f.headers, secrets: f.secrets, hash: f.hash, ...(src.where === "account" ? { adoptable: can, why: can ? "" : f.why || (!okName ? "name" : "not-account") } : {}) });
    };
    const claudeConfig = (a) => {      // Claude Code keeps .claude.json in the login folder, and for the default login (~/.claude) in the home folder
      for (const f of [path.join(a.folder, ".claude.json"), ...(PLAT.pathKey(path.resolve(a.folder)) === PLAT.pathKey(path.join(path.resolve(home), ".claude")) ? [path.join(home, ".claude.json")] : [])]) {
        const st = statOf(f); if (!st || !st.isFile() || st.size > CAP.json) continue;
        try { const j = JSON.parse(fs.readFileSync(f, "utf8").replace(/^\uFEFF/, "")); if (isObj(j)) return { mcpServers: isObj(j.mcpServers) ? j.mcpServers : {}, projects: isObj(j.projects) ? Object.fromEntries(Object.entries(j.projects).map(([p, v]) => [p, isObj(v) && isObj(v.mcpServers) ? v.mcpServers : {}])) : {} }; } catch { /* not JSON: nothing to list */ }
        return null;
      }
      return null;
    };
    const folders = new Map();
    const folder = (p, a) => {
      if (typeof p !== "string" || !path.isAbsolute(p) || folders.size >= CAP.entries) return;
      const k = PLAT.pathKey(path.resolve(p)); let f = folders.get(k);
      if (!f) { const st = statOf(p); if (!st || !st.isDirectory()) return; f = { path: path.resolve(p), accounts: [], known: false }; folders.set(k, f); }
      if (a === null) f.known = true; else if (a.inTable && !f.accounts.includes(a.id)) f.accounts.push(a.id);
    };
    const mcp = (a) => {
      if (a.kind === "claude") {
        const c = claudeConfig(a); if (!c) return;
        for (const [name, def] of Object.entries(c.mcpServers).slice(0, CAP.entries)) mcpSource(name, def, { where: "account", ...who(a), state: "own", scope: "user" });
        for (const [p, set] of Object.entries(c.projects).slice(0, CAP.entries)) {
          folder(p, a);
          for (const [name, def] of Object.entries(set).slice(0, CAP.entries)) mcpSource(name, def, { where: "account", ...who(a), state: "own", scope: "project", project: projectName(p) });
        }
        return;
      }
      const f = fileHash(path.join(a.folder, "config.toml"), CAP.toml); if (!f || f.big) return;
      for (const [name, s] of Object.entries(codexServers(f.text)).slice(0, CAP.entries)) mcpSource(name, s.bad ? null : s.def, { where: "account", ...who(a), state: "own", scope: "user" });
    };

    // ---- memory: the notes of each project in a Claude account, against the hub the memory store would put them in
    const memRoot = memoryDir ? String(call(memoryDir, "")) : "", memReal = memRoot ? realOf(memRoot) : "";
    const hubs = new Set(memReal ? entriesOf(memRoot).filter((e) => e.isDirectory() && MEM.HUB.test(e.name)).map((e) => e.name) : []);
    let hosts = {}, aliases = {};
    if (memReal) { try { const j = JSON.parse(fs.readFileSync(path.join(memRoot, "hubs.json"), "utf8")); if (isObj(j)) { hosts = isObj(j.hosts) ? j.hosts : {}; aliases = isObj(j.aliases) ? j.aliases : {}; } } catch { /* no hubs.json */ } }
    const homes = [...new Set([MEM.slugOf(path.resolve(home)), ...Object.values(hosts).filter((p) => typeof p === "string" && p).map((p) => MEM.slugOf(p))])].sort((x, y) => y.length - x.length);
    const restOf = (id) => { for (const h of homes) if (id === h || id.startsWith(h + "-")) return { home: h, rest: id.slice(h.length) }; return null; };
    // The hub a project folder's notes belong to: the alias table, then the same name, then the same project under another machine's home folder (only when exactly one fits), else a new hub.
    const hubFor = (slug) => {
      if (typeof aliases[slug] === "string" && hubs.has(aliases[slug])) return { hub: aliases[slug], aliasFrom: "alias" };
      if (hubs.has(slug)) return { hub: slug, aliasFrom: "same" };
      const mine = restOf(slug);
      if (mine) { const fits = [...hubs].filter((h) => { const r = restOf(h); return h !== slug && r && r.rest === mine.rest; }); if (fits.length === 1) return { hub: fits[0], aliasFrom: "home" }; }
      return { hub: "", aliasFrom: "new" };
    };
    // The notes of one memory folder. MEMORY.md is the index, not a note: a merge adds its missing lines to the hub's own index, so the two never compare equal.
    const notesOf = (dir) => { const out = new Map(); for (const e of entriesOf(dir)) { if (!MEM.FILE.test(e.name) || e.name === MEM.INDEX) continue; const p = path.join(dir, e.name), st = statOf(p); if (!st || !st.isFile()) continue; let h = ""; if (st.size <= CAP.note) { try { h = sha(fs.readFileSync(p)); } catch { h = ""; } } out.set(e.name, { hash: h, bytes: st.size }); } return out; };
    const notesHash = (m) => ([...m.values()].some((n) => !n.hash) ? "" : sha([...m].map(([n, v]) => n + "\0" + v.hash + "\n").sort().join("")));
    const hubNotes = new Map();
    const hubOf = (hub) => { if (!hubNotes.has(hub)) hubNotes.set(hub, notesOf(path.join(memRoot, hub))); return hubNotes.get(hub); };
    const titleOf = (id) => { try { return clean(MEM.hubTitle(id, homes), 120) || id; } catch { return id; } };
    const memItem = (hub, slug) => { const id = hub || slug, it = item("memory", id, { title: titleOf(id) }); if (it.title === it.name) it.title = titleOf(id); return it; };
    const memory = (a) => {
      if (a.kind === "codex") {
        let names = []; try { names = fs.readdirSync(a.folder); } catch { return; }
        if (names.some((n) => CODEX_MEMORY.test(n))) { counted.memory++; const it = item("memory", "codex:" + (a.inTable ? a.id : a.found), { title: "Codex memory" }); it.title = "Codex memory"; it.sources.push({ where: "account", ...who(a), state: "own", adoptable: false, why: "database" }); }
        return;
      }
      for (const e of entriesOf(path.join(a.folder, "projects"))) {
        if (!e.isDirectory()) continue;
        const slug = e.name, dir = path.join(a.folder, "projects", slug, "memory"), st = lstatOf(dir); if (!st) continue;
        if (st.isSymbolicLink()) {
          const real = realOf(dir), mine = !!real && !!memReal && under(memReal, real), hub = mine ? path.basename(real) : hubFor(slug).hub;
          counted.memory++;
          memItem(hub, slug).sources.push({ where: "account", ...who(a), state: !real ? "broken" : mine ? "linked" : "linked-other", slug, adoptable: false, why: "linked" });
          continue;
        }
        if (!st.isDirectory()) continue;
        const notes = notesOf(dir), idx = path.join(dir, MEM.INDEX), ist = statOf(idx), hasIndex = !!ist && ist.isFile();
        if (!notes.size && !hasIndex) continue;
        const { hub, aliasFrom } = hubFor(slug), theirs = hub ? hubOf(hub) : new Map();
        let same = 0, fresh = 0, differ = 0, bytes = 0;
        // The rule a merge follows (v2/claude-memory.js adopt): a note the hub has with the same bytes is the same, under its own name or as the copy an earlier
        // merge kept beside a differing one (<name>-<account>.md, then -2, -3...). The first of those names that is free is where it would go: new, or one that differs.
        const tag = String(a.inTable ? a.id : "").replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 40) || "other";
        const renames = [];      // a note the hub holds under its second name: the folder's index line for it reads that name after a merge
        for (const [n, v] of notes) {
          bytes += v.bytes;
          const base = n.replace(/\.md$/, ""); let verdict = "differ";
          for (let i = 0; i < 20; i++) {
            const name = i === 0 ? n : base + "-" + tag + (i > 1 ? "-" + i : "") + ".md";
            if (!MEM.FILE.test(name)) break;
            const t = theirs.get(name);
            if (!t) { verdict = i === 0 ? "new" : "differ"; break; }
            if (v.hash && t.hash === v.hash) { verdict = "same"; if (i > 0) renames.push([n, name]); break; }
          }
          if (verdict === "new") fresh++; else if (verdict === "same") same++; else differ++;
        }
        // index: how many lines of the folder's MEMORY.md the hub's index does not have yet (what a merge would add: indexAdd in v2/claude-memory.js)
        let index = 0;
        if (hasIndex && ist.size <= CAP.note) {
          const lines = (p) => { try { return fs.readFileSync(p, "utf8").split("\n").map((l) => l.replace(/\s+$/, "")); } catch { return []; } };
          const have = new Set(hub ? lines(path.join(memRoot, hub, MEM.INDEX)) : []);
          for (let l of lines(idx)) { for (const [from, to] of renames) if (l.includes("](" + from + ")")) l = l.split("](" + from + ")").join("](" + to + ")"); if (l && !have.has(l)) { have.add(l); index++; } }
        }
        const okName = MEM.HUB.test(slug), can = a.inTable && okName;
        counted.memory++;
        memItem(hub, slug).sources.push({ where: "account", ...who(a), state: "own", slug, notes: notes.size, bytes, hash: notesHash(notes), at: atOf(dir, ""), hub, hubTitle: hub ? titleOf(hub) : "", same, new: fresh, differ, index, aliasFrom, adoptable: can, why: can ? "" : !okName ? "name" : "not-account" });
      }
    };

    for (const a of rows) {
      if (!statOf(a.folder)) continue;
      await container(a, "skill", "skills");
      if (a.kind === "claude") { plugins(a); await container(a, "command", "commands"); await container(a, "agent", "agents"); }
      instructions(a); mcp(a); memory(a);
      await tick();
    }

    // ---- outside the login folders: each project's own skills and .mcp.json, Byx's MCP file, the memory store, the project list
    for (const p of projs) {
      folder(p.path, null);
      for (const e of listIn("skill", path.join(p.path, ".claude", "skills"))) { const f = facts("skill", e.p); if (f) push(item("skill", e.name), f, { where: "project", project: clean(p.name, 120), state: "project", ...sized(f), adoptable: false, why: "project" }); }
      const f = fileHash(path.join(p.path, ".mcp.json"), CAP.toml);
      if (f && !f.big) { let j = null; try { j = JSON.parse(f.text.replace(/^\uFEFF/, "")); } catch { j = null; } if (isObj(j) && isObj(j.mcpServers)) for (const [name, def] of Object.entries(j.mcpServers).slice(0, CAP.entries)) mcpSource(name, def, { where: "project", project: clean(p.name, 120), state: "project", scope: "project", adoptable: false, why: "project" }); }
      await tick();
    }
    const byxFile = String(call(mcpFile, "") || "");
    if (byxFile) for (const [name, def] of Object.entries(MCPS.readServers(byxFile)).slice(0, CAP.entries)) mcpSource(name, def, { where: "byx", state: "byx" });
    for (const it of items.values()) if (it.kind === "memory" && hubs.has(it.name)) { const n = hubOf(it.name); it.sources.push({ where: "byx", state: "byx", notes: n.size, hash: notesHash(n) }); }
    for (const f of folders.values()) {
      const it = item("folder", key12(f.path), { title: clean(path.basename(f.path), 120) || show(f.path) });
      it.title = clean(path.basename(f.path), 120) || show(f.path); it.path = show(f.path); it.known = f.known; it.accounts = f.accounts;
      it.sources = [...f.accounts.map((id) => ({ where: "account", account: id, state: "own", adoptable: false, why: "folder" })), ...(f.known ? [{ where: "byx", state: "byx" }] : [])];
    }

    // ---- flags
    for (const it of items.values()) {
      const src = it.sources, mine = src.filter((s) => s.where === "store" || s.where === "byx"), acct = src.filter((s) => s.where === "account"), plug = src.filter((s) => s.where === "plugin");
      // Sources at the same real place are one copy: only the first of them is compared, so an item never differs from itself and is no duplicate of itself.
      const copies = (list) => { const seen = new Set(); return list.filter((s) => !s.at || (!seen.has(s.at) && !!seen.add(s.at))); };
      const can = acct.filter((s) => s.adoptable), compared = copies([...acct, ...mine].filter((s) => s.hash !== undefined));
      const hashes = compared.map((s) => s.hash), distinct = new Set(hashes.filter(Boolean)).size + hashes.filter((h) => !h).length;      // one that could not be hashed counts as different from a copy somewhere else
      const all = copies(src.filter((s) => s.hash !== undefined)).map((s) => s.hash);
      const f = it.flags = { inStore: mine.length > 0, duplicate: false, differs: false, typedOnly: false, fromPlugin: false, shadowsLocal: false, adoptable: can.length > 0, match: false };
      if (it.kind === "folder") continue;
      f.duplicate = all.length >= 2 && all.every((h) => h && h === all[0]);
      f.differs = compared.length >= 2 && distinct >= 2;
      f.typedOnly = (acct.length || mine.length ? [...acct, ...mine] : src).some((s) => s.typedOnly);
      f.fromPlugin = plug.length > 0 && plug.length === src.length;
      f.shadowsLocal = plug.length > 0 && plug.length < src.length;
      const want = mine.length ? mine[0].hash : can.length ? can[0].hash : "";
      f.match = can.length > 0 && !!want && can.every((s) => s.hash === want);
      if (it.kind === "memory") {
        // A folder whose every note is in its hub already has nothing left to merge: it is neither a match nor a difference, whatever another account merged there.
        const left = copies(can.filter((s) => !s.hub || s.new > 0 || s.differ > 0 || s.index > 0));
        f.match = left.length > 0 && left.every((s) => s.differ === 0) && (left.length === 1 || left.every((s) => s.hash && s.hash === left[0].hash));
        f.differs = left.some((s) => s.differ > 0) || (left.length >= 2 && !left.every((s) => s.hash && s.hash === left[0].hash));
      }
      if (it.kind === "mcp" && mine.length) f.alsoIn = [...new Set(acct.map((s) => s.account).filter(Boolean))];
      for (const s of src) { delete s.typedOnly; delete s.at; }
    }

    const list = [...items.values()].sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || a.title.localeCompare(b.title, "en", { sensitivity: "base" }) || (a.id < b.id ? -1 : 1));
    // How many of each: the items, and for instructions and memory the files and folders found in the accounts (there is one instructions item whatever the number of files).
    const counts = Object.fromEntries(KINDS.map((k) => [k, list.filter((i) => i.kind === k).length])); counts.instructions = counted.instructions; counts.memory = counted.memory;
    return {
      scannedAt,
      accounts: rows.map((a) => (a.inTable ? { id: a.id, kind: a.kind, label: a.label, color: a.color, inTable: true } : { id: "", found: a.found, kind: a.kind, label: a.label, inTable: false })),
      store: { dir: store ? show(store) : "", exists: !!storeReal, git: !!store && !!lstatOf(path.join(store, ".git")), fixedByEnv: !!env.BYX_SHARED },
      sharedFolders: sharedFolders.map(({ real, ...s }) => s),
      counts, items: list,
    };
  }

  /** Read the setup. One scan at a time: a second call while one runs waits for it and gets the same answer. Refused (code "consent") while consent is off. */
  function scan() {
    if (!consent().granted) return Promise.reject(fail("Scanning is off. Press Scan my setup first.", "consent"));
    if (!running) running = build().then((inv) => { if (!consent().granted) throw fail("Scanning was turned off.", "consent"); kept = inv; return inv; }).finally(() => { running = null; });
    return running;
  }
  const last = () => kept;

  function routes(api, { readJson, sendJson, loginOf = () => "", deviceScope = () => "" }) {
    const P = "/api/v2/setup";
    api.get(P, (req, res) => {
      const scope = deviceScope(req), c = consent(), inv = last();
      if (scope === "read") return sendJson(res, 200, { ok: true, device: true, access: "read", consent: { granted: c.granted }, scannedAt: inv ? inv.scannedAt : 0, counts: inv ? inv.counts : null });      // a Read only device: counts, no items, no paths, no text
      return sendJson(res, 200, { ok: true, ...(scope ? { device: true, access: scope } : {}), consent: c, scannedAt: inv ? inv.scannedAt : 0, inventory: inv });
    });
    api.post(P, async (req, res) => {
      if (deviceScope(req) === "read") return sendJson(res, 403, { ok: false, error: "This device can only read.", code: "read-only" });
      const m = (await readJson(req, 65536)) || {}, login = loginOf(req);
      if (m.op === "consent") {
        if (typeof m.granted !== "boolean") return sendJson(res, 400, { ok: false, error: "bad granted: must be true or false", code: "bad" });
        try { return sendJson(res, 200, { ok: true, consent: setConsent(m.granted, login) }); }
        catch (e) { log("setup scan: the consent was not saved: " + String((e && e.message) || e).slice(0, 300)); return sendJson(res, 500, { ok: false, error: "internal error" }); }
      }
      if (m.op === "scan") {
        try { const inv = await scan(); return sendJson(res, 200, { ok: true, consent: consent(), scannedAt: inv.scannedAt, inventory: inv }); }
        catch (e) {
          if (e && e.code === "consent") return sendJson(res, 403, { ok: false, error: e.message, code: "consent" });
          log("setup scan: the scan failed: " + String((e && e.message) || e).slice(0, 300)); return sendJson(res, 500, { ok: false, error: "internal error" });
        }
      }
      return sendJson(res, 400, { ok: false, error: "bad op: must be consent or scan", code: "bad" });
    });
    return api;
  }

  return { consent, setConsent, scan, last, routes };
}

module.exports = { createSetupScan, readConsent, treeHash, codexServers, mcpFacts, SAFE, ADOPT_CAP };
