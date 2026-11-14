// pi-web: loopback-only bridge. Reach it ONLY via `tailscale serve` (which injects identity headers).
const http = require("http"), fs = require("fs"), path = require("path"), crypto = require("crypto");
const { spawn, execFile } = require("child_process");
const { WebSocketServer } = require("ws");
const { makeAuth, tailscaleWhois } = require("./auth");
const { createLibrary } = require("./library");
const { scanProjects } = require("./projects");
const { createServers } = require("./servers");
const { createStepUp } = require("./stepup");
const { createPasskeys } = require("./passkeys");
const { renderUnlock } = require("./unlock-page");
const { renderTwofa } = require("./twofa-page");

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
const FF = path.join(__dirname, "folders.json");
let folderMap = {}; try { folderMap = JSON.parse(fs.readFileSync(FF, "utf8")); } catch {}
const saveFolders = () => { try { fs.writeFileSync(FF, JSON.stringify(folderMap)); } catch {} };
const sessions = new Map();
const clients = new Set();
let nextId = 1;

const bcast = (o) => { const s = JSON.stringify(o); for (const c of clients) if (c.readyState === 1) c.send(s); };
let accCache = { at: 0, v: "" };      // the active Claude/GLM account (what /acc wrote); shown on the chat's account switcher
const rawAcc = () => { if (Date.now() - accCache.at > 1500) { let v = ""; try { v = String(JSON.parse(fs.readFileSync(path.join(process.env.USERPROFILE, ".pi/agent/account.json"), "utf8")).account || "").replace(/[^\w.-]/g, "").slice(0, 20); } catch {} accCache = { at: Date.now(), v }; } return accCache.v; };
const info = (s) => ({ id: s.id, acc: rawAcc(), name: s.name, cwd: s.cwd, running: s.running, alive: s.alive, model: s.model, thinking: s.thinking, term: !!s.term, mode: s.mode || "agent", file: s.file || null, folder: (s.file && folderMap[s.file]) || s.folder || null, pid: s.proc ? s.proc.pid : null, started: s.started || null, lastAt: s.lastAt || null });
const list = () => ({ type: "sessions", sessions: [...sessions.values()].sort((a, b) => +a.id - +b.id).map(info), folders: folderMap });
const snapshot = (s) => ({ type: "snapshot", id: s.id, messages: s.messages, streaming: s.streaming, ui: [...s.ui.values()], commands: s.commands });

// Tailscale serve sets Tailscale-User-Login after authenticating the tailnet peer.
const authorized = makeAuth({ logins: ALLOWED, devices: DEVICES, whois: (ip) => tailscaleWhois(ip, TS_BIN), log: (s) => console.log(new Date().toISOString() + " " + s) });
// Second factor (TOTP) on top of the Tailscale identity. Off until ~/.pi-web-totp exists; see stepup.js and totp-setup.js.
const stepLog = (s) => console.log(new Date().toISOString() + " " + s);
// Passkeys (WebAuthn: Dashlane, Face ID, Windows Hello, security keys) are a second way to pass the same gate. See passkeys.js.
const PASSKEYS = createPasskeys({ file: process.env.PI_WEB_PASSKEYS || path.join(HOME, ".pi-web-passkeys.json"), log: stepLog });
const STEP = createStepUp({ file: process.env.PI_WEB_TOTP || path.join(HOME, ".pi-web-totp"), ttlMs: (+process.env.PI_WEB_STEP_HOURS || 24) * 3600 * 1000, log: stepLog, passkeys: PASSKEYS });
const isHttps = (req) => String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https";
// What may be fetched before the second factor is passed: the unlock page, the passkey sign-in steps and what a phone needs to show/install the icon.
const OPEN_BEFORE_UNLOCK = /^\/(unlock|passkey\.js|api\/stepup|api\/passkey\/auth-options|api\/passkey\/auth|manifest\.json|icon-192\.png|icon-512\.png|apple-touch-icon\.png|icon\.svg|design\/(tokens|pages)\.css|design\/theme\.js|fonts\/(Inter-variable|JetBrainsMono)\.woff2)$/;
// A passkey is tied to the site's hostname. Only tailnet https names (*.ts.net) or hosts you list in PI_WEB_HOSTS are accepted, so a spoofed Host header can't pick the RP ID.
const PK_HOSTS = (process.env.PI_WEB_HOSTS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
function pkCtx(req) {
  const host = String(req.headers.host || "").toLowerCase(), name = host.replace(/:\d+$/, "");
  if (!/^[a-z0-9.-]+$/.test(name) || !(PK_HOSTS.includes(name) || /\.ts\.net$/.test(name))) return null;
  return { rpId: name, origins: ["https://" + host] };
}
const PAGE_CSP = "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; manifest-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
// JSON endpoints behind /api/passkey/*. Same CSRF guard as every other state-changing endpoint.
function handlePasskeyApi(req, res, pathname) {
  if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "POST only" });
  if (!writeAllowed(req)) return sendJson(res, 403, { ok: false, error: "forbidden" });
  const ctx = pkCtx(req); if (!ctx) return sendJson(res, 400, { ok: false, error: "Passkeys only work on the secure https address of this server (the one ending in .ts.net)." });
  let raw = ""; req.on("data", (d) => { raw += d; if (raw.length > 20000) req.destroy(); });
  req.on("end", () => {
    let m = {}; try { m = JSON.parse(raw || "{}"); } catch { return sendJson(res, 400, { ok: false, error: "bad json" }); }
    const who = STEP.ident(req), secure = isHttps(req), lk = STEP.lockedFor(req);
    try {
      if (pathname === "/api/passkey/auth-options") { if (lk > 0) return sendJson(res, 429, { ok: false, error: "Too many failed attempts. Try again in " + Math.max(1, Math.ceil(lk / 60000)) + " min." }); return sendJson(res, 200, { ok: true, ...PASSKEYS.authOptions(who, ctx) }); }
      if (pathname === "/api/passkey/auth") {
        if (lk > 0) return sendJson(res, 429, { ok: false, error: "Too many failed attempts. Try again in " + Math.max(1, Math.ceil(lk / 60000)) + " min." });
        let r; try { r = PASSKEYS.authenticate(who, m, ctx); } catch (e) { STEP.noteFailure(req); stepLog("passkey: sign-in refused for " + who + ": " + e.message); return sendJson(res, 401, { ok: false, error: "Passkey not accepted: " + String(e.message).slice(0, 120) }); }
        STEP.noteSuccess(req, "passkey " + r.name); res.setHeader("Set-Cookie", STEP.issue(req, secure)); return sendJson(res, 200, { ok: true });
      }
      if (pathname === "/api/passkey/reg-options") return sendJson(res, 200, { ok: true, ...PASSKEYS.registrationOptions(who, ctx) });
      if (pathname === "/api/passkey/register") { const r = PASSKEYS.register(who, m, ctx); STEP._cacheReset(); res.setHeader("Set-Cookie", STEP.issue(req, secure)); return sendJson(res, 200, { ok: true, name: r.name }); }
      if (pathname === "/api/passkey/remove") { PASSKEYS.remove(String(m.id || "")); STEP._cacheReset(); const c = STEP.issue(req, secure); if (c) res.setHeader("Set-Cookie", c); return sendJson(res, 200, { ok: true }); }
    } catch (e) { return sendJson(res, 400, { ok: false, error: String(e.message || e).slice(0, 160) }); }
    return sendJson(res, 404, { ok: false, error: "unknown" });
  });
}
// Is this form POST from one of our own pages? Browsers differ in what they send, so decide from two signals:
//  - Sec-Fetch-Site (set by the browser, not by page script): anything but "same-origin" is refused (cross-site AND same-site, which would include other *.ts.net machines).
//  - Origin: a matching host is accepted. "null" is what a browser sends for a same-origin form post when the page has `Referrer-Policy: no-referrer`;
//    it is only accepted when Sec-Fetch-Site vouches for same-origin. No Origin at all (not a browser) is left to the other gates.
function formSameOrigin(req) {
  const sfs = req.headers["sec-fetch-site"]; if (sfs !== undefined && sfs !== "same-origin") return false;
  const o = req.headers.origin; if (o === undefined) return true;
  if (o === "null") return sfs === "same-origin";
  try { return new URL(o).host === req.headers.host; } catch { return false; }
}
function handleUnlock(req, res) {
  const page = (code, o) => { res.statusCode = code; res.setHeader("Content-Type", "text/html; charset=utf-8"); res.setHeader("Cache-Control", "no-store"); res.setHeader("X-Content-Type-Options", "nosniff"); res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("Content-Security-Policy", PAGE_CSP); const mt = STEP.methods(); return res.end(renderUnlock({ pending: STEP.pending(), broken: STEP.broken() || PASSKEYS.broken(), passkey: mt.passkey, totp: mt.totp || mt.totpPending, ...o })); };
  if (req.method === "GET") return page(200, {});
  if (req.method !== "POST") { res.statusCode = 405; return res.end(); }
  if (!formSameOrigin(req)) return page(403, { message: "Blocked: request did not come from this page. Reload the page and try again." });
  let body = ""; req.on("data", (d) => { body += d; if (body.length > 500) req.destroy(); });
  req.on("end", () => {
    const code = new URLSearchParams(body).get("code") || "";
    const r = STEP.attempt(req, code);
    if (r.ok) { res.setHeader("Set-Cookie", STEP.issue(req, isHttps(req))); res.setHeader("Cache-Control", "no-store"); res.statusCode = 303; res.setHeader("Location", "/"); return res.end(); }
    if (r.reason === "locked") return page(429, { message: "Too many wrong codes. Try again in " + Math.max(1, Math.ceil(r.retryMs / 60000)) + " min." });
    if (r.reason === "replay") return page(401, { message: "That code was already used. Wait for the next one." });
    if (r.reason === "off" || r.reason === "broken") return page(409, {});
    return page(401, { message: "That code is not right." });
  });
}
// Security page: shows a QR for the authenticator app, creates / replaces / cancels the pending secret. Behind the same gates as everything
// else, so once two-step sign-in is on you must be unlocked to see or change it. Nothing it does takes effect until a code from the new secret is entered.
function handle2fa(req, res, msg = "") {
  const page = (code, message = "") => { const seed = STEP.pendingSeed(), state = STEP.enabled() ? "on" : seed ? "pending" : "off";
    res.statusCode = code; res.setHeader("Content-Type", "text/html; charset=utf-8"); res.setHeader("Cache-Control", "no-store"); res.setHeader("X-Content-Type-Options", "nosniff"); res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("Content-Security-Policy", PAGE_CSP);
    return res.end(renderTwofa({ state, seed, name: (process.env.COMPUTERNAME || "server").toLowerCase(), message: message || msg, passkeys: PASSKEYS.list(), totpOn: STEP.methods().totp })); };
  if (req.method === "GET") return page(200);
  if (req.method !== "POST") { res.statusCode = 405; return res.end(); }
  if (!formSameOrigin(req)) return page(403, "Blocked: request did not come from this page. Reload the page and try again.");
  let body = ""; req.on("data", (d) => { body += d; if (body.length > 500) req.destroy(); });
  req.on("end", () => {
    const action = new URLSearchParams(body).get("action");
    try {
      if (action === "create" || action === "reset") { STEP.createPending(); console.log(new Date().toISOString() + " step-up: new pending secret created from the Security page"); return page(200, action === "reset" ? "New QR made. Your current authenticator keeps working until you confirm the new one." : ""); }
      if (action === "cancel") { STEP.cancelPending(); return page(200, "Cancelled. Nothing changed."); }
    } catch (e) { return page(500, "Could not save the secret safely, so nothing was changed: " + String(e.message || e).slice(0, 160)); }
    return page(400, "Unknown action.");
  });
}
// Migrated-but-not-installed skills / MCP / commands / plugins. Read-only; shown in the Library overlay.
const LIBRARY = createLibrary(process.env.PI_LIBRARY || path.join(HOME, "pi-library"));
// SSH servers (Host entries in ~/.ssh/config): connection check, one-click Claude Code install, one-shot command.
const SERVERS = createServers({
  sshDir: process.env.PI_SSH_DIR || path.join(HOME, ".ssh"),
  sshBin: process.env.PI_SSH_BIN || (process.platform === "win32" ? "C:\\Windows\\System32\\OpenSSH\\ssh.exe" : "ssh"),
  stub: process.env.PI_SSH_STUB || "", // test hook only: a node script that stands in for ssh
  log: (s) => console.log(new Date().toISOString() + " " + s),
});
// Guard for every state-changing endpoint. Your browser reaches this through the tailnet with your identity attached, so a hostile
// web page could try to POST here. Require same-origin AND a custom header (a cross-site page cannot send it without a CORS preflight).
function writeAllowed(req) {
  const sfs = req.headers["sec-fetch-site"]; if (sfs !== undefined && sfs !== "same-origin") return false; // the browser itself says it is not one of our pages
  let sameOrigin = true; if (req.headers.origin) { try { sameOrigin = new URL(req.headers.origin).host === req.headers.host; } catch { sameOrigin = false; } }
  return sameOrigin && req.headers["x-pi-web"] === "1" && /^application\/json/i.test(String(req.headers["content-type"] || ""));
}
const sendJson = (res, code, o) => { res.statusCode = code; res.setHeader("Content-Type", "application/json; charset=utf-8"); res.setHeader("Cache-Control", "no-store"); res.setHeader("X-Content-Type-Options", "nosniff"); return res.end(JSON.stringify(o)); };
// Git repos under the projects root, offered as projects in the new-chat picker and the Projects tab.
const PROJECTS_ROOT = process.env.PI_PROJECTS || path.join(HOME, "Documents/github");
let projCache = { at: 0, v: [] };
const projScan = () => { if (Date.now() - projCache.at > 5000) projCache = { at: Date.now(), v: scanProjects(PROJECTS_ROOT) }; return projCache.v; };
let libCache = { at: 0, v: null };
const libScan = () => { if (Date.now() - libCache.at > 10000) libCache = { at: Date.now(), v: LIBRARY.scan() }; return libCache.v; };

function killTree(proc) {
  if (!proc || !proc.pid) return;
  if (process.platform === "win32") execFile("taskkill", ["/PID", String(proc.pid), "/T", "/F"], () => {});
  else proc.kill("SIGKILL");
}

function rpc(s, cmd) {
  return new Promise((resolve) => {
    if (!s.alive || s.term) return resolve({ success: false, error: "session not running" });
    const id = "r" + crypto.randomUUID();
    const t = setTimeout(() => { s.pending.delete(id); resolve({ success: false, error: "timeout" }); }, 15000);
    s.pending.set(id, (r) => { clearTimeout(t); resolve(r); });
    s.proc.stdin.write(JSON.stringify({ ...cmd, id }) + "\n");
  });
}

// Commands are identical across sessions (same extension set), so publish the first
// successful fetch globally; a brand-new draft chat has no session to ask yet.
let globalCommands = null;

async function refresh(s) {
  const st = await rpc(s, { type: "get_state" });
  if (st.success && st.data) {
    const m = st.data.model;
    s.model = m ? (m.name || m.id || String(m)) : s.model;
    if (m && m.id) s.modelRef = { provider: m.provider, id: m.id };
    s.thinking = st.data.thinkingLevel ?? s.thinking;
    if (st.data.sessionFile && !s.file) { s.file = st.data.sessionFile; if (s.folder) { folderMap[s.file] = s.folder; saveFolders(); } }
  }
  const c = await rpc(s, { type: "get_commands" });
  if (c.success && c.data) {
    s.commands = c.data.commands || [];
    if (!globalCommands && s.commands.length) {
      globalCommands = s.commands;
      bcast({ type: "commands", id: "*", commands: s.commands });
    }
  }
  bcast(list());
  bcast({ type: "commands", id: s.id, commands: s.commands });
}

const SDIR = path.join(HOME, ".pi/agent/sessions");
const ADIR = path.join(HOME, ".pi/agent/sessions-archive");
function savedList() {
  const out = [];
  try {
    for (const d of fs.readdirSync(SDIR)) {
      const dp = path.join(SDIR, d);
      let st; try { st = fs.statSync(dp); } catch { continue; }
      if (!st.isDirectory()) continue;
      for (const f of fs.readdirSync(dp)) {
        if (!f.endsWith(".jsonl")) continue;
        const fp = path.join(dp, f);
        try { out.push({ file: fp, mtime: fs.statSync(fp).mtimeMs }); } catch {}
      }
    }
  } catch {}
  out.sort((a, b) => b.mtime - a.mtime);
  return out.slice(0, 40).map((o) => {
    let cwd = "", name = "", preview = "";
    try {
      const fd = fs.openSync(o.file, "r"); const size = fs.fstatSync(fd).size;
      const rd = (pos, n) => { const b = Buffer.alloc(Math.min(n, size - pos)); fs.readSync(fd, b, 0, b.length, pos); return b.toString("utf8"); };
      const head = rd(0, 65536).split("\n");
      const tail = size > 65536 ? rd(size - 65536, 65536).split("\n") : head;
      fs.closeSync(fd);
      try { cwd = JSON.parse(head[0]).cwd || ""; } catch {}
      for (const l of head) { if (!l.includes('"role":"user"')) continue; try { const m = JSON.parse(l).message; if (m && m.role === "user") { preview = (typeof m.content === "string" ? m.content : (m.content || []).map((b) => b.text || "").join("")).slice(0, 80); if (preview) break; } } catch {} }
      for (const l of tail) { if (l.includes('"session_info"')) { try { const j = JSON.parse(l); if (j.name) name = j.name; } catch {} } }
    } catch {}
    return { file: o.file, mtime: o.mtime, cwd, name: name || preview || path.basename(o.file), preview };
  });
}
const validFile = (f) => { const r = path.resolve(String(f)); return r.startsWith(SDIR + path.sep) && r.endsWith(".jsonl") && fs.existsSync(r) ? r : null; };

// Move a session file to the archive dir and detach any live process bound to it.
// The path under SDIR (which encodes the cwd) is preserved so unarchive can restore it.
function archiveFile(file) {
  for (const [k, x] of [...sessions]) if (x.file === file) {
    if (x.alive) { try { x.proc.stdin.end(); } catch {} const p = x.proc; setTimeout(() => killTree(p), 3000); }
    x.alive = false; sessions.delete(k);
  }
  try {
    const rel = path.relative(SDIR, file) || path.basename(file);
    const dest = path.join(ADIR, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.renameSync(file, dest);
  } catch {}
  delete folderMap[file]; saveFolders();
}

function archivedList() {
  const out = [];
  try {
    for (const d of fs.readdirSync(ADIR)) {
      const dp = path.join(ADIR, d);
      let st; try { st = fs.statSync(dp); } catch { continue; }
      if (st.isDirectory()) {
        for (const f of fs.readdirSync(dp)) {
          if (!f.endsWith(".jsonl")) continue;
          const fp = path.join(dp, f);
          try { out.push({ file: fp, mtime: fs.statSync(fp).mtimeMs }); } catch {}
        }
      } else if (d.endsWith(".jsonl")) {
        try { out.push({ file: dp, mtime: st.mtimeMs }); } catch {}
      }
    }
  } catch {}
  out.sort((a, b) => b.mtime - a.mtime);
  return out.slice(0, 60).map((o) => {
    let cwd = "", name = "", preview = "";
    try {
      const fd = fs.openSync(o.file, "r"); const size = fs.fstatSync(fd).size;
      const rd = (pos, n) => { const b = Buffer.alloc(Math.min(n, size - pos)); fs.readSync(fd, b, 0, b.length, pos); return b.toString("utf8"); };
      const head = rd(0, 65536).split("\n");
      fs.closeSync(fd);
      try { cwd = JSON.parse(head[0]).cwd || ""; } catch {}
      for (const l of head) { if (!l.includes('"role":"user"')) continue; try { const m = JSON.parse(l).message; if (m && m.role === "user") { preview = (typeof m.content === "string" ? m.content : (m.content || []).map((b) => b.text || "").join("")).slice(0, 80); if (preview) break; } } catch {} }
    } catch {}
    return { file: o.file, mtime: o.mtime, cwd, name: preview || path.basename(o.file) };
  });
}

const cleanImages = (arr) => (Array.isArray(arr) ? arr : []).slice(0, 4)
  .filter((i) => i && /^image\/(jpeg|png|webp|gif)$/.test(i.mimeType) && typeof i.data === "string" && /^[A-Za-z0-9+/=]+$/.test(i.data) && i.data.length < 6e6)
  .map((i) => ({ type: "image", data: i.data, mimeType: i.mimeType }));
async function runInit(s, init) {
  if (init.name) await rpc(s, { type: "set_session_name", name: init.name });
  if (init.acc) {
    // New-chat account pill: switch via the /acc extension command before anything else runs.
    await rpc(s, { type: "prompt", message: "/acc " + String(init.acc).slice(0, 20) });
  }
  if (init.provider && init.model) await rpc(s, { type: "set_model", provider: String(init.provider).slice(0, 60), modelId: String(init.model).slice(0, 60) });
  if (init.text || init.images.length) write(s, { type: "prompt", message: init.text || "See the attached image.", ...(init.images.length ? { images: init.images } : {}) });
}
function create(cwd, name, file, init) {
  if (file) { for (const x of sessions.values()) if (x.file === file && x.alive) return { s: x }; }
  const dir = cwd && String(cwd).trim() ? path.resolve(String(cwd)) : process.env.USERPROFILE || process.cwd();
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return { error: "Folder does not exist: " + dir };
  const id = String(nextId++);
  // Fixed argv; user input only ever reaches `cwd` and JSON on stdin, never the shell command line.
  const proc = spawn(process.execPath, [CLI, "--mode", "rpc", "--no-extensions", ...EXT.flatMap((e) => ["-e", e]), ...(file ? ["--session", file] : [])], { cwd: dir, windowsHide: true });
  const s = {
    id, file: file || null, name: (name && String(name).slice(0, 40)) || path.basename(dir) || dir, cwd: dir, proc,
    messages: [], streaming: "", running: false, alive: true, pending: new Map(), ui: new Map(),
    commands: [], model: "", thinking: "", started: Date.now(), lastAt: Date.now(), think: "",
  };
  sessions.set(id, s);
  if (init && init.folder) s.folder = init.folder;
  let buf = "";
  proc.stdout.on("data", (d) => {
    buf += d.toString("utf8");
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, ""); buf = buf.slice(i + 1);
      if (line) { try { onEvent(s, JSON.parse(line)); } catch (e) { console.error("bad record", e.message); } }
    }
  });
  proc.stderr.on("data", (d) => console.error(`[${id}]`, d.toString().trim()));
  proc.on("exit", () => { s.alive = false; s.running = false; s.ui.clear(); bcast(list()); if (s.onExit) s.onExit(); });
  proc.on("error", (e) => { s.alive = false; bcast({ type: "error", id, error: String(e.message) }); bcast(list()); });
  bcast(list());
  setTimeout(async () => { await refresh(s); if (init) await runInit(s, init); if (file) { const r = await rpc(s, { type: "get_messages" }); if (r.success && r.data) { s.messages = (r.data.messages || []).filter((m) => ["user", "assistant", "toolResult"].includes(m.role)); bcast(snapshot(s)); } } }, 1500);
  return { s };
}

function onEvent(s, e) {
  switch (e.type) {
    case "response":
      if (e.id && s.pending.has(e.id)) { const f = s.pending.get(e.id); s.pending.delete(e.id); f(e); }
      else if (!e.success) bcast({ type: "error", id: s.id, error: e.error });
      break;
    case "agent_start": s.running = true; s.think = ""; bcast(list()); break;
    case "message_start": if (e.message?.role === "assistant") s.streaming = ""; break;
    case "message_update": {
      const a = e.assistantMessageEvent;
      if (a && a.type === "text_delta") { s.streaming += a.delta; bcast({ type: "delta", id: s.id, delta: a.delta }); }
      else if (a && a.type === "thinking_delta" && a.delta) { s.think = ((s.think || "") + String(a.delta)).slice(-16000); bcast({ type: "think", id: s.id, delta: String(a.delta) }); }
      break;
    }
    case "message_end": s.streaming = ""; s.lastAt = Date.now(); s.messages.push(e.message); bcast({ type: "msg", id: s.id, message: e.message }); break;
    case "tool_execution_start":
      bcast({ type: "tool_start", id: s.id, callId: e.toolCallId, name: e.toolName, args: e.args != null ? e.args : null });
      break;
    case "tool_execution_end": {
      const out = e.result && Array.isArray(e.result.content) ? e.result.content.map((b) => b && b.text ? b.text : "").join("\n") : "";
      bcast({ type: "tool", id: s.id, callId: e.toolCallId, name: e.toolName, isError: !!e.isError, durationMs: e.durationMs, output: String(out).slice(0, 30000) });
      break;
    }
    case "agent_settled": s.running = false; s.lastAt = Date.now(); bcast(list()); if (s.onSettled) s.onSettled(); break;
    case "extension_ui_request": {
      const dialog = ["select", "confirm", "input", "editor"].includes(e.method);
      if (dialog) {
        s.ui.set(e.id, e);
        if (e.timeout) setTimeout(() => { if (s.ui.delete(e.id)) bcast({ type: "ui_done", id: s.id, uiId: e.id }); }, e.timeout + 500);
        bcast({ type: "ui", id: s.id, req: e });
      } else if (e.method === "setStatus" && e.statusKey === "mode-toggle") {
        s.mode = /plan/i.test(String(e.statusText || "")) ? "plan" : "agent"; bcast(list());
      } else if (e.method === "notify") {
        bcast({ type: "notify", id: s.id, message: e.message, level: e.notifyType || "info" });
        if (/Account →/.test(e.message || "")) { accCache.at = 0; setTimeout(() => refresh(s), 500); }
      }
      break;
    }
  }
}

const termSend = (s, cmd) => {
  if (!s.ws || s.ws.readyState !== 1) return;
  if (cmd.type === "prompt") s.ws.send(JSON.stringify({ type: "prompt", message: cmd.message }));
  else if (cmd.type === "abort") s.ws.send(JSON.stringify({ type: "abort" }));
};
const write = (s, cmd) => { if (s.term) return termSend(s, cmd); if (s.alive) s.proc.stdin.write(JSON.stringify(cmd) + "\n"); };

const TOKEN_FILE = path.join(HOME, ".pi-web-token");
if (!fs.existsSync(TOKEN_FILE)) fs.writeFileSync(TOKEN_FILE, crypto.randomBytes(32).toString("hex"), { flag: "wx" }); // first run: make one (SECURITY.md says it does)
const TOKEN = fs.readFileSync(TOKEN_FILE, "utf8").trim();
function apiNew(req, res) {
  const local = req.socket.remoteAddress === "127.0.0.1" || req.socket.remoteAddress === "::ffff:127.0.0.1";
  const fwd = req.headers["x-forwarded-for"] || req.headers["tailscale-user-login"] || req.headers["tailscale-ip"];
  const tok = String(req.headers.authorization || "");
  const okTok = tok.length === TOKEN.length + 7 && crypto.timingSafeEqual(Buffer.from(tok), Buffer.from("Bearer " + TOKEN));
  if (req.method !== "POST" || !local || fwd || !okTok) { res.statusCode = 403; return res.end("forbidden"); }
  let body = "";
  req.on("data", (d) => { body += d; if (body.length > 10000) req.destroy(); });
  req.on("end", () => {
    let m = {}; try { m = JSON.parse(body || "{}"); } catch {}
    const r = create(m.cwd, m.name, null, { text: String(m.message || "").slice(0, 200000), images: cleanImages(m.images), folder: m.folder ? String(m.folder).trim().slice(0, 40) : null, name: m.name ? String(m.name).slice(0, 40) : null });
    res.setHeader("Content-Type", "application/json");
    if (r.error) { res.statusCode = 400; return res.end(JSON.stringify({ error: r.error })); }
    res.end(JSON.stringify({ id: r.s.id, name: r.s.name, cwd: r.s.cwd }));
  });
}
// ---- Terminals: real interactive `claude` sessions in pseudo-terminals pi-web owns (terminals.js, public/terminals.js).
// Done-detection and replies come from Claude Code hooks, not screen scraping. Workflow Session nodes can run in one (runtime "terminal").
const { createTerminals, MODES: TERM_MODES } = require("./terminals");
const TERM_ACCOUNTS = ["spare", "work", "personal"];
const TERMS = createTerminals({ dataDir: path.join(__dirname, "data", "terminals"), env: process.env, log: (s) => console.log(new Date().toISOString() + " " + s) });
const activeAccount = () => { try { const a = JSON.parse(fs.readFileSync(path.join(HOME, ".pi/agent/account.json"), "utf8")).account; return TERM_ACCOUNTS.includes(a) ? a : ""; } catch { return ""; } };
for (const sig of ["exit", "SIGINT", "SIGTERM"]) process.on(sig, () => { try { TERMS.stop(); } catch {} if (sig !== "exit") process.exit(0); });
function handleTerminalsApi(req, res, url) {
  const p = url.pathname;
  if (p === "/api/terminals" && req.method === "GET") {
    const av = TERMS.available();
    const send = (status) => sendJson(res, 200, { ok: true, available: av.ok, reason: av.ok ? null : av.error, terminals: TERMS.list(), projects: projScan().map((x) => x.name), accounts: TERM_ACCOUNTS, accountStatus: status, account: activeAccount(), modes: TERM_MODES });
    return TERMS.accounts().then(send, () => send([]));       // `claude auth status` per profile, cached 30 s: who is logged in on THIS machine
  }
  if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "POST only" });
  if (!writeAllowed(req)) return sendJson(res, 403, { ok: false, error: "forbidden" });
  let body = ""; req.on("data", (d) => { body += d; if (body.length > 120000) req.destroy(); });
  req.on("end", async () => {
    let m = {}; try { m = JSON.parse(body || "{}"); } catch { return sendJson(res, 400, { ok: false, error: "bad json" }); }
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
      const id = String(m.id || ""); if (!/^t\d{1,8}$/.test(id) || !TERMS.get(id)) return sendJson(res, 404, { ok: false, error: "no such terminal" });
      if (p === "/api/terminals/login") { TERMS.startLoginIn(id); return sendJson(res, 200, { ok: true, terminal: TERMS.info(TERMS.get(id)) }); }
      if (p === "/api/terminals/login-code") { await TERMS.loginCode(id, String(m.code || "")); return sendJson(res, 200, { ok: true }); }
      if (p === "/api/terminals/resume") { TERMS.resume(id); return sendJson(res, 200, { ok: true, terminal: TERMS.info(TERMS.get(id)) }); }
      if (p === "/api/terminals/kill") { TERMS.kill(id); return sendJson(res, 200, { ok: true }); }
      if (p === "/api/terminals/remove") { TERMS.remove(id); return sendJson(res, 200, { ok: true }); }
      if (p === "/api/terminals/send") { await TERMS.submit(id, String(m.text || "")); return sendJson(res, 200, { ok: true }); }
      return sendJson(res, 404, { ok: false, error: "unknown action" });
    } catch (e) { return sendJson(res, 400, { ok: false, error: String(e.message || e).slice(0, 300) }); }
  });
}
// ---- Workflows (workflow/ + public/workflows.js). Workflow sessions are ordinary sessions here, so they appear under Servers.
const WF_DIR = path.join(__dirname, "data");
const wf = require("./workflow/service").createService({
  dataDir: WF_DIR, mcpFile: path.join(HOME, ".pi/agent/mcp.json"), defaultCwd: HOME, terminals: TERMS, defaultAccount: activeAccount, usageDir: path.join(HOME, ".claude-crosstalk", "usage"),
  flags: { deploy: process.env.PI_WEB_DEPLOY === "1" },
  broadcast: (o) => bcast(o),
  server: {
    create: (cwd, name, file, init) => create(cwd, name, file, { images: [], ...init }),
    rpc, write,
    kill: (s) => { try { s.proc.stdin.end(); } catch {} setTimeout(() => killTree(s.proc), 2000); s.alive = false; sessions.delete(s.id); bcast(list()); },
  },
});
function apiHook(req, res, hookPath) {
  const local = req.socket.remoteAddress === "127.0.0.1" || req.socket.remoteAddress === "::ffff:127.0.0.1";
  const tok = String(req.headers.authorization || "");
  const okTok = local && !req.headers["x-forwarded-for"] && tok.length === TOKEN.length + 7 && crypto.timingSafeEqual(Buffer.from(tok), Buffer.from("Bearer " + TOKEN));
  if (req.method !== "POST" || !(authorized(req) || okTok)) { res.statusCode = 403; return res.end("forbidden"); }
  let body = "";
  req.on("data", (d) => { body += d; if (body.length > 200000) req.destroy(); });
  req.on("end", () => {
    let j = {}; try { j = JSON.parse(body || "{}"); } catch { j = { text: body.slice(0, 20000) }; }
    const r = wf.webhook(hookPath, j, String(req.headers["x-hook-secret"] || ""));
    res.statusCode = r.status; res.end(r.body);
  });
}
const server = http.createServer((req, res) => {
  if (req.url === "/api/new") return apiNew(req, res);
  { const hm = /^\/hook\/([\w-]{1,40})$/.exec(req.url.split("?")[0]); if (hm) return apiHook(req, res, hm[1]); }
  if (!authorized(req)) { res.statusCode = 403; return res.end("forbidden"); }
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/unlock") return handleUnlock(req, res);
  if (url.pathname === "/api/stepup") return sendJson(res, 200, { ok: true, enabled: STEP.enabled(), unlocked: STEP.valid(req), pending: STEP.pending(), methods: STEP.methods() });
  if (STEP.enabled() && !STEP.valid(req) && !OPEN_BEFORE_UNLOCK.test(url.pathname)) {   // second factor not passed yet
    if (req.method === "GET" && /text\/html/.test(String(req.headers.accept || ""))) { res.statusCode = 303; res.setHeader("Location", "/unlock"); res.setHeader("Cache-Control", "no-store"); return res.end(); }
    return sendJson(res, 401, { ok: false, locked: true, error: "locked: open pi-web and enter your code" });
  }
  if (url.pathname === "/2fa") return handle2fa(req, res);
  if (url.pathname.startsWith("/api/passkey/")) return handlePasskeyApi(req, res, url.pathname);
  if (url.pathname === "/ver") { res.setHeader("Cache-Control", "no-store"); return res.end(version()); }
  if (url.pathname === "/api/projects") {
    if (req.method !== "GET") { res.statusCode = 405; return res.end(); }
    res.setHeader("Cache-Control", "no-store"); res.setHeader("Content-Type", "application/json; charset=utf-8"); res.setHeader("X-Content-Type-Options", "nosniff");
    return res.end(JSON.stringify({ ok: true, root: PROJECTS_ROOT, projects: projScan() }));
  }
  if (url.pathname.startsWith("/api/terminals")) return handleTerminalsApi(req, res, url);
  if (url.pathname === "/api/servers" && req.method === "GET") return sendJson(res, 200, { ok: true, servers: SERVERS.list() });
  if (url.pathname === "/api/servers/job" && req.method === "GET") { const r = SERVERS.job(url.searchParams.get("id")); return sendJson(res, r.ok ? 200 : 404, r); }
  if (url.pathname === "/api/servers/check" || url.pathname === "/api/servers/install" || url.pathname === "/api/servers/run") {
    if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "POST only" });
    if (!writeAllowed(req)) return sendJson(res, 403, { ok: false, error: "forbidden" });
    let body = ""; req.on("data", (d) => { body += d; if (body.length > 20000) req.destroy(); });
    req.on("end", async () => {
      let m = {}; try { m = JSON.parse(body || "{}"); } catch { return sendJson(res, 400, { ok: false, error: "bad json" }); }
      let r; const a = String(m.alias || "");
      try { r = url.pathname.endsWith("/check") ? await SERVERS.check(a) : url.pathname.endsWith("/install") ? SERVERS.install(a) : await SERVERS.run(a, m.command); }
      catch (e) { r = { ok: false, error: "failed: " + String(e.message || e).slice(0, 200) }; }
      sendJson(res, r.ok ? 200 : 400, r);
    });
    return;
  }
  if (url.pathname === "/api/library/install" || url.pathname === "/api/library/delete") {
    // State-changing. Your browser reaches this through the tailnet with your identity attached, so a hostile web page could
    // try to POST here. Require same-origin AND a custom header (which a cross-site page cannot send without a CORS preflight).
    const json = (code, o) => { res.statusCode = code; res.setHeader("Content-Type", "application/json; charset=utf-8"); res.setHeader("Cache-Control", "no-store"); return res.end(JSON.stringify(o)); };
    if (req.method !== "POST") return json(405, { ok: false, error: "POST only" });
    if (!writeAllowed(req)) return json(403, { ok: false, error: "forbidden" });
    let body = ""; req.on("data", (d) => { body += d; if (body.length > 20000) req.destroy(); });
    req.on("end", () => {
      let m = {}; try { m = JSON.parse(body || "{}"); } catch { return json(400, { ok: false, error: "bad json" }); }
      let r;
      try {
        if (url.pathname === "/api/library/delete") r = LIBRARY.remove(String(m.type || ""), String(m.id || ""));
        else {
          const p = projScan().find((x) => x.name === m.project);           // project must be one the server itself listed; never a client-supplied path
          r = p ? LIBRARY.install(String(m.type || ""), String(m.id || ""), p.path, String(m.target || "")) : { ok: false, error: "unknown project" };
          if (r.ok) r.project = p.name;
        }
      } catch (e) { r = { ok: false, error: "failed: " + String(e.message || e).slice(0, 200) }; }
      if (r.ok) libCache = { at: 0, v: null };                              // next listing re-reads the library
      console.log(new Date().toISOString() + " library " + url.pathname.split("/").pop() + " " + [m.type, m.id, m.project || "", m.target || ""].filter(Boolean).join(" ") + " -> " + (r.ok ? "ok" : r.error));
      json(r.ok ? 200 : 400, r);
    });
    return;
  }
  if (url.pathname === "/api/library" || url.pathname === "/api/library/item") {
    if (req.method !== "GET") { res.statusCode = 405; return res.end(); }
    res.setHeader("Cache-Control", "no-store"); res.setHeader("Content-Type", "application/json; charset=utf-8"); res.setHeader("X-Content-Type-Options", "nosniff");
    const out = url.pathname === "/api/library" ? libScan() : LIBRARY.read(url.searchParams.get("type"), url.searchParams.get("id"));
    if (out.ok === false) res.statusCode = 404;
    return res.end(JSON.stringify(out));
  }
  const rel = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname).replace(/^\/+/, "");
  const f = path.resolve(PUB, rel);
  if (!f.startsWith(PUB + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.statusCode = 404; return res.end(); }
  const types = { ".js": "application/javascript", ".css": "text/css", ".html": "text/html", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
  const ctype = types[path.extname(f)] || "text/plain";
  res.setHeader("Content-Type", ctype.startsWith("font/") || ctype.startsWith("image/png") ? ctype : ctype + "; charset=utf-8");
  res.setHeader("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; script-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; frame-ancestors 'none'");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cache-Control", "no-store");
  if (path.extname(f) === ".html") {
    // Stamp the page with its own version so a stale page can tell it is stale.
    const v = version();
    const html = fs.readFileSync(f, "utf8").replace(/app\.js\?v=\d+/, "app.js?v=" + v).replace("</head>", '<meta name="ver" content="' + v + '"></head>');
    return res.end(html);
  }
  fs.createReadStream(f).pipe(res);
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 12 << 20 });
server.on("upgrade", (req, socket, head) => {
  const up = new URL(req.url, "http://x");
  if (up.pathname === "/bridge") {
    const ra = req.socket.remoteAddress;
    const local = ra === "127.0.0.1" || ra === "::ffff:127.0.0.1" || ra === "::1";
    const t = up.searchParams.get("token") || "";
    const okT = t.length === TOKEN.length && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(TOKEN));
    if (!local || !okT || req.headers["tailscale-user-login"] || req.headers["x-forwarded-for"]) { socket.write("HTTP/1.1 403 Forbidden\r\n\r\n"); return socket.destroy(); }
    return bws.handleUpgrade(req, socket, head, (w) => bws.emit("connection", w));
  }
  const origin = req.headers.origin;
  let originOk = false;
  try { originOk = !!origin && new URL(origin).host === req.headers.host; } catch {}
  const wsPath = new URL(req.url, "http://x").pathname;
  if (!authorized(req) || !STEP.valid(req) || !originOk || (wsPath !== "/ws" && wsPath !== "/term-ws")) {
    socket.write("HTTP/1.1 403 Forbidden\r\n\r\n"); return socket.destroy();
  }
  if (wsPath === "/term-ws") return tws.handleUpgrade(req, socket, head, (ws) => tws.emit("connection", ws, req));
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
bws.on("connection", (ws) => {
  let s = null;
  ws.on("message", (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.type === "hello") {
      if (!s) s = (m.file && [...sessions.values()].find((x) => x.term && x.file === m.file)) || null;
      if (!s) { s = { id: String(nextId++), term: true, ui: new Map(), pending: new Map(), proc: null }; sessions.set(s.id, s); }
      if (s.ws && s.ws !== ws) { try { s.ws.close(); } catch {} }
      const cwd = String(m.cwd || "");
      Object.assign(s, { ws, alive: true, file: m.file || null, cwd, name: liveName(m.name, cwd, m.file),
        model: m.model || "", thinking: m.thinking || "", running: !!m.running, messages: Array.isArray(m.messages) ? m.messages.slice(-200) : [],
        commands: Array.isArray(m.commands) ? m.commands : [], streaming: "", think: "" });
      bcast(list()); bcast(snapshot(s)); bcast({ type: "commands", id: s.id, commands: s.commands });
      return;
    }
    if (!s || s.ws !== ws) return;
    if (m.type === "msg" && m.message) { s.streaming = ""; s.messages.push(m.message); bcast({ type: "msg", id: s.id, message: m.message }); }
    else if (m.type === "delta") { s.streaming += String(m.delta || ""); bcast({ type: "delta", id: s.id, delta: m.delta }); }
    else if (m.type === "tool") bcast({ type: "tool", id: s.id, name: m.name, isError: !!m.isError });
    else if (m.type === "running") { s.running = !!m.running; bcast(list()); }
    else if (m.type === "state") { s.model = m.model || s.model; s.thinking = m.thinking || s.thinking; bcast(list()); }
  });
  ws.on("close", () => {
    if (!(s && s.ws === ws)) return;
    const mine = s; mine.alive = false; mine.running = false; bcast(list());
    // keep the id for a grace period so a reconnect reuses it instead of the UI jumping to another session
    setTimeout(() => { if (mine.ws === ws && !mine.alive) { sessions.delete(mine.id); bcast(list()); } }, 120000);
  });
  ws.on("error", () => {});
});

// Version of the front-end = newest mtime of public files + server.js. Clients reload when it changes.
const newest = (dir) => { let v = 0; for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); v = Math.max(v, e.isDirectory() ? newest(p) : fs.statSync(p).mtimeMs); } return v; }; // recursive: public/design/* counts too
const version = () => { let v = 0; try { v = Math.max(newest(PUB), fs.statSync(__filename).mtimeMs); } catch {} return String(Math.round(v)); };
let lastVer = version();
setInterval(() => { const v = version(); if (v !== lastVer) { lastVer = v; bcast({ type: "ver", v }); } }, 1500);
// Name for a live session. The web-bridge sends basename(cwd) when pi has no session name,
// which made named chats flip to the folder name (e.g. "my-folder"). Prefer the name saved in the file.
function liveName(sent, cwd, file) {
  const fallback = path.basename(cwd) || cwd;
  const n = String(sent || "").trim();
  if (n && n !== fallback) return n.slice(0, 60);
  if (file) {
    try {
      let name = "";
      for (const l of fs.readFileSync(file, "utf8").split("\n")) {
        if (!l.includes('"session_info"')) continue;
        try { const j = JSON.parse(l); if (j.name) name = j.name; } catch {}
      }
      if (name) return String(name).slice(0, 60);
    } catch {}
  }
  return (n || fallback).slice(0, 60);
}

wss.on("connection", (ws, req) => {
  const login = String((req && req.headers["tailscale-user-login"]) || "").toLowerCase();
  clients.add(ws);
  ws.send(JSON.stringify({ type: "ver", v: lastVer }));
  ws.on("close", () => clients.delete(ws));
  const reply = (o) => ws.readyState === 1 && ws.send(JSON.stringify(o));
  reply(list());
  ws.on("message", async (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (typeof m.type === "string" && m.type.startsWith("wf_")) { wf.handle(m, { login, reply }); return; }
    if (m.type === "resume_latest") {
      const sv = savedList()[0];
      let r = sv ? create(sv.cwd, sv.name, sv.file) : { error: "none" };
      if (r.error) r = create("", null);
      if (r.error) reply({ type: "error", error: r.error }); else reply({ type: "created", id: r.s.id });
      return;
    }
    if (m.type === "saved") { reply({ type: "saved", saved: savedList(), archived: archivedList() }); return; }
    if (m.type === "resume") {
      const f = validFile(m.file);
      if (!f) { reply({ type: "error", error: "Session file not found" }); return; }
      const sc = savedList().find((x) => x.file === f);
      const r = create(sc && sc.cwd, sc && sc.name, f);
      if (r.error) reply({ type: "error", error: r.error }); else reply({ type: "created", id: r.s.id });
      return;
    }
    if (m.type === "archive") {
      // Hide a chat for good: kill its process if live, move its file out of the sessions dir.
      const key = String(m.key || "");
      const stopLive = (x) => { if (x.alive) { try { x.proc.stdin.end(); } catch {} setTimeout(() => killTree(x.proc), 3000); } x.alive = false; sessions.delete(x.id); };
      if (key.startsWith("live:")) { const x = sessions.get(key.slice(5)); if (x) { if (x.file) archiveFile(x.file); stopLive(x); } }
      else if (validFile(key)) archiveFile(key);
      bcast(list()); reply({ type: "saved", saved: savedList(), archived: archivedList() }); return;
    }
    if (m.type === "unarchive") {
      // Restore an archived session file back into the sessions dir.
      const f = path.resolve(String(m.file || ""));
      if (f.startsWith(ADIR + path.sep) && f.endsWith(".jsonl") && fs.existsSync(f)) {
        try {
          const rel = path.relative(ADIR, f);
          const dest = path.join(SDIR, rel);
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.renameSync(f, dest);
        } catch (e) { reply({ type: "error", error: "Restore failed: " + e.message }); return; }
      }
      reply({ type: "saved", saved: savedList(), archived: archivedList() }); return;
    }
    if (m.type === "setfolder") {
      const key = String(m.key || ""), f = m.folder ? String(m.folder).trim().slice(0, 40) : "";
      const put = (file) => { if (f) folderMap[file] = f; else delete folderMap[file]; saveFolders(); };
      if (key.startsWith("live:")) { const x = sessions.get(key.slice(5)); if (x) { x.folder = f || null; if (x.file) put(x.file); } }
      else { const vf = validFile(key); if (vf) { put(vf); for (const x of sessions.values()) if (x.file === vf) x.folder = f || null; } }
      bcast(list()); return;
    }
    if (m.type === "create") {
      const r = create(m.cwd, m.name, null, { text: String(m.message || "").slice(0, 200000), images: cleanImages(m.images), folder: m.folder ? String(m.folder).trim().slice(0, 40) : null, name: m.name ? String(m.name).slice(0, 40) : null, acc: m.acc ? String(m.acc) : null, provider: m.provider ? String(m.provider) : null, model: m.model ? String(m.model) : null });
      if (r.error) reply({ type: "error", error: r.error }); else reply({ type: "created", id: r.s.id });
      return;
    }
    const s = sessions.get(String(m.id));
    if (!s) return;
    if (s.term && ["new", "compact", "models", "set_model", "set_thinking", "close"].includes(m.type)) {
      reply({ type: "error", id: s.id, error: "Not available for terminal sessions - use the terminal" }); return;
    }
    switch (m.type) {
      case "open": reply(snapshot(s)); break;
      case "send": {
        const text = String(m.message || "").slice(0, 200000);
        const images = (Array.isArray(m.images) ? m.images : []).slice(0, 4)
          .filter((i) => i && /^image\/(jpeg|png|webp|gif)$/.test(i.mimeType) && typeof i.data === "string" && /^[A-Za-z0-9+/=]+$/.test(i.data) && i.data.length < 6e6)
          .map((i) => ({ type: "image", data: i.data, mimeType: i.mimeType }));
        if (!s.term && /^\/compact(\s|$)/.test(text)) {
          const arg = text.slice(8).trim();
          bcast({ type: "notify", id: s.id, message: "Compacting context…", level: "info" });
          const r = await rpc(s, { type: "compact", ...(arg ? { customInstructions: arg } : {}) });
          bcast({ type: "notify", id: s.id, message: r.success ? "Context compacted" : "Compact failed: " + (r.error || "unknown"), level: r.success ? "info" : "error" });
          break;
        }
        if (text || images.length) write(s, { type: "prompt", message: text || "See the attached image.", ...(images.length ? { images } : {}), ...(s.running && !text.startsWith("/") ? { streamingBehavior: "followUp" } : {}) });
        break;
      }
      case "abort": write(s, { type: "abort" }); break;
      case "new": s.messages = []; s.streaming = ""; await rpc(s, { type: "new_session" }); bcast(snapshot(s)); refresh(s); break;
      case "compact": write(s, { type: "compact" }); break;
      case "ui_response": {
        if (!s.ui.delete(m.uiId)) break;
        const out = { type: "extension_ui_response", id: m.uiId };
        if (m.cancelled) out.cancelled = true;
        else if ("confirmed" in m) out.confirmed = !!m.confirmed;
        else out.value = String(m.value ?? "");
        write(s, out);
        bcast({ type: "ui_done", id: s.id, uiId: m.uiId });
        break;
      }
      case "usage": {
        let ctx = null;
        if (!s.term && s.alive) {
          const r = await rpc(s, { type: "get_session_stats" });
          const c = r.data && r.data.contextUsage;
          if (c && typeof c.percent === "number") ctx = { percent: c.percent, tokens: c.tokens, window: c.contextWindow };
        } else if (s.term && s.ctx) ctx = s.ctx;
        const prov = (s.modelRef && s.modelRef.provider) || "";
        const mname = String(s.model || "");
        let kind;
        if (prov === "zai" || /glm/i.test(mname)) kind = "glm";
        else if (/github|copilot/i.test(prov) || /copilot/i.test(mname)) kind = "github";
        else { let a = "spare"; try { a = JSON.parse(fs.readFileSync(path.join(HOME, ".pi/agent/account.json"), "utf8")).account || a; } catch {} kind = "claude-" + a; }
        let sections = null, section = null;
        try { const u = await import("file:///" + path.join(HOME, ".pi/agent/extensions/usage-popup/data.ts").replace(/[\\]/g, "/")); sections = await u.loadUsage(); section = sections.find((x) => x.id === kind) || null; } catch (e) { console.error("usage", e.message); }
        reply({ type: "usage", id: s.id, kind, ctx, section, sections: sections || [] });
        break;
      }
      case "models": {
        const r = await rpc(s, { type: "get_available_models" });
        const all = (r.data && r.data.models) || [];
        const onGlm = ((s.modelRef && s.modelRef.provider) || "") === "zai";
        reply({ type: "models", id: s.id, models: all.filter((m) => (m.provider === "zai") === onGlm) });
        break;
      }
      case "set_model": {
        const r = await rpc(s, { type: "set_model", provider: String(m.provider), modelId: String(m.modelId) });
        if (!r.success) reply({ type: "error", id: s.id, error: r.error });
        refresh(s); break;
      }
      case "set_thinking": await rpc(s, { type: "set_thinking_level", level: String(m.level) }); refresh(s); break;
      case "close":
        try { s.proc.stdin.end(); } catch {}
        setTimeout(() => killTree(s.proc), 5000);
        sessions.delete(s.id); bcast(list()); break;
    }
  });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log("pi-web on 127.0.0.1:" + PORT);
  console.log("security: logins=" + ALLOWED.join(",") + " devices=" + (DEVICES.join(",") || "ANY") + " second-factor=" + (STEP.broken() || PASSKEYS.broken() ? "BROKEN-LOCKED" : STEP.enabled() ? "on" : STEP.pending() ? "pending" : "off") + " totp=" + STEP.methods().totp + " passkeys=" + PASSKEYS.list().length);
});
const cleanup = () => { try { wf.stop(); } catch {} sessions.forEach((s) => killTree(s.proc)); };
process.on("exit", cleanup);
process.on("uncaughtException", (e) => console.error("uncaught", e));
process.on("unhandledRejection", (e) => console.error("unhandled", e));
process.on("SIGINT", () => process.exit(0));
