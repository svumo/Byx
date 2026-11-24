// Byx: loopback-only bridge. Reach it ONLY via `tailscale serve` (which injects identity headers).
//
// Opt-in behaviours (both OFF unless the host sets them; read by terminals.js, see its header):
//   BYX_AUTO_TRUST=1    press Enter on Claude Code's "Do you trust this folder?" dialog for a folder Byx itself listed
//   BYX_ALLOW_BYPASS=1  start terminals with --allow-dangerously-skip-permissions and offer the bypassPermissions mode in the picker
require("./secure-file").ownerOnlyProcess();      // SG-6, before anything else: umask 077 (every file and folder Byx makes is its owner's only) and no data folder of another user
const http = require("http"), fs = require("fs"), path = require("path");
const { WebSocketServer } = require("ws");
const { tailscaleWhois } = require("./auth");
const { applySecurityHeaders, appCsp } = require("./security-headers");
const { createGate } = require("./gate");
const { createEarlierHistory } = require("./earlier-history");
const { createLibrary } = require("./library");
const { createChatStarter } = require("./chat-start");
const { scanProjects, createProject } = require("./projects");
const { createServers } = require("./servers");
const { readBody, sendJson, replyError, onlyMethod, needPost } = require("./http-kit");

const PORT = +process.env.PORT || 8601;
// Required, no default: with no allowed login configured the server refuses to start (fail closed).
const ALLOWED = (process.env.BYX_ALLOWED || "").toLowerCase().split(",").map((s) => s.trim()).filter(Boolean);
if (!ALLOWED.length) { console.error("byx: BYX_ALLOWED is not set. Set it to the Tailscale login(s) allowed in, comma separated (e.g. you@example.com). Refusing to start."); process.exit(1); }
// Optional device allowlist (tailnet machine names, comma separated). Empty = any device signed in as an allowed login.
// Connections are logged as "access <login> via <device>" so you can see the names to put here.
const DEVICES = (process.env.BYX_DEVICES || "").split(",").map((s) => s.trim()).filter(Boolean);
const PUB = path.join(__dirname, "public");
const PLAT = require("./src/platform/index.ts");      // what differs per operating system (src/platform)
const DIRS = PLAT.defaultDirs(process.env, { root: __dirname });      // home (USERPROFILE on Windows, HOME elsewhere), projects root, data folder
const HOME = DIRS.home;
const clients = new Set();
const bcast = (o) => { const s = JSON.stringify(o); for (const c of clients) if (c.readyState === 1) c.send(s); };
const ACC = require("./accounts");                       // the accounts a terminal can be started on (accounts.js): BYX_ACCOUNTS, data/accounts.json, or one default account on ~/.claude
// Where Byx keeps its own state (terminals.json, settings.json, push subscriptions, the audit log). BYX_DATA overrides it, for tests and for a second copy.
const DATA = DIRS.data;
// SG-6: the data folder (secrets, audit log, push keys, provider keys) is readable by its owner only, and so is everything created in it later (secure-file.js).
try { fs.mkdirSync(DATA, { recursive: true }); require("./secure-file").lockDownDir(DATA); } catch (e) { console.error("byx: could not restrict the data folder to its owner (" + String(e.code || e.message).slice(0, 100) + "): secrets are still written one file at a time with owner-only permissions"); }

// Earlier chats (earlier-history.js): the read-only history of the old chats (nothing in it runs an agent).
const EARLIERHIST = createEarlierHistory({ dir: process.env.BYX_SESSIONS_DIR || path.join(HOME, ".byx/sessions"), accountsFile: path.join(DATA, "session-accounts.json"), log: (m) => console.log(new Date().toISOString() + " " + m) });

// The access gate (gate.js): Tailscale identity, device allowlist, second factor (TOTP and passkeys), CSRF guard, and the /unlock, /2fa and /api/passkey pages.
// Every decision about who may reach the rest of this file is made there; this file only asks it (gate.checkHttp / gate.checkUpgrade below).
const log = (s) => console.log(new Date().toISOString() + " " + s);
const GATE = createGate({
  logins: ALLOWED, devices: DEVICES, whois: (ip) => tailscaleWhois(ip), log,      // `tailscale whois` (TAILSCALE_BIN, else the default install path): every request's identity headers are checked against it (SG-1)
  totpFile: process.env.BYX_TOTP || path.join(HOME, ".byx-totp"), passkeysFile: process.env.BYX_PASSKEYS || path.join(HOME, ".byx-passkeys.json"),
  stepHours: +process.env.BYX_STEP_HOURS || 24, httpsOrigin: process.env.BYX_HTTPS_ORIGIN || "", pkHosts: (process.env.BYX_HOSTS || "").split(","),
});
const STEP = GATE.step, PASSKEYS = GATE.passkeys, writeAllowed = GATE.writeAllowed;
// SSH servers (Host entries in ~/.ssh/config): a connection check that runs only when the person presses Check (SG-8: no background polling, no installer, no command runner, no key upload).
const SERVERS = createServers({
  sshDir: process.env.BYX_SSH_DIR || path.join(HOME, ".ssh"),
  sshBin: PLAT.sshBin(process.env),      // BYX_SSH_BIN, else the system ssh
  stub: process.env.BYX_SSH_STUB || "", // test hook only: a node script that stands in for ssh
  log: (s) => console.log(new Date().toISOString() + " " + s),
});
// Read-only list of skills, prompts and other items kept in a library folder (library.js): BYX_LIBRARY, default ~/byx-library. Shown in the Library page.
const LIBRARY = createLibrary(process.env.BYX_LIBRARY || path.join(HOME, "byx-library"));
let libCache = { at: 0, v: null };
const libScan = () => { if (Date.now() - libCache.at > 10000) libCache = { at: Date.now(), v: LIBRARY.scan() }; return libCache.v; };
// Git repos under the projects root, offered as projects in the new-chat picker and the Projects tab. BYX_PROJECTS overrides the root (default ~/Documents/github).
const PROJECTS_ROOT = DIRS.projects;
let projCache = { at: 0, v: [] };
const projScan = () => { if (Date.now() - projCache.at > 5000) projCache = { at: Date.now(), v: scanProjects(PROJECTS_ROOT) }; return projCache.v; };
// ---- Terminals: real interactive `claude` sessions in pseudo-terminals Byx owns (terminals.js; the v2 console is web/src/ui/termView.js).
// Done-detection and replies come from Claude Code hooks, not screen scraping. New chats are made through the console's own v2_term_create message (v2/terminal-bridge.js).
const { createTerminals } = require("./terminals");
const TERM_ACCOUNTS = ACC.claudeIds();                   // Claude accounts (config folders): Claude Code sessions outside the console are looked for on these
const TERM_CREATE = ACC.chatIds();                       // accounts a chat can be started on: the Claude ones, Copilot CLI, Codex CLI (and any further Copilot / Codex logins) and the providers added in Settings
// Providers added from Settings (v2/custom-providers.js): loaded before anything reads the account table; saving or removing one updates TERM_CREATE in place (the chat starters hold this same array).
// The lists above are shared arrays (the chat starters and the terminal bridge hold these same ones), so a change to the accounts, from Settings, is spliced into them in place.
const refreshAccounts = () => { TERM_CREATE.splice(0, TERM_CREATE.length, ...ACC.chatIds()); TERM_ACCOUNTS.splice(0, TERM_ACCOUNTS.length, ...ACC.claudeIds()); };
const CUSTOM = require("./v2/custom-providers").createCustomProviders({ file: path.join(DATA, "custom-providers.json"), audit: (e) => { try { V2.record(e); } catch { /* the audit tap must never break a save */ } },
  onChange: refreshAccounts, log: (s) => console.log(new Date().toISOString() + " " + s) });
CUSTOM.load();
const TERMS_DIR = DIRS.terminals;      // BYX_TERMINALS_DIR, else <data folder>/terminals (src/platform/dirs.ts)
// Claude Code sessions somebody runs outside Byx on these accounts (outside-sessions.js): shown in Fleet as running, and a resume of the same conversation is refused while they run.
const OUTSIDE = require("./outside-sessions").createOutside({ profiles: () => TERM_ACCOUNTS.map((a) => ({ account: a, dir: ACC.configDir(a, HOME) })).filter((p) => p.dir), ownPids: () => TERMS.liveOwn().pids, ownSids: () => TERMS.liveOwn().sids, log: (s) => console.log(new Date().toISOString() + " " + s) });
// The live browser (v2/livebrowser.js): a Chrome the terminals' agents drive through the byx-browser MCP server and the Browser tab shows. Its pages may never reach Byx itself.
const LIVEBROWSER = require("./v2/livebrowser").createLiveBrowser({
  blockedPorts: [PORT], blockedHosts: [process.env.BYX_HTTPS_ORIGIN ? (() => { try { return new URL(process.env.BYX_HTTPS_ORIGIN).hostname.toLowerCase(); } catch { return ""; } })() : ""].filter(Boolean),
  audit: (e) => { try { V2.record(e); } catch { /* the audit tap must never break the browser */ } }, log: (s) => console.log(new Date().toISOString() + " " + s),
});
const TERMS = createTerminals({ browserMcp: (id) => LIVEBROWSER.mcpFor(id, { url: "http://127.0.0.1:" + PORT, script: path.join(__dirname, "scripts", "browser-mcp.js") }), dataDir: TERMS_DIR, env: process.env, log: (s) => console.log(new Date().toISOString() + " " + s), outside: OUTSIDE,
  sharedArgs: (c) => { const r = c.account ? ACC.get(c.account) : null; return r && r.kind === "api" ? [] : SHARED.mcpFlags(c.kind, c.id); } });
// Settings > Accounts (v2/account-store.js): add, rename and remove the logins of Claude Code, Copilot and Codex. Writes data/accounts.json, then rebuilds the table and the lists above.
const ACCOUNT_STORE = require("./v2/account-store").createAccountStore({ home: HOME, env: process.env, busy: (id) => TERMS.list().some((t) => t.account === id && t.live), onChange: refreshAccounts,
  tools: () => Object.fromEntries([["claude", "default"], ["copilot", "copilot"], ["codex", "codex"]].map(([k, a]) => { const r = TERMS.available(a); return [k, r.ok ? { found: true } : { found: false, error: String(r.error || "") }]; })),
  audit: (e) => { try { V2.record(e); } catch { /* the audit tap must never break a save */ } }, log: (s) => console.log(new Date().toISOString() + " " + s) });
// Settings > Accounts > Share my setup (v2/shared-setup.js): one set of instructions, skills and MCP servers for every account; links for named items, launch flags for MCP. Writes data/shared-setup.json.
const SHARED = require("./v2/shared-setup").createSharedSetup({ file: path.join(DATA, "shared-setup.json"), home: HOME, env: process.env, dataDir: TERMS_DIR, accounts: () => ACCOUNT_STORE.list(),
  mcpFile: () => process.env.BYX_MCP || path.join(HOME, ".byx", "mcp.json"), audit: (e) => { try { V2.record(e); } catch { /* the audit tap must never break a save */ } }, log: (s) => console.log(new Date().toISOString() + " " + s) });
const CHAT = createChatStarter({ terms: TERMS, creatable: TERM_CREATE, defaultAccount: () => ACC.defaultId(), log });   // starting a terminal chat from the console's /api/terminals/new
for (const sig of ["exit", "SIGINT", "SIGTERM"]) process.on(sig, () => { try { TERMS.stop(); } catch {} if (sig !== "exit") process.exit(0); });
function handleTerminalsApi(req, res, url) {
  const p = url.pathname;
  if (p === "/api/terminals" && req.method === "GET") {
    const av = TERMS.available();
    return sendJson(res, 200, { ok: true, available: av.ok, reason: av.ok ? null : av.error, terminals: TERMS.list(), outside: TERMS.outside(), projects: projScan().map((x) => x.name), accounts: TERM_CREATE, account: ACC.defaultId(), modes: TERMS.modes() });
  }
  if (!needPost(req, res, writeAllowed)) return;
  readBody(req, { limit: 120000 }).then(async (m) => {
    try {
      if (p === "/api/terminals/new") {
        let cwd;                                                           // a folder Byx itself listed (a project), or home; never a client-supplied path
        if (!m.project || m.project === "~") cwd = HOME; else { const pr = projScan().find((x) => x.name === m.project); if (!pr) return sendJson(res, 400, { ok: false, error: "unknown project" }); cwd = pr.path; }
        let t; try { t = CHAT.start({ cwd, name: m.name ? String(m.name).slice(0, 60) : m.project || "claude", model: m.model, permissionMode: m.permissionMode || "default", account: m.account, message: m.message }); }   // new-chat box: the first message is typed in once claude is ready
        catch (e) { if (e.code === "unknown_account") return sendJson(res, 400, { ok: false, error: "unknown account" }); throw e; }
        console.log(new Date().toISOString() + " terminal new " + t.id + " " + cwd);
        return sendJson(res, 200, { ok: true, terminal: TERMS.info(t) });
      }
      if (p === "/api/terminals/takeover") {                               // close a Claude Code process running outside Byx and carry on its conversation here (terminals.js takeOver)
        const id = m.id ? String(m.id) : "", sid = m.sid ? String(m.sid) : "";
        if (id && !/^t\d{1,8}$/.test(id)) return sendJson(res, 400, { ok: false, error: "bad terminal id" });
        if (!id && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sid)) return sendJson(res, 400, { ok: false, error: "a terminal or a conversation id is required" });
        const t = await TERMS.takeOver({ id, sid }); console.log(new Date().toISOString() + " terminal take-over " + t.id);
        return sendJson(res, 200, { ok: true, terminal: TERMS.info(t) });
      }
      if (p === "/api/terminals/kill-outside") {                           // Stop for a Claude Code process running outside Byx: closes only the process the detector reports for this conversation (terminals.js closeOutside)
        const sid = m.sid ? String(m.sid) : "";
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sid)) return sendJson(res, 400, { ok: false, error: "a conversation id is required" });
        const r = await TERMS.closeOutside({ sid }); console.log(new Date().toISOString() + " terminal closed outside " + r.sid.slice(0, 8) + " pid " + r.pid);
        return sendJson(res, 200, { ok: true, sid: r.sid, pid: r.pid });
      }
      if (p === "/api/terminals/kill-all") {                               // Stop all live: every terminal Byx runs; { outside: true } also closes every session running outside Byx. A failure on one does not stop the rest.
        const stopped = [], closed = [], failed = [];
        for (const t of TERMS.list()) {
          if (!t.live) continue;
          try { TERMS.kill(t.id); stopped.push(t.id); console.log(new Date().toISOString() + " terminal kill-all stopped " + t.id); }
          catch (e) { failed.push({ kind: "terminal", id: t.id, name: t.name || "", error: String((e && e.message) || e).slice(0, 200) }); }
        }
        if (m.outside === true) {
          const found = OUTSIDE.list({ fresh: true });
          const settled = await Promise.allSettled(found.map((x) => TERMS.closeOutside({ sid: x.sid })));
          settled.forEach((r, i) => {
            const x = found[i];
            if (r.status === "fulfilled") { closed.push(x.sid); console.log(new Date().toISOString() + " terminal kill-all closed outside " + x.sid.slice(0, 8) + " pid " + r.value.pid); }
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
      if (p === "/api/terminals/send") { await TERMS.submit(id, String(m.text || "")); return sendJson(res, 200, { ok: true }); }
      return sendJson(res, 404, { ok: false, error: "unknown action" });
    } catch (e) { return sendJson(res, 400, { ok: false, error: String(e.message || e).slice(0, 300) }); }
  }, (e) => replyError(res, e));
}
// ---- v2 console server pieces (v2/): attach model, skill discovery, per-person settings, push, files. Additive: nothing above depends on it.
const V2 = require("./v2").createV2({
  dataDir: DATA, termsDir: TERMS_DIR, home: HOME, projScan, bcast, sendJson, writeAllowed, earlierHistory: EARLIERHIST,
  termAccounts: TERM_ACCOUNTS, createAccounts: TERM_CREATE, defaultAccount: () => ACC.defaultId(),      // terminal bridge (uses `terminals` below) and web push
  terminals: TERMS, changelogFile: process.env.BYX_CHANGELOG || undefined,
  customProviders: CUSTOM,                                                               // Settings: providers added by the person (/api/v2/custom-providers)
  sharedSetup: SHARED,
  accountStore: ACCOUNT_STORE,                                                           // Settings: the logins of Claude Code, Copilot and Codex (/api/v2/logins)
  liveBrowser: LIVEBROWSER,                                                              // the Browser tab (v2_web_* ws messages)
  stepUp: STEP,                                                                          // the Security screen reads the second-factor state
  panic: (o) => panicNow(o),                                                             // Security screen: "Cut off access" (v2/security.js)
  log: (s) => console.log(new Date().toISOString() + " " + s),
});
const server = http.createServer((req, res) => {
  applySecurityHeaders(req, res);                            // CSP, nosniff, frame, referrer, no-store on every answer, including refusals
  const gate = GATE.checkHttp(req);                          // identity, device, https redirect, second factor: all in gate.js
  if (gate.type !== "allow") return GATE.reply(res, gate);
  if (GATE.serve(req, res, gate)) return;                    // /unlock, /api/stepup, /2fa, /api/passkey/*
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
  if (url.pathname === "/api/library" || url.pathname === "/api/library/item") {
    if (req.method !== "GET") { res.statusCode = 405; return res.end(); }
    res.setHeader("Cache-Control", "no-store"); res.setHeader("Content-Type", "application/json; charset=utf-8"); res.setHeader("X-Content-Type-Options", "nosniff");
    const out = url.pathname === "/api/library" ? libScan() : LIBRARY.read(url.searchParams.get("type"), url.searchParams.get("id"));
    if (out.ok === false) res.statusCode = 404;
    return res.end(JSON.stringify(out));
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
  res.setHeader("Content-Security-Policy", appCsp(req.headers.host));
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
  send({ type: "csrf", token: GATE.csrfToken(req) });          // the page puts this in every "in" message
  ws.on("message", (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!GATE.wsAllowed(req, m, "term-ws")) return;           // keystrokes need the per-session CSRF token (SG-3); resize and the like do not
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
  ws.send(JSON.stringify({ type: "csrf", token: GATE.csrfToken(req) }));      // the page puts this in every message that changes anything (SG-3)
  ws.on("close", () => clients.delete(ws));
  const reply = (o) => ws.readyState === 1 && ws.send(JSON.stringify(o));
  ws.on("message", async (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!GATE.wsAllowed(req, m, "ws")) return reply({ type: "v2_denied", ...(m.rid !== undefined ? { rid: m.rid } : {}), ok: false, error: "forbidden: reload the page and try again" });   // SG-3: no valid token, nothing happens
    delete m.csrf;
    if (typeof m.type === "string" && m.type.startsWith("v2_") && V2.handleWs(m, { login, reply, ws })) return;
    // Anything else is not for the server.
  });
});

server.requestTimeout = 120000; server.headersTimeout = 20000;      // a slow or stalled upload is dropped; bodies are size-limited in http-kit.js
server.listen(PORT, "127.0.0.1", () => {
  console.log("byx on 127.0.0.1:" + PORT);
  // SG-2: with no second factor the console is closed to everyone. This line (and only this line) says how to open the one door: the host's own browser, loopback, with this one-time token.
  if (GATE.setup.needed()) console.log("SETUP REQUIRED: the second factor is not set up, so Byx is closed. On THIS computer open  " + GATE.setup.url(PORT) + "  (one-time address; it is not saved anywhere; restart Byx for a new one).");
  // A machine with no browser (a Linux server, a systemd service: INVOCATION_ID): the two other local ways in. Neither is a network path (SG-2).
  if (GATE.setup.needed() && (process.env.INVOCATION_ID || !PLAT.canOpenUrl)) console.log("No browser on this machine? In a terminal here run  node start.js --enrol  (a QR code in the terminal), or from your own computer run  ssh -L " + PORT + ":127.0.0.1:" + PORT + " <this machine>  and open the address above there.");
  V2.start(); GATE.audit.attach((e) => V2.observeEvent(e));   // events from before this point (a start-up refusal, a passkey line) are handed over now, in order
  console.log("security: logins=" + ALLOWED.join(",") + " devices=" + (DEVICES.join(",") || "ANY") + " second-factor=" + (STEP.broken() || PASSKEYS.broken() ? "BROKEN-LOCKED" : STEP.enabled() ? "on" : STEP.pending() ? "pending" : "off") + " totp=" + STEP.methods().totp + " passkeys=" + PASSKEYS.list().length);
});
// The panic switch (Security screen). In this process only: lock every unlocked device, stop every terminal, close every open connection.
// It does NOT touch the network or the tailscale serve entries: that is on the host (SECURITY.md), and the screen's checklist says so.
// After it, Byx stays idle until it is restarted. Returns plain-language lines for the audit log.
function panicNow() {
  const done = [];
  try { STEP.revokeAll(); done.push("Every unlocked device was locked"); } catch (e) { done.push("Could not lock devices: " + e.message); }
  try { const live = TERMS.list().filter((t) => t.live).length; TERMS.stop(); done.push(live + " terminal" + (live === 1 ? "" : "s") + " stopped (they can be resumed later)"); } catch (e) { done.push("Could not stop terminals: " + e.message); }
  try { V2.stop(); } catch {}
  let c = 0; for (const w of [...clients, ...tws.clients]) { try { w.close(1008, "access cut off"); c++; } catch {} }   // the browser's socket and every terminal socket
  done.push(c + " open connection" + (c === 1 ? "" : "s") + " closed");
  return done;
}
const cleanup = () => { try { V2.stop(); } catch {} };
process.on("exit", cleanup);
process.on("uncaughtException", (e) => console.error("uncaught", e));
process.on("unhandledRejection", (e) => console.error("unhandled", e));
process.on("SIGINT", () => process.exit(0));
