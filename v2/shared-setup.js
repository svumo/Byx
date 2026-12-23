"use strict";
// Shared setup (Settings > Accounts > "Share my setup between accounts"): one set of instructions, skills and MCP servers for every account of Claude Code,
// GitHub Copilot and OpenAI Codex, so a second login is not a blank install.
//
//   Source of truth: one folder of yours (BYX_SHARED, default ~/.byx/shared): instructions.md, skills/, commands/, agents/ (and the MCP file, mcp.js, already one place).
//   Applied two ways, neither of which touches a login:
//     links   an account's folder gets a link, for a NAMED item only (CLAUDE.md / AGENTS.md / copilot-instructions.md, skills, commands, agents) when nothing is there yet.
//             A real file or folder, or a link you made yourself, is never replaced. Nothing inside a login folder is ever read, listed or copied: only lstat and readlink of those names.
//             The one exception is "Project memory" below, which is off until you turn it on.
//     flags   MCP servers are passed when a chat starts (claude --mcp-config, copilot --additional-mcp-config, codex -c mcp_servers...): nothing is written into any tool's folder.
//             Copilot and Codex only get a server that needs no secret (no env, no headers, no ${VAR}); Claude Code expands ${VAR} itself.
//   Project memory (Claude accounts only, off by default, also where shared setup is already on): Claude Code keeps what it learned about a project in
//     <login folder>/projects/<slug>/memory, so a second account knows nothing the first one learned. With this item on, that folder is a link to <memory store>/<slug>
//     (the Memory page's store, v2/claude-memory.js) in every Claude account. For this the NAMES in <login folder>/projects and in each memory folder are listed; a note's
//     content is read only by "Merge into shared", to compare and merge it. A memory folder with notes of its own is kept until you press that button, which moves the
//     notes into the store without losing one. An empty one is removed (rmdir, which cannot remove a folder with anything in it) and linked. Links are made when a chat
//     starts (for its project) and on a recheck (for projects that have notes somewhere). Turning it off removes the links; the notes stay in the store.
// No path ever comes from a request: every path is built here from the account table and the names below.
const fs = require("fs"), path = require("path");
const PLAT = require("../src/platform/index.ts");
const { isDesktop } = require("../src/profile.ts");      // the desktop profile's shared folder sits under its data folder (src/platform/dirs.ts)
const MCPS = require("../server/mcp");
const MEM = require("./claude-memory");
const { gitDirsOf } = require("../server/discover");

const MAX_TEXT = 20000;
// item -> what it is called in each tool's folder, and where it comes from in the shared folder
const ITEMS = {
  instructions: { label: "Instructions", source: "instructions.md", dir: false, names: { claude: "CLAUDE.md", codex: "AGENTS.md", copilot: "copilot-instructions.md" } },
  skills: { label: "Skills", source: "skills", dir: true, names: { claude: "skills", codex: "skills", copilot: "skills" } },
  commands: { label: "Commands", source: "commands", dir: true, names: { claude: "commands" } },
  agents: { label: "Agents", source: "agents", dir: true, names: { claude: "agents" } },
  mcp: { label: "MCP servers", flags: true },
  memory: { label: "Project memory", perProject: true, names: {} },      // Claude only: <folder>/projects/<slug>/memory -> <memory store>/<slug>, one link per project
};
const KINDS = ["claude", "copilot", "codex"];
const DEFAULTS = { enabled: false, items: { instructions: true, skills: true, commands: true, agents: true, mcp: true, memory: false } };      // memory: off unless the saved file says on

const bad = (m, code = "bad") => Object.assign(new Error(m), { code });
const same = (a, b) => PLAT.pathKey(String(a)) === PLAT.pathKey(String(b));
const exists = (p) => { try { fs.statSync(p); return true; } catch { return false; } };

// The folder Claude Code names a project after: the main checkout of the git repo `cwd` is in (a linked worktree's .git file names it), else `cwd` itself. Files only, no git run.
function projectRoot(cwd) {
  let d = path.resolve(String(cwd));
  for (let i = 0; i < 64; i++) {
    const g = gitDirsOf(d);
    if (g) return g.linked && path.basename(g.common) === ".git" ? path.dirname(g.common) : d;
    const up = path.dirname(d); if (up === d) break; d = up;
  }
  return path.resolve(String(cwd));
}

function createSharedSetup({ file, dir, home = "", accounts = () => [], mcpFile = () => "", memoryDir = "", memoryGit = true, tmpDir = require("os").tmpdir(), env = process.env, dataDir = "", audit = () => {}, log = () => {}, onChange = () => {} } = {}) {
  const sharedDir = () => dir || env.BYX_SHARED || (isDesktop(env) ? PLAT.defaultDirs(env).own.shared : path.join(home || require("os").homedir(), ".byx", "shared"));
  let state = { ...DEFAULTS, items: { ...DEFAULTS.items } };
  const load = () => { try { const j = JSON.parse(fs.readFileSync(file, "utf8")); state = { enabled: !!j.enabled, items: { ...DEFAULTS.items, ...Object.fromEntries(Object.keys(DEFAULTS.items).filter((k) => typeof (j.items || {})[k] === "boolean").map((k) => [k, j.items[k]])) } }; } catch { /* first run */ } };
  const save = () => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(state, null, 1)); };
  load();

  const rowsOf = () => accounts().filter((a) => a && KINDS.includes(a.kind) && a.folder);       // providers added in Settings (kind api) have nothing to share
  const src = (item) => path.join(sharedDir(), ITEMS[item].source);

  // The state of one name in one account folder (dest) against what it would link to (s). Only lstat and readlink.
  function stateOf(s, dest) {
    let st; try { st = fs.lstatSync(dest); } catch (e) { return exists(s) ? "missing" : "no-source"; }
    if (!st.isSymbolicLink() && st.isFile() && st.nlink > 1) { try { const o = fs.statSync(s); if (o.ino && o.ino === st.ino && o.dev === st.dev) return "shared"; } catch { /* no source */ } }      // a hard link (what a file gets where Windows does not allow symbolic links)
    if (st.isSymbolicLink()) { try { return same(fs.realpathSync(dest), fs.realpathSync(s)) ? "shared" : "linked-other"; } catch { return exists(s) ? "broken" : "linked-other"; } }
    return "own";
  }

  function rowsFor(a) {
    const out = [];
    for (const [item, def] of Object.entries(ITEMS)) { if (def.flags || !def.names[a.kind] || !state.items[item]) continue; const name = def.names[a.kind]; out.push({ item, name, state: stateOf(src(item), path.join(a.folder, name)) }); }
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
  function baseView() {
    const sources = { instructions: exists(src("instructions")), skills: countDir(src("skills")), commands: countDir(src("commands")), agents: countDir(src("agents")) };
    return { enabled: state.enabled, items: { ...state.items }, dir: sharedDir(), sources, instructions: readText(),
      accounts: rowsOf().map((a) => ({ id: a.id, label: a.label || a.id, kind: a.kind, folder: a.folder, rows: state.enabled ? rowsFor(a) : [] })), mcp: mcpView() };
  }
  function view() {
    const v = baseView(); if (!memOn()) return v;
    const counts = memCounts();
    return { ...v, memory: { available: memReady(), dir: store ? store.root : "" }, accounts: v.accounts.map((a) => (a.kind === "claude" ? { ...a, memory: counts[a.id] || { store: memReady(), shared: 0, own: 0, other: 0, missing: 0 } } : a)) };
  }

  // ---- Project memory (Claude accounts): <folder>/projects/<slug>/memory -> <memory store>/<slug>
  const store = memoryDir ? MEM.createClaudeMemoryStore({ dir: memoryDir, git: memoryGit, log }) : null;
  const memOn = () => state.enabled && !!state.items.memory;
  const memReady = () => !!store && store.available();
  const claudeRows = () => rowsOf().filter((a) => a.kind === "claude");
  const hubOf = (slug) => path.join(store.root, slug);
  const memDest = (a, slug) => path.join(a.folder, "projects", slug, "memory");
  const namesIn = (d) => { try { return fs.readdirSync(d); } catch { return []; } };
  const hasNotes = (d) => namesIn(d).some((n) => /\.md$/i.test(n));
  const realDir = (d) => { try { return fs.lstatSync(d).isDirectory(); } catch { return false; } };
  const there = (d) => { try { fs.lstatSync(d); return true; } catch { return false; } };
  const slugsOf = (a) => { try { return fs.readdirSync(path.join(a.folder, "projects"), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; } };
  const underTmp = (p) => [tmpDir, (() => { try { return fs.realpathSync(tmpDir); } catch { return tmpDir; } })()].some((t) => { const r = path.relative(PLAT.pathKey(path.resolve(t)), PLAT.pathKey(path.resolve(p))); return !r || (!r.startsWith("..") && !path.isAbsolute(r)); });
  // Every project folder of every Claude account: its state, and the slugs that have a note anywhere (in an account's own folder or in the store).
  function memScan() {
    const rows = [], noted = new Set(), ready = memReady();
    for (const a of claudeRows()) for (const slug of slugsOf(a)) {
      const dest = memDest(a, slug), ok = MEM.HUB.test(slug), st = !ok ? "bad" : ready ? stateOf(hubOf(slug), dest) : there(dest) ? "own" : "no-source";
      const full = st === "own" && namesIn(dest).length > 0;      // a real folder with something in it: kept
      if (st === "own" && hasNotes(dest)) noted.add(slug);
      rows.push({ a, slug, dest, st, full });
    }
    if (ready) for (const slug of new Set(rows.filter((r) => r.st !== "bad").map((r) => r.slug))) if (!noted.has(slug) && hasNotes(hubOf(slug))) noted.add(slug);
    return { rows, noted };
  }
  function memCounts() {
    const out = {}, { rows, noted } = memScan(), ready = memReady();
    for (const a of claudeRows()) out[a.id] = { store: ready, shared: 0, own: 0, other: 0, missing: 0 };
    for (const r of rows) {
      const c = out[r.a.id];
      if (r.st === "shared") c.shared++; else if (r.st === "own" && r.full) c.own++; else if (r.st === "linked-other" || r.st === "broken") c.other++;
      else if (ready && noted.has(r.slug) && r.st !== "bad") c.missing++;
    }
    return out;
  }
  /** Link one project's memory folder of one account to its hub. -> "linked", "shared", "kept" (something of the account's own is there), or { error }. */
  function linkMem(a, slug, who) {
    const dest = memDest(a, slug), st = stateOf(hubOf(slug), dest);
    if (st === "shared") return "shared";
    if (st === "own") { if (!realDir(dest)) return "kept"; try { fs.rmdirSync(dest); } catch { return "kept"; } }      // rmdir removes an empty folder only
    else if (st !== "missing" && st !== "no-source") return "kept";
    let hub; try { hub = store.ensureHub(slug); fs.mkdirSync(path.dirname(dest), { recursive: true }); } catch (e) { return { error: String((e && e.message) || e).slice(0, 160) }; }
    const err = link(hub, dest, true); if (err) return { error: err };
    audit({ event: "shared_link", who, account: a.id, item: "memory", name: slug });
    return "linked";
  }
  const BAD_SLUG = "a project's folder name is not one the memory store can hold, so its memory was skipped";
  function applyMemory(who, res) {
    if (!memOn() || !memReady()) return;
    const { rows, noted } = memScan();
    for (const r of rows) {
      if (r.st === "bad") { if (there(r.dest)) res.problems.push({ account: r.a.id, item: "memory", error: BAD_SLUG }); continue; }
      if (!noted.has(r.slug) || r.st === "shared") continue;      // no note anywhere: no hub is made for it
      const x = linkMem(r.a, r.slug, who);
      if (x === "linked") { res.linked++; res.perAccount[r.a.id] = (res.perAccount[r.a.id] || 0) + 1; } else if (x === "kept") res.kept++; else if (x && x.error) res.problems.push({ account: r.a.id, item: "memory", error: x.error });
    }
  }
  /** Remove the memory links that point into the store. Real folders, links of your own and the store's notes are left. */
  function unlinkMemory(who = "") {
    let removed = 0; if (!memReady()) return removed;
    for (const a of claudeRows()) for (const slug of slugsOf(a)) {
      const dest = memDest(a, slug); if (!MEM.HUB.test(slug) || stateOf(hubOf(slug), dest) !== "shared") continue;
      try { try { fs.unlinkSync(dest); } catch { fs.rmdirSync(dest); } removed++; audit({ event: "shared_unlink", who, account: a.id, item: "memory", name: slug }); } catch (e) { log("shared setup: could not unlink a memory folder of " + a.id + ": " + e.message); }
    }
    return removed;
  }
  /** At a chat's start: link the memory folder of the chat's project in the chat's account (the project folder and the hub are made when missing). Never throws. */
  function linkMemory(accountId, cwd) {
    try {
      if (!memOn() || !cwd || !memReady()) return false;
      const a = claudeRows().find((x) => x.id === String(accountId || "default")); if (!a) return false;
      const root = projectRoot(cwd); if (underTmp(cwd) || underTmp(root)) return false;
      const slug = MEM.slugOf(root); if (slug.length > 200 || !MEM.HUB.test(slug)) { log("shared setup: project memory not linked for " + a.id + ": " + BAD_SLUG); return false; }
      const x = linkMem(a, slug, "");
      if (x && x.error) log("shared setup: project memory not linked for " + a.id + ": " + x.error);
      return x === "linked";
    } catch (e) { log("shared setup: project memory not linked: " + ((e && e.message) || e)); return false; }
  }
  /** "Merge into shared": move one account's own memory notes into the store (claude-memory.js adopt: none is lost), then link the emptied folders. */
  async function merge(accountId, who = "") {
    const a = claudeRows().find((x) => x.id === accountId); if (!a) throw bad("no such account");
    if (!memOn()) throw bad("Project memory is off", "off");
    if (!memReady()) throw bad("No memory store yet. Create it on the Memory page.", "missing");
    const res = { linked: 0, kept: 0, problems: [], removed: 0, merged: 0, both: 0 };
    for (const slug of slugsOf(a)) {
      const dest = memDest(a, slug);
      if (!MEM.HUB.test(slug)) { if (there(dest)) res.problems.push({ account: a.id, item: "memory", error: BAD_SLUG }); continue; }
      if (stateOf(hubOf(slug), dest) !== "own" || !realDir(dest) || !namesIn(dest).length) continue;
      try {
        const r = await store.adopt(slug, dest, a.id, { who });
        res.merged += r.moved + r.dropped + r.renamed; res.both += r.renamed;
        if (!r.removed) { res.kept++; res.problems.push({ account: a.id, item: "memory", error: "a memory folder holds something that is not a note, so it was left where it is" }); continue; }
      } catch (e) { res.problems.push({ account: a.id, item: "memory", error: String((e && e.message) || e).slice(0, 160) }); continue; }
      const x = linkMem(a, slug, who);
      if (x === "linked") res.linked++; else if (x && x.error) res.problems.push({ account: a.id, item: "memory", error: x.error });
    }
    audit({ event: "shared_merge", who, account: a.id, item: "memory", notes: res.merged, kind: "memory", what: "Merged " + res.merged + " memory notes of the account " + a.id + " into the memory store", res: "ok" });
    onChange(); return { ...res, view: view() };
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
    const res = { linked: 0, kept: 0, problems: [], perAccount: {} };
    if (!state.enabled) return res;
    try { fs.mkdirSync(sharedDir(), { recursive: true }); } catch (e) { throw bad("could not make the shared folder: " + e.message, "failed"); }
    for (const a of rowsOf()) for (const [item, def] of Object.entries(ITEMS)) {
      if (def.flags || !def.names[a.kind] || !state.items[item]) continue;
      const dest = path.join(a.folder, def.names[a.kind]), st = stateOf(src(item), dest);
      if (st === "missing") {
        try { fs.mkdirSync(a.folder, { recursive: true }); } catch {}
        const err = link(src(item), dest, def.dir);
        if (err) res.problems.push({ account: a.id, item, error: err }); else { res.linked++; res.perAccount[a.id] = (res.perAccount[a.id] || 0) + 1; audit({ event: "shared_link", who, account: a.id, item, name: def.names[a.kind] }); }
      } else if (st === "own" || st === "linked-other" || st === "broken") res.kept++;
    }
    applyMemory(who, res);
    return res;
  }
  /** Remove only the links that point into the shared folder. Real files and links of your own are left. */
  function unlinkAll(who = "") {
    let removed = 0;
    for (const a of rowsOf()) for (const [item, def] of Object.entries(ITEMS)) {
      if (def.flags || !def.names[a.kind]) continue;
      const dest = path.join(a.folder, def.names[a.kind]);
      if (stateOf(src(item), dest) !== "shared") continue;
      try { try { fs.unlinkSync(dest); } catch { fs.rmdirSync(dest); } removed++; audit({ event: "shared_unlink", who, account: a.id, item, name: def.names[a.kind] }); } catch (e) { log("shared setup: could not unlink " + dest + ": " + e.message); }
    }
    return removed;
  }

  // ---- changes (every one answers with the new view and what it did)
  function set(m, who = "") {
    const wasOn = state.enabled, memWas = memOn();
    if (typeof m.enabled === "boolean") state.enabled = m.enabled;
    if (m.items && typeof m.items === "object") for (const k of Object.keys(DEFAULTS.items)) if (typeof m.items[k] === "boolean") state.items[k] = m.items[k];
    save(); audit({ event: "shared_set", who, enabled: state.enabled });
    let result = { linked: 0, kept: 0, problems: [], removed: 0 };
    if (state.enabled) result = { ...result, ...apply(who) }; else if (wasOn) result.removed = unlinkAll(who);
    // Project memory switched off (by itself or with the whole setup): its links go, the notes stay in the store.
    if (memWas && !memOn()) { result.memoryRemoved = unlinkMemory(who); result.removed += result.memoryRemoved; }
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

  return { view, set, recheck, saveInstructions, importInstructions, mcpFlags, linkMemory, merge, state: () => ({ ...state, items: { ...state.items } }), dir: sharedDir, ITEMS };
}

module.exports = { createSharedSetup, ITEMS, projectRoot };
