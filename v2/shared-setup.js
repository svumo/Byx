"use strict";
// Shared setup (Settings > Accounts > "Share my setup between accounts"): one set of instructions, skills and MCP servers for every account of Claude Code,
// GitHub Copilot and OpenAI Codex, so a second login is not a blank install.
//
//   Source of truth: one folder of yours (BYX_SHARED, default ~/.byx/shared): instructions.md, skills/, commands/, agents/ (and the MCP file, mcp.js, already one place).
//   Applied two ways, neither of which touches a login:
//     links   an account's folder gets a link, for a NAMED item only (CLAUDE.md / AGENTS.md / copilot-instructions.md, skills, commands, agents) when nothing is there yet.
//             A real file or folder, or a link you made yourself, is never replaced. Nothing inside a login folder is ever read, listed or copied: only lstat and readlink of those names.
//     flags   MCP servers are passed when a chat starts (claude --mcp-config, copilot --additional-mcp-config, codex -c mcp_servers...): nothing is written into any tool's folder.
//             Copilot and Codex only get a server that needs no secret (no env, no headers, no ${VAR}); Claude Code expands ${VAR} itself.
// No path ever comes from a request: every path is built here from the account table and the names below.
const fs = require("fs"), path = require("path");
const PLAT = require("../src/platform/index.ts");
const { isDesktop } = require("../src/profile.ts");      // the desktop profile's shared folder sits under its data folder (src/platform/dirs.ts)
const MCPS = require("../server/mcp");

const MAX_TEXT = 20000;
// item -> what it is called in each tool's folder, and where it comes from in the shared folder
const ITEMS = {
  instructions: { label: "Instructions", source: "instructions.md", dir: false, names: { claude: "CLAUDE.md", codex: "AGENTS.md", copilot: "copilot-instructions.md" } },
  skills: { label: "Skills", source: "skills", dir: true, names: { claude: "skills", codex: "skills", copilot: "skills" } },
  commands: { label: "Commands", source: "commands", dir: true, names: { claude: "commands" } },
  agents: { label: "Agents", source: "agents", dir: true, names: { claude: "agents" } },
  mcp: { label: "MCP servers", flags: true },
};
const KINDS = ["claude", "copilot", "codex"];
const DEFAULTS = { enabled: false, items: { instructions: true, skills: true, commands: true, agents: true, mcp: true } };

const bad = (m, code = "bad") => Object.assign(new Error(m), { code });
const same = (a, b) => PLAT.pathKey(String(a)) === PLAT.pathKey(String(b));
const exists = (p) => { try { fs.statSync(p); return true; } catch { return false; } };

function createSharedSetup({ file, dir, home = "", accounts = () => [], mcpFile = () => "", env = process.env, dataDir = "", audit = () => {}, log = () => {}, onChange = () => {} } = {}) {
  const sharedDir = () => dir || env.BYX_SHARED || (isDesktop(env) ? PLAT.defaultDirs(env).own.shared : path.join(home || require("os").homedir(), ".byx", "shared"));
  let state = { ...DEFAULTS, items: { ...DEFAULTS.items } };
  const load = () => { try { const j = JSON.parse(fs.readFileSync(file, "utf8")); state = { enabled: !!j.enabled, items: { ...DEFAULTS.items, ...Object.fromEntries(Object.keys(DEFAULTS.items).filter((k) => typeof (j.items || {})[k] === "boolean").map((k) => [k, j.items[k]])) } }; } catch { /* first run */ } };
  const save = () => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(state, null, 1)); };
  load();

  const rowsOf = () => accounts().filter((a) => a && KINDS.includes(a.kind) && a.folder);       // providers added in Settings (kind api) have nothing to share
  const src = (item) => path.join(sharedDir(), ITEMS[item].source);

  // The state of one name in one account folder. Only lstat and readlink.
  function stateOf(item, dest) {
    const s = src(item);
    let st; try { st = fs.lstatSync(dest); } catch (e) { return exists(s) ? "missing" : "no-source"; }
    if (!st.isSymbolicLink() && st.isFile() && st.nlink > 1) { try { const o = fs.statSync(s); if (o.ino && o.ino === st.ino && o.dev === st.dev) return "shared"; } catch { /* no source */ } }      // a hard link (what a file gets where Windows does not allow symbolic links)
    if (st.isSymbolicLink()) { try { return same(fs.realpathSync(dest), fs.realpathSync(s)) ? "shared" : "linked-other"; } catch { return exists(s) ? "broken" : "linked-other"; } }
    return "own";
  }

  function rowsFor(a) {
    const out = [];
    for (const [item, def] of Object.entries(ITEMS)) { if (def.flags || !def.names[a.kind] || !state.items[item]) continue; const name = def.names[a.kind]; out.push({ item, name, state: stateOf(item, path.join(a.folder, name)) }); }
    return out;
  }

  // ---- MCP: what each tool can be given
  const servers = () => MCPS.readServers(mcpFile());
  const plain = (def) => !!def && !(def.env && Object.keys(def.env).length) && !(def.headers && Object.keys(def.headers).length) && !def.headersHelper && !MCPS.envRefs(def).length;
  function mcpView() {
    const f = mcpFile(), all = MCPS.readServers(f), list = [];
    for (const [name, def] of Object.entries(all)) {
      const c = MCPS.toClaude(def), refs = MCPS.envRefs(def), missing = refs.filter((r) => !env[r]);
      const claude = !!c && !missing.length, ok = !!c && plain(def) && /^[A-Za-z0-9_-]{1,60}$/.test(name);
      list.push({ name, claude, copilot: ok, codex: ok, why: !c ? "not a valid server" : missing.length ? "needs " + missing.join(", ") + " on this PC" : !ok ? "has a secret in it, so Copilot and Codex are not given it: add it in the tool itself" : "" });
    }
    return { file: f, servers: list };
  }
  function mcpFlags(kind, id) {
    if (!state.enabled || !state.items.mcp || !KINDS.includes(kind)) return [];
    const all = servers(), names = Object.keys(all);
    if (!names.length) return [];
    const out = [];
    if (kind === "claude") {
      const mcpServers = {};
      for (const n of names) { const c = MCPS.toClaude(all[n]); if (c && !MCPS.envRefs(all[n]).some((r) => !env[r])) mcpServers[n] = c; }
      if (!Object.keys(mcpServers).length) return [];
      const f = path.join(dataDir || sharedDir(), (id || "shared") + ".shared.mcp.json"); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify({ mcpServers }));
      return ["--mcp-config", f];
    }
    const ok = names.filter((n) => /^[A-Za-z0-9_-]{1,60}$/.test(n) && MCPS.toClaude(all[n]) && plain(all[n]));
    if (!ok.length) return [];
    if (kind === "copilot") {
      const mcpServers = {};
      for (const n of ok) { const c = MCPS.toClaude(all[n]); mcpServers[n] = c.type === "stdio" ? { type: "local", command: c.command, args: c.args, tools: ["*"] } : { type: c.type === "sse" ? "sse" : "http", url: c.url, tools: ["*"] }; }
      const f = path.join(dataDir || sharedDir(), (id || "shared") + ".shared.copilot-mcp.json"); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify({ mcpServers }));
      return ["--additional-mcp-config", "@" + f];
    }
    for (const n of ok) {      // codex: -c overrides, TOML values (a JSON string is a valid TOML basic string, and a JSON array of strings a valid TOML array)
      const c = MCPS.toClaude(all[n]);
      if (c.type === "stdio") out.push("-c", "mcp_servers." + n + ".command=" + JSON.stringify(c.command), "-c", "mcp_servers." + n + ".args=" + JSON.stringify(c.args));
      else out.push("-c", "mcp_servers." + n + ".url=" + JSON.stringify(c.url));
    }
    return out;
  }

  // ---- the view
  function readText() { try { return fs.readFileSync(src("instructions"), "utf8").slice(0, MAX_TEXT); } catch { return ""; } }
  function countDir(p) { try { return fs.readdirSync(p, { withFileTypes: true }).filter((e) => !e.name.startsWith(".")).length; } catch { return 0; } }
  function view() {
    const sources = { instructions: exists(src("instructions")), skills: countDir(src("skills")), commands: countDir(src("commands")), agents: countDir(src("agents")) };
    return { enabled: state.enabled, items: { ...state.items }, dir: sharedDir(), sources, instructions: readText(),
      accounts: rowsOf().map((a) => ({ id: a.id, label: a.label || a.id, kind: a.kind, folder: a.folder, rows: state.enabled ? rowsFor(a) : [] })), mcp: mcpView() };
  }

  // ---- links
  // A folder gets a junction on Windows (no privilege needed) or a symbolic link. A file gets a symbolic link; where Windows refuses those (Developer Mode off) a hard link on the same drive,
  // which is the same file under two names. Nothing is ever copied: a copy would drift apart, and a hidden copy is worse than saying it did not work.
  function link(s, dest, isDir) {
    try { fs.symlinkSync(s, dest, isDir ? PLAT.dirLinkType : "file"); return null; }
    catch (e) {
      if (!isDir && (e.code === "EPERM" || e.code === "EACCES" || e.code === "UNKNOWN")) { try { fs.linkSync(s, dest); return null; } catch (e2) { if (e2.code === "EXDEV") return "this account is on another drive, so a file cannot be shared with it (turn on Windows Developer Mode and tick again)"; } }
      return e.code === "EPERM" || e.code === "EACCES" ? "Windows did not allow a link here (turn on Developer Mode, or run Byx as administrator once)" : String(e.message || e).slice(0, 160);
    }
  }
  /** Link every enabled item that is missing, in every account. -> { linked, kept, problems: [{ account, item, error }] } */
  function apply(who = "") {
    const res = { linked: 0, kept: 0, problems: [] };
    if (!state.enabled) return res;
    try { fs.mkdirSync(sharedDir(), { recursive: true }); } catch (e) { throw bad("could not make the shared folder: " + e.message, "failed"); }
    for (const a of rowsOf()) for (const [item, def] of Object.entries(ITEMS)) {
      if (def.flags || !def.names[a.kind] || !state.items[item]) continue;
      const dest = path.join(a.folder, def.names[a.kind]), st = stateOf(item, dest);
      if (st === "missing") {
        try { fs.mkdirSync(a.folder, { recursive: true }); } catch {}
        const err = link(src(item), dest, def.dir);
        if (err) res.problems.push({ account: a.id, item, error: err }); else { res.linked++; audit({ event: "shared_link", who, account: a.id, item, name: def.names[a.kind] }); }
      } else if (st === "own" || st === "linked-other" || st === "broken") res.kept++;
    }
    return res;
  }
  /** Remove only the links that point into the shared folder. Real files and links of your own are left. */
  function unlinkAll(who = "") {
    let removed = 0;
    for (const a of rowsOf()) for (const [item, def] of Object.entries(ITEMS)) {
      if (def.flags || !def.names[a.kind]) continue;
      const dest = path.join(a.folder, def.names[a.kind]);
      if (stateOf(item, dest) !== "shared") continue;
      try { try { fs.unlinkSync(dest); } catch { fs.rmdirSync(dest); } removed++; audit({ event: "shared_unlink", who, account: a.id, item, name: def.names[a.kind] }); } catch (e) { log("shared setup: could not unlink " + dest + ": " + e.message); }
    }
    return removed;
  }

  // ---- changes (every one answers with the new view and what it did)
  function set(m, who = "") {
    const wasOn = state.enabled;
    if (typeof m.enabled === "boolean") state.enabled = m.enabled;
    if (m.items && typeof m.items === "object") for (const k of Object.keys(DEFAULTS.items)) if (typeof m.items[k] === "boolean") state.items[k] = m.items[k];
    save(); audit({ event: "shared_set", who, enabled: state.enabled });
    let result = { linked: 0, kept: 0, problems: [], removed: 0 };
    if (state.enabled) result = { ...result, ...apply(who) }; else if (wasOn) result.removed = unlinkAll(who);
    onChange(); return { ...result, view: view() };
  }
  const recheck = (who = "") => { const r = apply(who); return { ...r, removed: 0, view: view() }; };
  function saveInstructions(text, who = "") {
    if (typeof text !== "string") throw bad("text is required");
    if (text.length > MAX_TEXT) throw bad("the instructions are over " + MAX_TEXT + " characters");
    fs.mkdirSync(sharedDir(), { recursive: true }); fs.writeFileSync(src("instructions"), text.replace(/\r\n/g, "\n"));
    audit({ event: "shared_instructions", who, chars: text.length });
    const r = state.enabled ? apply(who) : { linked: 0, kept: 0, problems: [] }; onChange(); return { ...r, removed: 0, view: view() };
  }
  /** Copy one account's own instruction file into the shared one (a click, never automatic). Refused when the shared one exists, unless overwrite. */
  function importInstructions(accountId, { overwrite = false } = {}, who = "") {
    const a = rowsOf().find((x) => x.id === accountId); if (!a) throw bad("no such account");
    const name = ITEMS.instructions.names[a.kind], from = path.join(a.folder, name);
    if (exists(src("instructions")) && !overwrite) throw bad("shared instructions already exist", "exists");
    let text; try { text = fs.readFileSync(from, "utf8"); } catch { throw bad(a.label + " has no " + name + " to copy", "missing"); }
    return saveInstructions(text.slice(0, MAX_TEXT), who);
  }

  return { view, set, recheck, saveInstructions, importInstructions, mcpFlags, state: () => ({ ...state, items: { ...state.items } }), dir: sharedDir, ITEMS };
}

module.exports = { createSharedSetup, ITEMS };
