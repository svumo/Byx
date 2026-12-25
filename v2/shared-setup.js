"use strict";
// Shared setup (Settings > Accounts > "Share my setup between accounts"): one set of instructions, skills and MCP servers for every account of Claude Code,
// GitHub Copilot and OpenAI Codex, so a second login is not a blank install.
//
//   Source of truth: one folder of yours, the store (BYX_SHARED, default ~/.byx/shared, or the shared folder chosen in Library > My setup: `dir` may be a function,
//   asked each time): instructions.md, skills/, commands/, agents/ (and the MCP file, mcp.js, already one place). v2/setup-adopt.js adopts single items into the same folder.
//   Applied two ways, neither of which touches a login:
//     links   an account's folder gets a link, for a NAMED item only (CLAUDE.md / AGENTS.md / copilot-instructions.md, skills, commands, agents) when nothing is there yet.
//             A real file or folder, or a link you made yourself, is never replaced. Nothing inside a login folder is ever read, listed or copied HERE: only lstat and readlink of those names.
//             (The setup scan and Adopt do read inside one, after the person pressed "Scan my setup": docs/adr/0006-setup-scan-reads-login-folders.md.)
//             The one exception is "Project memory" below, which is off until you turn it on.
//     flags   MCP servers are passed when a chat starts (claude --mcp-config, copilot --additional-mcp-config, codex -c mcp_servers...): nothing is written into any tool's folder.
//             While "Use only Byx's MCP servers" is on, v2/setup-mcp.js chatFlags answers for Claude Code and Codex first, and mcpFlags here is not asked.
//             Copilot and Codex only get a server that needs no secret (no env, no headers, no ${VAR}); Claude Code expands ${VAR} itself.
//   Project memory (Claude accounts only, off by default, also where shared setup is already on): Claude Code keeps what it learned about a project in
//     <login folder>/projects/<slug>/memory, so a second account knows nothing the first one learned. With this item on, that folder is a link to <memory store>/<slug>
//     (the Memory page's store, v2/claude-memory.js) in every Claude account. For this the NAMES in <login folder>/projects and in each memory folder are listed; a note's
//     content is read only by "Merge into shared", to compare and merge it. A memory folder with notes of its own is kept until you press that button, which moves the
//     notes into the store without losing one, or moves none when the folder also holds something that is not a note. An empty one is removed (rmdir, which cannot
//     remove a folder with anything in it) and linked. Links are made when a chat starts (for its project) and on a recheck (for projects that have notes somewhere).
//     Every link Byx makes is written down with the text it was written with (shared-setup.json, memoryLinks: account id -> { project name: link text }). Turning it
//     off removes exactly those, also when the store cannot be reached or has moved, and never a link you made yourself; the notes stay in the store. A written-down
//     link that cannot be removed (it points somewhere else now, or its account is gone) stays written down and is reported.
// What a change answers with (problems: [{ account, item, error }]) is fixed sentences: never a path, never the file system's own error text (that goes to the log).
// No path ever comes from a request: every path is built here from the account table and the names below.
const fs = require("fs"), path = require("path");
const PLAT = require("../src/platform/index.ts");
const { isDesktop } = require("../src/profile.ts");      // the desktop profile's shared folder sits under its data folder (src/platform/dirs.ts)
const MCPS = require("../server/mcp");
const { answerFixed, ownWords } = require("../server/http-kit");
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
// Why the file system refused, as words for the page: by the error's code, never its text (which carries full paths).
const whyOf = (e) => { const c = e && e.code; return c === "EEXIST" ? "something is already there" : c === "EACCES" || c === "EPERM" ? "Byx is not allowed to write there" : c === "ENOENT" ? "a folder it needs is missing" : "that did not work"; };
const listOf = (a) => (a.length > 1 ? a.slice(0, -1).join(", ") + " and " + a[a.length - 1] : a[0] || "");
// One answer says a thing once: the same sentence for the same account and item is kept a single time.
const once = (res) => { const seen = new Set(); res.problems = (res.problems || []).filter((p) => { const k = p.account + "\n" + p.item + "\n" + p.error; if (seen.has(k)) return false; seen.add(k); return true; }); return res; };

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
  const sharedDir = () => (typeof dir === "function" ? dir() : dir) || env.BYX_SHARED || (isDesktop(env) ? PLAT.defaultDirs(env).own.shared : path.join(home || require("os").homedir(), ".byx", "shared"));
  let state = { ...DEFAULTS, items: { ...DEFAULTS.items } };
  // Project memory: the links Byx made, account id -> { project slug: the link's text as written }. Only these are removed when the item is turned off.
  // A file from before the text was kept has a list of slugs: read as "" here, which stands for the hub's path in the store of now (textOf).
  let made = {};
  const load = () => { try {
    const j = JSON.parse(fs.readFileSync(file, "utf8")); state = { enabled: !!j.enabled, items: { ...DEFAULTS.items, ...Object.fromEntries(Object.keys(DEFAULTS.items).filter((k) => typeof (j.items || {})[k] === "boolean").map((k) => [k, j.items[k]])) } };
    if (!state.enabled) state.items.memory = false;      // Project memory is part of shared setup: a file that says off and memory on (an older Byx wrote that) is off, so turning shared setup on links no memory unasked
    made = {}; for (const [id, list] of Object.entries(j.memoryLinks && typeof j.memoryLinks === "object" ? j.memoryLinks : {})) {
      const pairs = Array.isArray(list) ? list.map((s) => [s, ""]) : list && typeof list === "object" ? Object.entries(list) : [];
      const ok = pairs.filter(([s, t]) => typeof s === "string" && MEM.HUB.test(s) && typeof t === "string" && t.length <= 4096);
      if (ok.length) made[id] = Object.fromEntries(ok);
    }
  } catch { /* first run */ } };
  const save = () => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify({ ...state, memoryLinks: linksOut() }, null, 1)); };
  const linksOut = () => Object.fromEntries(Object.entries(made).map(([id, m]) => [id, Object.fromEntries(Object.entries(m).map(([slug, t]) => [slug, t || (store ? hubOf(slug) : "")]))]));      // an old list's entry gets the hub's path of now, once
  load();
  // A sentence for the page, and the file system's own words for the log only.
  const sentence = (what, e) => { log("shared setup: " + what + ": " + String((e && e.message) || e).slice(0, 300)); return what + ": " + whyOf(e); };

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
    return { ...v, memory: { available: memReady(), dir: store ? store.root : "" }, accounts: v.accounts.map((a) => (a.kind === "claude" ? { ...a, memory: counts[a.id] || { store: memReady(), shared: 0, own: 0, files: 0, other: 0, missing: 0 } } : a)) };
  }

  // ---- Project memory (Claude accounts): <folder>/projects/<slug>/memory -> <memory store>/<slug>
  const store = memoryDir ? MEM.createClaudeMemoryStore({ dir: memoryDir, git: memoryGit, log }) : null;
  const memOn = () => state.enabled && !!state.items.memory;
  const memReady = () => !!store && store.available();
  const claudeRows = () => rowsOf().filter((a) => a.kind === "claude");
  const hubOf = (slug) => path.join(store.root, slug);
  const memDest = (a, slug) => path.join(a.folder, "projects", slug, "memory");
  // What a memory folder holds, by names and kinds only: "notes" (a note the store can take, MEMORY.md included), "files" (something, but no such note) or "" (nothing).
  const holds = (d) => { let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return ""; } return es.some((e) => e.isFile() && MEM.FILE.test(e.name)) ? "notes" : es.length ? "files" : ""; };
  const hasNotes = (d) => holds(d) === "notes";
  const nameOf = (slug) => { try { return store.titleOf(slug) || "a project"; } catch { return "a project"; } };      // the project as the Memory page names it: a name, not a path
  const realDir = (d) => { try { return fs.lstatSync(d).isDirectory(); } catch { return false; } };
  const there = (d) => { try { fs.lstatSync(d); return true; } catch { return false; } };
  const slugsOf = (a) => { try { return fs.readdirSync(path.join(a.folder, "projects"), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; } };
  const underTmp = (p) => [tmpDir, (() => { try { return fs.realpathSync(tmpDir); } catch { return tmpDir; } })()].some((t) => { const r = path.relative(PLAT.pathKey(path.resolve(t)), PLAT.pathKey(path.resolve(p))); return !r || (!r.startsWith("..") && !path.isAbsolute(r)); });
  // Every project folder of every Claude account: its state, and the slugs that have a note anywhere (in an account's own folder or in the store).
  function memScan() {
    const rows = [], noted = new Set(), ready = memReady();
    for (const a of claudeRows()) for (const slug of slugsOf(a)) {
      const dest = memDest(a, slug), ok = MEM.HUB.test(slug), st = !ok ? "bad" : ready ? stateOf(hubOf(slug), dest) : there(dest) ? "own" : "no-source";
      const has = st === "own" ? holds(dest) : "";      // a real folder with notes in it is kept until Merge; one with only other files is kept, and is nothing to merge
      if (has === "notes") noted.add(slug);
      rows.push({ a, slug, dest, st, has });
    }
    if (ready) for (const slug of new Set(rows.filter((r) => r.st !== "bad").map((r) => r.slug))) if (!noted.has(slug) && hasNotes(hubOf(slug))) noted.add(slug);
    return { rows, noted };
  }
  function memCounts() {
    const out = {}, { rows, noted } = memScan(), ready = memReady();
    for (const a of claudeRows()) out[a.id] = { store: ready, shared: 0, own: 0, files: 0, other: 0, missing: 0 };
    for (const r of rows) {
      const c = out[r.a.id];
      if (r.st === "shared") c.shared++; else if (r.has === "notes") c.own++; else if (r.has === "files") c.files++; else if (r.st === "linked-other" || r.st === "broken") c.other++;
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
    const what = "the memory of " + nameOf(slug) + " could not be linked";
    let hub; try { hub = store.ensureHub(slug); fs.mkdirSync(path.dirname(dest), { recursive: true }); } catch (e) { return { error: sentence(what, e) }; }
    const err = link(hub, dest, true, what); if (err) return { error: err };
    let text = hub; try { text = fs.readlinkSync(dest); } catch { /* a link was just made: the hub's path is what it was given */ }
    if ((made[a.id] || {})[slug] !== text) { (made[a.id] = made[a.id] || {})[slug] = text; try { save(); } catch (e) { log("shared setup: a memory link was not written down: " + ((e && e.message) || e)); } }
    audit({ event: "shared_link", who, account: a.id, item: "memory", name: slug });
    return "linked";
  }
  // The notes changed outside Byx (by chats through the links, or by hand) get their history: one commit in the store's own git, not waited for (store.commitWritten; `idle` is its promise).
  let pending = Promise.resolve(0);
  const commitNotes = (slugs) => { if (slugs.length) pending = store.commitWritten(slugs).catch((e) => { log("shared setup: the notes changed outside Byx were not committed: " + ((e && e.message) || e)); return 0; }); };
  const BAD_SLUG = "a project's folder name is not one the memory store can hold, so its memory was skipped";
  function applyMemory(who, res) {
    if (!memOn() || !memReady()) return;
    const { rows, noted } = memScan(), linked = new Set();
    for (const r of rows) {
      if (r.st === "bad") { if (there(r.dest)) res.problems.push({ account: r.a.id, item: "memory", error: BAD_SLUG }); continue; }
      if (r.st === "shared") { linked.add(r.slug); continue; }
      if (!noted.has(r.slug)) continue;      // no note anywhere: no hub is made for it
      const x = linkMem(r.a, r.slug, who);
      if (x === "linked") { linked.add(r.slug); res.linked++; res.perAccount[r.a.id] = (res.perAccount[r.a.id] || 0) + 1; } else if (x === "kept") res.kept++; else if (x && x.error) res.problems.push({ account: r.a.id, item: "memory", error: x.error });
    }
    commitNotes([...linked]);
  }
  // A link's text as one thing to compare: the full path it names (from the folder the link is in), without the \\?\ Windows puts in front of a junction's target, in the letter case the OS compares with.
  const linkKey = (dest, text) => PLAT.pathKey(path.resolve(path.dirname(dest), process.platform === "win32" ? String(text).replace(/^\\\\\?\\/, "") : String(text)));
  const textOf = (id, slug) => made[id][slug] || hubOf(slug);
  /** Remove the memory links Byx made (the ones written down), and only while they still are that link: the link's own text is compared with the text written down
   *  when it was made, so it works when the store is renamed, moved (BYX_MEMORY) or not mounted. A real folder and a link you made yourself are left. A written-down
   *  link that is not removed (it points somewhere else now, its account is not in the table, or the file system refused) stays written down and is reported:
   *  only one that is gone, or is a real folder now, is forgotten. */
  function unlinkMemory(who, res) {
    let removed = 0; if (!store) return removed;
    const rows = claudeRows(), keep = (id, slug, why, e) => { res.problems.push({ account: id, item: "memory", error: e ? sentence("the memory link of " + nameOf(slug) + " could not be removed", e) : "the memory link of " + nameOf(slug) + " could not be removed: " + why }); };
    for (const id of Object.keys(made)) {
      const a = rows.find((x) => x.id === id);
      for (const slug of Object.keys(made[id])) {
        if (!a) { keep(id, slug, "its account is not in Byx now"); continue; }
        const dest = memDest(a, slug); let text;
        try { text = fs.readlinkSync(dest); } catch (e) {
          if (e && (e.code === "ENOENT" || e.code === "ENOTDIR" || e.code === "EINVAL" || e.code === "UNKNOWN")) delete made[id][slug]; else keep(id, slug, "", e);      // gone, or a real folder now: no longer the link Byx made
          continue;
        }
        if (linkKey(dest, text) !== linkKey(dest, textOf(id, slug))) { keep(id, slug, "it points somewhere else now"); continue; }
        try { try { fs.unlinkSync(dest); } catch (e1) { try { fs.rmdirSync(dest); } catch (e2) { throw e2.code === "ENOTDIR" ? e1 : e2; } } removed++; delete made[id][slug]; audit({ event: "shared_unlink", who, account: a.id, item: "memory", name: slug }); }
        catch (e) { keep(id, slug, "", e); }
      }
      if (!Object.keys(made[id]).length) delete made[id];
    }
    try { save(); } catch (e) { log("shared setup: the list of memory links was not saved: " + ((e && e.message) || e)); }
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
      if (stateOf(hubOf(slug), dest) !== "own" || !realDir(dest) || !hasNotes(dest)) continue;      // only other files: kept, nothing to merge, and no hub is made for it
      try {
        const r = await store.adopt(slug, dest, a.id, { who });
        res.merged += r.moved + r.dropped + r.renamed; res.both += r.renamed;
        if (r.blocked.length) { res.kept++; res.problems.push({ account: a.id, item: "memory", error: "the memory folder of " + nameOf(slug) + " holds " + listOf(r.blocked) + ", so none of its notes were moved" }); continue; }
        if (!r.removed) { res.kept++; res.problems.push({ account: a.id, item: "memory", error: "some notes of " + nameOf(slug) + " could not be moved, so they are still in the account's own folder" }); continue; }
      } catch (e) { res.problems.push({ account: a.id, item: "memory", error: sentence("the notes of " + nameOf(slug) + " could not be merged", e) }); continue; }
      const x = linkMem(a, slug, who);
      if (x === "linked") res.linked++; else if (x && x.error) res.problems.push({ account: a.id, item: "memory", error: x.error });
    }
    audit({ event: "shared_merge", who, account: a.id, item: "memory", notes: res.merged, kind: "memory", what: "Merged " + res.merged + " memory notes of the account " + a.id + " into the memory store", res: "ok" });
    onChange(); return { ...once(res), view: view() };
  }

  // ---- links
  // A folder gets a junction on Windows (no privilege needed) or a symbolic link. A file gets a symbolic link; where Windows refuses those (Developer Mode off) a hard link on the same drive,
  // which is the same file under two names. Nothing is ever copied: a copy would drift apart, and a hidden copy is worse than saying it did not work.
  function link(s, dest, isDir, what = "a link could not be made") {
    try { fs.symlinkSync(s, dest, isDir ? PLAT.dirLinkType : "file"); return null; }
    catch (e) {
      if (!isDir && (e.code === "EPERM" || e.code === "EACCES" || e.code === "UNKNOWN")) { try { fs.linkSync(s, dest); return null; } catch (e2) { if (e2.code === "EXDEV") return "this account is on another drive, so a file cannot be shared with it (turn on Windows Developer Mode and tick again)"; } }
      return (e.code === "EPERM" || e.code === "EACCES") && process.platform === "win32" ? "Windows did not allow a link here (turn on Developer Mode, or run Byx as administrator once)" : sentence(what, e);
    }
  }
  /** Link every enabled item that is missing, in every account. -> { linked, kept, problems: [{ account, item, error }] } */
  function apply(who = "") {
    const res = { linked: 0, kept: 0, problems: [], perAccount: {} };
    if (!state.enabled) return res;
    try { fs.mkdirSync(sharedDir(), { recursive: true }); } catch (e) { throw bad(sentence("could not make the shared folder", e), "failed"); }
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
    return once(res);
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
    // Project memory is part of shared setup: it cannot be switched on while that is off (the flag would be saved, and turning shared setup on later would start linking unasked).
    if (m.items && typeof m.items === "object" && m.items.memory === true && !(typeof m.enabled === "boolean" ? m.enabled : state.enabled)) throw bad("Turn on shared setup first.", "off");
    if (typeof m.enabled === "boolean") state.enabled = m.enabled;
    if (m.items && typeof m.items === "object") for (const k of Object.keys(DEFAULTS.items)) if (typeof m.items[k] === "boolean") state.items[k] = m.items[k];
    if (!state.enabled) state.items.memory = false;      // off with the whole setup (its links are removed below), so turning shared setup on again links no memory unasked
    save(); audit({ event: "shared_set", who, enabled: state.enabled });
    let result = { linked: 0, kept: 0, problems: [], removed: 0 };
    if (state.enabled) result = { ...result, ...apply(who) }; else if (wasOn) result.removed = unlinkAll(who);
    // Project memory switched off (by itself or with the whole setup): its links go, the notes stay in the store.
    if (memWas && !memOn()) { result.memoryRemoved = unlinkMemory(who, result); result.removed += result.memoryRemoved; }
    onChange(); return { ...once(result), view: view() };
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

  return { view, set, recheck, saveInstructions, importInstructions, mcpFlags, linkMemory, merge, idle: () => pending, state: () => ({ ...state, items: { ...state.items } }), dir: sharedDir, ITEMS };
}

/** GET, POST /api/v2/shared over a createSharedSetup() object. The body never carries a path: the server builds every one from the account table and fixed names. */
const sharedSetupRoutes = (sharedSetup) => (top) => {
  const api = top.with({ onError: answerFixed("could not read the shared setup") });
  const SHARED_CODES = ["bad", "off", "missing", "exists", "failed"];
  // A Read only device: what is on, and counts. No folder, no instructions, no account rows, no server names. The empty lists are for a console that does not know this answer: it draws from them.
  const readOnly = (c) => {
    const { enabled, items, sources, accounts, mcp } = sharedSetup.view();
    return c.send(200, { ok: true, device: true, access: "read", enabled, items, counts: { accounts: accounts.length, skills: sources.skills, commands: sources.commands, agents: sources.agents, servers: mcp.servers.length }, sources: {}, accounts: [], mcp: { file: "", servers: [] } });
  };
  api.get("/api/v2/shared", { readOnly }, (c) => c.send(200, { ok: true, ...sharedSetup.view() }));
  api.post("/api/v2/shared", async (c) => {
    const m = await c.body(40000) || {}, who = c.login;
    try {
      if (m.op === "set") return c.send(200, { ok: true, ...sharedSetup.set({ enabled: m.enabled, items: m.items }, who) });
      if (m.op === "recheck") return c.send(200, { ok: true, ...sharedSetup.recheck(who) });
      if (m.op === "instructions") return c.send(200, { ok: true, ...sharedSetup.saveInstructions(m.text, who) });
      if (m.op === "import") return c.send(200, { ok: true, ...sharedSetup.importInstructions(String(m.account || ""), { overwrite: m.overwrite === true }, who) });
      if (m.op === "merge") return c.send(200, { ok: true, ...(await sharedSetup.merge(String(m.account || ""), who)) });      // Project memory: one account's own notes into the memory store
      return c.send(400, { ok: false, error: "bad op: must be set, recheck, instructions, import or merge" });
    } catch (e) { return c.send(e && e.code === "exists" ? 409 : e && e.code === "missing" ? 404 : 400, { ok: false, error: ownWords(e, SHARED_CODES, "could not change the shared setup"), code: e && SHARED_CODES.includes(e.code) ? e.code : undefined }); }      // only shared-setup.js's own refusals are passed on: a file system error's text has paths in it
  });
};

module.exports = { createSharedSetup, ITEMS, projectRoot, sharedSetupRoutes };
