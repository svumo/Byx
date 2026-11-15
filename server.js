// pi-web: loopback-only bridge. Reach it ONLY via `tailscale serve` (which injects identity headers).
const http = require("http"), fs = require("fs"), path = require("path");
const { WebSocketServer } = require("ws");
const { tailscaleWhois } = require("./auth");
const { createGate } = require("./gate");
const { createLibrary } = require("./library");
const { scanProjects } = require("./projects");
const { createServers } = require("./servers");
const { readBody, sendJson, replyError } = require("./http-kit");
const { createSessions, realSpawnPi, piImages } = require("./sessions");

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
// Everything the main Pi loads EXCEPT remote-pi / pi-remote-control (they would join the relay/mesh again).
const EXT = [
  ...["double-esc-clear", "mode-toggle", "split-pane", "usage-popup"].map((n) => path.join(HOME, ".pi/agent/extensions", n, "index.ts")),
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
// The chat registry (sessions.js): every chat process and bridge record. V2 hooks into it below (attachment notes), which is why those two are late-bound.
const SESS = createSessions({
  spawnPi: realSpawnPi({ cli: CLI, ext: EXT }), bcast, dataDir: DATA, home: HOME, accounts: ACC,
  legacyFoldersFile: path.join(__dirname, "folders.json"), defaultDataDir: path.join(__dirname, "data"),
  onCreate: (s, init) => V2.onCreate(s, init), beforeSend: (s, text) => V2.beforeSend(s, text),
  log: (m) => console.log(new Date().toISOString() + " " + m),
});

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

// POST /api/new: the host's own "start a chat" call. GATE.checkHttp already required loopback + the local token.
function apiNew(req, res) {
  readBody(req, { limit: 10000 }).then((m) => {
    const r = SESS.create(m.cwd, m.name, null, { text: String(m.message || "").slice(0, 200000), images: piImages(m.images), folder: m.folder ? String(m.folder).trim().slice(0, 40) : null, name: m.name ? String(m.name).slice(0, 40) : null });
    res.setHeader("Content-Type", "application/json");
    if (r.error) { res.statusCode = 400; return res.end(JSON.stringify({ error: r.error })); }
    res.end(JSON.stringify({ id: r.s.id, name: r.s.name, cwd: r.s.cwd }));
  }).catch((e) => replyError(res, e));
}
// ---- Terminals: real interactive `claude` sessions in pseudo-terminals pi-web owns (terminals.js; the v2 console is web/src/ui/termView.js).
// Done-detection and replies come from Claude Code hooks, not screen scraping. Workflow Session nodes can run in one (runtime "terminal").
const { createTerminals, MODES: TERM_MODES } = require("./terminals");
const TERM_ACCOUNTS = ACC.claudeIds();                   // accounts a terminal can run on: the Claude ones
const TERMS_DIR = process.env.PI_TERMINALS_DIR || path.join(__dirname, "data", "terminals"); // the override is for tests, so they don't write into the repo's data/
// Usage guard: when a terminal's account nears its limit (93%, as Crosstalk measures it) compact, ask which account to move to, open it here, stop the old one.
// PI_TERMINAL_GUARD=0 turns it off; PI_TERMINAL_STOP=<1-100> moves the stop point. With it on, Crosstalk's own stop is switched off inside pi-web terminals.
const GUARD_ON = process.env.PI_TERMINAL_GUARD !== "0", GUARD_PCT = Math.max(1, Math.min(100, parseInt(process.env.PI_TERMINAL_STOP, 10) || 93));
const TERMS = createTerminals({ accounts: TERM_ACCOUNTS, dataDir: TERMS_DIR, env: process.env, log: (s) => console.log(new Date().toISOString() + " " + s), usageStopEnv: GUARD_ON ? "off" : null });
const GUARD = require("./terminal-guard").createGuard({ accounts: TERM_ACCOUNTS, terminals: TERMS, move: (id, to, o) => V2.move(id, to, o), limitPct: GUARD_PCT, dir: process.env.CLAUDE_CROSSTALK_DIR || path.join(HOME, ".claude-crosstalk"), log: (s) => console.log(new Date().toISOString() + " " + s) });
if (GUARD_ON) GUARD.start();
const BROWSERS = require("./browsers").createBrowsers({ env: process.env, accounts: TERM_ACCOUNTS });     // one Chrome per Claude account: Claude in Chrome only works for the account it is signed in to
const activeAccount = () => { try { const a = JSON.parse(fs.readFileSync(path.join(HOME, ".pi/agent/account.json"), "utf8")).account; return ACC.isClaude(a) ? a : ""; } catch { return ""; } };
for (const sig of ["exit", "SIGINT", "SIGTERM"]) process.on(sig, () => { try { GUARD.stop(); TERMS.stop(); } catch {} if (sig !== "exit") process.exit(0); });
function handleTerminalsApi(req, res, url) {
  const p = url.pathname;
  if (p === "/api/terminals" && req.method === "GET") {
    const av = TERMS.available();
    const send = (status, usage) => sendJson(res, 200, { ok: true, available: av.ok, reason: av.ok ? null : av.error, terminals: TERMS.list(), projects: projScan().map((x) => x.name), accounts: TERM_ACCOUNTS, accountStatus: status, account: activeAccount(), modes: TERM_MODES, usage, stopAt: GUARD_ON ? GUARD_PCT : 0, browsers: BROWSERS.status(status) });
    return TERMS.accounts().then((status) => GUARD.usage().then((u) => send(status, u), () => send(status, [])), () => send([], []));       // `claude auth status` per profile, cached 30 s: who is logged in on THIS machine
  }
  if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "POST only" });
  if (!writeAllowed(req)) return sendJson(res, 403, { ok: false, error: "forbidden" });
  readBody(req, { limit: 120000 }).then(async (m) => {
    try {
      if (p === "/api/terminals/new") {
        let cwd;                                                           // a folder pi-web itself listed (a project), or home; never a client-supplied path
        if (!m.project || m.project === "~") cwd = HOME; else { const pr = projScan().find((x) => x.name === m.project); if (!pr) return sendJson(res, 400, { ok: false, error: "unknown project" }); cwd = pr.path; }
        const account = m.account ? String(m.account) : activeAccount();
        if (account && !TERM_ACCOUNTS.includes(account)) return sendJson(res, 400, { ok: false, error: "unknown account" });
        const t = TERMS.create({ cwd, name: m.name ? String(m.name).slice(0, 60) : m.project || "claude", model: m.model, permissionMode: m.permissionMode || "default", account, source: "ui" });
        console.log(new Date().toISOString() + " terminal new " + t.id + " " + cwd);
        if (typeof m.message === "string" && m.message.trim()) {            // new-chat box: send the first message once claude is ready (trust dialog etc. handled by waitReady)
          const first = m.message.slice(0, 100000);
          TERMS.waitReady(t).then(() => TERMS.submit(t.id, first)).catch((e) => console.log(new Date().toISOString() + " terminal " + t.id + ": first message not sent: " + String((e && e.message) || e).slice(0, 200)));
        }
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
  accounts: TERM_ACCOUNTS, dataDir: WF_DIR, mcpFile: path.join(HOME, ".pi/agent/mcp.json"), defaultCwd: HOME, terminals: TERMS, move: (id, to, o) => V2.move(id, to, o), defaultAccount: activeAccount, usageDir: path.join(HOME, ".claude-crosstalk", "usage"), limitPct: GUARD_PCT,
  flags: { deploy: process.env.PI_WEB_DEPLOY === "1" },
  projects: () => projScan(),
  broadcast: (o) => bcast(o),
  server: {
    create: (cwd, name, file, init) => SESS.create(cwd, name, file, { images: [], ...init, wf: true }),
    rpc: SESS.rpc, write: SESS.write, kill: SESS.kill, on: SESS.on, lease: SESS.lease,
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
  dataDir: DATA, home: HOME, projScan, sessions: SESS, bcast, write: SESS.write, sendJson, writeAllowed,
  termAccounts: TERM_ACCOUNTS, defaultAccount: activeAccount,                            // lane D2: terminal bridge (uses `terminals` below) and web push
  loadUsage: async () => { const u = await import("file:///" + path.join(HOME, ".pi/agent/extensions/usage-popup/data.ts").replace(/[\\]/g, "/")); return u.loadUsage(); },
  terminals: TERMS, termGuard: GUARD, termUsage: (fresh) => GUARD.usage(fresh), termLimitPct: GUARD_PCT, wf, pool: wf.pool, servers: SERVERS,                               // the task core drives terminals and workflow runs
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
  const url = gate.url;
  if (url.pathname === "/ver") { res.setHeader("Cache-Control", "no-store"); return res.end(version()); }
  if (url.pathname.startsWith("/api/v2/")) return V2.handleApi(req, res, url);              // after the identity and step-up gates above
  if (url.pathname === "/api/projects") {
    if (req.method !== "GET") { res.statusCode = 405; return res.end(); }
    res.setHeader("Cache-Control", "no-store"); res.setHeader("Content-Type", "application/json; charset=utf-8"); res.setHeader("X-Content-Type-Options", "nosniff");
    return res.end(JSON.stringify({ ok: true, root: PROJECTS_ROOT, projects: projScan() }));
  }
  if (url.pathname.startsWith("/api/terminals")) return handleTerminalsApi(req, res, url);
  if (url.pathname === "/api/servers" && req.method === "GET") return sendJson(res, 200, { ok: true, servers: SERVERS.list() });
  if (url.pathname === "/api/servers/detail") {          // the full result of the last check (ssh output, exit code, command) plus recent state changes
    if (req.method !== "GET") return sendJson(res, 405, { ok: false, error: "GET only" });
    const r = SERVERS.detail(String(url.searchParams.get("alias") || ""));
    return sendJson(res, r.ok ? 200 : 404, r);
  }
  if (url.pathname === "/api/servers/check") {
    if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "POST only" });
    if (!writeAllowed(req)) return sendJson(res, 403, { ok: false, error: "forbidden" });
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
    return res.end("<!doctype html><meta charset=\"utf-8\"><title>pi-web: not built</title><body style=\"font-family:sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem\"><h1>The console is not built</h1><p>This deploy has no <code>public/v2</code> build. Run <code>npm run web:build</code> and reload.</p></body>");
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
  const gate = GATE.checkUpgrade(req);                       // the same gate as HTTP (gate.js): /bridge is the host's own socket, /ws and /term-ws need identity + second factor + same-origin
  if (gate.type !== "allow") return GATE.refuseSocket(socket);
  if (gate.route === "bridge") return bws.handleUpgrade(req, socket, head, (w) => bws.emit("connection", w));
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
    if (m.type === "in" && typeof m.data === "string") TERMS.write(id, m.data);
    else if (m.type === "resize") TERMS.resize(id, m.cols, m.rows);
  });
  ws.on("close", off); ws.on("error", off);
});

const bws = new WebSocketServer({ noServer: true, maxPayload: 16 << 20 });
bws.on("connection", (ws) => SESS.attachBridge(ws));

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
  reply(SESS.list());
  ws.on("message", async (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (typeof m.type === "string" && m.type.startsWith("wf_")) { wf.handle(m, { login, reply }); return; }
    if (typeof m.type === "string" && m.type.startsWith("v2_") && V2.handleWs(m, { login, reply, ws })) return;
    if (m.type === "create") {
      let images; try { images = piImages(m.images); } catch (e) { reply({ type: "error", error: e.message }); return; }
      const r = SESS.create(m.cwd, m.name, null, { text: String(m.message || "").slice(0, 200000), images, folder: m.folder ? String(m.folder).trim().slice(0, 40) : null, name: m.name ? String(m.name).slice(0, 40) : null, acc: m.acc ? String(m.acc) : null, provider: m.provider ? String(m.provider) : null, model: m.model ? String(m.model) : null, attach: Array.isArray(m.attach) ? m.attach.slice(0, 200) : null });
      if (r.error) reply({ type: "error", error: r.error }); else reply({ type: "created", id: r.s.id });
      return;
    }
    const s = SESS.get(m.id);
    if (!s) return;
    switch (m.type) {
      case "open": reply(SESS.snapshot(s)); break;
      case "send": await SESS.send(s, m, reply); break;
      case "abort": SESS.abort(s); break;
      case "usage": await chatUsage(s, reply); break;
      case "models": await SESS.models(s, reply); break;
      case "set_model": await SESS.setModel(s, m, reply); break;
      case "close": SESS.userClose(s, reply); break;
    }
  });
});
// The chat's context use and its account's usage section (the usage popup's data), for the browser's usage view.
async function chatUsage(s, reply) {
  let ctx = null;
  if (!s.term && s.alive) {
    const r = await SESS.rpc(s, { type: "get_session_stats" });
    const c = r.data && r.data.contextUsage;
    if (c && typeof c.percent === "number") ctx = { percent: c.percent, tokens: c.tokens, window: c.contextWindow };
  }
  const prov = (s.modelRef && s.modelRef.provider) || "";
  const mname = String(s.model || "");
  let kind;
  if (prov === "zai" || /glm/i.test(mname)) kind = "glm";
  else if (/github|copilot/i.test(prov) || /copilot/i.test(mname)) kind = "github";
  else { let a = ACC.defaultId(); try { a = JSON.parse(fs.readFileSync(path.join(HOME, ".pi/agent/account.json"), "utf8")).account || a; } catch {} kind = "claude-" + a; }
  let sections = null, section = null;
  try { const u = await import("file:///" + path.join(HOME, ".pi/agent/extensions/usage-popup/data.ts").replace(/[\\]/g, "/")); sections = await u.loadUsage(); section = sections.find((x) => x.id === kind) || null; } catch (e) { console.error("usage", e.message); }
  reply({ type: "usage", id: s.id, kind, ctx, section, sections: sections || [] });
}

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
  const n = SESS.stopAll();
  done.push(n + " chat process" + (n === 1 ? "" : "es") + " stopped");
  try { const live = TERMS.list().filter((t) => t.live).length; TERMS.stop(); done.push(live + " terminal" + (live === 1 ? "" : "s") + " stopped (they can be resumed later)"); } catch (e) { done.push("Could not stop terminals: " + e.message); }
  try { wf.stop(); } catch {} try { V2.stop(); } catch {}
  done.push("Workflow runs, scheduled work and tasks were stopped");
  let c = 0; for (const w of [...clients, ...tws.clients]) { try { w.close(1008, "access cut off"); c++; } catch {} }   // the browser's socket and every terminal socket (the bridge socket is the host's own)
  done.push(c + " open connection" + (c === 1 ? "" : "s") + " closed");
  return done;
}
const cleanup = () => { try { wf.stop(); } catch {} try { V2.stop(); } catch {} SESS.stopAll(); };
process.on("exit", cleanup);
process.on("uncaughtException", (e) => console.error("uncaught", e));
process.on("unhandledRejection", (e) => console.error("unhandled", e));
process.on("SIGINT", () => process.exit(0));
