"use strict";
// Shared code for the parity suite (test/parity/*.test.js): the real server.js with a temp HOME and the whois stub, the fake agent (test/fixtures/parity-agent.js)
// as BYX_CLAUDE_BIN, a /ws client that speaks like the console (the CSRF token on every message), and a /term-ws client.
//   const P = require("./helpers");
//   const s = await P.boot(t, { env: { BYX_MAX_TERMINALS: "2" } });       // s.port, s.home, s.req(method, path, body?), s.restart({ kill: true }), s.stop()
//   const c = await P.console(s); const r = await c.ask({ type: "v2_term_create", project: "~" }, "v2_term_created");
// boot() keeps the home for restart(); t.after removes it. Nothing here touches the real data folder, Chrome profiles or accounts (test/helpers/server.js cleanEnv).
const fs = require("fs"), path = require("path"), { spawn } = require("child_process");
const { WebSocket } = require("ws");
const H = require("../helpers/server");
const { b32encode } = require("../../server/stepup");
const { expect } = require("./differences");

const AGENT = path.join(__dirname, "..", "fixtures", "parity-agent.js");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// A connection that the machine resets while it is heavily loaded (ECONNRESET, a socket hang up) is a poll that did not answer, not a failed test: the wait asks again until its own time is up.
const transient = (e) => !!e && (/^(ECONNRESET|EPIPE|ECONNABORTED)$/.test(String(e.code || "")) || /socket hang up|read ECONNRESET/.test(String(e.message || "")));
async function until(fn, ms = 15000, what = "condition") {
  const end = Date.now() + ms;
  for (;;) {
    let v = null; try { v = await fn(); } catch (e) { if (!transient(e) || Date.now() > end) throw e; }
    if (v) return v; if (Date.now() > end) throw new Error("timed out after " + ms + " ms waiting for " + what); await sleep(50);
  }
}
const alive = (pid) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

/** The fake agent as a program the PTY can start (terminals.launcher in the table): a .cmd wrapper on Windows, an executable copy elsewhere. */
function agentBin(dir) {
  fs.mkdirSync(dir, { recursive: true });
  if (expect("terminals.launcher") === "cmd") { const f = path.join(dir, "claude.cmd"); fs.writeFileSync(f, "@\"" + process.execPath + "\" \"" + AGENT + "\" %*\r\n"); return f; }
  const f = path.join(dir, "claude"); fs.copyFileSync(AGENT, f); fs.chmodSync(f, 0o755); return f;      // (test only: an executable stand-in for claude)
}

// Second-factor logins: the server takes a code only when its time step is newer than the last one it took, so the steps used are kept per home (a restart keeps the file).
const usedSteps = new Map();
async function login(port, home) {
  for (;;) {
    const nowStep = Math.floor(Date.now() / 30000), last = usedSteps.get(home) || 0, next = Math.max(nowStep, last + 1);
    if (next - nowStep > 1) { await sleep(((next - 1) * 30000) - Date.now() + 200); continue; }
    usedSteps.set(home, next);
    const r = await H.request(port, "POST", "/unlock", { ...H.ID, cookie: "", "x-forwarded-proto": "https", "content-type": "application/x-www-form-urlencoded" }, "code=" + H.codeNow(next - nowStep));
    const cookie = /byx_step_[0-9a-f]{12}=[^;]+/.exec([].concat(r.headers["set-cookie"] || []).join(";"));
    if (!cookie) throw new Error("login failed: " + r.status + " " + r.body.slice(0, 200));
    const st = await H.request(port, "GET", "/api/stepup", { ...H.ID, "x-forwarded-proto": "https", cookie: cookie[0] });
    const ses = { cookie: cookie[0], csrf: (st.json && st.json.csrf) || "" }; H.sessions.set(port, ses); return ses;
  }
}

/** Starts server.js on a temp home (or the given one, for a restart) with the fake agent. env: overrides (undefined removes). */
async function boot(t, { home, port, env = {}, prefix = "byx-par-" } = {}) {
  const own = !home; home = home || H.tempHome(prefix); port = port || await H.free();
  fs.mkdirSync(path.join(home, "projects"), { recursive: true });
  const full = H.serverEnv(home, port, { BYX_CLAUDE_BIN: agentBin(path.join(home, "bin")), BYX_PROJECTS: path.join(home, "projects"), BYX_TMUX: "0", BYX_IDLE_CLOSE_MIN: "0",
    INVOCATION_ID: undefined, BYX_PROFILE: undefined, TMUX: undefined, XPC_SERVICE_NAME: undefined, BYX_WATCHDOG_RSS_MAX: undefined, BYX_WATCHDOG_TOTAL_RSS_MAX: undefined, ...env });
  if (!fs.existsSync(full.BYX_TOTP)) fs.writeFileSync(full.BYX_TOTP, b32encode(H.SECRET) + "\n");
  const proc = spawn(process.execPath, [H.SERVER], { env: full, stdio: ["ignore", "pipe", "pipe"] });
  let output = "", exited = null; const keep = (d) => { output = (output + d).slice(-8000); };
  proc.stdout.on("data", keep); proc.stderr.on("data", keep); proc.on("exit", (code, signal) => { exited = { code, signal }; });
  const s = { port, home, proc, env: full, output: () => output, exited: () => exited };
  if (own) t.after(() => { try { s.proc.kill(); } catch { /* gone */ } setTimeout(() => H.removeHome(home), 300); });
  else t.after(() => { try { proc.kill(); } catch { /* gone */ } });
  for (let i = 0; ; i++) {
    if (exited) throw new Error("server exited before it was ready (" + JSON.stringify(exited) + "):\n" + output);
    let up = false; try { await H.request(port, "GET", "/ver"); up = true; } catch { /* not yet */ }
    if (up) break;
    if (i > 300) throw new Error("server did not start:\n" + output);
    await sleep(100);
  }
  // a session from before a restart may still be good (same home, same signing key): keep it when it is
  const had = H.sessions.get(port);
  let ok = false; if (had) { const st = await H.request(port, "GET", "/api/stepup", { ...H.ID, "x-forwarded-proto": "https", cookie: had.cookie }); ok = !!(st.json && st.json.unlocked); if (ok && st.json.csrf) had.csrf = st.json.csrf; }
  const ses = ok ? had : await login(port, home);
  s.cookie = ses.cookie; s.csrf = ses.csrf;
  /** one request as the unlocked owner; a body is sent as JSON with the write headers */
  const once = (method, p, body) => H.request(port, method, p, { ...H.ID, cookie: s.cookie, ...(body !== undefined ? { "content-type": "application/json", "x-byx": "1", "x-csrf-token": s.csrf, "sec-fetch-site": "same-origin" } : {}) }, body !== undefined ? JSON.stringify(body) : undefined);
  /** a read (GET) that the loaded machine reset is asked again, up to three times; a write is never repeated */
  s.req = async (method, p, body) => { for (let n = 0; ; n++) { try { return await once(method, p, body); } catch (e) { if (method !== "GET" || !transient(e) || n >= 3) throw e; await sleep(100); } } };
  /** stops this server: kill: true is the worst case (SIGKILL, no exit handler); otherwise SIGTERM, which lets go of the terminals as a service stop does */
  s.stop = async ({ kill = false } = {}) => { if (exited) return; try { proc.kill(kill ? "SIGKILL" : "SIGTERM"); } catch { /* gone */ } await until(() => exited, 15000, "the server to exit"); };
  /** the same home and port, a new server.js */
  s.restart = async (o = {}) => { await s.stop(o); return boot(t, { home, port, env }); };
  return s;
}

/** A /ws client that talks like the console: the CSRF token on every message, replies matched by rid. */
async function consoleWs(s) {
  const ws = new WebSocket("ws://127.0.0.1:" + s.port + "/ws", { headers: { ...H.ID, origin: "http://127.0.0.1:" + s.port, host: "127.0.0.1:" + s.port, cookie: s.cookie } });
  const got = []; ws.on("message", (d) => { try { got.push(JSON.parse(String(d))); } catch { /* not JSON */ } });
  await new Promise((res, rej) => { ws.on("open", res); ws.on("error", rej); });
  let rid = 1000;
  const c = {
    ws, got,
    send(m) { const r = ++rid; ws.send(JSON.stringify({ ...m, rid: r, csrf: s.csrf })); return r; },
    /** sends m and waits for the reply with its rid (of the given type, when given); an error or denial reply is returned too */
    ask: async (m, type, ms = 15000) => { const r = c.send(m); return until(() => got.find((x) => x.rid === r && (!type || x.type === type || x.type === "v2_term_error" || x.type === "v2_denied")), ms, m.type + " reply"); },
    /** the first message from index 'from' of got on that fn accepts */
    next: (fn, ms = 15000, what = "a message", from = 0) => until(() => got.slice(from).find(fn), ms, what),
    close() { try { ws.close(); } catch { /* gone */ } },
  };
  return c;
}

/** A /term-ws client for one terminal: out is everything the terminal printed since it connected (the first message is the buffer so far). */
async function termWs(s, id) {
  const ws = new WebSocket("ws://127.0.0.1:" + s.port + "/term-ws?id=" + encodeURIComponent(id), { headers: { ...H.ID, origin: "http://127.0.0.1:" + s.port, host: "127.0.0.1:" + s.port, cookie: s.cookie } });
  const c = { ws, msgs: [], out: "", closeCode: null };
  ws.on("message", (d) => { let m; try { m = JSON.parse(String(d)); } catch { return; } c.msgs.push(m); if (m.type === "out") c.out += m.data; });
  ws.on("close", (code) => { c.closeCode = code; });
  await new Promise((res, rej) => { ws.on("open", res); ws.on("error", rej); });
  c.type = (data) => ws.send(JSON.stringify({ type: "in", data, csrf: s.csrf }));
  c.close = () => { try { ws.close(); } catch { /* gone */ } };
  return c;
}

/** The fake agent's own pids for one terminal ({ agent, kid }), from the file it writes in its folder. */
function agentPids(cwd, sid) { try { return JSON.parse(fs.readFileSync(path.join(cwd, ".parity", sid + ".pids"), "utf8")); } catch { return null; } }

/** Waits for a terminal (by id) in GET /api/terminals to satisfy fn; returns it. */
async function termWhere(s, id, fn, ms = 20000, what = "the terminal") {
  return until(async () => { const r = await s.req("GET", "/api/terminals"); const x = (r.json.terminals || []).find((y) => y.id === id); return x && fn(x) ? x : null; }, ms, what + " (" + id + ")");
}

module.exports = { boot, console: consoleWs, termWs, agentBin, agentPids, termWhere, until, sleep, alive, AGENT };
