"use strict";
// Wires the v2 pieces (attach model, skill discovery, settings, push, files, the terminal bridge, memory, MCP list, custom providers) into server.js with as little touching of it as possible.
// server.js calls:   const V2 = require("./v2").createV2({...});   V2.handleApi(req, res, url)   V2.handleWs(m, ctx)
//                    V2.start()   V2.stop()
// Chats are Claude Code terminals (terminals.js, through v2/terminal-bridge.js). `earlierHistory` (earlier-history.js) is the read-only list of the old chats.
// The HTTP routes sit AFTER server.js's identity and step-up gates, in one route table (server/http-kit.js createRoutes): each module adds its own, in the order of the list
// "routes, in order" below, and every GET says there what a Read only paired device gets. Nothing is registered in this file.
const path = require("path");
const { createRoutes, answerError } = require("../server/http-kit");
const A = require("./attachments");
const ACC = require("../server/accounts");
const { isInside } = require("../server/paths");
const { isDesktop } = require("../src/profile.ts");             // the desktop profile keeps its own things under the data folder (src/platform/dirs.ts)
const PLAT_DIRS = () => require("../src/platform/index.ts").defaultDirs(process.env);
const { skillRoutes } = require("./skills");
const { createSettings, settingsRoutes, reducedSettings } = require("./settings");
const { createPrompts } = require("./prompts");
const { createPush } = require("./push");
const { createBridge } = require("./terminal-bridge");
const LISTS = require("./model-lists");                                 // each account's model list: read when a client asks, never on a timer
const { imagesDirOf, moveStrayImages } = require("../src/terminals/imagesDir.ts");
const { createFiles, protectedDirs, privateDirs, protectedAt, real: realPath } = require("./files");
const { createChangelog } = require("./changelog");           // What's new page data (scripts/gen-changelog.js writes it)
const { createSecurity } = require("./security");              // Security screen: audit log, lock now, panic switch
const { createClaudeMemory, memoryDirOf } = require("./claude-memory");      // Memory screen: a store of Claude memory notes (a git repo of notes, outside this folder)
const { accountRoutes, loginRoutes, chromeBrowserRoutes, chromeProfileRoutes } = require("./account-store");
const { customProviderRoutes } = require("./custom-providers");
const { crosstalkRoutes } = require("./crosstalk");
const { sharedSetupRoutes } = require("./shared-setup");
const { earlierChatRoutes } = require("../server/earlier-history");
const { cliRoutes } = require("../src/desktop/clis.ts");
const { createBypass } = require("./bypass");                                // Byx Desktop's "Allow Bypass perms" switch
const { createFlows } = require("./flows");                                   // Workflows: short chains of steps, started by hand, on an API key only (v2/flows/)
const { createSynced } = require("./synced");                                // Fleet > Synced from devices: the read-only records paired Byx Desktops sent (sync-store.js)
const { createSyncOutRoutes } = require("./sync-out");                       // Byx Desktop: the per-Server Sync choice and state (sync-desktop.js)
const VOICE = require("./voice");                                              // voice input: speech to text with whisper-cli, on this machine
const VOICE_LIVE = require("./voice-live");                                    // the live words while speaking: sherpa-onnx in a helper process
const { createServerUsage } = require("./server-usage");                    // Settings > Server usage (src/sysstats): GET /api/v2/server-usage and the v2_server_usage_sub ws message
const { mcpRoutes } = require("../server/mcp");                            // Library > MCP: the servers listed in one JSON file (read-only)
const CRED = require("../server/credentials");                         // Library > Credentials: references into a password manager, never values (credentials.js)

function createV2({ dataDir, termsDir = process.env.BYX_TERMINALS_DIR, home, projScan, bcast: bcastRaw, bcastLogin = () => 0, sendJson, writeAllowed, earlierHistory = null, log = () => {}, terminals = null, liveBrowser = null, customProviders = null, accountStore = null, chromeBrowsers = null, chromeSetup = null, crosstalk = null, clis = null, sharedSetup = null, termAccounts, createAccounts = undefined, defaultAccount, pushSender = null, stepUp = null, panic = null, pairing = null, synced = null, syncAccept = null, syncOut = null, bypass = null, memoryDir = undefined, mcpFile = undefined, worktreeRoot = undefined, libraryDir = "", sysStats = null, credentials = null, setupMcp = null, deviceScope = () => "", voice = undefined, changelogFile = path.join(__dirname, "..", "changelog.json") }) {
  const changelog = createChangelog({ file: changelogFile });
  let security = null;                                            // the Security screen's audit log (v2/security.js), created below
  const bcast = bcastRaw;
  const store = A.createStore({ file: path.join(dataDir, "attachments.json"), log });
  const settings = createSettings({ file: path.join(dataDir, "settings.json"), log });
  const prompts = createPrompts({ file: path.join(dataDir, "prompts.json"), log });
  // ---- terminal bridge and web push (lane D2, contract in v2/terminal-bridge.README.md)
  // The desktop profile has no Web Push: a notification goes through pushSender (server.js: a v2_notify message to the app's shell, which shows it natively).
  const push = createPush({ dataDir, getPrefs: (login) => settings.notifyPrefs(login), sender: pushSender, local: isDesktop(process.env), log });
  // Synced records (a Server only): read here for the console and for the bridge's "Continue here in a new chat"; made below, once the bridge is.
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
  const projectOf = (s) => {
    if (s.tchat) return s.project || null;                       // a terminal chat knows the project it was made in (its worktree's folder is not inside it)
    for (const p of projScan()) if (isInside(s.cwd, p.path)) return p.name;
    return null;
  };
  // The chats that take attachment notes: the Claude Code terminals (their notes are delivered by the terminal bridge, see v2/terminal-bridge.js).
  const allChats = () => (bridge ? bridge.chats() : []);
  const sessionFor = (key) => allChats().find((s) => s.id === key) || null;      // a terminal chat is known by its terminal id for good: ids survive restarts and moves

  // ---- change notes: the terminal bridge keeps each chat's own baseline and delivers by itself
  function onAttachmentsChanged(before, after) { return bridge ? bridge.attachmentsChanged(before, after) : 0; }

  // The Files tab browses the folder the SERVER has on record for that terminal (terminals.js t.cwd); the page sends only a relative path.
  // SG-9: whole folders the explorer never opens, however they are reached (a link, a junction, a terminal started in or above them): see protectedDirs in v2/files.js. The one hole is
  // the chats' own worktrees, which sit in the data folder on the desktop profile only (src/platform/dirs.ts); a Server keeps the whole data folder protected, as before.
  const protectDirs = () => protectedDirs({ desktop: isDesktop(process.env), dataDir, worktreeRoot, termsDir, chromeBase: require("../server/chrome-profile").baseDir(), env: process.env, home });
  const files = createFiles({ rootOf: (id) => { const t = terminals && terminals.get ? terminals.get(id) : null; return t && typeof t.cwd === "string" ? t.cwd : null; }, protect: protectDirs, hidden: () => hiddenDirs(), log });
  // What a Read only paired device is not shown either, however it is reached: the memory store, the shared folder, every login folder (listed or only found), the MCP file, the library
  // (with the credentials list in it) and Google Chrome's profiles. A project's own files, its .mcp.json too, stay as they are.
  const privateCheck = () => { const hidden = protectedAt(hiddenDirs()); return (p) => hidden(realPath(p)); };      // made for one answer: (path) => whether a Read only device is not told of it
  const hiddenProjects = () => { const hidden = privateCheck(); return new Set(projScan().filter((p) => hidden(p.path)).map((p) => p.name)); };      // the names of projects that are such a place
  const skillList = skillRoutes({ home, projects: projScan, hiddenProjects });
  // A login's settings for such a device. The sidebar names a project by its folder in lower case with "/" (web/src/lib/group.js norm), so its keys are looked up among the folders of the
  // projects and chats that are here: one of a hidden folder, or of none that is known, is left out.
  const readOnlySettings = (s) => {
    const hidden = privateCheck(), key = (p) => String(p || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase(), projects = projScan(), gone = projects.filter((p) => hidden(p.path)), no = new Set(), yes = new Set(["~"]);
    for (const dir of new Set([...projects.map((p) => p.path), ...allChats().map((c) => c.cwd)].filter(Boolean))) (hidden(dir) ? no : yes).add(key(dir));
    const names = new Set(gone.map((p) => p.name)), shown = skillList.shown(names);
    return reducedSettings(s, { folder: (k) => (k.startsWith("project:") ? !names.has(k.slice(8)) : yes.has(key(k)) && !no.has(key(k))), skill: (id) => shown.has(id) });
  };
  const hiddenDirs = () => privateDirs([memoryDir || memoryDirOf(home), sharedSetup && sharedSetup.dir(), mcpPath(), libraryDir, chromeSetup && chromeSetup.dir && chromeSetup.dir(), ...(accountStore ? [...[...accountStore.list(), ...(accountStore.found ? accountStore.found() : [])].map((a) => a.folder), ...(accountStore.removed ? accountStore.removed() : [])] : [])]);

  security = createSecurity({ dataDir, stepUp, panic, pairing, auditOnly: isDesktop(process.env), log, bcast, push });      // bcast, push: a link request's banner and notification      // desktop: the audit log only (no lock, no panic: Quit stops everything)
  const syncOutView = syncOut ? createSyncOutRoutes({ out: syncOut.out, recordOf: syncOut.recordOf }) : null;
  if (synced) syncedView = createSynced({ store: synced, accept: syncAccept, pairing, bridge: () => bridge, log });

  const bypassView = createBypass({ bypass, allowed: () => !!terminals && terminals.allowBypass === true, bridge: () => bridge, bcast });
  const flows = createFlows({ dataDir, accounts: ACC, credentials, allowBypass: () => !!terminals && terminals.allowBypass === true, worktreeRoot: worktreeRoot || path.join(dataDir, "worktrees"),
    projects: () => projScan().map((p) => ({ name: p.name, path: p.path })), privateCheck: () => privateCheck(), bcast, push, log, record: (e) => { try { security.record(e); } catch { /* the audit tap must never break a change */ } } });

  // ---- Claude memory (v2/claude-memory.js): browse and edit the memory store. BYX_MEMORY overrides the folder (default ~/byx-memory, outside the app's own folder).
  const claudeMemory = createClaudeMemory({ dir: memoryDir || memoryDirOf(home), log, audit: (e) => { try { security.record(e); } catch { /* the audit tap must never break an edit */ } } });
  const setupMemory = require("./setup-memory").createSetupMemory({ home, dataDir, accounts: () => (accountStore ? accountStore.list() : []), memoryDir: memoryDir || memoryDirOf(home), log, audit: (e) => { try { security.record(e); } catch { /* the audit tap must never break an adopt */ } } });      // the setup map's memory adopt
  // ---- MCP servers (mcp.js): read-only list from one JSON file. BYX_MCP overrides it (default ~/.byx/mcp.json). Claude Code's own ~/.claude.json is never read.
  const mcpPath = () => mcpFile || process.env.BYX_MCP || (isDesktop(process.env) ? PLAT_DIRS().own.mcp : path.join(home, ".byx", "mcp.json"));

  const setupScan = require("./setup-scan").createSetupScan({ home, dataDir, accounts: () => (accountStore ? accountStore.list() : []), found: () => (accountStore && accountStore.found ? accountStore.found() : []), projects: projScan, storeDir: () => (sharedSetup ? sharedSetup.dir() : ""), mcpFile: mcpPath, memoryDir: memoryDir || memoryDirOf(home), env: process.env, log, audit: (e) => security.record(e) });      // Setup scan: consent, then a read-only inventory of what the accounts already have (v2/setup-scan.js)
  // Server usage: the machine's load (src/sysstats/sampler.ts). With no sampler (or an OS without a reader) the page says it is not supported here.
  const usage = createServerUsage({ stats: sysStats });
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
  const setupAdopt = home && dataDir ? require("./setup-adopt").createSetupAdopt({ home, dataDir, accounts: () => (accountStore ? accountStore.list() : []), defaultStore: () => (sharedSetup ? sharedSetup.dir() : ""), env: process.env, log, audit: (e) => security.record(e) }) : null;      // the setup store and Adopt (v2/setup-adopt.js)

  // Voice input (v2/voice.js). voice: tests pass their own, or null for none; the live words (v2/voice-live.js) run only with the built-in one.
  const voiceSvc = voice === undefined ? VOICE.createVoice({ dataDir, log }) : voice;
  const voiceLive = voiceSvc && voice === undefined ? VOICE_LIVE.createVoiceLive({ dataDir, log }) : null;

  // ---- HTTP: the routes, in order. No path is in two of them (test/v2-routes.test.js), so the order decides no answer; it is the order they are listed in.
  const table = createRoutes({ send: sendJson, writeAllowed, deviceScope, onError: answerError });
  for (const add of [
    security.routes,
    claudeMemory.routes,
    syncedView && syncedView.routes,
    syncOutView && syncOutView.routes,
    bypassView.routes,
    flows.routes,
    files.routes,
    push.routes,
    bridge && bridge.routes,
    skillList,
    setupScan.routes,
    usage.routes,
    accountRoutes({ accounts: ACC, accountStore }),
    A.attachmentRoutes({ store, chatOf: sessionFor, projectOf, changed: onAttachmentsChanged, hiddenProjects }),
    credentials && CRED.credentialRoutes({ credentials, attachments: store, record: (e) => security.record(e), changed: () => (bridge ? bridge.credentialsChanged() : 0), attachmentsChanged: onAttachmentsChanged }),
    mcpRoutes(mcpPath),
    setupMcp && setupMcp.routes,
    customProviders && customProviderRoutes(customProviders),
    clis && cliRoutes(clis),
    accountStore && loginRoutes({ accountStore, sharedSetup, chromeSetup }),
    accountStore && chromeSetup && chromeProfileRoutes({ chromeSetup, accountStore, record: (e) => security.record(e) }),
    chromeBrowsers && chromeBrowserRoutes({ chromeBrowsers, record: (e) => security.record(e) }),
    sharedSetup && sharedSetupRoutes(sharedSetup),
    crosstalk && crosstalkRoutes({ crosstalk, record: (e) => security.record(e) }),
    setupAdopt && setupAdopt.routes,
    earlierChatRoutes(earlierHistory),
    changelog.routes,
    setupMemory.routes,
    settingsRoutes({ settings, bcastLogin, readOnly: readOnlySettings }),
    prompts.routes,
    voiceSvc && VOICE.voiceRoutes({ voiceSvc, voiceLive }),
  ]) if (add) add(table);
  const handleApi = async (req, res, url) => { if (!(await table.handle(req, res, url))) sendJson(res, 404, { ok: false, error: "not found" }); };

  // ---- WebSocket: "v2_sync" asks for the current state of everything pushed (this person's settings, notes still waiting)
  function handleWs(m, { reply, login, ws }) {
    if (handleModels(m, reply)) return true;
    if (bridge && bridge.handleWs(m, { reply, login, ws })) return true;      // D2: v2_term_*
    if (liveBrowser && liveBrowser.handleWs(m, { reply, login, ws })) return true;      // the Browser tab: v2_web_*
    if (usage.handleWs(m, { reply, login, ws })) return true;      // Server usage: v2_server_usage_sub
    if (m.type !== "v2_sync") return false;
    const mine = settings.get(login); reply({ type: "v2_settings", settings: ws && ws.byxReadOnly && ws.byxReadOnly() ? readOnlySettings(mine) : mine });
    const waiting = [];
    if (bridge) waiting.push(...bridge.pendingNotes());
    reply({ type: "attach_pending", pending: waiting });
    return true;
  }

  return { credentialEnv, privateCheck, record: (e) => security.record(e), handleApi, routes: table.list, handleWs, observeEvent: (e) => security.observeEvent(e), start: () => { if (liveBrowser) liveBrowser.start(); if (bridge) bridge.start(); usage.start(); }, stop: () => { offAccounts(); flows.stop(); if (chromeSetup) chromeSetup.open.stop(); if (chromeBrowsers) chromeBrowsers.stop(); if (crosstalk) crosstalk.stop(); if (liveBrowser) liveBrowser.stop(); if (bridge) bridge.stop(); usage.stop(); security.stop(); }, push, bridge, _store: store };
}

module.exports = { createV2 };