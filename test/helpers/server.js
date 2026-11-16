// Shared boot and request code for the tests that spawn the real server.js (they used to each carry their own copy).
//   const { startServer, request, ID } = require("./helpers/server");
//   const s = await startServer(t, { env: { PI_WEB_TOTP: ... }, setup(home) { ... } });
//   s.port, s.home, s.proc, s.env, s.output() (the last 4000 characters the server printed), s.req(method, path, headers, body)   (s.req sends the allowed login's identity headers; request() sends only what it is given)
// The server runs with a temp HOME (USERPROFILE, APPDATA and HOME), a token file, PI_WEB_ALLOWED=me@x.com and every data folder inside that home, so a test never touches the repo's data/.
const fs = require("fs"), os = require("os"), path = require("path"), http = require("http"), net = require("net");
const { spawn, spawnSync } = require("child_process");
const { WebSocket } = require("ws");

const SERVER = path.join(__dirname, "..", "..", "server.js");
const ID = { "tailscale-user-login": "me@x.com", "x-forwarded-for": "100.1.1.1" };

const free = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// process.env without anything that could make a spawned server read this machine's accounts or call a provider: the Z.ai key, a usage URL override, and Crosstalk's
// folder (moved into the temp home). The usage service finds no credentials in the temp home, so it never reaches the network either.
function cleanEnv(home, base = process.env) {
  const env = { ...base, CLAUDE_CROSSTALK_DIR: path.join(home, "ct") };
  for (const k of ["ZAI_API_KEY_1", "ZAI_API_KEY", "GLM_API_KEY", "PI_USAGE_URL", "PI_TERMINAL_STOP"]) delete env[k];
  return env;
}

// The environment for one server: temp home, free port, and the paths the server would otherwise take from the real machine.
// `extra` overrides any of it; a key set to undefined is removed.
function serverEnv(home, port, extra = {}) {
  const env = {
    ...cleanEnv(home), PI_WEB_DEVICES: "", USERPROFILE: home, APPDATA: home, HOME: home, PORT: String(port), PI_WEB_ALLOWED: "me@x.com",
    PI_WEB_TOTP: path.join(home, "totp"), PI_WEB_PASSKEYS: path.join(home, "passkeys.json"), PI_WEB_DATA: path.join(home, "data"), PI_TERMINALS_DIR: path.join(home, "terminals"),
    PI_PROJECTS: path.join(home, "none"), PI_LIBRARY: path.join(home, "lib"), PI_SSH_DIR: path.join(home, "ssh"),
  };
  delete env.PI_WEB_HTTPS_ORIGIN; delete env.PI_WEB_HOSTS;
  for (const [k, v] of Object.entries(extra)) { if (v === undefined) delete env[k]; else env[k] = v; }
  return env;
}

// A temp home with a token file and the folder pi keeps its account file in. `token: false` leaves the token to the server (first run).
function tempHome(prefix = "piweb-t-", { token = true } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  if (token) fs.writeFileSync(path.join(home, ".pi-web-token"), "tok-" + "x".repeat(30));
  fs.mkdirSync(path.join(home, ".pi/agent"), { recursive: true });
  return home;
}
const removeHome = (home) => { try { fs.rmSync(home, { recursive: true, force: true }); } catch { setTimeout(() => { try { fs.rmSync(home, { recursive: true, force: true }); } catch {} }, 500); } };   // Windows can hold a folder for a moment after the kill

// One HTTP request to 127.0.0.1:port. Resolves { status, headers, body, json } (json is null when the body is not JSON).
// `body` is a string or Buffer; the Host header is the loopback address unless headers say otherwise.
const request = (port, method, p, headers = {}, body) => new Promise((resolve, reject) => {
  const r = http.request({ host: "127.0.0.1", port, method, path: p, headers: { host: "127.0.0.1:" + port, ...headers } }, (res) => {
    const chunks = []; res.on("data", (c) => chunks.push(c));
    res.on("end", () => { const d = Buffer.concat(chunks).toString("utf8"); let json = null; try { json = JSON.parse(d); } catch {} resolve({ status: res.statusCode, headers: res.headers, body: d, json }); });
  });
  r.on("error", reject); if (body !== undefined && body !== null) r.write(body); r.end();
});

// Spawns server.js and waits until /ver answers. Registers cleanup with t.after (kills it, removes the home unless keepHome).
//   opts: prefix, root (a folder holding another copy of server.js to run instead of this repo's), env (overrides, or a function (home, port) returning them; a key set to undefined is removed), setup(home, port) (runs before the spawn, e.g. to write a totp file), token (false: leave the token file to the server), keepHome, tries (readiness polls, 100 ms apart)
async function startServer(t, { prefix, env = {}, setup, token, keepHome = false, tries = 100, root } = {}) {
  const home = tempHome(prefix, { token }), port = await free();
  if (setup) setup(home, port);
  const full = serverEnv(home, port, typeof env === "function" ? env(home, port) : env);
  const proc = spawn(process.execPath, [root ? path.join(root, "server.js") : SERVER], { env: full, stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => { try { proc.kill(); } catch {} if (!keepHome) removeHome(home); });
  // Keep the last 4000 characters of what the server printed, so a failed start can say why (and the pipes never fill up).
  let output = "", exited = null;
  const keep = (d) => { output = (output + d).slice(-4000); };
  proc.stdout.on("data", keep); proc.stderr.on("data", keep);
  proc.on("exit", (code, signal) => { exited = { code, signal }; });
  const s = { port, home, proc, env: full, data: full.PI_WEB_DATA, output: () => output, req: (method, p, headers = {}, body) => request(port, method, p, { ...ID, ...headers }, body) };
  for (let i = 0; i < tries; i++) {
    if (exited) throw new Error("server exited before it was ready (code " + exited.code + (exited.signal ? ", signal " + exited.signal : "") + "):\n" + output);
    try { await request(port, "GET", "/ver"); return s; } catch { await sleep(100); }
  }
  throw new Error("server did not start" + (output ? ":\n" + output : ""));
}

// Runs server.js once and waits for it to exit (for start-up refusals). env keys set to undefined are removed.
function runOnce({ env = {}, timeout = 4000 } = {}) {
  const home = tempHome("piweb-once-", { token: false });
  try { return spawnSync(process.execPath, [SERVER], { env: serverEnv(home, 0, { PORT: "0", ...env }), encoding: "utf8", timeout }); }
  finally { fs.rmSync(home, { recursive: true, force: true }); }
}

// A websocket client to the server (not yet open). headers default to the allowed login, a same-origin Origin and the loopback Host.
const wsConnect = (port, p = "/ws", { cookie = "", origin, headers = {} } = {}) =>
  new WebSocket("ws://127.0.0.1:" + port + p, { headers: { ...ID, origin: origin === undefined ? "http://127.0.0.1:" + port : origin, host: "127.0.0.1:" + port, cookie, ...headers } });

// Opens /ws and collects every message in `got`; resolves once open.
async function wsCollect(port, opts) {
  const ws = wsConnect(port, "/ws", opts), got = []; ws.on("message", (d) => got.push(JSON.parse(String(d))));
  await new Promise((res, rej) => { ws.on("open", res); ws.on("error", rej); });
  return { ws, got };
}

// Waits (up to ms) for fn() to return something truthy; returns it, or null.
const waitFor = async (fn, ms = 5000) => { const t0 = Date.now(); for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) return null; await sleep(50); } };

module.exports = { ID, SERVER, free, sleep, serverEnv, cleanEnv, tempHome, removeHome, request, startServer, runOnce, wsConnect, wsCollect, waitFor };
