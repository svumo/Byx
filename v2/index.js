"use strict";
// Wires the v2 pieces (attach model, skill discovery, settings, push, files, the terminal bridge, memory, MCP list, custom providers) into server.js with as little touching of it as possible.
// server.js calls:   const V2 = require("./v2").createV2({...});   V2.handleApi(req, res, url)   V2.handleWs(m, ctx)
//                    V2.start()   V2.stop()
// Chats are Claude Code terminals (terminals.js, through v2/terminal-bridge.js). `earlierHistory` (earlier-history.js) is the read-only list of the old chats.
// The HTTP routes sit AFTER server.js's identity and step-up gates, and every POST also needs writeAllowed(req).
const path = require("path");
const { readBody, statusOf, createRoutes, needPost: needPostKit } = require("../server/http-kit");
const A = require("./attachments");
const ACC = require("../server/accounts");
const { isInside } = require("../server/paths");
const { isDesktop } = require("../src/profile.ts");             // the desktop profile keeps its own things under the data folder (src/platform/dirs.ts)
const PLAT_DIRS = () => require("../src/platform/index.ts").defaultDirs(process.env);
const { discoverSkills } = require("./skills");
const { createSettings, archivedTerms } = require("./settings");
const { createPrompts } = require("./prompts");
const { createPush } = require("./push");
const { createBridge } = require("./terminal-bridge");
const LISTS = require("./model-lists");                                 // each account's model list: read when a client asks, never on a timer
const { imagesDirOf, moveStrayImages } = require("../src/terminals/imagesDir.ts");
const { createFiles, protectedDirs } = require("./files");
const { createChangelog } = require("./changelog");           // What's new page data (scripts/gen-changelog.js writes it)
const { createSecurity } = require("./security");              // Security screen: audit log, lock now, panic switch
const { createClaudeMemory, memoryDirOf } = require("./claude-memory");
const { markInstalled } = require("./account-store");      // GET /api/v2/accounts: a Copilot or Codex account whose CLI is not on this machine is marked, so New chat leaves it out      // Memory screen: a store of Claude memory notes (a git repo of notes, outside this folder), see v2/claude-memory.js
const { createBypass } = require("./bypass");                                // Byx Desktop's "Allow Bypass perms" switch
const { createFlows } = require("./flows");                                   // Workflows: short chains of steps, started by hand, on an API key only (v2/flows/)
const { createSynced } = require("./synced");                                // Fleet > Synced from devices: the read-only records paired Byx Desktops sent (sync-store.js)
const { createSyncOutRoutes } = require("./sync-out");                       // Byx Desktop: the per-Server Sync choice and state (sync-desktop.js)
const { createServerUsage } = require("./server-usage");                    // Settings > Server usage (src/sysstats): GET /api/v2/server-usage and the v2_server_usage_sub ws message
const MCPS = require("../server/mcp");                                 // Library > MCP: the servers listed in one JSON file (read-only)
const CRED = require("../server/credentials");                         // Library > Credentials: references into a password manager, never values (credentials.js)

function createV2({ dataDir, termsDir = process.env.BYX_TERMINALS_DIR, home, projScan, bcast: bcastRaw, bcastLogin = () => 0, sendJson, writeAllowed, earlierHistory = null, log = () => {}, terminals = null, liveBrowser = null, customProviders = null, accountStore = null, chromeBrowsers = null, clis = null, sharedSetup = null, termAccounts, createAccounts = undefined, defaultAccount, pushSender = null, stepUp = null, panic = null, pairing = null, synced = null, syncAccept = null, syncOut = null, bypass = null, memoryDir = undefined, mcpFile = undefined, worktreeRoot = undefined, sysStats = null, credentials = null, setupMcp = null, deviceScope = () => "", changelogFile = path.join(__dirname, "..", "changelog.json") }) {
  const changelog = createChangelog({ file: changelogFile });
  let security = null;                                            // the Security screen's audit log (v2/security.js), created below once readJson exists
  const bcast = bcastRaw;
  const store = A.createStore({ file: path.join(dataDir, "attachments.json"), log });
  const settings = createSettings({ file: path.join(dataDir, "settings.json"), log });
  const prompts = createPrompts({ file: path.join(dataDir, "prompts.json"), log });
  // ---- terminal bridge and web push (lane D2, contract in v2/terminal-bridge.README.md)
  // The desktop profile has no Web Push: a notification goes through pushSender (server.js: a v2_notify message to the app's shell, which shows it natively).
  const push = createPush({ dataDir, getPrefs: (login) => settings.notifyPrefs(login), sender: pushSender, local: isDesktop(process.env), log });
  // Synced records (a Server only): read here for the console and for the bridge's "Continue here in a new chat"; its routes are made below, once readJson exists.
  let syncedView = null;
  const syncedChat = synced ? { read: (...a) => (syncedView ? syncedView.readChat(...a) : { ok: false, code: "not_found", error: "no such synced record" }) } : null;
  // chat images live in <data>/term-images; an earlier build gave Copilot <terminals>/term-images: anything there moves over once (src/terminals/imagesDir.ts)
  if (termsDir) moveStrayImages(imagesDirOf(termsDir), imagesDirOf(dataDir), log);
  // credentialNote: the note a chat gets about the credentials that apply to it (credentials.js chatNote over this machine's list; names and references, never values)
  const credentialNote = credentials ? (names) => CRED.chatNote(credentials.list(), names) : null;
  const modelLists = LISTS.configure({ file: path.join(dataDir, "model-lists.json"), dataDir, home, providers: customProviders, log, onUpdate: (list) => bcast({ type: "v2_models", ...list }) });
  // a provider added or edited in Settings changes its list at once: open pages are sent it (they ask only once per connection)
  // The account table changed (added, renamed or removed in Settings > Accounts, a provider saved) or an account signed in: every open page reads its accounts again, and
  // gets the same v2_term_list it gets when it asks (a linked Byx Desktop takes that Server's accounts from it), as v2/bypass.js does for its switch.
  const accountsChanged = () => { bcast({ type: "v2_accounts_changed" }); try { if (bridge) bridge.handleWs({ type: "v2_term_list" }, { reply: bcast }); } catch (e) { log("accounts: could not send the chat list: " + e.message); } };
  const offAccounts = ACC.subscribe((next) => { for (const r of next.rows) if (r.kind === "api") bcast({ type: "v2_models", ...modelLists.peek(r.id) }); accountsChanged(); });
  if (terminals && typeof terminals.setSignedIn === "function") terminals.setSignedIn(accountsChanged);
  // "v2_models" (read) and "v2_models_refresh" (changes what is saved: needs write access, src/protocol.ts) answer in one shape; only for accounts a chat may be started on.
  function handleModels(m, reply) {
    if (m.type !== "v2_models" && m.type !== "v2_models_refresh") return false;
    const rid = m.rid !== undefined ? { rid: m.rid } : {}, allowed = typeof createAccounts === "function" ? createAccounts() : createAccounts || (typeof termAccounts === "function" ? termAccounts() : termAccounts) || [];
    const answer = (list) => reply({ type: "v2_models", ...list, ...rid });
    if (typeof m.account !== "string" || !allowed.includes(m.account)) reply({ type: "v2_models", account: String(m.account || "").slice(0, 20), error: "unknown account", ...rid });
    else if (m.type === "v2_models") answer(modelLists.get(m.account));
    else modelLists.refresh(m.account).then(answer).catch(() => {});
    return true;
  }
  const bridge = terminals ? createBridge({ terms: terminals, dataDir, projScan, bcast, push, log, home, worktreeRoot, accounts: termAccounts, createAccounts, defaultAccount, attachments: store, earlierHistory, synced: syncedChat, credentialNote }) : null;
  let skillCache = { at: 0, v: [] };
  const skills = () => { if (Date.now() - skillCache.at > 10000) skillCache = { at: Date.now(), v: discoverSkills({ home, projects: projScan() }) }; return skillCache.v; };

  const projectOf = (s) => {
    if (s.tchat) return s.project || null;                       // a terminal chat knows the project it was made in (its worktree's folder is not inside it)
    for (const p of projScan()) if (isInside(s.cwd, p.path)) return p.name;
    return null;
  };
  // A terminal chat (Claude Code) is known by its terminal id for good: ids survive restarts and moves, so its scope is always chat:<terminal id>.
  const chatKeys = (s) => [s.id];
  const viewOf = (s) => ({ project: projectOf(s), chats: chatKeys(s) });
  // The chats that take attachment notes: the Claude Code terminals (their notes are delivered by the terminal bridge, see v2/terminal-bridge.js).
  const allChats = () => (bridge ? bridge.chats() : []);
  const sessionFor = (key) => allChats().find((s) => s.id === key) || null;

  // ---- change notes: the terminal bridge keeps each chat's own baseline and delivers by itself
  function onAttachmentsChanged(before, after) { return bridge ? bridge.attachmentsChanged(before, after) : 0; }

  // ---- HTTP
  const readJson = (req, max = 65536) => readBody(req, { limit: max });                  // rejects with code too_large (413) or bad_json (400); see http-kit.js
  const loginOf = (req) => String(req.headers["tailscale-user-login"] || "").toLowerCase();
  const needPost = (req, res) => needPostKit(req, res, writeAllowed, sendJson);              // POST only, and writeAllowed (http-kit.js); handed to every module below
  const needUpload = (req, res) => needPostKit(req, res, (r) => writeAllowed(r, /^application\/octet-stream$/i), sendJson);      // the same, for a file's bytes (POST /api/v2/term-files)

  // The Files tab browses the folder the SERVER has on record for that terminal (terminals.js t.cwd); the page sends only a relative path.
  // SG-9: whole folders the explorer never opens, however they are reached (a link, a junction, a terminal started in or above them): see protectedDirs in v2/files.js. The one hole is
  // the chats' own worktrees, which sit in the data folder on the desktop profile only (src/platform/dirs.ts); a Server keeps the whole data folder protected, as before.
  const protectDirs = () => protectedDirs({ desktop: isDesktop(process.env), dataDir, worktreeRoot, termsDir, chromeBase: require("../server/chrome-profile").baseDir(), env: process.env, home });
  const files = createFiles({ rootOf: (id) => { const t = terminals && terminals.get ? terminals.get(id) : null; return t && typeof t.cwd === "string" ? t.cwd : null; }, protect: protectDirs, log });

  security = createSecurity({ dataDir, stepUp, sendJson, needPost, readJson, loginOf, panic, pairing, auditOnly: isDesktop(process.env), log, bcast, push });      // bcast, push: a link request's banner and notification      // desktop: the audit log only (no lock, no panic: Quit stops everything)
  const syncOutView = syncOut ? createSyncOutRoutes({ out: syncOut.out, recordOf: syncOut.recordOf, sendJson, needPost, readJson }) : null;
  if (synced) syncedView = createSynced({ store: synced, accept: syncAccept, pairing, sendJson, needPost, readJson, loginOf, bridge: () => bridge, log });

  const bypassView = createBypass({ bypass, allowed: () => !!terminals && terminals.allowBypass === true, sendJson, needPost, readJson, loginOf, bridge: () => bridge, bcast });
  const flows = createFlows({ dataDir, sendJson, needPost, accounts: ACC, credentials, allowBypass: () => !!terminals && terminals.allowBypass === true, worktreeRoot: worktreeRoot || path.join(dataDir, "worktrees"),
    projects: () => projScan().map((p) => ({ name: p.name, path: p.path })), bcast, push, log, record: (e) => { try { security.record(e); } catch { /* the audit tap must never break a change */ } } });

  // ---- Claude memory (v2/claude-memory.js): browse and edit the memory store. BYX_MEMORY overrides the folder (default ~/byx-memory, outside the app's own folder).
  const claudeMemory = createClaudeMemory({ dir: memoryDir || memoryDirOf(home), sendJson, needPost, readJson, loginOf, log, audit: (e) => { try { security.record(e); } catch { /* the audit tap must never break an edit */ } } });
  const setupMemory = require("./setup-memory").createSetupMemory({ home, dataDir, accounts: () => (accountStore ? accountStore.list() : []), memoryDir: memoryDir || memoryDirOf(home), log, audit: (e) => { try { security.record(e); } catch { /* the audit tap must never break an adopt */ } } });      // the setup map's memory adopt
  // ---- MCP servers (mcp.js): read-only list from one JSON file. BYX_MCP overrides it (default ~/.byx/mcp.json). Claude Code's own ~/.claude.json is never read.
  const mcpPath = () => mcpFile || process.env.BYX_MCP || (isDesktop(process.env) ? PLAT_DIRS().own.mcp : path.join(home, ".byx", "mcp.json"));

  const api = createRoutes({ send: sendJson, needPost, onError: (res, e) => {
    const msg = String((e && e.message) || e).slice(0, 200), st = statusOf(e);
    sendJson(res, st !== 500 ? st : /^bad |must be/.test(msg) ? 400 : 500, { ok: false, error: msg });
  } });
  api.get("/api/v2/skills", (req, res) => sendJson(res, 200, { ok: true, skills: skills() }));
  require("./setup-scan").createSetupScan({ home, dataDir, accounts: () => (accountStore ? accountStore.list() : []), found: () => (accountStore && accountStore.found ? accountStore.found() : []), projects: projScan, storeDir: () => (sharedSetup ? sharedSetup.dir() : ""), mcpFile: mcpPath, memoryDir: memoryDir || memoryDirOf(home), env: process.env, log, audit: (e) => security.record(e) }).routes(api, { readJson, sendJson, loginOf, deviceScope });      // Setup scan: consent, then a read-only inventory of what the accounts already have (v2/setup-scan.js)
  // Server usage: the machine's load (src/sysstats/sampler.ts). With no sampler (or an OS without a reader) the page says it is not supported here.
  const usage = createServerUsage({ stats: sysStats, sendJson });
  usage.routes(api);
  // The account table (accounts.js) for the web client: id, kind, label, colour and which one is the default. No folders. installed: false on a Copilot or Codex
  // account whose CLI is not on this machine (v2/account-store.js markInstalled), so New chat leaves it out.
  api.get("/api/v2/accounts", (req, res) => { let tools = {}; try { tools = accountStore ? accountStore.tools() : {}; } catch { tools = {}; } return sendJson(res, 200, { ok: true, accounts: markInstalled(ACC.publicList(), tools) }); });
  api.get("/api/v2/attachments", (req, res, url) => {
    const q = url.searchParams, project = q.get("project") || null, chat = q.get("chat") || null;
    const s = chat ? sessionFor(chat) : null;
    if (s) chatKeys(s);                                  // moves chat:<live id> to chat:<file> once the file is known, before we read
    const data = store.get(), out = { ok: true, data };
    if (project || chat) {
      const chats = chat ? [...new Set([chat, ...(s ? [s.id] : [])])] : [];
      out.resolved = A.resolve(data, { project: project || (s && projectOf(s)) || null, chats });
    }
    return sendJson(res, 200, out);
  });
  api.post("/api/v2/attachments", async (req, res) => {
    const m = await readJson(req), scope = m.scope;
    let r;
    if (Array.isArray(m.items)) r = store.replaceScope(scope, m.items);
    else r = store.setItem(scope, m.type, m.id, m.mode === undefined ? null : m.mode);
    const notified = onAttachmentsChanged(r.before, r.after);
    return sendJson(res, 200, { ok: true, scope, items: r.after[scope] || [], notified });
  });
  // ---- Library > Credentials (credentials.js). GET: this machine's list (references, never values) and the managers; a Read only paired device gets the names and managers
  // only. GET /status: each manager's sign-in state (cheap checks, kept 30 s; ?fresh=1 looks again). POST { op: add | edit | remove }: needs writeAllowed (api.post), audited.
  // Removing an entry also takes its ticks away (the chats it applied to are told it is gone); an edit tells the chats it applies to the new reference.
  if (credentials) {
    let statusCache = { at: 0, v: null };
    const managers = () => CRED.MANAGER_IDS.map((id) => ({ id, label: CRED.MANAGERS[id].label, hint: CRED.MANAGERS[id].hint, headless: CRED.MANAGERS[id].headless || "", reads: !!CRED.MANAGERS[id].bin || id === "env" }));
    const view = (req) => {
      const scope = deviceScope(req), list = credentials.list();
      if (scope === "read") return { ok: true, device: true, access: "read", entries: list.map((e) => ({ name: e.name, manager: e.manager })), managers: managers() };
      return { ok: true, ...(scope ? { device: true, access: scope } : {}), entries: list.map((e) => ({ ...e, read: CRED.readCommand(e) })), managers: managers() };
    };
    api.get("/api/v2/credentials", (req, res) => sendJson(res, 200, view(req)));
    api.get("/api/v2/credentials/status", async (req, res, url) => {
      if (url.searchParams.get("fresh") === "1" || !statusCache.v || Date.now() - statusCache.at > 30000) statusCache = { at: Date.now(), v: await CRED.managerStatus({ env: process.env }) };
      return sendJson(res, 200, { ok: true, status: statusCache.v });
    });
    api.post("/api/v2/credentials", async (req, res) => {
      const m = await readJson(req, 8192) || {}, who = loginOf(req), op = m.op;
      if (op === "add" || op === "edit") {
        const r = credentials.save(m.entry, { create: op === "add" });
        if (!r.ok) return sendJson(res, r.code === "exists" ? 409 : r.code === "missing" ? 404 : 400, { ok: false, error: r.error, code: r.code });
        if (security) security.record({ kind: "credentials", what: (op === "add" ? "Added" : "Changed") + " the credential " + r.entry.name + " (" + CRED.MANAGERS[r.entry.manager].label + (r.entry.load ? ", loaded into chats as " + r.entry.envVar : "") + ")", who });
        const notified = op === "edit" && bridge ? bridge.credentialsChanged() : 0;
        return sendJson(res, 200, { ok: true, entry: r.entry, notified, ...view(req) });
      }
      if (op === "remove") {
        const name = String(m.name || ""), r = credentials.remove(name);
        if (!r.ok) return sendJson(res, 404, { ok: false, error: r.error, code: r.code });
        const before = store.get(); let after = before;
        for (const [scope, items] of Object.entries(before)) if (items.some((i) => i.type === "credential" && i.id === name)) after = store.setItem(scope, "credential", name, null).after;
        const notified = after !== before ? onAttachmentsChanged(before, after) : (bridge ? bridge.credentialsChanged() : 0);
        if (security) security.record({ kind: "credentials", what: "Removed the credential " + name, who });
        return sendJson(res, 200, { ok: true, notified, ...view(req) });
      }
      return sendJson(res, 400, { ok: false, error: "bad op: must be add, edit or remove" });
    });
  }
  // The values a chat starts with (src/terminals/index.ts launch, at a start or resume only): of the credentials that apply to it (its own ticks, its project's, everywhere's),
  // those with "Load into the chat's environment" on, read now with the manager's CLI on this machine. A new chat brings its project and own ticks (hint), which are not saved yet.
  function credentialEnv(t, { hint } = {}) {
    if (!credentials || !t || t.source === "login" || t.source === "workflow") return { env: {}, notes: [] };
    const list = credentials.list(); if (!list.some((e) => e.load)) return { env: {}, notes: [] };
    const project = hint && hint.project !== undefined ? hint.project : bridge ? bridge.projectFor(t) : null;
    let data = store.get();
    if (hint && Array.isArray(hint.attach)) data = { ...data, ["chat:" + t.id]: hint.attach.filter(A.validItem) };
    const names = A.resolve(data, { project: project || null, chats: [t.id] }).filter((r) => r.type === "credential" && r.state !== "excluded").map((r) => r.id);
    if (!names.length) return { env: {}, notes: [] };
    return CRED.resolveForChat(list, names, { env: process.env, log });
  }
  // MCP servers: names, transport, the environment variable names each needs and which of them this server lacks. Never a value.
  api.get("/api/v2/mcp", (req, res) => { const f = mcpPath(), all = MCPS.readServers(f); return sendJson(res, 200, { ok: true, file: f, servers: Object.entries(all).map(([name, def]) => MCPS.describe(name, def, process.env)) }); });
  if (setupMcp) setupMcp.routes(api, { readJson, sendJson, loginOf, deviceScope });      // Library > My setup: adopt a server, "Use only Byx's MCP servers" (v2/setup-mcp.js, /api/v2/setup/mcp)
  // Providers added from Settings (v2/custom-providers.js): the list never has a key in it; every change needs writeAllowed (api.post does that) and is audited.
  if (customProviders) {
    api.get("/api/v2/custom-providers", (req, res) => sendJson(res, 200, { ok: true, presets: customProviders.presets(), providers: customProviders.list() }));
    api.post("/api/v2/custom-providers", async (req, res) => {
      const m = await readJson(req, 16384) || {}, who = loginOf(req);
      try {
        if (m.op === "save") return sendJson(res, 200, { ok: true, provider: await customProviders.saveProviderChecked(m.provider, who), providers: customProviders.list() });
        if (m.op === "remove") return sendJson(res, 200, { ok: true, ...customProviders.removeProvider(m.id, who), providers: customProviders.list() });
        if (m.op === "test") return sendJson(res, 200, await customProviders.test(m.provider));
        return sendJson(res, 400, { ok: false, error: "bad op: must be save, remove or test" });
      } catch (e) { return sendJson(res, e && e.code === "missing" ? 404 : 400, { ok: false, error: e && e.code ? e.message : "could not save that provider" }); }
    });
  }
  // Which of claude, codex and copilot are on this engine's PATH and their versions (src/desktop/clis.ts): Byx Desktop's first run, and the short "CLIs on this Server" list
  // under a Server's New chat (owner, 2026-11-29). ?fresh=1 looks again ("Check again"). Found or not, a version, and the engine's OS family (so the install command shown
  // is the one for the machine the CLI runs on, not the browser's): no path, no login folder, nothing installed.
  const engineOs = process.platform === "win32" ? "win" : "unix";
  if (clis) api.get("/api/v2/clis", async (req, res, url) => sendJson(res, 200, { ok: true, os: engineOs, ...(await clis.status({ fresh: url.searchParams.get("fresh") === "1" })) }));
  // Logins of Claude Code, Copilot and Codex (v2/account-store.js): the folder each one lives in is shown here (this is the settings page, behind the same gate), never a credential.
  if (accountStore) {
    api.get("/api/v2/logins", (req, res) => sendJson(res, 200, { ok: true, accounts: accountStore.list(), found: accountStore.found ? accountStore.found() : [], tools: accountStore.tools(), os: engineOs }));
    // What a new account starts with: shared setup on or off, how many items were linked into this account's folder, and what could not be (sentences, no paths).
    const startOf = (account, who) => {
      if (!sharedSetup) return {};
      const shared = { enabled: !!sharedSetup.state().enabled, linked: 0, problems: [] };
      try { const r = sharedSetup.recheck(who); shared.linked = (r.perAccount || {})[account.id] || 0; shared.problems = [...new Set((r.problems || []).filter((p) => p.account === account.id).map((p) => String(p.error).slice(0, 200)))]; }      // shared-setup.js answers in fixed sentences (the file system's own words go to its log); each one once
      catch (e) { if (shared.enabled) shared.problems.push("the shared setup could not be linked"); /* the account is added either way */ }
      return { shared };
    };
    api.post("/api/v2/logins", async (req, res) => {
      const m = await readJson(req, 8192) || {}, who = loginOf(req);
      try {
        if (m.op === "add") { const account = accountStore.add(m, who); return sendJson(res, 200, { ok: true, account, ...startOf(account, who), accounts: accountStore.list() }); }
        if (m.op === "adopt") { const account = accountStore.adopt(m, who); return sendJson(res, 200, { ok: true, account, ...startOf(account, who), accounts: accountStore.list(), found: accountStore.found() }); }
        if (m.op === "rename") { const account = accountStore.rename(m.id, m.label, who); return sendJson(res, 200, { ok: true, account, accounts: accountStore.list() }); }
        if (m.op === "remove") return sendJson(res, 200, { ok: true, ...accountStore.remove(m.id, who), accounts: accountStore.list() });
        return sendJson(res, 400, { ok: false, error: "bad op: must be add, adopt, rename or remove" });
      } catch (e) { return sendJson(res, e && e.code === "missing" ? 404 : 400, { ok: false, error: e && e.code ? e.message : "could not change the accounts" }); }
    });
  }
  // Find Chrome browsers (src/accounts/chrome-browsers.ts): it starts programs, so it needs the write check. The body is ignored. The audit line has no browser names.
  if (chromeBrowsers) {
    api.post("/api/v2/logins/chrome-browsers", async (req, res) => {
      const who = loginOf(req), accounts = await chromeBrowsers.check();
      const asked = accounts.filter((a) => !["skipped", "signed_out", "not_installed"].includes(a.state)).length;
      try { security.record({ kind: "account", what: "Asked " + asked + " Claude account" + (asked === 1 ? "" : "s") + " which Chrome browsers are connected", who, res: "ok" }); } catch { /* the audit tap must never break an answer */ }
      return sendJson(res, 200, { ok: true, accounts });
    });
  }
  // Share my setup between accounts (v2/shared-setup.js). The body never carries a path: the server builds every one from the account table and fixed names.
  if (sharedSetup) {
    const SHARED_CODES = ["bad", "off", "missing", "exists", "failed"];
    api.get("/api/v2/shared", (req, res) => sendJson(res, 200, { ok: true, ...sharedSetup.view() }));
    api.post("/api/v2/shared", async (req, res) => {
      const m = await readJson(req, 40000) || {}, who = loginOf(req);
      try {
        if (m.op === "set") return sendJson(res, 200, { ok: true, ...sharedSetup.set({ enabled: m.enabled, items: m.items }, who) });
        if (m.op === "recheck") return sendJson(res, 200, { ok: true, ...sharedSetup.recheck(who) });
        if (m.op === "instructions") return sendJson(res, 200, { ok: true, ...sharedSetup.saveInstructions(m.text, who) });
        if (m.op === "import") return sendJson(res, 200, { ok: true, ...sharedSetup.importInstructions(String(m.account || ""), { overwrite: m.overwrite === true }, who) });
        if (m.op === "merge") return sendJson(res, 200, { ok: true, ...(await sharedSetup.merge(String(m.account || ""), who)) });      // Project memory: one account's own notes into the memory store
        return sendJson(res, 400, { ok: false, error: "bad op: must be set, recheck, instructions, import or merge" });
      } catch (e) { return sendJson(res, e && e.code === "exists" ? 409 : e && e.code === "missing" ? 404 : 400, { ok: false, error: e && SHARED_CODES.includes(e.code) ? e.message : "could not change the shared setup", code: e && SHARED_CODES.includes(e.code) ? e.code : undefined }); }      // only shared-setup.js's own refusals are passed on: a file system error's text has paths in it
    });
  }
  if (home && dataDir) require("./setup-adopt").createSetupAdopt({ home, dataDir, accounts: () => (accountStore ? accountStore.list() : []), defaultStore: () => (sharedSetup ? sharedSetup.dir() : ""), env: process.env, log, audit: (e) => security.record(e) }).routes(api, { readJson, sendJson, loginOf, deviceScope });      // the setup store and Adopt (v2/setup-adopt.js)
  api.get("/api/v2/earlier-chats", async (req, res) => sendJson(res, 200, { ok: true, chats: earlierHistory ? await earlierHistory.list() : [] }));
  api.get(/^\/api\/v2\/earlier-chats\/([^/]+)$/, async (req, res, url, pc) => {
    let id = ""; try { id = decodeURIComponent(pc[1]); } catch { return sendJson(res, 400, { ok: false, error: "bad id", code: "bad_id" }); }
    const r = earlierHistory ? await earlierHistory.read(id) : { ok: false, code: "no_such_chat", error: "no such earlier chat" };
    return sendJson(res, r.ok ? 200 : r.code === "bad_id" ? 400 : r.code === "failed" ? 500 : 404, r);
  });
  api.get("/api/v2/changelog", (req, res) => sendJson(res, 200, { ok: true, ...changelog.get() }));
  setupMemory.routes(api, { readJson, sendJson, loginOf, deviceScope });
  api.get("/api/v2/settings", (req, res) => sendJson(res, 200, { ok: true, settings: settings.get(loginOf(req)) }));
  api.post("/api/v2/settings", async (req, res) => {
    const patch = await readJson(req, 65536), r = settings.set(loginOf(req), patch);
    // the archived chats changed: that login's other sockets are told at once (a Byx Desktop linked here mirrors this console's Chats, web/src/lib/linkedServers.js)
    if (r.ok && patch && patch.sidebar && Array.isArray(patch.sidebar.archived)) bcastLogin(loginOf(req), { type: "v2_sidebar_archived", archived: archivedTerms(r.settings) });
    if (r.ok && patch && patch.tabs) bcastLogin(loginOf(req), { type: "v2_tabs", tabs: r.settings.tabs });      // the open chat tabs changed on one device: the others follow (web/src/app.js)
    return sendJson(res, r.ok ? 200 : 400, r);
  });
  // Custom prompts (v2/prompts.js): per login, pasted into a chat from the @ menu.
  api.get("/api/v2/prompts", (req, res) => sendJson(res, 200, { ok: true, prompts: prompts.list(loginOf(req)) }));
  api.post("/api/v2/prompts", async (req, res) => {
    const login = loginOf(req), m = await readJson(req, 65536), op = m && m.op;
    const r = op === "create" ? prompts.create(login, { title: m.title, body: m.body })
      : op === "update" ? prompts.update(login, String(m.id || ""), { ...("title" in m ? { title: m.title } : {}), ...("body" in m ? { body: m.body } : {}) })
      : op === "delete" ? prompts.remove(login, String(m.id || ""))
      : { ok: false, error: "bad op: must be create, update or delete" };
    return sendJson(res, r.ok ? 200 : r.error === "not found" ? 404 : 400, r);
  });

  async function handleApi(req, res, url) {
    const p = url.pathname;
    if (security.matches(p)) return security.handleApi(req, res, url);
    if (claudeMemory.matches(p)) return claudeMemory.handleApi(req, res, url);
    if (syncedView && syncedView.matches(p)) return syncedView.handleApi(req, res, url);
    if (syncOutView && syncOutView.matches(p)) return syncOutView.handleApi(req, res, url);
    if (bypassView.matches(p)) return bypassView.handleApi(req, res, url);
    if (flows.matches(p)) return flows.handleApi(req, res, url);
    if (files.matches(p)) return files.handleApi(req, res, url, { sendJson });       // read-only file explorer: before the bridge, which would answer any /api/v2/term/ path
    try {
      if (p.startsWith("/api/v2/push/")) return await push.handleApi(req, res, url, { readJson, needPost, loginOf, sendJson });   // D2
      if (bridge && (p === "/api/v2/term" || p.startsWith("/api/v2/term/") || p.startsWith("/api/v2/term-images/") || p === "/api/v2/term-files" || p.startsWith("/api/v2/term-files/"))) return await bridge.handleApi(req, res, url, { readJson, needPost, needUpload, sendJson });   // D2
      if (await api.handle(req, res, url)) return;
      return sendJson(res, 404, { ok: false, error: "not found" });
    } catch (e) {
      const msg = String((e && e.message) || e).slice(0, 200), st = statusOf(e);
      return sendJson(res, st !== 500 ? st : /^bad |must be/.test(msg) ? 400 : 500, { ok: false, error: msg });
    }
  }

  // ---- WebSocket: "v2_sync" asks for the current state of everything pushed (this person's settings, notes still waiting)
  function handleWs(m, { reply, login, ws }) {
    if (handleModels(m, reply)) return true;
    if (bridge && bridge.handleWs(m, { reply, login, ws })) return true;      // D2: v2_term_*
    if (liveBrowser && liveBrowser.handleWs(m, { reply, login, ws })) return true;      // the Browser tab: v2_web_*
    if (usage.handleWs(m, { reply, login, ws })) return true;      // Server usage: v2_server_usage_sub
    if (m.type !== "v2_sync") return false;
    reply({ type: "v2_settings", settings: settings.get(login) });
    const waiting = [];
    if (bridge) waiting.push(...bridge.pendingNotes());
    reply({ type: "attach_pending", pending: waiting });
    return true;
  }

  return { credentialEnv, record: (e) => security.record(e), handleApi, handleWs, observeEvent: (e) => security.observeEvent(e), start: () => { if (liveBrowser) liveBrowser.start(); if (bridge) bridge.start(); usage.start(); }, stop: () => { offAccounts(); flows.stop(); if (chromeBrowsers) chromeBrowsers.stop(); if (liveBrowser) liveBrowser.stop(); if (bridge) bridge.stop(); usage.stop(); security.stop(); }, push, bridge, _store: store };
}

module.exports = { createV2 };
