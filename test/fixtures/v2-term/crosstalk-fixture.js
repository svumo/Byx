"use strict";
// BYX_FAKE_CROSSTALK=1 on the fake server: Settings > Crosstalk and the first run's card with made-up accounts. The real routes and engine run over a stand-in spawn:
// no claude is started and no real folder is touched (the shared folder is a temporary one).
//   /v2/first-run.html           the built console as a fresh Byx Desktop with no chats (a stub shell, served by this fake server only)
//   /v2/first-run.html?reset=1   the made-up accounts back to the start, and "Not now" forgotten
//   /v2/#/settings/crosstalk     the permanent place;  /fake/crosstalk?reset=1 puts the accounts back (&fail=1: one install fails)
const fs = require("fs"), os = require("os"), path = require("path");
const { EventEmitter } = require("events");
const { createCrosstalk } = require("../../../src/accounts/crosstalk.ts");
const { createRoutes } = require("../../../server/http-kit");
const { crosstalkRoutes } = require("../../../v2/crosstalk.js");

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "byx-fake-crosstalk-")), SHARED = path.join(ROOT, "shared");
process.on("exit", () => { try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* busy */ } });
const ACCOUNTS = [["default", "Personal"], ["work", "Work"], ["older", "Studio"], ["ownkey", "Client"], ["failing", "Side project"]].map(([id, label]) => ({ id, label, kind: "claude", signedIn: id !== "ownkey", ownAccess: id === "ownkey" }));
const dirOf = (id) => (id === "default" ? "" : path.join(ROOT, ".claude-" + id));
const mine = (version) => [{ id: "crosstalk@claude-crosstalk", version, scope: "user", enabled: true }];
let plugins, engine, table, failing = false;
function reset(fail = false) {
  failing = fail;
  plugins = { work: mine("1.10.0"), older: mine("1.9.1") };
  fs.rmSync(SHARED, { recursive: true, force: true }); fs.mkdirSync(SHARED);
  fs.writeFileSync(path.join(SHARED, "setup.json"), JSON.stringify({ usageStop: 93 }));
  if (engine) engine.stop();
  engine = createCrosstalk({ accounts: () => ACCOUNTS, dirOf, cwd: ROOT, home: ROOT, env: { CLAUDE_CROSSTALK_DIR: SHARED }, find: () => "claude", ownKey: () => false, spawn: standIn });
  table = createRoutes({ writeAllowed: () => true });
  crosstalkRoutes({ crosstalk: engine })(table);
}
function standIn(_bin, args, opts) {
  const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, stdout: new EventEmitter(), stderr: new EventEmitter() });
  child.stdout.destroy = child.stderr.destroy = () => {};
  const id = opts.env.CLAUDE_CONFIG_DIR ? path.basename(opts.env.CLAUDE_CONFIG_DIR).slice(8) : "default";
  setTimeout(() => {
    let code = 0;
    if (args[1] === "list") child.stdout.emit("data", Buffer.from(JSON.stringify(plugins[id] || [])));
    else if (args[1] === "install" && id === "failing" && failing) { code = 1; child.stderr.emit("data", Buffer.from("Failed to add the marketplace: could not reach github.com")); }
    else if (args[1] === "install") plugins[id] = mine("1.10.0");
    else if (args[1] === "update") plugins[id] = mine("1.10.0");
    else if (args[1] === "uninstall") delete plugins[id];
    child.exitCode = code; child.emit("close", code);
  }, 400);
  return child;
}
reset();

// Byx Desktop's shell as a stub. The console only takes an engine at http://127.0.0.1:<port>, so the stub names port 1 and sends what goes there to this page's own
// origin: it then works through any address the dev copy is opened at. "empty=1" on the socket: the fake server answers with no chats.
const STUB = `(() => {
  const FAKE = "http://127.0.0.1:1", WS = "ws://127.0.0.1:1", realFetch = window.fetch.bind(window), Real = window.WebSocket;
  if (new URLSearchParams(location.search).get("reset") === "1") { try { localStorage.removeItem("byx.v2.crosstalk.later"); localStorage.removeItem("byx.v2.setupLine"); } catch (e) {} history.replaceState(null, "", location.pathname + "#/new"); }
  else if (!location.hash) location.hash = "#/new";
  window.fetch = (url, init) => realFetch(String(url).replace(FAKE, location.origin), init);
  window.WebSocket = class extends Real { constructor(url, p) { const u = String(url); super(u.startsWith(WS) ? (location.protocol === "https:" ? "wss://" : "ws://") + location.host + u.slice(WS.length) + (u.includes("?") ? "&" : "?") + "empty=1" : u, p); } };
  window.__BYX_DESKTOP__ = { baseUrl: FAKE, headers: { "X-Byx-Launch": "k".repeat(40) } };
  window.__TAURI_INTERNALS__ = { invoke(cmd) {
    if (cmd === "update_status") return Promise.resolve({ auto: true, version: null, notes: "", phase: "idle", percent: null, error: null });
    if (cmd === "server_links") return Promise.resolve({ servers: [], deviceName: "device-a", os: "windows" });
    if (cmd === "start_at_login") return Promise.resolve(false);
    return Promise.reject({ code: "failed", error: "not in the stub shell: " + cmd });
  }, transformCallback() { return 0; } };
})();`;

/** true when the request was answered here. */
function handle(req, res, p, u, json) {
  if (p === "/fake/crosstalk") { reset(u.searchParams.get("fail") === "1"); json(res, 200, { ok: true }); return true; }
  if (p === "/fake/first-run-stub.js") { res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" }); res.end(STUB); return true; }
  if (p === "/v2/first-run.html") {
    if (u.searchParams.get("reset") === "1") reset();
    const page = fs.readFileSync(path.join(__dirname, "..", "..", "..", "public", "v2", "index.html"), "utf8");
    res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }); res.end(page.replace("<head>", '<head><script src="/fake/first-run-stub.js"></script>')); return true;
  }
  if (p !== "/api/v2/crosstalk") return false;
  table.handle(req, res, u).catch((e) => json(res, 500, { ok: false, error: String(e && e.message) }));
  return true;
}

module.exports = { handle };
