"use strict";
// Byx Desktop's Quit (spec 4.4): the shell asks the engine how many chats are running (GET /api/local/running, desktop only) before it asks the person, and Quit
// (end of the engine's stdin) stops them. On macOS and Linux the chats run in tmux, which would keep them running past the engine's exit, so the engine stops them
// first (whether Quit may leave them running instead is decided in M7). The shell's side (the dialog, the request) is in desktop/src-tauri (cargo test).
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

test("Quit (end of stdin) stops the desktop engine's chats, tmux sessions included, before it exits", { skip: !tmuxOk && "needs Linux or macOS with tmux 3.2 or newer", timeout: 60000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-quit-t-")), tmpdir = fs.mkdtempSync("/tmp/byxq-"), mark = String(80000 + Math.floor(Math.random() * 9000));
  const sock = "byxquit" + process.pid + "x" + Math.random().toString(36).slice(2, 7);
  const bin = path.join(dir, "claude"); fs.copyFileSync(path.join(ROOT, "test", "fixtures", "tmux-agent.js"), bin); fs.chmodSync(bin, 0o755); fs.writeFileSync(path.join(dir, "mark"), mark);      // (test only: an executable stand-in for claude)
  const tmuxEnv = { ...process.env, TMUX_TMPDIR: tmpdir }; delete tmuxEnv.TMUX;
  const sessions = () => { try { return cp.execFileSync(TMUX, ["-L", sock, "ls", "-F", "#{session_name}"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: tmuxEnv }).trim().split("\n").filter(Boolean); } catch { return []; } };
  t.after(() => {
    try { cp.execFileSync(TMUX, ["-L", sock, "kill-server"], { stdio: "ignore", env: tmuxEnv }); } catch { /* no server */ }
    for (const p of [...pidsWith(bin), ...pidsWith("sleep", mark)]) { try { process.kill(p, "SIGKILL"); } catch { /* gone */ } }
    fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(tmpdir, { recursive: true, force: true });
  });
  const s = await startDesktop(t, { prefix: "byx-quit-t-", env: { BYX_UI_ORIGIN: ORIGIN, BYX_CLAUDE_BIN: bin, BYX_TMUX: "1", BYX_TMUX_BIN: TMUX, BYX_TMUX_SOCKET: sock, TMUX_TMPDIR: tmpdir, BYX_IDLE_CLOSE_MIN: "0", TMUX: undefined, BYX_MAX_TERMINALS: undefined } });
  const csrf = (await request(s.port, "GET", "/api/stepup", H)).json.csrf;
  const made = await request(s.port, "POST", "/api/terminals/new", { ...H, "x-byx": "1", "content-type": "application/json", "x-csrf-token": csrf }, JSON.stringify({ project: "~", name: "q" }));
  assert.equal(made.status, 200, made.body);
  assert.ok(await waitFor(() => pidsWith("sleep", mark).length === 1, 15000), "the chat's agent runs (its marked child is up)");
  assert.deepEqual((await request(s.port, "GET", "/api/local/running", H)).json, { ok: true, running: 1 });
  assert.equal(sessions().length, 1, "in its own tmux session");

  s.proc.stdin.end();
  const gone = await Promise.race([s.exited, sleep(8000).then(() => null)]);
  assert.deepEqual(gone, { code: 0, signal: null }, "a clean exit after end of stdin, within the shell's 3 s grace");
  assert.match(s.engineLog(), /quit: stopped 1 chat\n/);
  assert.ok(await waitFor(() => !sessions().length && !pidsWith(bin).length && !pidsWith("sleep", mark).length, 5000), "no tmux session, agent or child is left: " + JSON.stringify({ sessions: sessions(), agents: pidsWith(bin), kids: pidsWith("sleep", mark) }));
});
