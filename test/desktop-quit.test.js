"use strict";
// Byx Desktop's Quit (spec 4.4): the shell asks the engine how many chats are running (GET /api/local/running, desktop only) before it asks the person, and Quit
// (the line "quit" on the engine's stdin, then its end) stops them. On macOS and Linux the chats run in tmux, which would keep them running past the engine's exit,
// so the engine stops them first (whether Quit may leave them running instead is decided in M7). A bare end of stdin (the shell died, nobody was asked) leaves them
// to tmux as before. The shell's side (the dialog, the request) is in desktop/src-tauri (cargo test).
const { shortTmp } = require("./helpers/short-tmp");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), cp = require("node:child_process");
const { startDesktop, startServer, request, sleep, waitFor, LAUNCH_SECRET, ID } = require("./helpers/server");
const { pidsWith } = require("./helpers/procs.js");

const ROOT = path.join(__dirname, "..");
const ORIGIN = "tauri://localhost";
const H = { origin: ORIGIN, "x-byx-launch": LAUNCH_SECRET };
const TMUX = process.platform === "linux" || process.platform === "darwin" ? require("../src/terminals/tmux.ts").findTmux(process.env) : null;
const tmuxOk = (() => {
  if (!TMUX) return false;
  try { const v = /tmux\s+(\d+)\.(\d+)/.exec(cp.execFileSync(TMUX, ["-V"], { encoding: "utf8" })); return !!v && (+v[1] > 3 || (+v[1] === 3 && +v[2] >= 2)); } catch { return false; }
})();

test("GET /api/local/running: the desktop engine counts its running chats for the shell (secret and app Origin required); a Server has no such route", async (t) => {
  const s = await startDesktop(t, { prefix: "byx-quit-", env: { BYX_UI_ORIGIN: ORIGIN } });
  const r = await request(s.port, "GET", "/api/local/running", H);
  assert.equal(r.status, 200); assert.deepEqual(r.json, { ok: true, running: 0 });
  assert.equal((await request(s.port, "GET", "/api/local/running", { origin: ORIGIN })).status, 403, "no secret: the bare 403");
  assert.equal((await request(s.port, "POST", "/api/local/running", H)).status, 405);
  const srv = await startServer(t, { prefix: "byx-quit-s-" });
  assert.equal((await request(srv.port, "GET", "/api/local/running", ID)).status, 404, "a Server answers 404");
});

test("Quit (the line quit, then end of stdin) stops the desktop engine's chats, tmux sessions included; a bare end of stdin (the shell died) leaves them to tmux", { skip: !tmuxOk && "needs Linux or macOS with tmux 3.2 or newer", timeout: 90000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-quit-t-")), tmpdir = shortTmp("byxq-"), mark = String(80000 + Math.floor(Math.random() * 9000));
  const sock = "byxquit" + process.pid + "x" + Math.random().toString(36).slice(2, 7), data = path.join(dir, "app-data");
  const bin = path.join(dir, "claude"); fs.copyFileSync(path.join(ROOT, "test", "fixtures", "tmux-agent.js"), bin); fs.chmodSync(bin, 0o755); fs.writeFileSync(path.join(dir, "mark"), mark);      // (test only: an executable stand-in for claude)
  const tmuxEnv = { ...process.env, TMUX_TMPDIR: tmpdir }; delete tmuxEnv.TMUX;
  const sessions = () => { try { return cp.execFileSync(TMUX, ["-L", sock, "ls", "-F", "#{session_name}"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: tmuxEnv }).trim().split("\n").filter(Boolean); } catch { return []; } };
  t.after(() => {
    try { cp.execFileSync(TMUX, ["-L", sock, "kill-server"], { stdio: "ignore", env: tmuxEnv }); } catch { /* no server */ }
    for (const p of [...pidsWith(bin), ...pidsWith("sleep", mark)]) { try { process.kill(p, "SIGKILL"); } catch { /* gone */ } }
    fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(tmpdir, { recursive: true, force: true });
  });
  // two engines on one data folder and one tmux socket, as two launches of the app
  const engine = () => startDesktop(t, { prefix: "byx-quit-t-", env: { BYX_DATA: data, BYX_UI_ORIGIN: ORIGIN, BYX_CLAUDE_BIN: bin, BYX_TMUX: "1", BYX_TMUX_BIN: TMUX, BYX_TMUX_SOCKET: sock, TMUX_TMPDIR: tmpdir, BYX_IDLE_CLOSE_MIN: "0", TMUX: undefined, BYX_MAX_TERMINALS: undefined } });
  const running = async (s) => (await request(s.port, "GET", "/api/local/running", H)).json;
  const ended = async (s) => Promise.race([s.exited, sleep(8000).then(() => null)]);
  const log = () => { try { return fs.readFileSync(path.join(data, "logs", "engine.log"), "utf8"); } catch { return ""; } };      // both runs, one data folder

  const a = await engine();
  const csrf = (await request(a.port, "GET", "/api/stepup", H)).json.csrf;
  const made = await request(a.port, "POST", "/api/terminals/new", { ...H, "x-byx": "1", "content-type": "application/json", "x-csrf-token": csrf }, JSON.stringify({ project: "~", name: "q" }));
  assert.equal(made.status, 200, made.body);
  assert.ok(await waitFor(() => pidsWith("sleep", mark).length === 1, 15000), "the chat's agent runs (its marked child is up)");
  assert.deepEqual(await running(a), { ok: true, running: 1 });
  assert.equal(sessions().length, 1, "in its own tmux session");
  await sleep(600);      // (terminals.json is written 300 ms after a change)

  a.proc.stdin.end();      // the shell died: no quit line
  assert.deepEqual(await ended(a), { code: 0, signal: null });
  assert.match(log(), /stdin end of input without a quit: the app went, stopping/); assert.doesNotMatch(log(), /quit: stopped/);
  assert.equal(sessions().length, 1, "the tmux chat lives on"); assert.equal(pidsWith("sleep", mark).length, 1);

  const b = await engine();      // the next launch takes it back
  let n = 0; for (let i = 0; i < 100 && (n = (await running(b)).running) !== 1; i++) await sleep(100);
  assert.equal(n, 1, "the next engine counts the chat it took back");
  b.proc.stdin.write("quit\n"); b.proc.stdin.end();      // the shell's Quit (engine.rs Engine::stop)
  assert.deepEqual(await ended(b), { code: 0, signal: null }, "a clean exit after Quit, within the shell's 3 s grace");
  assert.match(log(), /stdin end of input: the app quit, stopping/);
  assert.match(log(), /quit: stopped 1 chat\n/);
  assert.ok(await waitFor(() => !sessions().length && !pidsWith(bin).length && !pidsWith("sleep", mark).length, 5000), "no tmux session, agent or child is left: " + JSON.stringify({ sessions: sessions(), agents: pidsWith(bin), kids: pidsWith("sleep", mark) }));
});
