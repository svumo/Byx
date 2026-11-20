// pi-web: loopback-only bridge. Reach it ONLY via `tailscale serve` (which injects identity headers).
const http = require("http"), fs = require("fs"), path = require("path");
const { WebSocketServer } = require("ws");
const { tailscaleWhois } = require("./auth");
const { createGate } = require("./gate");
const { createLibrary } = require("./library");
const { scanProjects, createProject } = require("./projects");
const { createServers } = require("./servers");
const { readBody, sendJson, replyError, onlyMethod, needPost } = require("./http-kit");
const { createPiHost, realSpawnPi } = require("./workflow/pihost");
const { createPiHistory } = require("./pi-history");

const PORT = +process.env.PORT || 8601;
// Required, no default: with no allowed login configured the server refuses to start (fail closed).
const ALLOWED = (process.env.PI_WEB_ALLOWED || "").toLowerCase().split(",").map((s) => s.trim()).filter(Boolean);
if (!ALLOWED.length) { console.error("pi-web: PI_WEB_ALLOWED is not set. Set it to the Tailscale login(s) allowed in, comma separated (e.g. you@example.com). Refusing to start."); process.exit(1); }
// Optional device allowlist (tailnet machine names, comma separated). Empty = any device signed in as an allowed login.
// Connections are logged as "access <login> via <device>" so you can see the names to put here.
const DEVICES = (process.env.PI_WEB_DEVICES || "").split(",").map((s) => s.trim()).filter(Boolean);
const TS_BIN = process.env.TAILSCALE_BIN || "C:\\Program Files\\Tailscale\\tailscale.exe";
const PUB = path.join(__dirname, "public");
const HOME = process.env.USERPROFILE;
const CLI = path.join(process.env.APPDATA, "npm/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js");
const NM = path.join(HOME, ".pi/agent/npm/node_modules");
// The pi that workflow steps with runtime "pi" (and the workflow builder chat) still run. No chat and no usage meter uses it: usage.js talks to Anthropic itself.
// Everything the main Pi loads EXCEPT remote-pi / pi-remote-control (they would join the relay/mesh again) and the usage popup.
const EXT = [
  ...["double-esc-clear", "mode-toggle", "split-pane"].map((n) => path.join(HOME, ".pi/agent/extensions", n, "index.ts")),
  path.join(NM, "pi-btw/extensions/btw.ts"), path.join(NM, "pi-claude-code-provider/index.ts"),
  path.join(NM, "pi-open-tui/extensions/open-tui/index.ts"), path.join(NM, "pi-subagents/bundle/index.js"),
  path.join(NM, "pi-ui-extension/extensions/index.ts"),
  path.join(HOME, ".pi/agent/git/github.com/IzumiSy/pi-file-tree-browser"),
].filter((p) => fs.existsSync(p));
const clients = new Set();
const bcast = (o) => { const s = JSON.stringify(o); for (const c of clients) if (c.readyState === 1) c.send(s); };
const ACC = require("./accounts");                       // the one account table (accounts.js)
// Where pi-web keeps its own state (folders.json, session-accounts.json, the workflow files, v2's files). PI_WEB_DATA overrides it, for tests and for a second copy.
const DATA = process.env.PI_WEB_DATA || path.join(__dirname, "data");
// The pi processes workflow steps run (workflow/pihost.js). Chats are Claude Code terminals; there is no pi chat to list, open or send to.
const PIHOST = createPiHost({ spawnPi: realSpawnPi({ cli: CLI, ext: EXT }), home: HOME, log: (m) => console.log(new Date().toISOString() + " " + m) });
// Earlier chats (pi): read-only history from the .jsonl files pi wrote. PI_SESSIONS_DIR moves it (a test or a trial copy).
const PIHIST = createPiHistory({ dir: process.env.PI_SESSIONS_DIR || path.join(HOME, ".pi/agent/sessions"), accountsFile: path.join(DATA, "session-accounts.json"), log: (m) => console.log(new Date().toISOString() + " " + m) });

// The access gate (gate.js): Tailscale identity, device allowlist, second factor (TOTP and passkeys), CSRF guard, the local token, and the /unlock, /2fa and /api/passkey pages.
// Every decision about who may reach the rest of this file is made there; this file only asks it (gate.checkHttp / gate.checkUpgrade below).
const log = (s) => console.log(new Date().toISOString() + " " + s);
const GATE = createGate({
  logins: ALLOWED, devices: DEVICES, whois: (ip) => tailscaleWhois(ip, TS_BIN), log,
  tokenFile: path.join(HOME, ".pi-web-token"), totpFile: process.env.PI_WEB_TOTP || path.join(HOME, ".pi-web-totp"), passkeysFile: process.env.PI_WEB_PASSKEYS || path.join(HOME, ".pi-web-passkeys.json"),
  stepHours: +process.env.PI_WEB_STEP_HOURS || 24, httpsOrigin: process.env.PI_WEB_HTTPS_ORIGIN || "", pkHosts: (process.env.PI_WEB_HOSTS || "").split(","),
});
const STEP = GATE.step, PASSKEYS = GATE.passkeys, writeAllowed = GATE.writeAllowed;
// Migrated-but-not-installed skills / MCP / commands / plugins. Read-only; shown in the Library overlay.
const LIBRARY = createLibrary(process.env.PI_LIBRARY || path.join(HOME, "pi-library"));
// SSH servers (Host entries in ~/.ssh/config): connection check, one-click Claude Code install, one-shot command.
const SERVERS = createServers({
  sshDir: process.env.PI_SSH_DIR || path.join(HOME, ".ssh"),
  sshBin: process.env.PI_SSH_BIN || (process.platform === "win32" ? "C:\\Windows\\System32\\OpenSSH\\ssh.exe" : "ssh"),
  stub: process.env.PI_SSH_STUB || "", // test hook only: a node script that stands in for ssh
  log: (s) => console.log(new Date().toISOString() + " " + s),
});
SERVERS.startPolling(process.env.PI_SERVERS_POLL_MS === undefined ? 60000 : +process.env.PI_SERVERS_POLL_MS);   // 0 turns the background poll off
// Git repos under the projects root, offered as projects in the new-chat picker and the Projects tab.
const PROJECTS_ROOT = process.env.PI_PROJECTS || path.join(HOME, "Documents/github");
let projCache = { at: 0, v: [] };
const projScan = () => { if (Date.now() - projCache.at > 5000) projCache = { at: Date.now(), v: scanProjects(PROJECTS_ROOT) }; return projCache.v; };
let libCache = { at: 0, v: null };
const libScan = () => { if (Date.now() - libCache.at > 10000) libCache = { at: Date.now(), v: LIBRARY.scan() }; return libCache.v; };

// POST /api/new: the host's own "start a chat" call. GATE.checkHttp already required loopback + the local token. A new chat is a Claude Code terminal
// (it used to be a pi chat): the first message is required and is typed in once claude is ready. Images are not supported on this door.
const BRIDGE_RULES = require("./v2/terminal-bridge");
const { createChatStarter, MESSAGE_MAX: NEW_MESSAGE_MAX } = require("./chat-start");   // NEW_MESSAGE_MAX: characters of first message kept; the body limit below allows that many at 4 bytes each plus the JSON around them
function apiNew(req, res) {
  readBody(req, { limit: NEW_MESSAGE_MAX * 4 + 4096 }).then((m) => {
    const text = String(m.message || "").slice(0, NEW_MESSAGE_MAX);
    if (!text.trim()) return sendJson(res, 400, { error: "a first message is required" });
    if (Array.isArray(m.images) && m.images.length) return sendJson(res, 400, { error: "images are not supported here" });
    // The folder is the home folder or inside a registered project: the same rule the console's New chat uses (v2/terminal-bridge.js allowedFolder), never any path the caller names.
    const asked = m.cwd != null && String(m.cwd).trim() ? String(m.cwd) : "";
    const cwd = asked ? BRIDGE_RULES.allowedFolder({ cwd: asked, home: HOME, projScan }) : HOME;
    if (!cwd) return sendJson(res, 400, { error: "That folder is not a registered project or the home folder: " + asked.slice(0, 200) });
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return sendJson(res, 400, { error: "Folder does not exist: " + cwd });
    let t; try { t = CHAT.start({ cwd, name: m.name ? String(m.name).slice(0, 60) : path.basename(cwd) || "claude", account: m.account, message: text }); } catch (e) { return sendJson(res, 400, { error: e.code === "unknown_account" ? "unknown account" : String((e && e.message) || e).slice(0, 300) }); }
    console.log(new Date().toISOString() + " terminal new " + t.id + " " + cwd + " (host)");
    sendJson(res, 200, { id: t.id, name: t.name, cwd });
  }).catch((e) => replyError(res, e));
}
// ---- Terminals: real interactive `claude` sessions in pseudo-terminals pi-web owns (terminals.js; the v2 console is web/src/ui/termView.js).
// Done-detection and replies come from Claude Code hooks, not screen scraping. Workflow Session nodes can run in one (runtime "terminal").
const { createTerminals, MODES: TERM_MODES } = require("./terminals");
const TERM_ACCOUNTS = ACC.claudeIds();                   // Claude accounts: pools, usage, the guard, moves and Chrome profiles are about these
const TERM_CREATE = ACC.chatIds();                       // accounts a chat can be started on: the Claude ones, glm (Z.ai, through Claude Code), Copilot CLI and the providers added in Settings
// Providers added from Settings > Accounts (v2/custom-providers.js): loaded before anything reads the account table; saving or removing one updates TERM_CREATE in place (the chat starters hold this same array).
const CUSTOM = require("./v2/custom-providers").createCustomProviders({ file: path.join(DATA, "custom-providers.json"), audit: (e) => { try { V2.record(e); } catch { /* the audit tap must never break a save */ } },
  onChange: () => { TERM_CREATE.splice(0, TERM_CREATE.length, ...ACC.chatIds()); }, log: (s) => console.log(new Date().toISOString() + " " + s) });
CUSTOM.load();
const TERMS_DIR = process.env.PI_TERMINALS_DIR || path.join(__dirname, "data", "terminals"); // the override is for tests, so they don't write into the repo's data/
// Usage guard: when a terminal's account nears its limit (93%, as Crosstalk measures it) compact, ask which account to move to, open it here, stop the old one.
// PI_TERMINAL_GUARD=0 turns it off; PI_TERMINAL_STOP=<1-100> moves the stop point. With it on, Crosstalk's own stop is switched off inside pi-web terminals.
const USAGE_LIB = require("./usage");
const GUARD_ON = process.env.PI_TERMINAL_GUARD !== "0", GUARD_PCT = USAGE_LIB.guardPct(process.env);   // the one stop point (default 93): the guard, the move check, the workflow pool and the swap suggestion all get this same number
// Claude Code sessions somebody runs outside pi-web on these accounts (outside-sessions.js): shown in Fleet as running, and a resume of the same conversation is refused while they run.
const OUTSIDE = require("./outside-sessions").createOutside({ profiles: TERM_ACCOUNTS.map((a) => ({ account: a, dir: ACC.configDir(a, HOME) })).filter((p) => p.dir), ownPids: () => TERMS.liveOwn().pids, ownSids: () => TERMS.liveOwn().sids, log: (s) => console.log(new Date().toISOString() + " " + s) });
// The live browser (v2/livebrowser.js): a Chrome the agents drive through the pi-browser MCP server and the Web tab shows. Its pages may never reach pi-web itself.
const LIVEBROWSER = require("./v2/livebrowser").createLiveBrowser({
  blockedPorts: [PORT], blockedHosts: [process.env.PI_WEB_HTTPS_ORIGIN ? (() => { try { return new URL(process.env.PI_WEB_HTTPS_ORIGIN).hostname.toLowerCase(); } catch { return ""; } })() : ""].filter(Boolean),
  audit: (e) => { try { V2.record(e); } catch { /* the audit tap must never break the browser */ } }, log: (s) => console.log(new Date().toISOString() + " " + s),
});
const TERMS = createTerminals({ browserMcp: (id) => LIVEBROWSER.mcpFor(id, { url: "http://127.0.0.1:" + PORT, script: path.join(__dirname, "scripts", "browser-mcp.js") }), accounts: TERM_ACCOUNTS, dataDir: TERMS_DIR, env: process.env, log: (s) => console.log(new Date().toISOString() + " " + s), usageStopEnv: GUARD_ON ? "off" : null, outside: OUTSIDE });
// The one usage service (usage.js): one cache and one poller for the pages, the guard, the workflow pool and /api/terminals. Started by V2.start().
const USAGE = USAGE_LIB.createUsage({ home: HOME, env: process.env, accounts: TERM_ACCOUNTS, limitPct: GUARD_PCT, crosstalkDir: process.env.CLAUDE_CROSSTALK_DIR || path.join(HOME, ".claude-crosstalk"), login: () => TERMS.accounts(), log: (s) => console.log(new Date().toISOString() + " " + s) });
const GUARD = require("./terminal-guard").createGuard({ accounts: TERM_ACCOUNTS, terminals: TERMS, usage: USAGE, move: (id, to, o) => V2.move(id, to, o), limitPct: GUARD_PCT, dir: process.env.CLAUDE_CROSSTALK_DIR || path.join(HOME, ".claude-crosstalk"), log: (s) => console.log(new Date().toISOString() + " " + s) });
if (GUARD_ON) GUARD.start();
const CHAT = createChatStarter({ terms: TERMS, creatable: TERM_CREATE, defaultAccount: () => activeAccount(), log });   // starting a chat from the host's /api/new and the console's /api/terminals/new
const BROWSERS = require("./browsers").createBrowsers({ env: process.env, accounts: TERM_ACCOUNTS });     // one Chrome per Claude account: Claude in Chrome only works for the account it is signed in to
const activeAccount = () => { try { const a = JSON.parse(fs.readFileSync(path.join(HOME, ".pi/agent/account.json"), "utf8")).account; return ACC.isClaude(a) ? a : ""; } catch { return ""; } };
for (const sig of ["exit", "SIGINT", "SIGTERM"]) process.on(sig, () => { try { GUARD.stop(); TERMS.stop(); } catch {} if (sig !== "exit") process.exit(0); });
function handleTerminalsApi(req, res, url) {
  const p = url.pathname;
  if (p === "/api/terminals" && req.method === "GET") {
    const av = TERMS.available();
    const send = (status, usage) => sendJson(res, 200, { ok: true, available: av.ok, reason: av.ok ? null : av.error, terminals: TERMS.list(), outside: TERMS.outside(), projects: projScan().map((x) => x.name), accounts: TERM_ACCOUNTS, accountStatus: status, account: activeAccount(), modes: TERM_MODES, usage, stopAt: GUARD_ON ? GUARD_PCT : 0, browsers: BROWSERS.status(status) });
    return TERMS.accounts().then((status) => USAGE.status().then((u) => send(status, u), () => send(status, [])), () => send([], []));       // `claude auth status` per profile, cached 30 s: who is logged in on THIS machine
  }
  if (!needPost(req, res, writeAllowed)) return;
  readBody(req, { limit: 120000 }).then(async (m) => {
    try {
      if (p === "/api/terminals/new") {
        let cwd;                                                           // a folder pi-web itself listed (a project), or home; never a client-supplied path
        if (!m.project || m.project === "~") cwd = HOME; else { const pr = projScan().find((x) => x.name === m.project); if (!pr) return sendJson(res, 400, { ok: false, error: "unknown project" }); cwd = pr.path; }
        let t; try { t = CHAT.start({ cwd, name: m.name ? String(m.name).slice(0, 60) : m.project || "claude", model: m.model, permissionMode: m.permissionMode || "default", account: m.account, message: m.message }); }   // new-chat box: the first message is typed in once claude is ready
        catch (e) { if (e.code === "unknown_account") return sendJson(res, 400, { ok: false, error: "unknown account" }); throw e; }
        console.log(new Date().toISOString() + " terminal new " + t.id + " " + cwd);
        return sendJson(res, 200, { ok: true, terminal: TERMS.info(t) });
      }
      if (p === "/api/terminals/login" && !m.id) {                          // a throwaway terminal that only signs one account in
        const account = m.account ? String(m.account) : activeAccount();
        if (account && !TERM_ACCOUNTS.includes(account)) return sendJson(res, 400, { ok: false, error: "unknown account" });
        const t = TERMS.startLogin({ account }); console.log(new Date().toISOString() + " terminal login " + t.id + " " + (account || "default"));
        return sendJson(res, 200, { ok: true, terminal: TERMS.info(t) });
      }
      if (p === "/api/terminals/browser") {                                // open (or re-auth) the Chrome that belongs to one Claude account; only a fixed account name and a yes/no come from the client
        const r = BROWSERS.open(String(m.account || ""), { reauth: m.reauth === true }); console.log(new Date().toISOString() + " browser open " + r.account + (r.reauth ? " (sign-in page)" : ""));
        return sendJson(res, 200, { ok: true, account: r.account, openedStore: r.openedStore });
      }
      if (p === "/api/terminals/takeover") {                               // close a Claude Code process running outside pi-web and carry on its conversation here (terminals.js takeOver)
        const id = m.id ? String(m.id) : "", sid = m.sid ? String(m.sid) : "";
        if (id && !/^t\d{1,8}$/.test(id)) return sendJson(res, 400, { ok: false, error: "bad terminal id" });
        if (!id && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sid)) return sendJson(res, 400, { ok: false, error: "a terminal or a conversation id is required" });
        const t = await TERMS.takeOver({ id, sid }); console.log(new Date().toISOString() + " terminal take-over " + t.id);
        return sendJson(res, 200, { ok: true, terminal: TERMS.info(t) });
      }
      const id = String(m.id || ""); if (!/^t\d{1,8}$/.test(id) || !TERMS.get(id)) return sendJson(res, 404, { ok: false, error: "no such terminal" });
      if (p === "/api/terminals/login") { TERMS.startLoginIn(id); return sendJson(res, 200, { ok: true, terminal: TERMS.info(TERMS.get(id)) }); }
      if (p === "/api/terminals/login-code") { await TERMS.loginCode(id, String(m.code || "")); return sendJson(res, 200, { ok: true }); }
      if (p === "/api/terminals/resume") { TERMS.resume(id); return sendJson(res, 200, { ok: true, terminal: TERMS.info(TERMS.get(id)) }); }
      if (p === "/api/terminals/kill") { TERMS.kill(id); return sendJson(res, 200, { ok: true }); }
      if (p === "/api/terminals/remove") { TERMS.remove(id); return sendJson(res, 200, { ok: true }); }
      if (p === "/api/terminals/send") { await TERMS.submit(id, String(m.text || "")); return sendJson(res, 200, { ok: true }); }
      return sendJson(res, 404, { ok: false, error: "unknown action" });
    } catch (e) { return sendJson(res, 400, { ok: false, error: String(e.message || e).slice(0, 300) }); }
  }, (e) => replyError(res, e));
}
// ---- Workflows (workflow/ + web/src/ui/workflows.js).Workflow sessions are ordinary sessions here, so they appear under Servers.
const WF_DIR = DATA;
const wf = require("./workflow/service").createService({
  accounts: TERM_ACCOUNTS, dataDir: WF_DIR, mcpFile: path.join(HOME, ".pi/agent/mcp.json"), defaultCwd: HOME, terminals: TERMS, move: (id, to, o) => V2.move(id, to, o), defaultAccount: activeAccount, usage: (a, family) => USAGE.windowFor(a, family), limitPct: GUARD_PCT,
  flags: { deploy: process.env.PI_WEB_DEPLOY === "1" },
  projects: () => projScan(),
  broadcast: (o) => bcast(o),
  server: {
    create: (cwd, name, file, init) => PIHOST.create(cwd, name, file, init),
    rpc: PIHOST.rpc, write: PIHOST.write, kill: PIHOST.kill, on: PIHOST.on, lease: PIHOST.lease,
  },
});
// POST /hook/<name>: GATE.checkHttp already let it through (the local token, or the signed-in console with the second factor and CSRF guard). The workflow still checks x-hook-secret.
function apiHook(req, res, hookPath) {
  readBody(req, { limit: 200000, as: "json-or-text" }).then((j) => {         // a body that is not JSON arrives as { text } (a webhook from a tool that sends plain text)
    const r = wf.webhook(hookPath, j, String(req.headers["x-hook-secret"] || ""));
    res.statusCode = r.status; res.end(r.body);
  }, (e) => replyError(res, e));
}
// ---- v2 console server pieces (v2/): attach model, skill discovery, usage poller, per-person settings. Additive: nothing above depends on it.
const V2 = require("./v2").createV2({
  dataDir: DATA, home: HOME, projScan, bcast, sendJson, writeAllowed, piHistory: PIHIST,
  termAccounts: TERM_ACCOUNTS, createAccounts: TERM_CREATE, defaultAccount: activeAccount,                           // lane D2: terminal bridge (uses `terminals` below) and web push
  usage: USAGE,
  terminals: TERMS, termGuard: GUARD, termUsage: (fresh) => USAGE.status(fresh), termLimitPct: GUARD_PCT, changelogFile: process.env.PI_CHANGELOG || undefined, wf, pool: wf.pool, servers: SERVERS,                               // the task core drives terminals and workflow runs
  liveBrowser: LIVEBROWSER,                                                              // the Web tab (v2_web_* ws messages)
  customProviders: CUSTOM,                                                               // Settings > Accounts: providers added by the person (/api/v2/custom-providers)
  stepUp: STEP,                                                                          // Quick change: shipping to git needs the second factor (v2/quick.README.md)
  panic: (o) => panicNow(o),                                                             // Security screen: "Cut off access" (v2/security.js)
  log: (s) => console.log(new Date().toISOString() + " " + s),
});
const server = http.createServer((req, res) => {
  const gate = GATE.checkHttp(req);                          // identity, device, https redirect, second factor, the local token: all in gate.js
  if (gate.type !== "allow") return GATE.reply(res, gate);
  if (GATE.serve(req, res, gate)) return;                    // /unlock, /api/stepup, /2fa, /api/passkey/*
  if (gate.route === "new") return apiNew(req, res);
  if (gate.route === "hook") return apiHook(req, res, gate.hook);
  if (gate.route === "browser-agent") return LIVEBROWSER.handleAgent(req, res, gate.url, { sendJson });
  const url = gate.url;
  if (url.pathname === "/ver") { res.setHeader("Cache-Control", "no-store"); return res.end(version()); }
  if (url.pathname.startsWith("/api/v2/")) return V2.handleApi(req, res, url);              // after the identity and step-up gates above
  if (url.pathname === "/api/projects") {
    if (req.method !== "GET") { res.statusCode = 405; return res.end(); }
    res.setHeader("Cache-Control", "no-store"); res.setHeader("Content-Type", "application/json; charset=utf-8"); res.setHeader("X-Content-Type-Options", "nosniff");
    return res.end(JSON.stringify({ ok: true, root: PROJECTS_ROOT, projects: projScan() }));
  }
  if (url.pathname === "/api/projects/new") {            // "+" on Projects in the sidebar: a new folder under the projects root, git-initialised
    if (!needPost(req, res, writeAllowed)) return;
    readBody(req, { limit: 2000 }).then((m) => {
      const r = createProject(PROJECTS_ROOT, m && m.name);
      if (r.ok) projCache = { at: 0, v: [] };
      sendJson(res, r.ok ? 200 : 400, r);
    }, (e) => replyError(res, e));
    return;
  }
  if (url.pathname.startsWith("/api/terminals")) return handleTerminalsApi(req, res, url);
  if (url.pathname === "/api/servers" && req.method === "GET") return sendJson(res, 200, { ok: true, servers: SERVERS.list() });
  if (url.pathname === "/api/servers/detail") {          // the full result of the last check (ssh output, exit code, command) plus recent state changes
    if (!onlyMethod(req, res, "GET", sendJson)) return;
    const r = SERVERS.detail(String(url.searchParams.get("alias") || ""));
    return sendJson(res, r.ok ? 200 : 404, r);
  }
  if (url.pathname === "/api/servers/add") {          // append one Host block to ~/.ssh/config (servers.js addHost: whitelisted fields only)
    if (!needPost(req, res, writeAllowed)) return;
    readBody(req, { limit: 20000 }).then((m) => { const r = SERVERS.addHost(m); sendJson(res, r.ok ? 200 : 400, r); }, (e) => replyError(res, e));
    return;
  }
  if (url.pathname === "/api/servers/check") {
    if (!needPost(req, res, writeAllowed)) return;
    readBody(req, { limit: 20000 }).then(async (m) => {
      let r;
      try { r = await SERVERS.check(String(m.alias || "")); }
      catch (e) { r = { ok: false, error: "failed: " + String(e.message || e).slice(0, 200) }; }
      sendJson(res, r.ok ? 200 : 400, r);
    }, (e) => replyError(res, e));
    return;
  }
  if (url.pathname === "/api/library" || url.pathname === "/api/library/item") {
    if (req.method !== "GET") { res.statusCode = 405; return res.end(); }
    res.setHeader("Cache-Control", "no-store"); res.setHeader("Content-Type", "application/json; charset=utf-8"); res.setHeader("X-Content-Type-Options", "nosniff");
    const out = url.pathname === "/api/library" ? libScan() : LIBRARY.read(url.searchParams.get("type"), url.searchParams.get("id"));
    if (out.ok === false) res.statusCode = 404;
    return res.end(JSON.stringify(out));
  }
  // The console (web/, built into public/v2 by `npm run web:build`) is served at /. /v2 and /v2/ redirect to / (the query and #fragment
  // survive, so old links and push notifications still land on the right screen). It all goes through this same handler, so it gets the
  // same gates, CSP and headers. With no build (a deploy that skipped the build step) / answers 503 and says how to fix it.
  if (/^\/v2\/?$/.test(url.pathname)) { res.statusCode = 308; res.setHeader("Location", "/" + url.search); res.setHeader("Cache-Control", "no-store"); return res.end(); }
  const v2Index = path.join(PUB, "v2", "index.html");
  if (url.pathname === "/" && !fs.existsSync(v2Index)) {
    res.statusCode = 503; res.setHeader("Content-Type", "text/html; charset=utf-8"); res.setHeader("Cache-Control", "no-store"); res.setHeader("X-Content-Type-Options", "nosniff"); res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
    return res.end("<!doctype html><meta charset=\"utf-8\"><title>Byx: not built</title><body style=\"font-family:sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem\"><h1>The console is not built</h1><p>This deploy has no <code>public/v2</code> build. Run <code>npm run web:build</code> and reload.</p></body>");
  }
  let rel; try { rel = url.pathname === "/" ? "v2/index.html" : decodeURIComponent(url.pathname).replace(/^\/+/, ""); } catch { res.statusCode = 400; return res.end("bad request"); }   // a malformed %-escape is the client's mistake, not a crash
  const f = path.resolve(PUB, rel);
  if (!f.startsWith(PUB + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.statusCode = 404; return res.end(); }
  const types = { ".js": "application/javascript", ".css": "text/css", ".html": "text/html", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
  const ctype = types[path.extname(f)] || "text/plain";
  res.setHeader("Content-Type", ctype.startsWith("font/") || ctype.startsWith("image/png") ? ctype : ctype + "; charset=utf-8");
  res.setHeader("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; script-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; frame-ancestors 'none'");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cache-Control", "no-store");
  if (rel === "v2/sw.js") res.setHeader("Service-Worker-Allowed", "/");   // the console is served at /, so its worker (web/public/sw.js, built to v2/sw.js) needs scope / ; only this file may ask for it
  if (path.extname(f) === ".html") {
    // Stamp the page with its own version so a stale page can tell it is stale.
    const v = version();
    const html = fs.readFileSync(f, "utf8").replace("</head>", '<meta name="ver" content="' + v + '"></head>');
    return res.end(html);
  }
  fs.createReadStream(f).pipe(res);
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 12 << 20 });
server.on("upgrade", (req, socket, head) => {
  const gate = GATE.checkUpgrade(req);                       // the same gate as HTTP (gate.js): /ws and /term-ws need identity + second factor + same-origin
  if (gate.type !== "allow") return GATE.refuseSocket(socket);
  if (gate.route === "term-ws") return tws.handleUpgrade(req, socket, head, (ws) => tws.emit("connection", ws, req));
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
});
// One terminal per socket: output stream out, keystrokes and resize in. Same gates as /ws (identity, second factor, same-origin).
const tws = new WebSocketServer({ noServer: true, maxPayload: 128 << 10 });
tws.on("connection", (ws, req) => {
  const id = String(new URL(req.url, "http://x").searchParams.get("id") || "");
  const send = (o) => { if (ws.readyState !== 1) return; if (ws.bufferedAmount > 8 << 20) return ws.terminate(); ws.send(JSON.stringify(o)); };
  const off = /^t\d{1,8}$/.test(id) ? TERMS.attach(id, send) : null;
  if (!off) { ws.close(4404, "no such terminal"); return; }
  ws.on("message", (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.type === "in" && typeof m.data === "string") TERMS.write(id, m.data, { person: true });     // the person typing in the raw Terminal tab: the bridge never pastes an attachment note over a half-typed draft
    else if (m.type === "resize") TERMS.resize(id, m.cols, m.rows);
  });
  ws.on("close", off); ws.on("error", off);
});

// Version of the front-end = newest mtime of public files + server.js. Clients reload when it changes.
const newest = (dir) => { let v = 0; for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); v = Math.max(v, e.isDirectory() ? newest(p) : fs.statSync(p).mtimeMs); } return v; }; // recursive: public/design/* counts too
const version = () => { let v = 0; try { v = Math.max(newest(PUB), fs.statSync(__filename).mtimeMs); } catch {} return String(Math.round(v)); };
let lastVer = version();
setInterval(() => { const v = version(); if (v !== lastVer) { lastVer = v; bcast({ type: "ver", v }); } }, 1500);

wss.on("connection", (ws, req) => {
  const login = String((req && req.headers["tailscale-user-login"]) || "").toLowerCase();
  clients.add(ws);
  ws.send(JSON.stringify({ type: "ver", v: lastVer }));
  ws.on("close", () => clients.delete(ws));
  const reply = (o) => ws.readyState === 1 && ws.send(JSON.stringify(o));
  ws.on("message", async (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (typeof m.type === "string" && m.type.startsWith("wf_")) { wf.handle(m, { login, reply }); return; }
    if (typeof m.type === "string" && (m.type.startsWith("v2_") || m.type === "usage_refresh") && V2.handleWs(m, { login, reply, ws })) return;
    // Anything else is not for the server any more: the pi chat messages (create, open, send, abort, usage, models, set_model, close) are gone.
  });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log("pi-web on 127.0.0.1:" + PORT);
  V2.start(); GATE.audit.attach((e) => V2.observeEvent(e));   // events from before this point (a start-up refusal, a passkey line) are handed over now, in order
  console.log("security: logins=" + ALLOWED.join(",") + " devices=" + (DEVICES.join(",") || "ANY") + " second-factor=" + (STEP.broken() || PASSKEYS.broken() ? "BROKEN-LOCKED" : STEP.enabled() ? "on" : STEP.pending() ? "pending" : "off") + " totp=" + STEP.methods().totp + " passkeys=" + PASSKEYS.list().length);
});
// The panic switch (Security screen). In this process only: lock every unlocked device, stop every agent and terminal and the schedulers, close every open connection.
// It does NOT touch the network or the tailscale serve entries: that is panic.ps1 on the host (SECURITY.md), and the screen's checklist says so.
// After it, pi-web stays idle until it is restarted. Returns plain-language lines for the audit log.
function panicNow() {
  const done = [];
  try { STEP.revokeAll(); done.push("Every unlocked device was locked"); } catch (e) { done.push("Could not lock devices: " + e.message); }
  const n = PIHOST.stopAll();
  done.push(n + " workflow pi process" + (n === 1 ? "" : "es") + " stopped");
  try { const live = TERMS.list().filter((t) => t.live).length; TERMS.stop(); done.push(live + " terminal" + (live === 1 ? "" : "s") + " stopped (they can be resumed later)"); } catch (e) { done.push("Could not stop terminals: " + e.message); }
  try { wf.stop(); } catch {} try { V2.stop(); } catch {}
  done.push("Workflow runs, scheduled work and tasks were stopped");
  let c = 0; for (const w of [...clients, ...tws.clients]) { try { w.close(1008, "access cut off"); c++; } catch {} }   // the browser's socket and every terminal socket (the bridge socket is the host's own)
  done.push(c + " open connection" + (c === 1 ? "" : "s") + " closed");
  return done;
}
const cleanup = () => { try { wf.stop(); } catch {} try { V2.stop(); } catch {} PIHOST.stopAll(); };
process.on("exit", cleanup);
process.on("uncaughtException", (e) => console.error("uncaught", e));
process.on("unhandledRejection", (e) => console.error("unhandled", e));
process.on("SIGINT", () => process.exit(0));
