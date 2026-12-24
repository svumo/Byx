"use strict";
// Unified setup, the MCP part (Library > My setup): adopt a server an account already has into Byx's ONE MCP file, the setting
// "Use only Byx's MCP servers", and what a chat started in Byx is given because of it.
//
//   Adopt     The server is read again from the account's own config (never from the request): Claude Code's .claude.json (the keys mcpServers and
//             projects[<path>].mcpServers, nothing else) or Codex's config.toml (the mcp_servers tables, nothing else). Only after the person allowed the scan
//             (<data>/setup/consent.json). Env and header values become ${NAME} references unless they are clearly not secret (server/mcp.js adoptable, stricter than the
//             Library's portable); a secret in the command line, the url or the headers helper refuses the server. The value is dropped: not written, not journalled, not answered, not logged. The account's own file is NEVER written.
//   Only      { only: null | true | false }. The first adopt turns it on (onlySetBy "adopt"); once the person set it (onlySetBy "you") an adopt never changes it.
//   chatFlags What server.js's sharedArgs adds to a chat's launch while the setting is on (null while it is off, and the caller then does what it did before):
//               claude  --strict-mcp-config --mcp-config <terms>/<id>.byx.mcp.json   Byx's servers plus the project's APPROVED .mcp.json servers. Strict turns
//                       every other source off (the account's, the project's own question), so a project server is passed only after "Use in Byx chats" for it,
//                       pinned to the hash of its definition: a cloned repo never gets to run a command unasked.
//               codex   one -c mcp_servers={...} override. Codex has no strict flag and MERGES an override into config.toml key by key (checked on codex-cli
//                       0.172.0 with "codex mcp list": an empty table changes nothing). So the account's own servers are turned off one by one with
//                       <name>={enabled=false}, which needs their names: read from config.toml only while the scan is allowed. A name both have is given only
//                       when the account's table says the same thing (a merge of two different definitions can stop Codex from starting); otherwise it is off.
//                       Only servers that need no secret are given to Codex (the rule shared-setup.js already has).
//             Chats started outside Byx are untouched: nothing is written into any tool's folder.
//   Undo      An adopt can be undone from the journal: the entry is removed from Byx's file only while it still is what the adopt wrote. Byx's file is not in
//             the store's git history (it may hold values the person typed), so there is no commit and no stored bytes.
//
// No path ever comes from a request: a request names an account id, a server name and a project NAME. Answers are fixed sentences with a code; the file system's
// own text goes to the log. State: <data>/setup/mcp.json (owner-only). The factory takes every folder as a parameter and reads no environment itself.
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const PLAT = require("../src/platform/index.ts");
const MCPS = require("../server/mcp");
const { writeSecretFile, createLockedFile, lockDownDir } = require("../server/secure-file");
const { projectRoot } = require("./shared-setup");

const MAX_CLAUDE = 8 << 20, MAX_TOML = 1 << 20, MAX_OPS = 500, MAX_ENTRIES = 500, MAX_PROJECTS = 300;
const CODEX_NAME = /^[A-Za-z0-9_-]{1,60}$/;
const CHAT_ID = /^[\w.-]{1,80}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const UNSAFE_KEY = new Set(["__proto__", "constructor", "prototype"]);
const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex").toUpperCase();
const canon = (v) => (Array.isArray(v) ? "[" + v.map(canon).join(",") + "]" : isObj(v) ? "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canon(v[k])).join(",") + "}" : JSON.stringify(v === undefined ? null : v));
/** The hash a definition is pinned by (an approval, an undo): sha256 over its JSON with sorted keys, so key order and spacing do not count. */
const defHash = (def) => sha(canon(def));
const fail = (status, code, message, more) => Object.assign(new Error(message), { status, code, ...(more || {}) });
const normPath = (p) => PLAT.pathKey(String(p || "").replace(/^\\\\\?\\/, "").replace(/\\/g, "/").replace(/\/+$/, ""));
const sameDir = (a, b) => PLAT.pathKey(path.resolve(String(a))) === PLAT.pathKey(path.resolve(String(b)));
const ref = (name) => "$" + "{" + name + "}";

// ---- A small TOML reader for Codex's config.toml: just enough for the mcp_servers tables (strings, arrays of strings, tables of strings, true/false, numbers).
// Everything outside mcp_servers is skipped without being kept. A value it cannot read marks that server "bad" (unreadable); a shape it cannot name
// servers in (an array of tables, a value it cannot read right under mcp_servers) sets partial.
function readToml(text) {
  const s = String(text || "").replace(/^\uFEFF/, ""), n = s.length; let i = 0;
  const tree = {}, bad = new Set(); let partial = false, table = [], skipTable = false;
  const ws = (nl) => { for (;;) { const c = s[i]; if (c === " " || c === "\t" || (nl && (c === "\n" || c === "\r"))) i++; else if (c === "#") { while (i < n && s[i] !== "\n") i++; } else break; } };
  const eol = () => { while (i < n && s[i] !== "\n") i++; };
  const at = (root, p) => { let o = root; for (const name of p) { if (!isObj(o) || !own(o, name)) return undefined; o = o[name]; } return o; };
  const put = (root, p, v) => { let o = root; for (let k = 0; k < p.length; k++) { const name = p[k]; if (UNSAFE_KEY.has(name)) return; if (k === p.length - 1) { o[name] = v; return; } if (!isObj(o[name])) o[name] = {}; o = o[name]; } };
  // a multi-line string is not read, but it is stepped over to its closing quotes: a line in it that looks like a table header is text, not a table
  const multi = () => {
    const q = s[i]; if ((q !== '"' && q !== "'") || !s.startsWith(q + q + q, i)) return false;
    let j = i + 3;
    for (;;) {
      const e = s.indexOf(q + q + q, j); if (e < 0) { i = n; return true; }
      if (q === '"') { let b = 0; while (e - 1 - b >= i + 3 && s[e - 1 - b] === "\\") b++; if (b % 2) { j = e + 1; continue; } }
      let k = e + 3; while (k < e + 5 && s[k] === q) k++;                               // up to two more quotes belong to the text
      i = k; return true;
    }
  };
  // the rest of a line that is not read: a comment ends it, a string is stepped over whole
  const rest = () => {
    while (i < n && s[i] !== "\n") {
      const c = s[i];
      if (c === "#") { eol(); return; }
      if (c === '"' || c === "'") { if (multi()) continue; i++; while (i < n && s[i] !== c && s[i] !== "\n") i += c === '"' && s[i] === "\\" ? 2 : 1; if (s[i] === c) i++; continue; }
      i++;
    }
  };
  function str() {
    const q = s[i]; if (s.startsWith(q + q + q, i)) { multi(); return null; }          // a multi-line string: not read
    let j = i + 1;
    if (q === "'") { while (j < n && s[j] !== "'" && s[j] !== "\n") j++; if (s[j] !== "'") return null; const v = s.slice(i + 1, j); i = j + 1; return { v }; }
    while (j < n && s[j] !== '"' && s[j] !== "\n") j += s[j] === "\\" ? 2 : 1;
    if (s[j] !== '"') return null;
    let v; try { v = JSON.parse(s.slice(i, j + 1)); } catch { return null; }
    i = j + 1; return { v };
  }
  function key() {
    const out = [];
    for (;;) {
      ws(false); let k;
      if (s[i] === '"' || s[i] === "'") { const r = str(); if (!r) return null; k = r.v; }
      else { const m = /^[A-Za-z0-9_-]+/.exec(s.slice(i, i + 200)); if (!m) return null; k = m[0]; i += k.length; }
      out.push(k); ws(false);
      if (s[i] === ".") { i++; continue; }
      return out;
    }
  }
  function value(depth = 0) {
    if (depth > 8) return null;
    ws(false); const c = s[i];
    if (c === '"' || c === "'") return str();
    if (c === "[") {
      i++; const v = [];
      for (;;) { ws(true); if (s[i] === "]") { i++; return { v }; } const r = value(depth + 1); if (!r) return null; v.push(r.v); ws(true); if (s[i] === ",") { i++; continue; } if (s[i] === "]") { i++; return { v }; } return null; }
    }
    if (c === "{") {
      i++; const v = {};
      for (;;) { ws(true); if (s[i] === "}") { i++; return { v }; } const k = key(); if (!k || s[i] !== "=") return null; i++; const r = value(depth + 1); if (!r) return null; put(v, k, r.v); ws(true); if (s[i] === ",") { i++; continue; } if (s[i] === "}") { i++; return { v }; } return null; }
    }
    const m = /^(true|false|[+-]?\d[\d_]*(?:\.\d+)?)(?=[\s,\]}#]|$)/.exec(s.slice(i, i + 64));
    if (!m) return null;
    i += m[0].length; return { v: m[1] === "true" ? true : m[1] === "false" ? false : Number(m[1].replace(/_/g, "")) };
  }
  const mark = (p) => { if (p[0] !== "mcp_servers") return; if (p.length >= 2) bad.add(p[1]); else partial = true; };
  while (i < n) {
    ws(true); if (i >= n) break;
    if (s[i] === "[") {
      const arr = s[i + 1] === "["; i += arr ? 2 : 1;
      const p = key();
      if (!p || s[i] !== "]") { skipTable = true; table = ["?"]; partial = true; rest(); continue; }      // a header that cannot be read: what follows belongs to no table we know
      eol(); table = p; skipTable = arr || p[0] !== "mcp_servers";
      if (arr && p[0] === "mcp_servers") partial = true;
      if (!skipTable && p.length >= 2 && !isObj(at(tree, p))) put(tree, p, {});
      continue;
    }
    if (skipTable) { rest(); continue; }                                                              // another tool's table: not looked at
    const k = key();
    if (!k || s[i] !== "=") { mark(table); rest(); continue; }
    i++;
    const full = table.concat(k);
    if (full[0] !== "mcp_servers") {                                                                 // a top-level key that is not ours: stepped over, not kept
      const r = value(); if (!r) rest(); continue;
    }
    const r = value(); let ok = !!r;
    if (ok) { ws(false); if (i < n && s[i] !== "\n" && s[i] !== "\r") ok = false; }
    if (!ok) { mark(full); rest(); continue; }
    put(tree, full, r.v);
  }
  const tables = isObj(tree.mcp_servers) ? tree.mcp_servers : {};
  for (const [name, t] of Object.entries(tables)) if (!isObj(t)) bad.add(name);
  return { tables, bad, partial };
}
const strMap = (o) => isObj(o) && Object.values(o).every((v) => typeof v === "string");
const strList = (a) => Array.isArray(a) && a.every((v) => typeof v === "string");
const CODEX_IGNORED = new Set(["enabled", "required", "startup_timeout_sec", "startup_timeout_ms", "tool_timeout_sec", "enabled_tools", "disabled_tools"]);
/** One Codex server table in Byx's own shape (the shape of Claude Code's .mcp.json), or null when it holds something this reader does not understand. */
function codexDef(t) {
  if (!isObj(t)) return null;
  const known = new Set(["command", "args", "env", "env_vars", "url", "bearer_token_env_var", "http_headers", "env_http_headers"]);
  for (const k of Object.keys(t)) if (!known.has(k) && !CODEX_IGNORED.has(k)) return null;
  if (typeof t.command === "string" && t.command && t.url === undefined) {
    if (t.args !== undefined && !strList(t.args)) return null;
    if (t.env !== undefined && !strMap(t.env)) return null;
    if (t.env_vars !== undefined && !strList(t.env_vars)) return null;
    if (t.bearer_token_env_var !== undefined || t.http_headers !== undefined || t.env_http_headers !== undefined) return null;
    const env = { ...(t.env || {}) };
    for (const v of t.env_vars || []) { if (!ENV_NAME.test(v)) return null; if (!own(env, v)) env[v] = ref(v); }      // forwarded from the environment: a reference already
    return { command: t.command, args: t.args || [], ...(Object.keys(env).length ? { env } : {}) };
  }
  if (typeof t.url === "string" && t.url && t.command === undefined) {
    if (t.args !== undefined || t.env !== undefined || t.env_vars !== undefined) return null;
    if (t.http_headers !== undefined && !strMap(t.http_headers)) return null;
    if (t.env_http_headers !== undefined && !strMap(t.env_http_headers)) return null;
    const headers = { ...(t.http_headers || {}) };
    for (const [h, v] of Object.entries(t.env_http_headers || {})) { if (!ENV_NAME.test(v)) return null; headers[h] = ref(v); }
    if (t.bearer_token_env_var !== undefined) { if (typeof t.bearer_token_env_var !== "string" || !ENV_NAME.test(t.bearer_token_env_var)) return null; headers.Authorization = "Bearer " + ref(t.bearer_token_env_var); }
    return { url: t.url, ...(Object.keys(headers).length ? { headers } : {}) };
  }
  return null;
}
// TOML text for a -c override: a JSON string is a valid TOML basic string (DEL is the one character JSON leaves raw and TOML refuses)
const tstr = (v) => JSON.stringify(String(v)).replace(/\u007f/g, "\\u007F");
const tkey = (k) => (/^[A-Za-z0-9_-]+$/.test(k) ? k : tstr(k));


function createSetupMcp({ home, dataDir, accounts = () => [], mcpFile, projects = () => [], termsDir, env = {}, consent, chatEnvNames = () => [], log = () => {}, audit = () => {}, now = () => Date.now() } = {}) {
  if (!home || !dataDir) throw new Error("createSetupMcp needs home and dataDir");      // never a guess at the real home folder
  const stateFile = path.join(dataDir, "setup", "mcp.json");
  const byxFile = () => String(typeof mcpFile === "function" ? mcpFile() : mcpFile || "");
  // the consent contract (duplicated on purpose in the four setup modules): granted only when <data>/setup/consent.json parses and says granted: true
  const allowed = typeof consent === "function" ? consent : () => { try { return JSON.parse(fs.readFileSync(path.join(dataDir, "setup", "consent.json"), "utf8")).granted === true; } catch { return false; } };
  const granted = () => { try { return allowed() === true; } catch { return false; } };
  const record = (what, who) => { try { audit({ kind: "setup", what, who: who || "" }); } catch { /* the audit tap must never break a change */ } };
  const list = (fn) => { try { const v = fn(); return Array.isArray(v) ? v : []; } catch { return []; } };

  // ---- state
  const blank = () => ({ v: 1, only: null, onlySetBy: null, approved: {}, ops: [] });
  // A state file that is there but cannot be read is NOT a blank one: it is kept beside the new one (mcp.json.broken), logged, and the view says so (stateLost)
  // until the person sets the setting again. The setting, the history and the approvals in it are not guessed.
  function lost(why) {
    const s = blank(); s.lostAt = now();
    let aside = false; try { fs.renameSync(stateFile, stateFile + ".broken"); aside = true; } catch { try { fs.copyFileSync(stateFile, stateFile + ".broken"); aside = true; } catch { /* said below */ } }
    log("setup mcp: the MCP setup state could not be read (" + why + "), so Use only Byx's MCP servers, the history and the project approvals start again" + (aside ? "; the old file is kept as mcp.json.broken" : "; the old file could not be kept aside"));
    if (aside) { try { save(s); } catch { /* the next change saves it */ } }
    return s;
  }
  function load() {
    let text; try { text = fs.readFileSync(stateFile, "utf8"); } catch (e) { if (e && e.code === "ENOENT") return blank(); return lost((e && e.code) || "unreadable"); }
    let j; try { j = JSON.parse(text); } catch { j = null; }
    if (!isObj(j)) return lost("not valid JSON");
    const s = blank();
    if (typeof j.lostAt === "number") s.lostAt = j.lostAt;
    s.only = j.only === true ? true : j.only === false ? false : null;
    s.onlySetBy = j.onlySetBy === "adopt" || j.onlySetBy === "you" ? j.onlySetBy : null;
    if (isObj(j.approved)) for (const [k, m] of Object.entries(j.approved)) { if (!/^[0-9a-f]{12}$/.test(k) || !isObj(m)) continue; s.approved[k] = {}; for (const [n, h] of Object.entries(m)) if (!UNSAFE_KEY.has(n) && typeof h === "string" && /^[0-9A-F]{64}$/.test(h)) s.approved[k][n] = h; }
    if (Array.isArray(j.ops)) s.ops = j.ops.filter((o) => isObj(o) && typeof o.id === "string" && Array.isArray(o.entries)).slice(-MAX_OPS);
    return s;
  }
  const save = (s) => writeSecretFile(stateFile, JSON.stringify(s, null, 2) + "\n");

  // ---- Byx's one MCP file
  function readByx() {
    const f = byxFile(); if (!f) throw fail(500, "internal", "internal error");
    let text;
    try { text = fs.readFileSync(f, "utf8"); } catch (e) { if (e && e.code === "ENOENT") return { f, j: { mcpServers: {} }, indent: 2, crlf: false }; log("setup mcp: Byx's MCP file could not be read: " + (e && e.code)); throw fail(500, "internal", "internal error"); }
    let j; try { j = JSON.parse(text.replace(/^\uFEFF/, "")); } catch { j = null; }
    if (!isObj(j) || (j.mcpServers !== undefined && !isObj(j.mcpServers))) throw fail(400, "bad", "Byx's MCP file is not valid JSON. Fix it first, then try again.");
    if (!j.mcpServers) j.mcpServers = {};
    const m = /\n([ \t]+)"/.exec(text);
    return { f, j, indent: m ? m[1] : 2, crlf: text.includes("\r\n") };
  }
  // in place (open, truncate, write), in the file's own indentation: a link to this file stays a link
  function writeByx(r) {
    let out = JSON.stringify(r.j, null, r.indent) + "\n"; if (r.crlf) out = out.replace(/\n/g, "\r\n");
    // a file or folder this makes is the owner's alone (server/secure-file.js); one that is already there keeps what it has, and a link stays a link
    try {
      const dir = path.dirname(r.f);
      if (!fs.existsSync(dir)) { fs.mkdirSync(dir, { recursive: true }); try { lockDownDir(dir); } catch (e) { log("setup mcp: the new folder of Byx's MCP file could not be made owner-only: " + ((e && e.code) || "error")); } }
      let there = true; try { fs.lstatSync(r.f); } catch { there = false; }
      if (!there) createLockedFile(r.f);                                                                  // fails closed: no file with wider permissions is filled
      fs.writeFileSync(r.f, out);
    }
    catch (e) { log("setup mcp: Byx's MCP file could not be written: " + (e && e.code)); throw fail(500, "internal", "Byx's MCP file could not be written, so nothing was changed."); }
  }

  // ---- reading ONE server from an account's own config (only with consent; the named keys and nothing else)
  const account = (id) => (typeof id === "string" ? list(accounts).find((a) => a && a.id === id) : null) || null;
  function claudeFiles(a) {
    const out = []; if (!a.folder) return out;
    // the default login with no folder of its own keeps .claude.json in the home folder (src/accounts/detect.ts claudeFile)
    if (sameDir(a.folder, path.join(home, ".claude"))) out.push(path.join(home, ".claude.json"));
    out.push(path.join(a.folder, ".claude.json"));
    return out;
  }
  function readClaude(a) {
    for (const f of claudeFiles(a)) {
      try { const st = fs.statSync(f); if (!st.isFile() || st.size > MAX_CLAUDE) continue; const j = JSON.parse(fs.readFileSync(f, "utf8").replace(/^\uFEFF/, "")); if (isObj(j)) return { mcpServers: isObj(j.mcpServers) ? j.mcpServers : {}, projects: isObj(j.projects) ? j.projects : {} }; }
      catch (e) { if (!e || e.code !== "ENOENT") log("setup mcp: an account's settings file could not be read (" + a.id + ")"); }
    }
    return null;
  }
  function readCodex(a) {
    if (!a.folder) return null;
    const f = path.join(a.folder, "config.toml");
    try { const st = fs.statSync(f); if (!st.isFile() || st.size > MAX_TOML) return null; return readToml(fs.readFileSync(f, "utf8")); }
    catch (e) { if (e && e.code === "ENOENT") return readToml(""); log("setup mcp: an account's config.toml could not be read (" + a.id + ")"); return null; }      // no file: no servers of its own
  }
  const projectByName = (name) => (typeof name === "string" ? list(projects).find((p) => p && p.name === name && typeof p.path === "string") : null) || null;
  /** -> the definition as the account has it (values and all: it never leaves this module). Throws 404 / 400 with a fixed sentence. */
  function accountServer(a, name, scope, project) {
    const gone = () => fail(404, "missing", "That server is not in this account's settings any more. Scan again.");
    if (a.kind === "codex") {
      if (scope !== "user") throw fail(400, "bad", "A Codex account has no project servers.");
      const t = readCodex(a); if (!t || !own(t.tables, name)) throw gone();
      const def = t.bad.has(name) ? null : codexDef(t.tables[name]);
      if (!def) throw fail(400, "unreadable", "Not adopted: Byx could not read this server's settings. Add this one by hand.");
      return def;
    }
    const j = readClaude(a); if (!j) throw gone();
    let set = j.mcpServers;
    if (scope === "project") {
      const keys = Object.keys(j.projects), p = projectByName(project);
      let hit = p ? keys.filter((k) => normPath(k) === normPath(p.path)) : [];
      if (!hit.length) hit = keys.filter((k) => path.posix.basename(normPath(k)) === PLAT.pathKey(String(project)));      // a folder Claude Code knows that is not a Byx project: by its name, when exactly one has it
      if (hit.length !== 1) throw fail(404, "missing", "That project is not in this account's settings any more. Scan again.");
      set = isObj(j.projects[hit[0]]) && isObj(j.projects[hit[0]].mcpServers) ? j.projects[hit[0]].mcpServers : {};
    }
    if (!own(set, name) || !isObj(set[name])) throw gone();
    return set[name];
  }

  // ---- adopt
  function plan(e, byx, single) {
    if (!isObj(e) || typeof e.account !== "string" || typeof e.name !== "string" || !e.name || e.name.length > 200) throw fail(400, "bad", "bad request: an account and a server name are needed");
    const scope = e.scope === "project" ? "project" : e.scope === undefined || e.scope === "user" ? "user" : null;
    if (!scope || (scope === "project" && (typeof e.project !== "string" || !e.project || e.project.length > 300))) throw fail(400, "bad", "bad request: scope must be user or project, and project needs the project's name");
    const a = account(e.account); if (!a || (a.kind !== "claude" && a.kind !== "codex")) throw fail(400, "bad", "That is not a Claude Code or Codex account in Byx.");
    const target = e.as === undefined ? e.name : e.as;
    if (typeof target !== "string" || !MCPS.NAME.test(target) || UNSAFE_KEY.has(target)) throw fail(400, "bad", e.as === undefined ? "Not adopted: this server's name has characters Byx's file does not take. Adopt it under another name." : "bad request: that name cannot be used");
    const p = MCPS.adoptable(accountServer(a, e.name, scope, e.project));      // the adopt rule (server/mcp.js): stricter than the Library's portable
    if (p.problem) throw fail(400, p.code || "bad", "Not adopted: " + p.problem);
    const def = MCPS.toClaude(p.def); if (!def) throw fail(400, "unreadable", "Not adopted: this server has no command and no url.");
    const hash = defHash(def), entry = { name: target, hash, from: a.id, scope, ...(scope === "project" ? { project: e.project } : {}) };
    if (own(byx.j.mcpServers, target)) {
      if (defHash(byx.j.mcpServers[target]) === hash) return { outcome: "already", entry, def };
      if (!single) return { outcome: "skipped", entry, def };
      const as = [target + "-" + a.id, ...Array.from({ length: 19 }, (_, k) => target + "-" + a.id + "-" + (k + 2))].find((x) => MCPS.NAME.test(x) && !own(byx.j.mcpServers, x)) || "";
      throw fail(409, "exists", "Byx already has a server with this name and other settings. Adopt this one under another name to keep both.", { as });
    }
    return { outcome: "adopted", entry, def };
  }
  /** entries: [{ account, name, scope, project?, as? }]. One journal op for all of them. Throws (status, code) for a single entry; a list answers per entry. */
  function adopt(entries, who) {
    if (!granted()) throw fail(403, "consent", "Allow Byx to scan your setup first.");
    if (!Array.isArray(entries) || !entries.length || entries.length > MAX_ENTRIES) throw fail(400, "bad", "bad request: between 1 and " + MAX_ENTRIES + " entries");
    const single = entries.length === 1, byx = readByx(), was = JSON.stringify(byx.j), result = [], problems = [], made = [];
    for (const e of entries) {
      let r; try { r = plan(e, byx, single); } catch (x) { if (single || !x || !x.status) throw x; problems.push({ account: String((e && e.account) || "").slice(0, 80), name: String((e && e.name) || "").slice(0, 200), error: x.message, code: x.code }); continue; }
      if (r.outcome === "adopted") { byx.j.mcpServers[r.entry.name] = r.def; made.push(r.entry); }
      result.push({ account: r.entry.from, name: r.entry.name, outcome: r.outcome, needsEnv: r.outcome === "skipped" ? [] : MCPS.envRefs(r.def) });
    }
    const s = load(); let op = null, turnedOn = false;
    if (made.length) {
      writeByx(byx);
      if (s.only === null) { s.only = true; s.onlySetBy = "adopt"; turnedOn = true; }
      op = "m" + now().toString(36) + crypto.randomBytes(3).toString("hex");
      s.ops.push({ id: op, type: "adopt", at: now(), who: who || "", entries: made, status: "done", ...(turnedOn ? { turnedOn: true } : {}) }); s.ops = s.ops.slice(-MAX_OPS);
      // without the journal there is no Undo and the setting is not on: Byx's file is put back as it was and the adopt is refused, never answered as done
      try { save(s); } catch (e) {
        log("setup mcp: the journal could not be saved, so the adopt was taken back: " + ((e && e.code) || "error"));
        try { writeByx({ ...byx, j: JSON.parse(was) }); } catch { log("setup mcp: Byx's MCP file could not be put back after a failed adopt"); }
        throw fail(500, "internal", "The change could not be saved, so nothing was adopted.");
      }
      record(made.length === 1 ? "Adopted the MCP server " + made[0].name + " from the account " + made[0].from + (turnedOn ? " and turned on Use only Byx's MCP servers" : "") : "Adopted " + made.length + " MCP servers" + (turnedOn ? " and turned on Use only Byx's MCP servers" : ""), who);
      log("setup mcp: adopted " + made.map((m) => m.name + " from " + m.from).join(", "));
    }
    return { op, result, problems, needsEnv: [...new Set(result.flatMap((r) => r.needsEnv))], only: s.only, onlySetBy: s.onlySetBy, turnedOn };
  }

  function undo(id, who) {
    const s = load(), op = typeof id === "string" ? s.ops.find((o) => o.id === id) : null;
    if (!op) throw fail(404, "missing", "That change is not in the history.");
    if (op.status !== "done") throw fail(409, "stale", "That change was already undone.");
    const byx = readByx(), removed = [], kept = [];
    for (const e of [...op.entries].reverse()) {
      if (!own(byx.j.mcpServers, e.name)) { removed.push(e.name); continue; }                     // already gone: nothing to take back
      if (defHash(byx.j.mcpServers[e.name]) !== e.hash) { kept.push(e.name); continue; }          // changed since: it is the person's now
      delete byx.j.mcpServers[e.name]; removed.push(e.name);
    }
    if (kept.length && kept.length === op.entries.length) throw fail(409, "stale", kept.length === 1 ? "This server was changed after it was adopted, so it was kept." : "These servers were changed after they were adopted, so they were kept.");
    writeByx(byx);
    op.status = "undone"; op.undoneAt = now(); if (kept.length) op.kept = kept;
    let turnedOff = false;
    if (op.turnedOn && s.onlySetBy === "adopt" && s.only === true) { s.only = null; s.onlySetBy = null; turnedOff = true; }      // the adopt that turned the setting on is taken back whole
    save(s);
    record("Undid the adopt of " + (removed.length === 1 ? "the MCP server " + removed[0] : removed.length + " MCP servers") + (kept.length ? " (" + kept.length + " kept: changed since)" : ""), who);
    return { undone: id, removed, kept, only: s.only, onlySetBy: s.onlySetBy, turnedOff };
  }

  function setOnly(on, who) {
    if (typeof on !== "boolean") throw fail(400, "bad", "bad request: on must be true or false");
    const s = load(); s.only = on; s.onlySetBy = "you"; delete s.lostAt; save(s);
    record(on ? "Turned on Use only Byx's MCP servers" : "Turned off Use only Byx's MCP servers", who);
    return { only: s.only, onlySetBy: s.onlySetBy };
  }

  // ---- project servers: listed for every Byx project, used in a chat only once approved, pinned to the definition's hash
  const projKey = (dir) => sha(PLAT.pathKey(projectRoot(dir))).slice(0, 12).toLowerCase();      // every worktree of a repo shares its repo's key
  // a command line that holds a secret (typed into Byx's file by hand, or in a project's .mcp.json) is shown as its command and nothing after it
  // Default-deny (server/mcp.js safeHint): a word of the command line is shown only when it is clearly harmless, so a plain password typed there is dots too.
  const hintOf = (name, def) => (isObj(def) && !def.url && MCPS.secretPlace(def) ? String(MCPS.argvShown(MCPS.argvOf(def).slice(0, 1))[0] || "").slice(0, 60) + " •••" : MCPS.safeHint(def));
  function projectRows(s) {
    const out = [], seen = new Set(), have = envNames({});
    for (const p of list(projects).slice(0, MAX_PROJECTS)) {
      if (!p || typeof p.path !== "string" || typeof p.name !== "string") continue;
      let key, found; try { key = projKey(p.path); found = MCPS.projectServers(p.path).servers; } catch { continue; }
      for (const e of found) {
        if (seen.has(key + "\0" + e.name)) continue; seen.add(key + "\0" + e.name);
        const hash = defHash(e.def), was = own(s.approved[key], e.name) ? s.approved[key][e.name] : "";
        // missingEnv: the variables it names that this machine does not have. An approved server with one missing is left out of a chat, so the row says so (why).
        const missing = MCPS.envRefs(e.def, { required: true }).filter((r) => !have.has(r));
        out.push({ project: p.name, name: e.name, hint: hintOf(e.name, e.def), transport: e.def.url ? "http" : "stdio", valid: !!MCPS.toClaude(e.def), hash, approved: was === hash, changed: !!was && was !== hash, missingEnv: missing,
          why: missing.length ? "needs " + missing.join(", ") + ": until it is set, chats start without this server" : "" });
      }
    }
    return out;
  }
  function approve(project, name, on, who, hash) {
    if (typeof project !== "string" || typeof name !== "string" || !name || typeof on !== "boolean" || UNSAFE_KEY.has(name)) throw fail(400, "bad", "bad request: a project, a server name and on are needed");
    const p = projectByName(project); if (!p) throw fail(404, "missing", "That project is not in Byx any more.");
    const e = MCPS.projectServers(p.path).servers.find((x) => x.name === name);
    const s = load(), key = projKey(p.path);
    if (on) {
      if (!e) throw fail(404, "missing", "That server is not in the project's .mcp.json any more.");
      if (!MCPS.toClaude(e.def)) throw fail(400, "bad", "This server has no command and no url, so it cannot be used.");
      const h = defHash(e.def);
      if (hash !== undefined && hash !== h) throw fail(409, "stale", "This server changed since you looked at it. Look again, then allow it.", { current: h });
      if (!own(s.approved, key)) s.approved[key] = {};
      s.approved[key][name] = h;
    } else if (own(s.approved, key)) { delete s.approved[key][name]; if (!Object.keys(s.approved[key]).length) delete s.approved[key]; }
    save(s);
    record((on ? "Allowed the project server " : "Stopped using the project server ") + name + " of " + project + " in Byx chats", who);
    return { project: projectRows(s) };
  }

  // ---- what a chat gets
  const envNames = (c) => { const have = new Set(Object.keys(env).filter((k) => env[k])); try { for (const n of chatEnvNames(c || {}) || []) have.add(n); } catch { /* the chat then gets what this machine has */ } return have; };
  const plain = (def) => !!def && !(def.env && Object.keys(def.env).length) && !(def.headers && Object.keys(def.headers).length) && !def.headersHelper && !MCPS.envRefs(def).length && !MCPS.secretPlace(def);      // a secret in the command line or the url is never put on Codex's own command line
  /** Byx's servers and the approved project ones for a chat in cwd: name -> { def (Claude Code's shape), raw } (the project wins a name). */
  function serversFor(s, cwd) {
    const out = new Map();
    for (const [name, def] of Object.entries(MCPS.readServers(byxFile()))) { const c = MCPS.toClaude(def); if (c && !UNSAFE_KEY.has(name)) out.set(name, { def: c, raw: def }); }
    if (cwd) {
      let key = "", found = []; try { key = projKey(cwd); found = MCPS.projectServers(cwd).servers; } catch { /* no project servers then */ }
      const ok = own(s.approved, key) ? s.approved[key] : null;
      for (const e of found) { if (!ok || !own(ok, e.name) || ok[e.name] !== defHash(e.def)) continue; const c = MCPS.toClaude(e.def); if (c && !UNSAFE_KEY.has(e.name)) out.set(e.name, { def: c, raw: e.def }); }
    }
    return out;
  }
  // A server that "Use only Byx's MCP servers" keeps out of one chat is always said: one log line per server with the reason (names only, never a value).
  const leftOut = (c, name, why) => log("setup mcp: the server " + String(name).slice(0, 60) + " is left out of the " + (c.kind === "codex" ? "Codex" : "Claude Code") + " chat " + String(c.id || "").slice(0, 80) + ": " + why);
  /** Why Codex is not given a server on its command line: "" when it is. name: Codex takes letters, digits, _ and - only; sse: Codex has no such transport;
   *  secret: it has variables, headers or a secret, and none of those may go on a command line. */
  const codexUnfit = (name, raw, def) => (!CODEX_NAME.test(name) ? "name" : def && def.type === "sse" ? "sse" : !plain(raw) ? "secret" : "");
  const UNFIT = { name: "its name has characters Codex does not take", sse: "Codex cannot use an SSE server", secret: "it needs a variable, a header or a secret, and Codex is not given those on its command line" };
  /** One Byx server against an account's own config.toml (readCodex): "" (the account has no such name), "same" (it says the very same thing), "empty" (a table with
   *  no command and no url under that name) or "clash" (the same name with other settings: Codex would merge the two tables key by key, so neither is used). */
  function codexClash(mine, name, def) {
    if (!mine || !own(mine.tables, name)) return "";
    const t = mine.tables[name], real = mine.bad.has(name) || (isObj(t) && (typeof t.command === "string" || typeof t.url === "string"));
    if (!real) return "empty";
    const theirs = !mine.bad.has(name) && isObj(t) && Object.keys(t).every((k) => ["command", "args", "url", "enabled"].includes(k)) ? codexDef(t) : null;
    const { enabled, ...d } = def || {};
    return theirs && canon(MCPS.toClaude(theirs)) === canon(d) ? "same" : "clash";
  }
  const CLASH = { clash: "the account has a server of this name with other settings, so neither is used: rename one of them", empty: "the account's config.toml has an unfinished entry of this name" };
  function claudeFlags(s, c) {
    const have = envNames(c), mcpServers = {};
    for (const [name, x] of serversFor(s, c.cwd)) {
      const missing = MCPS.envRefs(x.raw, { required: true }).filter((r) => !have.has(r));      // a reference with a default needs nothing set
      if (missing.length) { leftOut(c, name, "it needs " + missing.join(", ") + ", which this chat does not have"); continue; }
      mcpServers[name] = x.def;
    }
    const id = CHAT_ID.test(String(c.id || "")) ? String(c.id) : "chat";
    try {
      if (!termsDir) throw new Error("no folder for the chat's file");
      const f = path.join(termsDir, id + ".byx.mcp.json");
      writeSecretFile(f, JSON.stringify({ mcpServers }));                                                 // owner-only, and renamed into place: a link left at this name is replaced, never written through
      return ["--strict-mcp-config", "--mcp-config", f];
    } catch (e) { log("setup mcp: the chat's server file could not be written, so this chat starts with no servers of Byx's: " + ((e && e.code) || (e && e.message))); return ["--strict-mcp-config"]; }      // strict still holds: the setting is on
  }
  function codexFlags(s, c) {
    const give = new Map(), off = [], parts = [];
    const unfit = [];
    for (const [name, x] of serversFor(s, c.cwd)) { const why = codexUnfit(name, x.raw, x.def); if (why) unfit.push([name, UNFIT[why]]); else give.set(name, { ...x.def }); }
    const a = c.account ? account(c.account) : null, codex = !!a && a.kind === "codex";
    // Without the names of the account's own servers nothing can be turned off, and a name both have could stop Codex from starting (it merges the two tables).
    // So with the scan not allowed, or a config.toml that cannot be read, the chat gets what it got before the setting (null), and the view says so (codexNeedsScan).
    if (codex && !granted()) { log("setup mcp: the scan is not allowed, so a Codex chat keeps the account's own MCP servers (" + c.account + ")"); return null; }
    const mine = codex ? readCodex(a) : null;
    if (codex && !mine) { log("setup mcp: an account's config.toml could not be read, so this Codex chat keeps the account's own MCP servers (" + c.account + ")"); return null; }
    for (const [name, why] of unfit) leftOut(c, name, why);      // said only for a chat that really gets the override (not when it keeps the account's own, above)
    if (mine) for (const name of Object.keys(mine.tables)) {
      const had = give.has(name), fit = codexClash(mine, name, had ? give.get(name) : null);
      if (fit === "empty") { give.delete(name); if (had) leftOut(c, name, CLASH.empty); continue; }      // a table with no command and no url: turning it off would name a server Codex does not have
      if (had) {
        // a name both have: Codex would merge the two tables key by key, so Byx's is given only when the account's says the very same thing
        if (fit === "same") { give.get(name).enabled = true; continue; }
        give.delete(name); leftOut(c, name, CLASH.clash);
      }
      off.push(name);
    }
    for (const [name, d] of give) parts.push(tkey(name) + "={" + (d.type === "stdio" ? "command=" + tstr(d.command) + ",args=[" + d.args.map(tstr).join(",") + "]" : "url=" + tstr(d.url)) + (d.enabled ? ",enabled=true" : "") + "}");
    for (const name of off) parts.push(tkey(name) + "={enabled=false}");
    if (mine && mine.partial) log("setup mcp: an account's config.toml has MCP servers in a form Byx cannot name, so they stay on in this chat (" + c.account + ")");
    return ["-c", "mcp_servers={" + parts.join(",") + "}"];
  }
  /** The launch flags for a chat while "Use only Byx's MCP servers" is on; null while it is off or for a tool it does not cover. Never throws. */
  function chatFlags(c) {
    if (!isObj(c) || (c.kind !== "claude" && c.kind !== "codex")) return null;
    let s; try { s = load(); } catch (e) { log("setup mcp: the MCP setup state could not be read: " + ((e && e.code) || "error")); return null; }
    if (s.only !== true) return null;
    // the setting is on from here: a failure stays strict for Claude Code (no servers at all), it never opens up
    try { return c.kind === "claude" ? claudeFlags(s, c) : codexFlags(s, c); }
    catch (e) { log("setup mcp: the chat's MCP flags could not be built: " + String((e && e.message) || e).slice(0, 200)); return c.kind === "claude" ? ["--strict-mcp-config"] : null; }
  }

  // ---- what the page reads
  const what = (o) => (o.entries.length === 1 ? "Adopted " + o.entries[0].name + " from " + o.entries[0].from : "Adopted " + o.entries.length + " MCP servers");
  const history = (s) => [...s.ops].reverse().map((o) => ({ op: o.id, type: o.type, at: o.at, who: o.who || "", what: what(o), items: o.entries.map((e) => "mcp:" + e.name), status: o.status, undoable: o.status === "done", why: o.status === "done" ? "" : "undone" }));
  function serverRows() {
    const have = envNames({}), out = [];
    const codexAccounts = granted() ? list(accounts).filter((a) => a && a.kind === "codex" && a.folder).map((a) => [a, readCodex(a)]).filter(([, mine]) => mine) : [];
    for (const [name, def] of Object.entries(MCPS.readServers(byxFile()))) {
      const row = MCPS.describe(name, def, env), c = MCPS.toClaude(def), missing = MCPS.envRefs(def, { required: true }).filter((r) => !have.has(r));
      const unfit = c ? codexUnfit(name, def, c) : "secret", codex = !!c && !unfit;
      // codexOff: the Codex accounts whose chats do not get this server although Codex could take it, each with the reason (the account's own config.toml has the
      // name with other settings). Read only while the scan is allowed, as chatFlags does.
      const codexOff = codex ? codexAccounts.map(([a, mine]) => { const fit = codexClash(mine, name, c); return CLASH[fit] ? { account: a.id, why: CLASH[fit] } : null; }).filter(Boolean) : [];
      const codexWhy = !c ? "" : unfit === "name" ? "Codex is not given this server: its name has characters Codex does not take. Add it in Codex itself under another name"
        : unfit === "sse" ? "Codex is not given this server: Codex cannot use an SSE server"
        : unfit ? "Codex is not given a server that needs a secret: add it in Codex itself"
        : codexOff.length ? "Codex chats of " + codexOff.map((x) => x.account).join(", ") + " do not get this server: " + codexOff[0].why : "";
      out.push({ ...row, hint: hintOf(name, def), missingEnv: missing, claude: !!c && !missing.length, codex,
        why: !c ? "not a valid server" : missing.length ? "needs " + missing.join(", ") + ": add it under Credentials (load into the chat) or set it on this machine" : codexWhy, ...(codexOff.length ? { codexOff } : {}) });
    }
    return out;
  }
  // codexNeedsScan: Codex chats keep the account's own servers until the scan is allowed. stateLost: when the saved state could not be read and started again (null otherwise).
  function view() { const s = load(); return { only: s.only, onlySetBy: s.onlySetBy, codexNeedsScan: !granted(), stateLost: s.lostAt || null, file: byxFile(), servers: serverRows(), project: projectRows(s), history: history(s) }; }

  function routes(api, { readJson, sendJson, loginOf = () => "", deviceScope = () => "" }) {
    const P = "/api/v2/setup/mcp";
    api.get(P, (req, res) => {
      if (deviceScope(req) === "read") { const v = view(); return sendJson(res, 200, { ok: true, device: true, access: "read", counts: { servers: v.servers.length, project: v.project.length } }); }      // a Read only device: counts, no names, no paths
      return sendJson(res, 200, { ok: true, ...view() });
    });
    api.post(P, async (req, res) => {
      const m = await readJson(req, 65536) || {}, who = loginOf(req);
      try {
        if (m.op === "adopt") { const r = adopt([{ account: m.account, name: m.name, scope: m.scope, project: m.project, as: m.as }], who); return sendJson(res, 200, { ok: true, op: r.op, name: r.result[0].name, outcome: r.result[0].outcome, needsEnv: r.needsEnv, only: r.only, onlySetBy: r.onlySetBy, turnedOn: r.turnedOn, servers: serverRows() }); }
        if (m.op === "adopt-all") { const r = adopt(m.entries, who); return sendJson(res, 200, { ok: true, op: r.op, result: r.result, problems: r.problems, needsEnv: r.needsEnv, only: r.only, onlySetBy: r.onlySetBy, turnedOn: r.turnedOn, servers: serverRows() }); }
        if (m.op === "only") return sendJson(res, 200, { ok: true, ...setOnly(m.on, who) });
        if (m.op === "approve") return sendJson(res, 200, { ok: true, ...approve(m.project, m.name, m.on, who, m.hash) });
        if (m.op === "undo") { const r = undo(m.id, who); return sendJson(res, 200, { ok: true, ...r, servers: serverRows(), history: history(load()) }); }
        return sendJson(res, 400, { ok: false, error: "bad op: must be adopt, adopt-all, only, approve or undo", code: "bad" });
      } catch (e) {
        if (e && e.status && e.code) return sendJson(res, e.status, { ok: false, error: e.message, code: e.code, ...(e.as ? { as: e.as } : {}), ...(e.current ? { current: e.current } : {}) });
        log("setup mcp: " + String((e && e.message) || e).slice(0, 200)); return sendJson(res, 500, { ok: false, error: "internal error", code: "internal" });
      }
    });
    return api;
  }

  return { view, adopt, setOnly, approve, undo, chatFlags, routes };
}

module.exports = { createSetupMcp, readToml, codexDef, defHash };
