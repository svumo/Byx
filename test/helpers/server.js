// Shared boot and request code for the tests that spawn the real server.js (they used to each carry their own copy).
//   const { startServer, request, ID } = require("./helpers/server");
//   const s = await startServer(t, { env: { BYX_TOTP: ... }, setup(home) { ... } });
//   s.port, s.home, s.proc, s.env, s.output() (the last 4000 characters the server printed), s.req(method, path, headers, body)   (s.req sends the allowed login's identity headers; request() sends only what it is given)
// The server runs with a temp HOME (USERPROFILE, APPDATA and HOME), a token file, BYX_ALLOWED=me@example.com and every data folder inside that home, so a test never touches the repo's data/.
const fs = require("fs"), os = require("os"), path = require("path"), http = require("http"), net = require("net");
const { spawn, spawnSync } = require("child_process");
const { WebSocket } = require("ws");
const { hotp, b32encode } = require("../../server/stepup");
const { TEST_CHROME_DIR } = require("./chrome-dir");

const SERVER = path.join(__dirname, "..", "..", "server", "server.js");
const ID = { "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.1.1.1" };
const WHOIS_STUB = path.join(__dirname, "whois-stub.js");
// The second factor is mandatory now (SG-2), so a test server starts with an authenticator already enrolled (this secret) and, unless the test says otherwise, is already unlocked for ID:
// s.req() sends the unlock cookie and the CSRF token, and wsConnect()/wsCollect() send the cookie for a server started here. startServer(t, { factor: false }) leaves it with no factor at all.
const SECRET = Buffer.from("byx-test-secret-0123456789");
const codeNow = (offset = 0) => hotp(SECRET, Math.floor(Date.now() / 1000 / 30) + offset);
const sessions = new Map();      // port -> { cookie, csrf }

const free = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// process.env without anything that could make a spawned server read this machine's accounts: the Claude config folder, the account list, the opt-in switches and Crosstalk's
// folder (moved into the temp home).
function cleanEnv(home, base = process.env) {
  const env = { ...base, CLAUDE_CROSSTALK_DIR: path.join(home, "ct") };
  for (const k of ["ZAI_API_KEY_1", "ZAI_API_KEY", "GLM_API_KEY", "BYX_USAGE_URL", "BYX_TERMINAL_STOP", "CLAUDE_CONFIG_DIR", "BYX_ACCOUNTS", "BYX_ACCOUNTS_FILE", "BYX_MEMORY", "BYX_PROJECTS", "BYX_MCP", "BYX_COPILOT_BIN", "BYX_AUTO_TRUST", "BYX_ALLOW_BYPASS"]) delete env[k];
  return env;
}

// The environment for one server: temp home, free port, and the paths the server would otherwise take from the real machine.
// `extra` overrides any of it; a key set to undefined is removed.
function serverEnv(home, port, extra = {}) {
  const env = {
    ...cleanEnv(home), BYX_DEVICES: "", USERPROFILE: home, APPDATA: home, HOME: home, PORT: String(port), BYX_ALLOWED: "me@example.com", NODE_ENV: "test", BYX_WHOIS_STUB: WHOIS_STUB,
    BYX_TOTP: path.join(home, "totp"), BYX_PASSKEYS: path.join(home, "passkeys.json"), BYX_DATA: path.join(home, "data"), BYX_TERMINALS_DIR: path.join(home, "terminals"),
    BYX_PROJECTS: path.join(home, "none"), BYX_MEMORY: path.join(home, "byx-memory"), BYX_MCP: path.join(home, "mcp.json"), BYX_LIBRARY: path.join(home, "lib"), BYX_SSH_DIR: path.join(home, "ssh"),
    BYX_CHROME_DIR: TEST_CHROME_DIR,      // HOME is temp, but LOCALAPPDATA is inherited: without this a server's live browser would use the real profiles
  };
  delete env.BYX_HTTPS_ORIGIN; delete env.BYX_HOSTS;
  // Run from a chat Byx started, the inherited service markers would make every test server the service (server profile, tmux on the live "byx" socket in /tmp/tmux-<uid>),
  // so it would list, adopt or stop the real chats. Drop them, and give tmux the temp home as its socket folder.
  for (const k of ["INVOCATION_ID", "JOURNAL_STREAM", "SYSTEMD_EXEC_PID", "BYX_PROFILE", "TMUX", "XPC_SERVICE_NAME", "BYX_TMUX_SOCKET"]) delete env[k];
  env.TMUX_TMPDIR = home;
  for (const [k, v] of Object.entries(extra)) { if (v === undefined) delete env[k]; else env[k] = v; }
  return env;
}

// A temp home with a token file and the folder the old agent kept its account file in. `token: false` leaves the token to the server (first run).
function tempHome(prefix = "byx-t-", { token = true } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  if (token) fs.writeFileSync(path.join(home, ".byx-token"), "tok-" + "x".repeat(30));
  fs.mkdirSync(path.join(home, ".byx"), { recursive: true });
  return home;
}
const removeHome = (home) => { try { fs.rmSync(home, { recursive: true, force: true }); } catch { setTimeout(() => { try { fs.rmSync(home, { recursive: true, force: true }); } catch {} }, 500); } };   // Windows can hold a folder for a moment after the kill

// One HTTP request to 127.0.0.1:port. Resolves { status, headers, body, json } (json is null when the body is not JSON).
// `body` is a string or Buffer; the Host header is the loopback address unless headers say otherwise.
// A server started by startServer() is already unlocked for ID (see SECRET above): a request that carries ID's identity and no cookie of its own gets the unlock cookie, and the CSRF token when it has the write header.
// A test that is about being locked out passes its own cookie header (even an empty one), or starts the server with { factor: false } / its own BYX_TOTP.
const withSession = (port, headers) => {
  const ses = sessions.get(port); if (!ses || headers["tailscale-user-login"] !== ID["tailscale-user-login"] || headers["x-forwarded-for"] !== ID["x-forwarded-for"]) return headers;
  const out = { ...headers }; if (out.cookie === undefined) { out.cookie = ses.cookie; if (out["x-byx"] && out["x-csrf-token"] === undefined) out["x-csrf-token"] = ses.csrf; } return out;
};
const request = (port, method, p, headers = {}, body) => new Promise((resolve, reject) => {
  const r = http.request({ host: "127.0.0.1", port, method, path: p, headers: { host: "127.0.0.1:" + port, ...withSession(port, headers) } }, (res) => {
    const chunks = []; res.on("data", (c) => chunks.push(c));
    res.on("end", () => { const d = Buffer.concat(chunks).toString("utf8"); let json = null; try { json = JSON.parse(d); } catch {} resolve({ status: res.statusCode, headers: res.headers, body: d, json }); });
  });
  r.on("error", reject); if (body !== undefined && body !== null) r.write(body); r.end();
});

// Spawns server.js and waits until /ver answers. Registers cleanup with t.after (kills it, removes the home unless keepHome).
//   opts: prefix, root (a folder holding another copy of the checkout to run instead of this repo's), entry (the very file to run, e.g. the top-level server.js shim), nodeArgs (node's own flags before server.js, e.g. --require of the load test's probe), env (overrides, or a function (home, port) returning them; a key set to undefined is removed), setup(home, port) (runs before the spawn, e.g. to write a totp file), token (false: leave the token file to the server), keepHome, tries (readiness polls, 100 ms apart; 300 so a cold start on a loaded host has 30 s, a server that exits is still reported at once)
async function startServer(t, { prefix, env = {}, setup, token, keepHome = false, tries = 300, root, factor = true, session = true, nodeArgs = [], entry } = {}) {
  const home = tempHome(prefix, { token }), port = await free();
  const full = serverEnv(home, port, typeof env === "function" ? env(home, port) : env);
  const ownTotp = full.BYX_TOTP !== path.join(home, "totp");      // the test brought its own second-factor file: leave the factor alone
  if (factor && !ownTotp) fs.writeFileSync(full.BYX_TOTP, b32encode(SECRET) + "\n");
  if (setup) setup(home, port);
  const proc = spawn(process.execPath, [...nodeArgs, entry || (root ? path.join(root, "server", "server.js") : SERVER)], { env: full, stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => { try { proc.kill(); } catch {} if (!keepHome) removeHome(home); });
  // Keep the last 4000 characters of what the server printed, so a failed start can say why (and the pipes never fill up).
  let output = "", exited = null;
  const keep = (d) => { output = (output + d).slice(-4000); };
  proc.stdout.on("data", keep); proc.stderr.on("data", keep);
  proc.on("exit", (code, signal) => { exited = { code, signal }; });
  const s = { port, home, proc, env: full, data: full.BYX_DATA, output: () => output, secret: SECRET, code: codeNow, req: (method, p, headers = {}, body) => request(port, method, p, { ...ID, ...(sessions.get(port) ? { "x-csrf-token": sessions.get(port).csrf } : {}), ...headers }, body) };
  const usedSteps = new Set();
  s.login = async (h = ID) => {      // unlocks with a code the server has not seen yet (it refuses a replay): { cookie, csrf }
    // the server accepts a code only when its time step is NEWER than the last one it accepted, and only up to one step ahead of the clock: so at most two logins per 30 seconds
    const nowStep = Math.floor(Date.now() / 30000), next = Math.max(nowStep, usedSteps.size ? Math.max(...usedSteps) + 1 : nowStep), off = next - nowStep;
    if (off > 1) throw new Error("test login: both usable codes are spent, wait for the next step");
    usedSteps.add(next); s.lastStep = next;     // the step of the code that unlocked this browser (a test of a spent code must use it, not the clock: the clock may have moved on)
    const r = await request(port, "POST", "/unlock", { ...h, "x-forwarded-proto": "https", "content-type": "application/x-www-form-urlencoded" }, "code=" + codeNow(off));
    const cookie = /byx_step_[0-9a-f]{12}=[^;]+/.exec([].concat(r.headers["set-cookie"] || []).join(";")); if (!cookie) throw new Error("test login failed: " + r.status + " " + r.body.slice(0, 200));
    const st = await request(port, "GET", "/api/stepup", { ...h, "x-forwarded-proto": "https", cookie: cookie[0] });
    return { cookie: cookie[0], csrf: (st.json && st.json.csrf) || "" };
  };
  for (let i = 0; i < tries; i++) {
    if (exited) throw new Error("server exited before it was ready (code " + exited.code + (exited.signal ? ", signal " + exited.signal : "") + "):\n" + output);
    let up = false; try { await request(port, "GET", "/ver"); up = true; } catch { /* not listening yet */ }
    if (up) { if (factor && !ownTotp && session) { const ses = await s.login(); sessions.set(port, ses); s.cookie = ses.cookie; s.csrf = ses.csrf; } return s; }
    await sleep(100);
  }
  throw new Error("server did not start" + (output ? ":\n" + output : ""));
}

// Runs server.js once and waits for it to exit (for start-up refusals). env keys set to undefined are removed.
function runOnce({ env = {}, timeout = 4000 } = {}) {
  const home = tempHome("byx-once-", { token: false });
  try { return spawnSync(process.execPath, [SERVER], { env: serverEnv(home, 0, { PORT: "0", ...env }), encoding: "utf8", timeout }); }
  finally { fs.rmSync(home, { recursive: true, force: true }); }
}

// The desktop profile's engine as Byx Desktop's shell runs it (src/desktop/startup.ts): BYX_PROFILE=desktop, its own BYX_DATA, a launch secret, PORT=0, no tailnet settings,
// stdin a pipe the shell holds open (closing it stops the engine). Waits for the "BYX_READY <port>" line on stdout. Registers cleanup with t.after.
//   opts: prefix, env (overrides, or a function (home) returning them; a key set to undefined is removed), setup(home), nodeArgs, timeout (ms to wait for the ready line; 30 s, as startServer, for a cold start on a loaded host),
//         home (start again on the home of an earlier one: a restart; that one's cleanup removes it)
//   -> { port, home, data, proc, secret, env, stdout(), stderr(), engineLog() (the text of <data>/logs/engine.log), exited (a promise of { code, signal }) }
const LAUNCH_SECRET = "5ec7e7".repeat(10) + "0a0b";       // 64 hex characters, the shape the shell sends (32 random bytes)
async function startDesktop(t, { prefix = "byx-desk-", env = {}, setup, nodeArgs = [], timeout = 30000, home: again = null } = {}) {
  const home = again || tempHome(prefix, { token: false }), data = path.join(home, "app-data");
  const full = serverEnv(home, 0, { PORT: "0", BYX_PROFILE: "desktop", BYX_DATA: data, BYX_LAUNCH_SECRET: LAUNCH_SECRET, BYX_ALLOWED: undefined, BYX_DEVICES: undefined, BYX_TOTP: undefined, BYX_PASSKEYS: undefined, BYX_TERMINALS_DIR: undefined, ...(typeof env === "function" ? env(home) : env) });
  for (const [k, v] of Object.entries(full)) if (v === undefined) delete full[k];
  if (setup) setup(home);
  const proc = spawn(process.execPath, [...nodeArgs, SERVER], { env: full, stdio: ["pipe", "pipe", "pipe"] });
  t.after(() => { try { proc.kill(); } catch {} if (!again) removeHome(home); });
  let stdout = "", stderr = "";
  proc.stdout.on("data", (d) => { stdout += d; }); proc.stderr.on("data", (d) => { stderr = (stderr + d).slice(-4000); });
  const exited = new Promise((r) => proc.on("exit", (code, signal) => r({ code, signal })));
  const s = { home, data, proc, secret: LAUNCH_SECRET, env: full, exited, stdout: () => stdout, stderr: () => stderr, engineLog: () => { try { return fs.readFileSync(path.join(data, "logs", "engine.log"), "utf8"); } catch { return ""; } } };
  let gone = null; exited.then((e) => { gone = e; });
  const ready = await waitFor(() => gone || /^BYX_READY (\d+)\n/.exec(stdout), timeout);
  if (!ready || gone) throw new Error("desktop engine " + (gone ? "exited (code " + gone.code + ")" : "printed no ready line") + ":\n" + stderr + "\nstdout: " + stdout.slice(0, 400) + "\nengine.log: " + s.engineLog().slice(-2000));
  s.port = +ready[1];
  return s;
}

// A websocket client to the server (not yet open). headers default to the allowed login, a same-origin Origin and the loopback Host.
const wsConnect = (port, p = "/ws", { cookie, origin, headers = {} } = {}) =>
  new WebSocket("ws://127.0.0.1:" + port + p, { headers: { ...ID, origin: origin === undefined ? "http://127.0.0.1:" + port : origin, host: "127.0.0.1:" + port, cookie: cookie === undefined ? (sessions.get(port) || {}).cookie || "" : cookie, ...headers } });

// Opens /ws and collects every message in `got`; resolves once open.
async function wsCollect(port, opts) {
  const ws = wsConnect(port, "/ws", opts), got = []; ws.on("message", (d) => got.push(JSON.parse(String(d))));
  await new Promise((res, rej) => { ws.on("open", res); ws.on("error", rej); });
  return { ws, got };
}

// Waits (up to ms) for fn() to return something truthy; returns it, or null.
const waitFor = async (fn, ms = 5000) => { const t0 = Date.now(); for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) return null; await sleep(50); } };

module.exports = { startDesktop, LAUNCH_SECRET, ID, SECRET, codeNow, sessions, WHOIS_STUB, SERVER, free, sleep, serverEnv, cleanEnv, tempHome, removeHome, request, startServer, runOnce, wsConnect, wsCollect, waitFor };
