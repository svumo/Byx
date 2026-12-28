// Byx: loopback-only bridge. Reach it ONLY via `tailscale serve` (which injects identity headers).
//
// Opt-in behaviours (both OFF unless the host sets them; read by terminals.js, see its header):
//   BYX_AUTO_TRUST=1    press Enter on Claude Code's "Do you trust this folder?" dialog for a folder Byx itself listed
//   BYX_ALLOW_BYPASS=1  start terminals with --allow-dangerously-skip-permissions and offer the bypassPermissions mode in the picker (Byx Desktop: also Settings > Approvals and audit > Allow Bypass perms)
require("./secure-file").ownerOnlyProcess();      // SG-6, before anything else: umask 077 (every file and folder Byx makes is its owner's only) and no data folder of another user
const http = require("http"), fs = require("fs"), path = require("path");
const { WebSocketServer } = require("ws");
const { tailscaleWhois } = require("./auth");
const { applySecurityHeaders, appCsp, applyCors } = require("./security-headers");
const { createGate } = require("./gate");
const { createEarlierHistory } = require("./earlier-history");
const { createLibrary } = require("./library");
const { createChatStarter } = require("./chat-start");
const { createProject, sameFolder } = require("./projects");
const { discoverProjects, NO_LIMIT } = require("./discover");
const { isInside } = require("./paths");
const { createServers } = require("./servers");
const { readBody, sendJson, replyError, needPost } = require("./http-kit");
const { createRouter } = require("../src/http/router.ts");      // the route table (src/http/router.ts)
const { frontVersion } = require("../src/http/version.ts");     // the front-end's version, worked out once at startup
const { hello: PROTOCOL_HELLO, clientTooOld, DEVICE_ROUTES } = require("../src/protocol.ts");      // the protocol level hello and the device routes

// The profile (src/profile.ts): unset or "server" is a Server as always; "desktop" is Byx Desktop's engine; anything else refuses to start.
const PROFILE = require("../src/profile.ts").profileOrExit(process.env);
// The desktop profile's startup contract with its shell (src/desktop/startup.ts): the per-launch secret is read and deleted from the environment first, before anything
// could hand it on (kept in that module's memory for the local gate below, never logged); the Server's tailnet settings refuse the start; PORT=0 (or none) is a free port,
// reported by the one "BYX_READY <port>" line on stdout once listening.
const DESKTOP = PROFILE === "desktop";
const STARTUP = require("../src/desktop/startup.ts");
// The app origins the local gate accepts (BYX_UI_ORIGIN, local-auth.js) are checked here too, so a bad one is refused on stderr, before the log file takes stderr over.
const UI_ORIGINS = DESKTOP ? (() => { try { STARTUP.takeLaunchSecret(process.env); STARTUP.refuseTailnet(process.env); return require("./local-auth").uiOrigins(process.env); } catch (e) { console.error("byx: " + e.message); process.exit(1); } })() : null;
const PORT = (() => { try { return STARTUP.listenPort(process.env, PROFILE); } catch (e) { console.error("byx: " + e.message); process.exit(1); } })();      // a Server: +PORT || 8601, as always
let boundPort = PORT;      // the port really listened on (PORT=0 on the desktop profile is the OS's pick), set once listening
// Required on a Server, no default: with no allowed login configured the server refuses to start (fail closed). The desktop profile has no Tailscale logins (refused above):
// the local gate (local-auth.js, below) lets in the app's webview with the launch secret instead.
const ALLOWED = (process.env.BYX_ALLOWED || "").toLowerCase().split(",").map((s) => s.trim()).filter(Boolean);
if (!ALLOWED.length && !DESKTOP) { console.error("byx: BYX_ALLOWED is not set. Set it to the Tailscale login(s) allowed in, comma separated (e.g. you@example.com). Refusing to start."); process.exit(1); }
// Optional device allowlist (tailnet machine names, comma separated). Empty = any device signed in as an allowed login.
// Connections are logged as "access <login> via <device>" so you can see the names to put here.
const DEVICES = (process.env.BYX_DEVICES || "").split(",").map((s) => s.trim()).filter(Boolean);
const REPO = path.join(__dirname, "..");      // the checkout folder: public/, data/ and scripts/ sit beside server/
const PUB = path.join(REPO, "public");
const PLAT = require("../src/platform/index.ts");      // what differs per operating system (src/platform)
const LOG = require("../src/lib/log.ts");               // "<time> <level> <scope>: message" on stdout / stderr (src/lib/log.ts)
// home (USERPROFILE on Windows, HOME elsewhere), projects root, data folder, and Byx's own things (DIRS.own: the home folder on a Server, the data folder on the desktop profile,
// which refuses to start without BYX_DATA; src/platform/dirs.ts)
const DIRS = (() => { try { return PLAT.defaultDirs(process.env, { root: REPO }); } catch (e) { console.error("byx: " + e.message); process.exit(1); } })();
const OWN = DIRS.own;
const HOME = DIRS.home;
const clients = new Set();
// The desktop profile: the shell's own sockets (desktop/src-tauri/src/notify.rs, gate fromShell), the ones that turn a v2_notify into a native notification. The webview ignores v2_notify.
const shellClients = new Set();
const MASK = require("./credential-mask");      // Library > Credentials: a value Byx loaded for a chat leaves this process as "[credential <name>]" (credential-mask.js)
const READ_ONLY = require("./read-only");      // what a Read only paired device is sent of chat rows and socket messages
const { wire } = require("../src/lib/wire.ts");      // a message that goes to several sockets is stringified once (src/lib/wire.ts)
const wireFor = (req, o) => wire(GATE.deviceScope(req) === "read" ? READ_ONLY.message(o) : o);      // the scope as it is now: a change of it holds for an open socket too
const bcastTo = (set, o) => { const s = MASK.mask(JSON.stringify(o)); let r = null, n = 0; for (const c of set) if (c.readyState === 1) { c.send(c.byxReadOnly && c.byxReadOnly() ? (r = r || MASK.mask(JSON.stringify(READ_ONLY.message(o)))) : s); n++; } return n; };      // -> how many sockets it reached
const bcast = (o) => bcastTo(clients, o);
const bcastLogin = (login, o) => bcastTo([...clients].filter((c) => c.byxLogin === String(login || "").toLowerCase()), o);      // only that login's sockets (a paired device's are its owner's): v2_sidebar_archived
const ACC = require("./accounts");                       // the accounts a terminal can be started on (accounts.js): BYX_ACCOUNTS, data/accounts.json, or one default account on ~/.claude
// Where Byx keeps its own state (terminals.json, settings.json, push subscriptions, the audit log). BYX_DATA overrides it, for tests and for a second copy.
const DATA = DIRS.data;
// The desktop profile logs to <data>/logs/engine.log, rotated by size (5 x 5 MB, src/lib/rotating-log.ts). stdout carries nothing but the ready line (the shell reads it),
// so everything printed there goes to the file only, and so does stderr once this is in place (a refusal before it still reaches stderr, for the shell to show). STDOUT is the real stdout, kept for the ready line.
// Before the data folder is locked down, so a warning from that is in the file too (the file is made owner-only on its own, secure-file.js).
const STDOUT = DESKTOP ? (() => { const RL = require("../src/lib/rotating-log.ts"), ENGINE_LOG = RL.createRotatingLog({ file: path.join(DATA, "logs", "engine.log"), createLocked: (f) => require("./secure-file").createLockedFile(f) }); const toStderr = RL.captureStream(process.stderr, ENGINE_LOG); return RL.captureStream(process.stdout, ENGINE_LOG, { fallback: toStderr }); })() : null;      // a line the log refuses goes to stderr, never ahead of the ready line
// SG-6: the data folder (secrets, audit log, push keys, provider keys) is readable by its owner only, and so is everything created in it later (secure-file.js).
try { fs.mkdirSync(DATA, { recursive: true }); require("./secure-file").lockDownDir(DATA); } catch (e) { console.error("byx: could not restrict the data folder to its owner (" + String(e.code || e.message).slice(0, 100) + "): secrets are still written one file at a time with owner-only permissions"); }
// Under a service (src/service/profile.ts: systemd's INVOCATION_ID, or Byx's launchd agent's XPC_SERVICE_NAME).
const SERVICE = require("../src/service/profile.ts");
const UNDER_SERVICE = SERVICE.underService(process.env);
// Byx's launchd agent: launchd never rotates ~/Library/Logs/byx/byx.log, so Byx does (copytruncate past 20 MB, at startup and every 30 minutes; src/service/logrotate.ts). Elsewhere: nothing.
require("../src/service/logrotate.ts").startLogRotation({ env: process.env, home: HOME, secure: require("./secure-file"), log: (s) => console.log(s) });
// Under a service, the server's own access check: can this node list the projects root? On macOS the privacy rules (TCC) can deny a launchd-run node what Terminal may read,
// and the doctor (run in Terminal) cannot see that. A folder listing only, written to <data>/startup-checks.json (owner-only); the doctor reads it.
if (UNDER_SERVICE) { const r = SERVICE.writeStartupChecks({ dataDir: DATA, root: DIRS.projects, secure: require("./secure-file") }); if (!r.check.ok) console.error("byx: the projects folder " + DIRS.projects + " cannot be listed (" + r.check.code + ")" + (r.check.code === "EPERM" ? ": macOS privacy settings deny it to this node; see docs/macos.md" : "")); }

// Earlier chats (earlier-history.js): the read-only history of the old chats (nothing in it runs an agent).
const EARLIERHIST = createEarlierHistory({ dir: process.env.BYX_SESSIONS_DIR || OWN.sessions, accountsFile: path.join(DATA, "session-accounts.json"), log: LOG.scoped("history") });

// The access gate (gate.js): Tailscale identity, device allowlist, second factor (TOTP and passkeys), CSRF guard, and the /unlock, /2fa and /api/passkey pages.
// Every decision about who may reach the rest of this file is made there; this file only asks it (gate.checkHttp / gate.checkUpgrade below).
const log = LOG.scoped("server");
// ---- Construction order. The singletons below are built top to bottom, each from the ones above it; nothing is handed one that does not exist yet.
// Where one has to call a later one at run time (the outside detector asks the terminals for their own pids, the terminals ask the shared setup
// for MCP flags, the stores and the live browser write to the audit log in V2), the call goes through `built`, which is filled in as each one
// is made. Such calls only happen once requests come in; one made too early fails with a plain message, not a variable read before it is set.
const built = {};
const later = (name) => { const v = built[name]; if (!v) throw new Error("byx: " + name + " is used before it is built (server.js construction order)"); return v; };
// The audit tap the stores and the live browser are given: it writes to V2's audit log. An event from before V2 exists is dropped, as it always was (none is sent that early).
const audit = (e) => { try { later("v2").record(e); } catch { /* the audit tap must never break a save or the browser */ } };
// The desktop profile: the launch secret and the app's origins (both taken and checked above) make the local gate (local-auth.js), which checks the secret again.
// The port in the exact-Host check is the one the server really listens on, asked at request time.
const LOCAL = DESKTOP ? (() => {
  try {
    return require("./local-auth").createLocalAuth({ secret: STARTUP.launchSecret(), origins: UI_ORIGINS, port: () => { const a = server.address(); return a && typeof a === "object" ? a.port : 0; } });
  } catch (e) { console.error("byx: " + e.message); process.exit(1); }
})() : null;
// Paired devices (devices.js, spec 7): the Byx Desktops that may use this Server, in <data>/devices.json (owner-only). A Server only: the desktop profile pairs with nobody.
// Pairing adds a device's tailnet name to BYX_DEVICES when that list is in use; its events go to the audit log through the gate's buffer.
const PAIRED = DESKTOP ? null : require("./devices").createPairing({ file: path.join(DATA, "devices.json"), deviceList: DEVICES, onEvent: (e) => GATE.audit.emit(e), log: LOG.scoped("devices") });
// Sync (sync-store.js, spec 8): the Session records paired Byx Desktops send, append-only, in <data>/sync/<device id>/ (owner-only; read-only here). A Server only.
// The console's "Accept synced records" switch (Fleet > Synced from devices) is on by default; with it off every Sync request is refused (403 sync_disabled).
// BYX_SYNC, when set, decides instead (0 or off: refused); BYX_SYNC_*_MB set the limits (docs/SETTINGS.md).
const SYNC = PAIRED ? require("./sync-store").createSyncStore({ dir: path.join(DATA, "sync"), limits: require("./sync-store").limitsFrom(process.env), onEvent: (e) => GATE.audit.emit(e), log: LOG.scoped("sync") }) : null;
const SYNC_ACCEPT = SYNC ? require("./sync-store").createAcceptSwitch({ file: path.join(DATA, "sync", "accept.json"), env: process.env.BYX_SYNC, onEvent: (e) => GATE.audit.emit(e), log: LOG.scoped("sync") }) : null;
const SYNC_ENV_OFF = /^(0|off|false|no)$/i.test(String(process.env.BYX_SYNC || "").trim());      // the hello names "sync" unless BYX_SYNC switched it off for good (the console switch can be turned on again)
const GATE = createGate({
  local: LOCAL,      // desktop: loopback + Host + Origin + launch secret instead of everything below (gate.js createLocalGate)
  paired: PAIRED,      // a Server: a paired device's routes, access tokens and socket tickets (gate.js checkDevice)
  logins: ALLOWED, devices: DEVICES, whois: (ip) => tailscaleWhois(ip), log,      // `tailscale whois` (TAILSCALE_BIN, else the default install path): every request's identity headers are checked against it (SG-1)
  totpFile: process.env.BYX_TOTP || OWN.totp, passkeysFile: process.env.BYX_PASSKEYS || OWN.passkeys,      // ~/.byx-totp, ~/.byx-passkeys.json on a Server; never HOME's on the desktop profile
  dataDir: DATA,      // names the unlock cookie (stepup.js cookieNameFor)
  stepHours: +process.env.BYX_STEP_HOURS || 24, httpsOrigin: process.env.BYX_HTTPS_ORIGIN || "", pkHosts: (process.env.BYX_HOSTS || "").split(","),
});
const STEP = GATE.step, PASSKEYS = GATE.passkeys, writeAllowed = GATE.writeAllowed;
// SSH servers (Host entries in ~/.ssh/config): a connection check that runs only when the person presses Check (SG-8: no background polling, no installer, no command runner, no key upload).
const SERVERS = createServers({
  sshDir: process.env.BYX_SSH_DIR || path.join(HOME, ".ssh"),
  sshBin: PLAT.sshBin(process.env),      // BYX_SSH_BIN, else the system ssh
  stub: process.env.BYX_SSH_STUB || "", // test hook only: a node script that stands in for ssh
  log: LOG.scoped("servers"),
});
// Read-only list of skills, prompts and other items kept in a library folder (library.js): BYX_LIBRARY, default ~/byx-library. Shown in the Library page.
const LIBRARY = createLibrary(process.env.BYX_LIBRARY || path.join(HOME, "byx-library"));
// Library > Credentials (credentials.js): references into a password manager, never values, in <library>/credentials.json (owner-only). Each machine has its own list.
const CREDS = require("./credentials").createCredentialStore({ file: path.join(LIBRARY.root, "credentials.json"), log: LOG.scoped("credentials") });
let libCache = { at: 0, v: null };
const libScan = () => { if (Date.now() - libCache.at > 10000) libCache = { at: Date.now(), v: LIBRARY.scan() }; return libCache.v; };
// The projects (Settings › Project folders, project-folders.js): the git repos under the project folders and the folders the person added (discover.js), offered
// in the new-chat picker and the Projects tab.
// The list starts as the old single root: BYX_PROJECTS (then locked as the first folder), else the per-OS guess (src/platform/dirs.ts). "+" on Projects makes its new folder in the first folder (the guess when the list is empty).
const FOLDERS = require("./project-folders").createProjectFolders({ file: path.join(DATA, "project-folders.json"), envRoot: process.env.BYX_PROJECTS || "",
  guess: (() => { try { return PLAT.defaultDirs({ ...process.env, BYX_PROJECTS: "" }, { root: REPO }).projects; } catch { return DIRS.projects; } })(), home: HOME, log: LOG.scoped("projects"), audit });
const projectsRoot = () => FOLDERS.roots()[0] || DIRS.projects;
const WT_ROOT = process.env.BYX_WT_ROOT || OWN.worktrees;      // Byx's own worktrees for chats (v2/terminal-bridge.js): its worktrees are never listed as projects, even inside the projects root
const MCP_FILE = process.env.BYX_MCP || OWN.mcp;      // the MCP servers list (mcp.js): ~/.byx/mcp.json on a Server, <data>/mcp.json on the desktop profile
let projCache = { at: 0, v: [] };
const discover = (more) => discoverProjects(FOLDERS.roots(), { skip: [WT_ROOT], home: HOME, picked: FOLDERS.picked(), hidden: FOLDERS.hidden(), ...more });
const projScan = () => { if (Date.now() - projCache.at > 5000) projCache = { at: Date.now(), v: discover({ listOnly: true, budget: NO_LIMIT }).projects }; return projCache.v; };
let lastFound = [];      // what the last discovery offered: add-many takes a chat's folder from it even when the folder has no project file
// ---- Terminals: real interactive `claude` sessions in pseudo-terminals Byx owns (terminals.js; the v2 console is web/src/ui/termView.js).
// Done-detection and replies come from Claude Code hooks, not screen scraping. New chats are made through the console's own v2_term_create message (v2/terminal-bridge.js).
const { createTerminals } = require("./terminals");
const { imagesDirOf } = require("../src/terminals/imagesDir.ts");      // chat images: <data>/term-images, the folder the bridge saves to (not the terminals' store folder)
// The account table (accounts.js over src/accounts/store.ts) is one snapshot that Settings swaps whole. Nothing here keeps a copy of its lists: each user below
// asks for them when it needs them (ACC.claudeIds(): the Claude config folders outside sessions are looked for on; ACC.chatIds(): the accounts a chat can be started on).
ACC.subscribe((next, prev) => log("accounts: " + prev.ids.length + " -> " + next.ids.length + " (table " + next.version + ")"));
// Providers added from Settings (v2/custom-providers.js): loaded before anything reads the account table.
const CUSTOM = require("../v2/custom-providers").createCustomProviders({ file: path.join(DATA, "custom-providers.json"), audit, log: LOG.scoped("providers") });
CUSTOM.load();
const TERMS_DIR = DIRS.terminals;      // BYX_TERMINALS_DIR, else <data folder>/terminals (src/platform/dirs.ts)
// Claude Code sessions somebody runs outside Byx on these accounts (outside-sessions.js): shown in Fleet as running, and a resume of the same conversation is refused while they run.
const OUTSIDE = require("./outside-sessions").createOutside({ profiles: () => ACC.claudeIds().map((a) => ({ account: a, dir: ACC.configDir(a, HOME), own: !!(ACC.get(a) || {}).dir })).filter((p) => p.dir), ownPids: () => later("terms").liveOwn().pids, ownSids: () => later("terms").liveOwn().sids, log: LOG.scoped("outside") });
// The live browser (v2/livebrowser.js): a Chrome the terminals' agents drive through the byx-browser MCP server and the Browser tab shows. Its pages may never reach Byx itself.
const BLOCKED_PORTS = [PORT];      // Byx's own port: the real one is added once listening (the desktop profile's PORT=0 is not a port)
const LIVEBROWSER = require("../v2/livebrowser").createLiveBrowser({
  blockedPorts: BLOCKED_PORTS, blockedHosts: [process.env.BYX_HTTPS_ORIGIN ? (() => { try { return new URL(process.env.BYX_HTTPS_ORIGIN).hostname.toLowerCase(); } catch { return ""; } })() : ""].filter(Boolean),
  audit, log: LOG.scoped("browser"),
});
// Byx Desktop's "Allow Bypass perms" switch (bypass-switch.js, <data>/bypass.json, off by default; its changes go to the audit log). A Server has none: BYX_ALLOW_BYPASS=1 there.
const BYPASS = PROFILE === "desktop" ? require("./bypass-switch").createBypassSwitch({ file: path.join(DATA, "bypass.json"), env: process.env.BYX_ALLOW_BYPASS, onEvent: (e) => GATE.audit.emit(e), log: LOG.scoped("bypass") }) : null;
// A chat's address and key for it are in an owner-only file (file), rewritten once listening: a chat tmux kept alive across a restart then reaches this Byx (B13). Port 0 is no address yet.
const TERMS = createTerminals({ browserMcp: (id, file) => LIVEBROWSER.mcpFor(id, { url: () => boundPort ? "http://127.0.0.1:" + boundPort : "", file, script: path.join(REPO, "scripts", "browser-mcp.js") }), browserForget: (id) => LIVEBROWSER.forget(id), dataDir: TERMS_DIR, imagesDir: imagesDirOf(DATA), env: process.env, log: LOG.scoped("terminals"), outside: OUTSIDE, audit,
  allowBypassFn: BYPASS ? BYPASS.on : undefined,
  sharedArgs: (c) => { const r = c.account ? ACC.get(c.account) : null; if (r && r.kind === "api") return []; later("shared").linkMemory(c.account, c.cwd); const own = later("setupMcp").chatFlags(c); return own || later("shared").mcpFlags(c.kind, c.id); },
  // open_my_chrome (v2/chrome-tool.js): whether a chat on this account gets the tool; set below with the matches
  chromeOffered: (t) => !!(built.chromeOffered && built.chromeOffered(t.account || "default")),
  // Library > Credentials: at a chat's start and resume, the values of the credentials that apply to it with "Load into the chat's environment" on (v2/index.js credentialEnv)
  credentials: (t, x) => (built.v2 ? built.v2.credentialEnv(t, x) : null) });
built.terms = TERMS;
// Settings > Accounts (v2/account-store.js): add, rename and remove the logins of Claude Code, Copilot and Codex. Writes data/accounts.json, then rebuilds the table.
const ACCOUNT_STORE = require("../v2/account-store").createAccountStore({ home: HOME, env: process.env, busy: (id) => TERMS.list().some((t) => t.account === id && t.live),
  tools: () => Object.fromEntries([["claude", "default"], ["copilot", "copilot"], ["codex", "codex"]].map(([k, a]) => { const r = TERMS.available(a); return [k, r.ok ? { found: true } : { found: false, error: String(r.error || "") }]; })),
  audit, log: LOG.scoped("accounts"), onChange: () => { try { CHROME_PROFILES.prune(); } catch {} } });      // a removed account's Chrome match goes with it
// Settings > Accounts > Find Chrome browsers (src/accounts/chrome-browsers.ts): on a press only, one short claude per signed-in Claude account, started in the data folder.
const CHROME_BROWSERS = require("../src/accounts/chrome-browsers.ts").createChromeBrowsers({ accounts: () => ACCOUNT_STORE.list(), env: process.env, cwd: DATA,
  dirOf: (id) => ACC.terminalDir(id, HOME, process.env), ownKey: (dir) => require("../src/accounts/detect.ts").ownKey(dir, { home: HOME }), log: LOG.scoped("accounts") });
// Settings > Crosstalk (src/accounts/crosstalk.ts): on a press only, the official `claude plugin` commands for one Claude account, started in the data folder.
const CROSSTALK = require("../src/accounts/crosstalk.ts").createCrosstalk({ accounts: () => [...ACCOUNT_STORE.list(), ...ACC.publicList().filter((a) => a.kind === "api")], env: process.env, home: HOME, cwd: DATA,
  dirOf: (id) => ACC.terminalDir(id, HOME, process.env), ownKey: (dir) => require("../src/accounts/detect.ts").ownKey(dir, { home: HOME }), log: LOG.scoped("accounts") });
// Settings > Accounts > Set up Chrome and Open Chrome (src/accounts/chrome-profiles.ts, chrome-open.ts): Byx Desktop only. The app starts Chrome, asked over its own socket.
const CHROME_APP = DESKTOP ? require("../src/accounts/chrome-open.ts").createShellChrome({ send: (m) => bcastTo(shellClients, m) > 0 }) : null;
const CHROME_PROFILES = require("../src/accounts/chrome-profiles.ts").createChromeProfiles({ userDataDir: () => PLAT.chromeUserDataDir(process.env), file: path.join(DATA, "chrome-matches.json"),
  accounts: () => ACCOUNT_STORE.list(), wsl: require("../src/accounts/chrome-browsers.ts").isWsl(process.env) });
const CHROME_SETUP = { offered: DESKTOP, dir: () => PLAT.chromeUserDataDir(process.env), profiles: CHROME_PROFILES, open: require("../src/accounts/chrome-open.ts").createChromeOpen({ profiles: CHROME_PROFILES, browsers: CHROME_BROWSERS, app: CHROME_APP }) };
// open_my_chrome: a chat asks for its own account's Chrome (v2/chrome-tool.js). Byx Desktop, a Claude login and a saved match only.
built.chromeOffered = (account) => DESKTOP && ACCOUNT_STORE.list().some((a) => a.id === account && a.kind === "claude" && !a.route && !a.ownAccess) && !!CHROME_PROFILES.match(account);
const CHROME_CHAT = require("../v2/chrome-tool").createChromeTool({ offered: built.chromeOffered, terms: TERMS, open: CHROME_SETUP.open, record: audit, chatOf: (req) => LIVEBROWSER.chatOf(req) });
// Settings > Accounts > Share my setup (v2/shared-setup.js): one set of instructions, skills and MCP servers for every account; links for named items, launch flags for MCP. Writes data/shared-setup.json.
const SHARED = require("../v2/shared-setup").createSharedSetup({ file: path.join(DATA, "shared-setup.json"), home: HOME, env: process.env, dataDir: TERMS_DIR, accounts: () => ACCOUNT_STORE.list(),
  dir: () => process.env.BYX_SHARED || require("../v2/setup-adopt").chosenStore(DATA) || OWN.shared, mcpFile: () => MCP_FILE, memoryDir: require("../v2/claude-memory").memoryDirOf(HOME), audit, log: LOG.scoped("shared-setup") });
built.shared = SHARED;
const CHAT = createChatStarter({ terms: TERMS, creatable: () => ACC.chatIds(), defaultAccount: () => ACC.defaultId(), log });   // starting a terminal chat from the console's /api/terminals/new
// Library > My setup, MCP (v2/setup-mcp.js): adopt an account's server into Byx's one MCP file, and "Use only Byx's MCP servers" (what sharedArgs above gives a chat while it is on).
// chatEnvNames: the variables Library > Credentials can load into a chat (names only), so a server that needs one of them is not left out for not being set on this machine.
const SETUP_MCP = require("../v2/setup-mcp").createSetupMcp({ home: HOME, dataDir: DATA, accounts: () => ACCOUNT_STORE.list(), mcpFile: () => MCP_FILE, projects: projScan, termsDir: TERMS_DIR, env: process.env,
  chatEnvNames: () => CREDS.list().filter((e) => e.load && e.envVar).map((e) => e.envVar), audit, log: LOG.scoped("setup-mcp") });
built.setupMcp = SETUP_MCP;
// Shutdown, in one place: Ctrl+C or a service stop exits, and on exit every terminal is let go of, then V2 (once it is built). With tmux (src/terminals/tmux.ts) the
// terminals keep running and the next start re-attaches; without it, letting go is stopping. The panic switch and Stop all still stop them.
process.on("exit", () => { try { if (SYNC_OUT) SYNC_OUT.stop(); } catch {} try { TERMS.detach(); } catch {} try { if (built.v2) built.v2.stop(); } catch {} });
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => process.exit(0));
// The desktop profile: the shell's Quit closes stdin (Windows has no SIGTERM to send), and so does the shell dying. Either way the engine stops the same way as above.
// Quit (the shell writes the line "quit" first) stops the chats too (spec 4.4: the shell asked "N chats are running. Quit stops them."): with tmux (macOS, Linux) the
// exit handler's detach would leave them running, so they are stopped first, and the tmux sessions no terminal owns with them (whether Quit may leave them running
// instead is M7's call). The shell dying asked nobody, so then tmux chats live on as before. A short wait lets the group kills each stop queues run before the exit;
// the shell kills the engine only after its own grace (3 s). runningChats counts what stopChats would stop.
const orphanCount = () => { try { return TERMS.orphans().length; } catch { return 0; } };
const runningChats = () => TERMS.list().filter((t) => t.live).length + orphanCount();
function stopChats() {
  let n = 0;
  // the orphans are read before any live chat is stopped: a tmux chat stopped here must not be counted again as an orphan
  let orphans = []; try { orphans = TERMS.orphans(); } catch { /* no tmux */ }
  for (const t of TERMS.list()) { if (!t.live) continue; try { TERMS.kill(t.id); n++; } catch (e) { log("quit: could not stop " + t.id + ": " + String((e && e.message) || e).slice(0, 200)); } }
  for (const o of orphans) { try { if (TERMS.stopOrphan(o.name)) n++; } catch { /* no tmux */ } }
  return n;
}
if (DESKTOP) STARTUP.stopOnStdinEnd(process.stdin, (why, quit) => { log("stdin " + why + (quit ? ": the app quit, stopping" : " without a quit: the app went, stopping")); const n = quit ? stopChats() : 0; if (n) log("quit: stopped " + n + " chat" + (n === 1 ? "" : "s")); setTimeout(() => process.exit(0), n ? 250 : 0); });
function handleTerminalsApi(req, res, url, row = (r) => r, shown = () => true) {
  const p = url.pathname;
  if (p === "/api/terminals" && req.method === "GET") {
    const av = TERMS.available();
    return sendJson(res, 200, { ok: true, available: av.ok, reason: av.ok ? null : av.error, terminals: TERMS.list().map((r) => row(r)), outside: TERMS.outside(), orphans: TERMS.orphans(), capacity: TERMS.capacity(), projects: projScan().filter((x) => shown(x.path)).map((x) => x.name), accounts: ACC.chatIds(), account: ACC.defaultId(), modes: TERMS.modes() });
  }
  if (!needPost(req, res, writeAllowed)) return;
  readBody(req, { limit: 120000 }).then(async (m) => {
    try {
      if (p === "/api/terminals/new") {
        let cwd;                                                           // a folder Byx itself listed (a project), or home; never a client-supplied path
        if (!m.project || m.project === "~") cwd = HOME; else { const pr = projScan().find((x) => x.name === m.project); if (!pr) return sendJson(res, 400, { ok: false, error: "unknown project" }); cwd = pr.path; }
        let t; try { t = CHAT.start({ cwd, name: m.name ? String(m.name).slice(0, 60) : m.project || "claude", model: m.model, permissionMode: m.permissionMode || "default", account: m.account, message: m.message }); }   // new-chat box: the first message is typed in once claude is ready
        catch (e) { if (e.code === "unknown_account") return sendJson(res, 400, { ok: false, error: "unknown account" }); throw e; }
        log("terminal new " + t.id + " " + cwd);
        return sendJson(res, 200, { ok: true, terminal: TERMS.info(t) });
      }
      if (p === "/api/terminals/takeover") {                               // close a Claude Code process running outside Byx and carry on its conversation here (terminals.js takeOver)
        const id = m.id ? String(m.id) : "", sid = m.sid ? String(m.sid) : "";
        if (id && !/^t\d{1,8}$/.test(id)) return sendJson(res, 400, { ok: false, error: "bad terminal id" });
        if (!id && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sid)) return sendJson(res, 400, { ok: false, error: "a terminal or a conversation id is required" });
        const t = await TERMS.takeOver({ id, sid }); log("terminal take-over " + t.id);
        return sendJson(res, 200, { ok: true, terminal: TERMS.info(t) });
      }
      if (p === "/api/terminals/kill-outside") {                           // Stop for a Claude Code process running outside Byx: closes only the process the detector reports for this conversation (terminals.js closeOutside)
        const sid = m.sid ? String(m.sid) : "";
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sid)) return sendJson(res, 400, { ok: false, error: "a conversation id is required" });
        const r = await TERMS.closeOutside({ sid }); log("terminal closed outside " + r.sid.slice(0, 8) + " pid " + r.pid);
        return sendJson(res, 200, { ok: true, sid: r.sid, pid: r.pid });
      }
      if (p === "/api/terminals/kill-orphan") {                           // Stop for a tmux session of Byx's that no terminal owns (after a crash, or a row removed meanwhile): its whole session and process group
        const name = m.name ? String(m.name) : "";
        if (!/^byx-[A-Za-z0-9_-]{1,40}$/.test(name)) return sendJson(res, 400, { ok: false, error: "a session name is required" });
        if (!TERMS.stopOrphan(name)) return sendJson(res, 404, { ok: false, error: "no such orphan session" });
        log("terminal stopped orphan " + name); return sendJson(res, 200, { ok: true });
      }
      if (p === "/api/terminals/kill-all") {                               // Stop all live: every terminal Byx runs; { outside: true } also closes every session running outside Byx. A failure on one does not stop the rest.
        const stopped = [], closed = [], failed = [];
        for (const t of TERMS.list()) {
          if (!t.live) continue;
          try { TERMS.kill(t.id); stopped.push(t.id); log("terminal kill-all stopped " + t.id); }
          catch (e) { failed.push({ kind: "terminal", id: t.id, name: t.name || "", error: String((e && e.message) || e).slice(0, 200) }); }
        }
        for (const o of TERMS.orphans()) { if (TERMS.stopOrphan(o.name)) { stopped.push(o.name); log("terminal kill-all stopped orphan " + o.name); } }      // tmux sessions no terminal owns
        if (m.outside === true) {
          const found = OUTSIDE.list({ fresh: true });
          const settled = await Promise.allSettled(found.map((x) => TERMS.closeOutside({ sid: x.sid })));
          settled.forEach((r, i) => {
            const x = found[i];
            if (r.status === "fulfilled") { closed.push(x.sid); log("terminal kill-all closed outside " + x.sid.slice(0, 8) + " pid " + r.value.pid); }
            else if (r.reason && r.reason.code === "not_outside") closed.push(x.sid);      // it went away on its own meanwhile: that is what was asked for
            else failed.push({ kind: "outside", sid: x.sid, name: x.name || "", error: String((r.reason && r.reason.message) || r.reason).slice(0, 200) });
          });
        }
        return sendJson(res, 200, { ok: true, stopped: stopped.length, closed: closed.length, failed });
      }
      const id = String(m.id || ""); if (!/^t\d{1,8}$/.test(id) || !TERMS.get(id)) return sendJson(res, 404, { ok: false, error: "no such terminal" });
      if (p === "/api/terminals/resume") { TERMS.resume(id); return sendJson(res, 200, { ok: true, terminal: TERMS.info(TERMS.get(id)) }); }
      if (p === "/api/terminals/kill") { TERMS.kill(id); return sendJson(res, 200, { ok: true }); }
      if (p === "/api/terminals/remove") { TERMS.remove(id); return sendJson(res, 200, { ok: true }); }
      if (p === "/api/terminals/send") {
        try { await TERMS.submit(id, String(m.text || "")); }
        catch (e) { if (e.code !== "busy") throw e; return sendJson(res, 400, { ok: false, code: "busy", error: TERMS.blocked(id) || "The terminal cannot take a message right now. Nothing was sent: try again in a moment." }); }
        return sendJson(res, 200, { ok: true });
      }
      return sendJson(res, 404, { ok: false, error: "unknown action" });
    } catch (e) { return sendJson(res, 400, { ok: false, error: String(e.message || e).slice(0, 300) }); }
  }, (e) => replyError(res, e));
}
// ---- Server usage (Settings > Server usage): the machine's load, from the platform's system reader (src/sysstats). An OS with no reader yet: supported=false, nothing runs.
// It starts and stops with V2 below; the live 5 s sampling runs only while a page is watching.
const SYS = require("../src/sysstats/sampler.ts").createSysStats({ reader: typeof PLAT.systemReader === "function" ? PLAT.systemReader() : undefined, terminals: TERMS, log: LOG.scoped("usage") });
// ---- Sync, Byx Desktop's side (sync-desktop.js, spec 8): the Local sessions' records copied to the Linked Servers whose Sync is on, cleaned by sync-redact.js first.
// The Sync tokens come from the shell over its own socket (shellClients below); the engine never holds the device key. The desktop profile only.
const SHELL_TOKENS = DESKTOP ? require("./sync-desktop").createShellTokens({ send: (m) => bcastTo(shellClients, m) > 0 }) : null;
const { cliFor } = require("../src/terminals/agents/index.ts");      // the adapter of an account's CLI
const syncKind = (account) => cliFor(account).kind;
const syncSources = () => TERMS.list().map((i) => {
  const t = TERMS.get(i.id), pr = i.cwd ? projScan().find((p) => i.cwd === p.path || i.cwd.startsWith(p.path + path.sep)) : null;
  return { cli: syncKind(i.account), sid: i.sid, file: t && t.transcript, name: i.name, cwd: i.cwd, project: pr ? pr.name : "", model: i.model, account: i.account, source: i.source,
    createdAt: i.createdAt, lastActiveAt: i.lastActiveAt || 0, turns: i.turns, ended: !i.live && (i.status === "stopped" || i.status === "exited"), live: !!i.live };
});
const SYNC_OUT = DESKTOP ? require("./sync-desktop").createSyncOut({ dir: path.join(DATA, "sync-out"), sources: syncSources, tokens: SHELL_TOKENS, log: LOG.scoped("sync"),
  deviceName: require("os").hostname(), engineVersion: require("../package.json").version, onStatus: (servers) => bcast({ type: "v2_sync_out", servers }) }) : null;
// a chat's state change is a reason to look (a turn that ended: at once); the console's own broadcasts are the one place every terminal's changes pass through
const bcastV2 = SYNC_OUT ? (o) => { if (o && (o.type === "v2_term_state" || o.type === "v2_term_status")) SYNC_OUT.kick(o.type === "v2_term_state" && o.status !== "busy" && o.status !== "starting" ? "turn" : "state"); return bcast(o); } : bcast;
const syncRecordOf = (id) => { const t = /^t\d{1,8}$/.test(id) ? TERMS.get(id) : null; return t && t.sid ? { cli: syncKind(t.account), sid: t.sid } : null; };      // "Also delete the copy on my Servers" (v2/sync-out.js)
// ---- v2 console server pieces (v2/): attach model, skill discovery, per-person settings, push, files. Additive: nothing above depends on it.
const V2 = require("../v2").createV2({
  dataDir: DATA, termsDir: TERMS_DIR, home: HOME, projScan, bcast: bcastV2, bcastLogin, sendJson, writeAllowed, earlierHistory: EARLIERHIST,
  termAccounts: () => ACC.claudeIds(), createAccounts: () => ACC.chatIds(), defaultAccount: () => ACC.defaultId(),      // terminal bridge (uses `terminals` below) and web push
  terminals: TERMS, changelogFile: process.env.BYX_CHANGELOG || undefined,
  customProviders: CUSTOM,                                                               // Settings: providers added by the person (/api/v2/custom-providers)
  sharedSetup: SHARED,
  accountStore: ACCOUNT_STORE,                                                           // Settings: the logins of Claude Code, Copilot and Codex (/api/v2/logins)
  chromeBrowsers: CHROME_BROWSERS,                                                       // Settings > Accounts: Find Chrome browsers (/api/v2/logins/chrome-browsers)
  crosstalk: CROSSTALK,                                                                  // Settings > Crosstalk (/api/v2/crosstalk)
  chromeSetup: CHROME_SETUP,                                                             // Settings > Accounts: Set up and Open Chrome (/api/v2/logins/chrome-profile)
  clis: require("../src/desktop/clis.ts").createCliCheck(),              // which CLIs are on PATH (/api/v2/clis): Byx Desktop's first run, and New chat's "CLIs on this Server" list
  liveBrowser: LIVEBROWSER,                                                              // the Browser tab (v2_web_* ws messages)
  stepUp: STEP,                                                                          // the Security screen reads the second-factor state
  panic: PROFILE === "desktop" ? null : (o) => panicNow(o),                              // Security screen: "Cut off access" (v2/security.js); the desktop profile shows the audit log only
  pairing: PAIRED,                                                                       // Security screen: paired devices, approve (a fresh code) and revoke; null on the desktop profile
  syncOut: SYNC_OUT ? { out: SYNC_OUT, recordOf: syncRecordOf } : null,               // Byx Desktop: Settings and the Servers rows read and change the Sync choice (v2/sync-out.js)
  bypass: BYPASS,                                                                        // Settings > Approvals and audit: "Allow Bypass perms" (v2/bypass.js); null on a Server
  synced: SYNC, syncAccept: SYNC_ACCEPT,                                                                   // Fleet: "Synced from devices", the read-only records and "Continue here in a new chat" (v2/synced.js); null on the desktop profile
  // Notifications: a Server sends Web Push (v2/push.js); the desktop profile has none and tells the connected window instead, which shows a native notification.
  // No window connected (closed to the tray, or reconnecting): it throws, so push.js does not count it as told and a repeat is not held back as a duplicate.
  // only the shell shows it: with no shell socket open (it is reconnecting) it was not delivered, so push.js does not hold back its repeat
  pushSender: PROFILE === "desktop" ? (_sub, payload) => { if (!bcastTo(shellClients, { type: "v2_notify", ...JSON.parse(payload) })) throw Object.assign(new Error("the app's notification connection is not open"), { code: "no_window" }); } : null,
  sysStats: SYS,                                                                         // Settings > Server usage (/api/v2/server-usage, v2_server_usage_sub)
  mcpFile: MCP_FILE, worktreeRoot: WT_ROOT, libraryDir: LIBRARY.root,
  credentials: CREDS, setupMcp: SETUP_MCP, deviceScope: (req) => GATE.deviceScope(req),                        // Library > Credentials (/api/v2/credentials): this machine's list, references only; a Read only device sees the names                                               // Library > MCP and the chats' worktrees: DIRS.own unless BYX_MCP / BYX_WT_ROOT say otherwise
  log: LOG.scoped("v2"),
});
built.v2 = V2;
// ---- The HTTP side. Every request goes through these steps, in this order, and stops at the first one that answers:
//   1. the security headers (CSP, nosniff, frame, referrer, no-store) on every answer, including refusals
//   2. the gate's check (gate.js): identity, device, https redirect, second factor; anything it refuses ends here
//   3. the gate's own pages: /unlock, /api/stepup, /2fa, /api/passkey/*
//   4. the live browser's agent door (loopback and a per-chat key, decided by the gate)
//   5. ROUTES below, top to bottom: the first entry whose path matches answers (src/http/router.ts). The last entry takes every path.
// Body limits are set where each body is read; a wrong method is answered as the entry says (a JSON 405, an empty 405, or the next entry).
const VERSION = frontVersion(PUB);      // the front-end's version, once at startup (src/http/version.ts); a deploy restarts the server and so changes it
const sendList = (res, status, o) => { res.statusCode = status; res.setHeader("Cache-Control", "no-store"); res.setHeader("Content-Type", "application/json; charset=utf-8"); res.setHeader("X-Content-Type-Options", "nosniff"); return res.end(MASK.mask(JSON.stringify(o))); };
// The protocol hello (src/protocol.ts): this engine's protocol level, the oldest client level it serves, the Byx version and its features. The same on /ws (its first message).
// name (a Server only): its own name, the host name's first label, so a linked Byx Desktop labels it as the Server calls itself (lib/linkedServers.js helloName). An extra field, so no new level.
const HELLO = { ...PROTOCOL_HELLO({ version: require("../package.json").version, features: PAIRED ? ["pairing", ...(SYNC_ENV_OFF ? [] : ["sync"])] : [] }), ...(PAIRED && String(PLAT.hostname() || "").split(".")[0] ? { name: String(PLAT.hostname()).split(".")[0].slice(0, 60) } : {}) };
// For a Read only device: which folders it may be told of, as they are now. The project lists leave out the others (a login folder or the memory store can be a repository in a project folder).
const shownNow = () => { const hidden = V2.privateCheck(); return (dir) => !hidden(dir); };
const sendProjects = (res, shown = () => true) => sendList(res, 200, { ok: true, root: [projectsRoot()].find(shown) || "", roots: FOLDERS.roots().filter(shown), projects: projScan().filter((p) => shown(p.path)) });
const sendFolders = (res, shown = () => true) => { const { roots, picked, extras, hidden } = FOLDERS.view(); sendJson(res, 200, { ok: true, roots: roots.filter((r) => shown(r.path)), picked: picked.filter(shown), extras: extras.filter(shown), hidden: hidden.filter(shown), projects: projScan().filter((p) => shown(p.path)) }); };
const sendDiscovered = (res, { shown = () => true } = {}) => {      // shown: a Read only device is not told of a protected folder a chat ran in (the memory store, a login folder)
  const { candidates, notAdded, notAddedPaths, limitReached, refused, historySources } = discover({ homes: [HOME] });
  lastFound = candidates;
  sendList(res, 200, { ok: true, candidates: candidates.filter((c) => shown(c.path)), notAdded, notAddedPaths: notAddedPaths.filter(shown), limitReached, refused: refused.filter((r) => shown(r.path)), lookedIn: [...FOLDERS.roots().filter(shown), ...historySources], mac: PLAT.name === "darwin" });
};
const ROUTES = createRouter([
  { path: "/ver", readOnly: "same", handler: (req, res) => { res.setHeader("Cache-Control", "no-store"); res.end(VERSION); } },
  { path: "/api/hello", readOnly: "same", handler: (req, res) => sendJson(res, 200, { ok: true, ...HELLO }) },     // a Server: the allowed login only (a Desktop asks before it is paired; gate.js); desktop: the local gate
  { prefix: "/api/v2/", readOnly: "by-route", handler: (req, res, url) => V2.handleApi(req, res, url) },                 // after the identity and step-up gates above
  { path: "/api/projects", methods: ["GET"], wrongMethod: "empty", readOnly: (req, res) => sendProjects(res, shownNow()), handler: (req, res) => sendProjects(res) },
  // What is on this computer, listed or not (discover.js, chat history included): asked for by the first run, Settings and "Look again", never on its own.
  { path: "/api/projects/discover", methods: ["GET"], wrongMethod: "empty", readOnly: (req, res) => sendDiscovered(res, { shown: shownNow() }), handler: (req, res) => sendDiscovered(res) },
  { path: "/api/projects/new", write: true, handler: (req, res) => {      // "+" on Projects in the sidebar: a new folder under the projects root, git-initialised
    readBody(req, { limit: 2000 }).then((m) => {
      const r = createProject(projectsRoot(), m && m.name);
      if (r.ok) projCache = { at: 0, v: [] };
      sendJson(res, r.ok ? 200 : 400, r);
    }, (e) => replyError(res, e));
  } },
  // Settings › Project folders: GET the folders and added projects; POST { op, path } with op add-root, remove-root, add-extra (New chat's "Add as a project" too:
  // a project outside every folder), remove-extra or turn-on-git, or { op: "add-many", paths, hide } from the discover list. The folder check (exists, a folder,
  // not the disk's root, not ~/Library) is discover.js checkFolder.
  { path: "/api/projects/folders", methods: ["GET"], wrongMethod: "next", readOnly: (req, res) => sendFolders(res, shownNow()), handler: (req, res) => sendFolders(res) },
  { path: "/api/projects/folders", write: true, handler: (req, res) => {
    readBody(req, { limit: 400000 }).then((m) => {      // add-many carries a list of paths
      const op = m && m.op, p = m && m.path;
      const addMany = () => { const byItself = discover({ listOnly: true, picked: [], hidden: [], budget: NO_LIMIT }).projects; return FOLDERS.addMany(m, { auto: (d) => byItself.some((x) => sameFolder(x.path, d)), found: (d) => lastFound.some((x) => sameFolder(x.path, d)) }); };
      const turnOnGit = () => FOLDERS.turnOnGit(p, { listed: (d) => projScan().find((x) => sameFolder(x.path, d)) || null, by: String(req.headers["tailscale-user-login"] || "you") });
      const r = op === "add-root" ? FOLDERS.addRoot(p) : op === "remove-root" ? FOLDERS.removeRoot(p) : op === "remove-extra" ? FOLDERS.removeExtra(p)
        : op === "add-extra" ? FOLDERS.addExtra(p, { listed: (dir) => projScan().some((x) => isInside(dir, x.path)) })
        : op === "add-many" ? addMany() : op === "turn-on-git" ? turnOnGit() : { ok: false, error: "unknown op" };
      if (r.ok) projCache = { at: 0, v: [] };
      const projects = r.ok ? projScan() : undefined, picked = r.ok && r.path ? projects.find((x) => isInside(r.path, x.path)) || null : undefined;
      sendJson(res, r.ok ? 200 : 400, r.ok ? { ...r, ...FOLDERS.view(), projects, ...(picked !== undefined ? { project: picked } : {}) } : r);
    }, (e) => replyError(res, e));
  } },
  { path: "/api/library", methods: ["GET"], wrongMethod: "empty", readOnly: (req, res) => sendList(res, 200, LIBRARY.reduced(libScan())), handler: (req, res) => { const out = libScan(); sendList(res, out.ok === false ? 404 : 200, out); } },
  { path: "/api/library/item", methods: ["GET"], wrongMethod: "empty", readOnly: (req, res) => sendList(res, 200, LIBRARY.reduced(libScan())), handler: (req, res, url) => { const out = LIBRARY.read(url.searchParams.get("type"), url.searchParams.get("id")); sendList(res, out.ok === false ? 404 : 200, out); } },
  { prefix: "/api/terminals", readOnly: (req, res, url) => handleTerminalsApi(req, res, url, READ_ONLY.row, shownNow()), handler: (req, res, url) => handleTerminalsApi(req, res, url) },                                        // GET /api/terminals, the rest POST (handleTerminalsApi above)
  // Byx Desktop's shell asks this before Quit (desktop/src-tauri/src/main.rs): how many chats would stop. Desktop only; on a Server the path falls through to a 404.
  ...(DESKTOP ? [{ path: "/api/local/running", methods: ["GET"], readOnly: "same", handler: (req, res) => sendJson(res, 200, { ok: true, running: runningChats() }) }] : []),
  { path: "/api/servers", methods: ["GET"], wrongMethod: "next", readOnly: "same", handler: (req, res) => sendJson(res, 200, { ok: true, servers: SERVERS.list() }) },
  { path: "/api/servers/detail", methods: ["GET"], readOnly: "same", handler: (req, res, url) => {      // the full result of the last check (ssh output, exit code, command) plus recent state changes
    const r = SERVERS.detail(String(url.searchParams.get("alias") || ""));
    sendJson(res, r.ok ? 200 : 404, r);
  } },
  { path: "/api/servers/add", write: true, handler: (req, res) => {      // append one Host block to ~/.ssh/config (servers.js addHost: whitelisted fields only)
    readBody(req, { limit: 20000 }).then((m) => { const r = SERVERS.addHost(m); sendJson(res, r.ok ? 200 : 400, r); }, (e) => replyError(res, e));
  } },
  { path: "/api/servers/check", write: true, handler: (req, res) => {
    readBody(req, { limit: 20000 }).then(async (m) => {
      let r;
      try { r = await SERVERS.check(String(m.alias || "")); }
      catch (e) { r = { ok: false, error: "failed: " + String(e.message || e).slice(0, 200) }; }
      sendJson(res, r.ok ? 200 : 400, r);
    }, (e) => replyError(res, e));
  } },
  // The console (web/, built into public/v2 by server/build-console.js: npm ci and npm start run it, the server never does) is served at /. /v2 and /v2/ redirect to / (the query and #fragment
  // survive, so old links and push notifications still land on the right screen). It all goes through this same handler, so it gets the
  // same gates, CSP and headers.
  { match: /^\/v2\/?$/, readOnly: "same", handler: (req, res, url) => { res.statusCode = 308; res.setHeader("Location", "/" + url.search); res.setHeader("Cache-Control", "no-store"); res.end(); } },
  { prefix: "/", readOnly: "same", handler: serveStatic },                                                            // the console page and the files under public/; anything else is a 404
], { send: sendJson, needPost: (req, res) => needPost(req, res, writeAllowed), deviceScope: (req) => GATE.deviceScope(req) });
const NOT_BUILT = "<!doctype html><meta charset=\"utf-8\"><title>Byx: not built</title><body style=\"font-family:sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem\"><h1>The console is not built</h1><p>This deploy has no <code>public/v2</code> build. Run <code>npm ci</code> in the Byx folder and reload.</p></body>";
// The console page and the static files. With no build (a deploy that skipped the build step) / answers 503 and says how to fix it.
function serveStatic(req, res, url) {
  const v2Index = path.join(PUB, "v2", "index.html");
  if (url.pathname === "/" && !fs.existsSync(v2Index)) {
    res.statusCode = 503; res.setHeader("Content-Type", "text/html; charset=utf-8"); res.setHeader("Cache-Control", "no-store"); res.setHeader("X-Content-Type-Options", "nosniff"); res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
    return res.end(NOT_BUILT);
  }
  let rel; try { rel = url.pathname === "/" ? "v2/index.html" : decodeURIComponent(url.pathname).replace(/^\/+/, ""); } catch { res.statusCode = 400; return res.end("bad request"); }   // a malformed %-escape is the client's mistake, not a crash
  const f = path.resolve(PUB, rel);
  if (!f.startsWith(PUB + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.statusCode = 404; return res.end(); }
  const types = { ".js": "application/javascript", ".css": "text/css", ".html": "text/html", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
  const ctype = types[path.extname(f)] || "text/plain";
  res.setHeader("Content-Type", ctype.startsWith("font/") || ctype.startsWith("image/png") ? ctype : ctype + "; charset=utf-8");
  res.setHeader("Content-Security-Policy", appCsp(req.headers.host));
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  // The build's hashed files (vite names them by their content) never change under one name: the browser keeps them, so a phone reopening the console downloads only
  // the page. Private (behind the identity gate), never a shared cache. Everything else, the page included, stays no-store, so a deploy shows at once.
  const hashed = /^v2\/assets\/[\w.-]+-[\w-]{8,}\.(js|css|woff2|svg|png)$/.test(rel);
  res.setHeader("Cache-Control", hashed ? "private, max-age=31536000, immutable" : "no-store");
  if (rel === "v2/sw.js") res.setHeader("Service-Worker-Allowed", "/");   // the console is served at /, so its worker (web/public/sw.js, built to v2/sw.js) needs scope / ; only this file may ask for it
  if (path.extname(f) === ".html") {
    // Stamp the page with its own version so a stale page can tell it is stale.
    const html = fs.readFileSync(f, "utf8").replace("</head>", '<meta name="ver" content="' + VERSION + '"></head>');
    return res.end(html);
  }
  // The hashed build files go gzipped when the browser takes it (the bundle is ~1 MB, ~330 KB gzipped; a reverse proxy in front may not compress). Kept per name: a hashed
  // file's content never changes under its name.
  if (hashed && /^(application\/javascript|text\/|image\/svg)/.test(ctype)) {
    res.setHeader("Vary", "Accept-Encoding");
    if (/\bgzip\b/.test(String(req.headers["accept-encoding"] || ""))) {
      const gz = gzipped(f);
      if (gz) { res.setHeader("Content-Encoding", "gzip"); res.setHeader("Content-Length", gz.length); return res.end(gz); }
    }
  }
  fs.createReadStream(f).pipe(res);
}
const GZ = new Map();      // hashed file path -> its gzipped bytes
function gzipped(f) {
  const hit = GZ.get(f); if (hit) return hit;
  try {
    if (fs.statSync(f).size > 8 << 20) return null;
    const body = require("zlib").gzipSync(fs.readFileSync(f), { level: 9 });
    if (GZ.size >= 50) GZ.clear();      // old builds' names; at most 50 are kept
    GZ.set(f, body); return body;
  } catch { return null; }
}
const DEVICE_API = PAIRED ? require("./devices").createDeviceApi({ pairing: PAIRED, gate: GATE, readBody, sendJson, replyError, routes: DEVICE_ROUTES }) : null;
const SYNC_API = SYNC ? require("./sync-store").createSyncApi({ store: SYNC, pairing: PAIRED, readBody, sendJson, writeOk: (req, typeRe) => GATE.devicePostOk(req, typeRe), enabled: () => SYNC_ACCEPT.on(), log: LOG.scoped("sync") }) : null;
const server = http.createServer((req, res) => {
  applySecurityHeaders(req, res);                            // CSP, nosniff, frame, referrer, no-store on every answer, including refusals
  const gate = GATE.checkHttp(req);                          // identity, device, https redirect, second factor: all in gate.js
  if (gate.type !== "allow") return GATE.reply(res, gate);
  if (gate.cors) applyCors(res, gate.cors);                  // the app origin the gate allowed: the desktop profile's UI, or on a Server a paired device's request (never the console's)
  if (GATE.serve(req, res, gate)) return;                    // /unlock, /api/stepup, /2fa, /api/passkey/*
  if (gate.route === "device" && DEVICE_API) return DEVICE_API.handle(req, res, gate.url, gate);      // a Server: /api/devices/* (pairing, the challenge, tokens, socket tickets; devices.js)
  if (gate.route === "sync") return SYNC_API ? SYNC_API.handle(req, res, gate.url, gate.device) : sendJson(res, 404, { ok: false, error: "not found" });      // a Server: /api/v2/sync/* with a device's Sync token (sync-store.js)
  if (gate.route === "browser-agent") return CHROME_CHAT.route(req, res, gate.url, { sendJson }, LIVEBROWSER.handleAgent);
  if (!ROUTES(req, res, gate.url)) { res.statusCode = 404; res.end(); }      // not reached: the last route takes every path
});

// The messages of both sockets, typed (src/protocol.ts): each one is checked for its type and basic shape before it is handed on. The frame caps stay written out here (the release gate reads them); protocol.ts names the same numbers.
const PROTOCOL = require("../src/protocol.ts");
const wss = new WebSocketServer({ noServer: true, maxPayload: 12 << 20 });
server.on("upgrade", (req, socket, head) => {
  const gate = GATE.checkUpgrade(req);                       // the same gate as HTTP (gate.js): /ws and /term-ws need identity + second factor + same-origin
  if (gate.type !== "allow") return GATE.refuseSocket(socket);
  if (gate.route === "term-ws") return tws.handleUpgrade(req, socket, head, (ws) => tws.emit("connection", ws, req));
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
});
// One terminal per socket: output stream out, keystrokes and resize in. Same gates as /ws (identity, second factor, same-origin).
const tws = new WebSocketServer({ noServer: true, maxPayload: 128 << 10 });
// The sockets a paired device opened (with a ticket, gate.js): Revoke on the Security page closes them at once (4401), the same moment its tokens stop working.
// A device socket also ends when the access token its ticket was fetched with expires (4440, at most 15 minutes): the Desktop fetches a new token and ticket and opens it again.
// Browser sockets are never closed by Revoke: pairing never lets a browser in (auth.js deviceIdentity serves the device routes only), so none depends on a pairing.
const DEVICE_SOCKETS = new Map();      // device id -> Set of sockets
const shutSocket = (w, code, why) => { try { w.close(code, why); } catch {} try { w.terminate(); } catch {} };
const holdDeviceSocket = (ws, req) => {
  const id = GATE.deviceOf(req); if (!id) return;
  if (!DEVICE_SOCKETS.has(id)) DEVICE_SOCKETS.set(id, new Set());
  DEVICE_SOCKETS.get(id).add(ws);
  const exp = GATE.deviceExpiry(req), timer = setTimeout(() => shutSocket(ws, 4440, "access token expired: fetch a new one"), Math.max(0, exp - Date.now()));
  if (timer.unref) timer.unref();
  ws.on("close", () => { clearTimeout(timer); const s = DEVICE_SOCKETS.get(id); if (s) { s.delete(ws); if (!s.size) DEVICE_SOCKETS.delete(id); } });
};
if (PAIRED) PAIRED.onRevoke((d) => {
  for (const w of DEVICE_SOCKETS.get(d.id) || []) shutSocket(w, 4401, "This Server removed this device");
  DEVICE_SOCKETS.delete(d.id);
});
tws.on("connection", (ws, req) => {
  holdDeviceSocket(ws, req);
  const id = String(new URL(req.url, "http://x").searchParams.get("id") || "");
  const send = (o) => { if (ws.readyState !== 1) return; if (ws.bufferedAmount > 8 << 20) return ws.terminate(); ws.send(wireFor(req, o)); };
  const off = /^t\d{1,8}$/.test(id) ? TERMS.attach(id, send) : null;
  if (!off) { ws.close(4404, "no such terminal"); return; }
  send({ type: "csrf", token: GATE.csrfToken(req) });          // the page puts this in every "in" message
  ws.on("message", (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!GATE.wsAllowed(req, m, "term-ws")) return;           // keystrokes need the per-session CSRF token (SG-3); resize and the like do not
    if (GATE.deviceWs(req, m, "term-ws")) return;             // a Read only device: no keystroke, no resize (gate.js audits it); Full control: audited, then on
    if (!PROTOCOL.checkClient(m, "term-ws").ok) return;       // not an object, an unknown type, or a field of the wrong kind: dropped, as an unknown type always was
    if (m.type === "in" && typeof m.data === "string") TERMS.write(id, m.data, { person: true });     // the person typing in the raw Terminal tab: the bridge never pastes an attachment note over a half-typed draft
    else if (m.type === "resize") TERMS.resize(id, m.cols, m.rows);
  });
  ws.on("close", off); ws.on("error", off);
});

wss.on("connection", (ws, req) => {
  const login = String((req && req.headers["tailscale-user-login"]) || "").toLowerCase();
  ws.byxLogin = login; ws.byxReadOnly = () => GATE.deviceScope(req) === "read";      // for what goes to every socket (bcastTo)
  clients.add(ws);
  if (DESKTOP && GATE.fromShell(req)) { shellClients.add(ws); ws.on("close", () => shellClients.delete(ws)); if (SYNC_OUT) SYNC_OUT.kick("shell"); }      // the shell is there again: Sync can get its tokens
  holdDeviceSocket(ws, req);
  ws.send(JSON.stringify({ type: "hello", ...HELLO }));      // the protocol level first (src/protocol.ts): a client too old for it is told and closed when it says its own level
  ws.send(JSON.stringify({ type: "ver", v: VERSION }));      // the page reloads when this differs from the one it first saw (a deploy, which restarts the server)
  ws.send(JSON.stringify({ type: "csrf", token: GATE.csrfToken(req) }));      // the page puts this in every message that changes anything (SG-3)
  ws.on("close", () => clients.delete(ws));
  const reply = (o) => ws.readyState === 1 && ws.send(wireFor(req, o));
  ws.on("message", async (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (SHELL_TOKENS && m && m.type === "desktop_sync_token") { if (shellClients.has(ws)) SHELL_TOKENS.onMessage(m); return; }      // a Sync token from the shell (sync-desktop.js), only from the shell's own socket
    if (CHROME_APP && m && m.type === "desktop_chrome_opened") { if (shellClients.has(ws)) CHROME_APP.onMessage(m); return; }      // the app's answer to an Open Chrome, only from its own socket
    if (m && m.type === "hello") { if (clientTooOld(m.level)) { reply({ type: "hello", ok: false, error: "this client's protocol level is too old for this Server: update it", ...HELLO }); ws.close(4426, "client too old"); } return; }
    if (!GATE.wsAllowed(req, m, "ws")) return reply({ type: "v2_denied", ...(m.rid !== undefined ? { rid: m.rid } : {}), ok: false, error: "forbidden: reload the page and try again" });   // SG-3: no valid token, nothing happens
    { const no = GATE.deviceWs(req, m, "ws"); if (no) return reply({ type: "v2_denied", ...(m.rid !== undefined ? { rid: m.rid } : {}), ok: false, code: no.code, error: no.error }); }      // a paired device's scope (gate.js): Read only changes nothing; Full control is audited with its name
    const chk = PROTOCOL.checkClient(m, "ws");                 // after the token (SG-3): a forged message is refused before its shape is looked at
    if (!chk.ok && chk.why !== "unknown_type") { const no = PROTOCOL.refusal(m, chk); if (no) reply(no); return; }     // a known type with a field of the wrong kind gets its family's error; not an object: nothing
    delete m.csrf;     // an unknown type goes on as before (the bridge answers an unknown v2_term_* with its error)
    if (typeof m.type === "string" && m.type.startsWith("v2_") && V2.handleWs(m, { login, reply, ws })) return;
    // Anything else is not for the server.
  });
});

server.requestTimeout = 120000; server.headersTimeout = 20000;      // a slow or stalled upload is dropped; bodies are size-limited in http-kit.js
server.listen(PORT, "127.0.0.1", () => {
  boundPort = server.address().port; if (!BLOCKED_PORTS.includes(boundPort)) BLOCKED_PORTS.push(boundPort);
  LIVEBROWSER.rewrite();      // the chats re-attached above (and any started before now) get this port and this process's key
  console.log("byx on 127.0.0.1:" + boundPort);
  // the server never builds the console: it only says so (Byx Desktop's engine has no web/, so it says nothing)
  try { const ui = require("./build-console").state(); if (ui === "missing" || ui === "stale") console.log("console: the build (public/v2) is " + (ui === "missing" ? "missing" : "out of date") + ": run  npm ci  in the Byx folder, then restart"); } catch (e) { console.error("console: could not check the build: " + String(e.code || e.message).slice(0, 100)); }
  // SG-2: with no second factor the console is closed to everyone. This line (and only this line) says how to open the one door: the host's own browser, loopback, with this one-time token.
  if (GATE.setup.needed() && !DESKTOP) console.log("SETUP REQUIRED: the second factor is not set up, so Byx is closed. On THIS computer open  " + GATE.setup.url(boundPort) + "  (one-time address; it is not saved anywhere; restart Byx for a new one).");
  // A machine with no browser (a Linux server, a systemd service or Byx's launchd agent: src/service/profile.ts): the two other local ways in. Neither is a network path (SG-2).
  if (GATE.setup.needed() && !DESKTOP && (UNDER_SERVICE || !PLAT.canOpenUrl)) console.log("No browser on this machine? In a terminal here run  npm run enrol  (a QR code in the terminal), or from your own computer run  ssh -L " + boundPort + ":127.0.0.1:" + boundPort + " <this machine>  and open the address above there.");
  V2.start(); GATE.audit.attach((e) => V2.observeEvent(e));   // events from before this point (a start-up refusal, a passkey line) are handed over now, in order
  if (SYNC_OUT) SYNC_OUT.kick("start");      // Sync: whatever changed while the engine was not running
  if (DESKTOP) console.log("security: desktop profile, loopback + launch secret, origins " + LOCAL.origins.join(" "));
  else console.log("security: logins=" + ALLOWED.join(",") + " devices=" + (DEVICES.join(",") || "ANY") + " second-factor=" + (STEP.broken() || PASSKEYS.broken() ? "BROKEN-LOCKED" : STEP.enabled() ? "on" : STEP.pending() ? "pending" : "off") + " totp=" + STEP.methods().totp + " passkeys=" + PASSKEYS.list().length);
  if (STDOUT) STDOUT(STARTUP.readyLine(boundPort) + "\n");      // the desktop profile: the shell's one line, last, once everything above is up
});
// The panic switch (Security screen). In this process only: lock every unlocked device, stop every terminal, close every open connection.
// It does NOT touch the network or the tailscale serve entries: that is on the host (.github/SECURITY.md), and the screen's checklist says so.
// After it, Byx stays idle until it is restarted. Returns plain-language lines for the audit log.
function panicNow() {
  const done = [];
  try { STEP.revokeAll(); done.push("Every unlocked device was locked"); } catch (e) { done.push("Could not lock devices: " + e.message); }
  try { const live = TERMS.list().filter((t) => t.live).length; TERMS.stop(); done.push(live + " terminal" + (live === 1 ? "" : "s") + " stopped (they can be resumed later)"); } catch (e) { done.push("Could not stop terminals: " + e.message); }
  try { if (PAIRED) { const r = PAIRED.panic(); done.push("Every device access token was cut off; " + r.devices + " paired device" + (r.devices === 1 ? "" : "s") + " must give a fresh code again" + (r.saved ? "" : " (NOT saved: after a restart they would not; revoke them on the Security page)")); } } catch (e) { done.push("Could not cut off the paired devices: " + e.message); }
  try { const n = V2.push.forgetAll(); done.push(n + " device" + (n === 1 ? "" : "s") + " stopped getting notifications (turn them on again on each device)"); } catch (e) { done.push("Could not remove the notification subscriptions: " + e.message); }
  try { V2.stop(); } catch {}
  let c = 0; for (const w of [...clients, ...tws.clients]) { try { w.close(1008, "access cut off"); c++; } catch {} }   // the browser's socket and every terminal socket
  done.push(c + " open connection" + (c === 1 ? "" : "s") + " closed");
  return done;
}
process.on("uncaughtException", (e) => console.error("uncaught", e));
process.on("unhandledRejection", (e) => console.error("unhandled", e));
