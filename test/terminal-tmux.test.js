"use strict";
// The tmux backend for real (Linux or macOS, tmux 3.2 or newer; skipped elsewhere). tmux is the one Byx would find (PATH, then Homebrew and MacPorts on macOS), and
// each test gives tmux its own socket folder (TMUX_TMPDIR, a short folder under /tmp so the socket path stays under sun_path's 104 bytes on macOS). The agent is test/fixtures/tmux-agent.js (BYX_CLAUDE_BIN), which starts one marked sleep child.
//   - two terminals survive a restart of Byx (the first Byx is killed outright) and are re-attached with the same pids, and no third agent is started
//   - the cap (BYX_MAX_TERMINALS) recycles the terminal idle longest, and its processes are gone
//   - Stop leaves no process behind (the agent, its child, the tmux session)
//   - a surviving chat's live-browser key file gets the next Byx's port and key (B13)
const { shortTmp } = require("./helpers/short-tmp");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const cp = require("node:child_process");

const { pidsWith } = require("./helpers/procs.js");
const { TEST_CHROME_DIR } = require("./helpers/chrome-dir");      // never the real ~/.byx/chrome-profiles (the live browser below opens no Chrome, but it is told the test folder)

const ROOT = path.join(__dirname, "..");
const TMUX = process.platform === "linux" || process.platform === "darwin" ? require("../src/terminals/tmux.ts").findTmux(process.env) : null;
const tmuxOk = (() => {
  if (!TMUX) return false;
  try { const v = /tmux\s+(\d+)\.(\d+)/.exec(cp.execFileSync(TMUX, ["-V"], { encoding: "utf8" })); return !!v && (+v[1] > 3 || (+v[1] === 3 && +v[2] >= 2)); } catch { return false; }
})();
const SKIP = !tmuxOk && "needs Linux or macOS with tmux 3.2 or newer";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000, what = "condition") { const end = Date.now() + ms; for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) throw new Error("timed out waiting for " + what); await sleep(50); } }
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

function setup(t, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-tmux-")), sock = "byxtest" + process.pid + "x" + Math.random().toString(36).slice(2, 7), mark = String(80000 + Math.floor(Math.random() * 9000));
  const tmpdir = shortTmp("byxt-");      // tmux's socket folder for this test (TMUX_TMPDIR)
  const bin = path.join(dir, "claude"); fs.copyFileSync(path.join(ROOT, "test", "fixtures", "tmux-agent.js"), bin); fs.chmodSync(bin, 0o755); fs.writeFileSync(path.join(dir, "mark"), mark);      // (test only: an executable stand-in for claude, and the number its sleep child runs with)
  const env = { ...process.env, BYX_CLAUDE_BIN: bin, BYX_TMUX: "1", BYX_TMUX_SOCKET: sock, BYX_IDLE_CLOSE_MIN: "0", BYX_TMUX_BIN: TMUX, TMUX_TMPDIR: tmpdir, ...extra };
  const tmuxEnv = { ...process.env, TMUX_TMPDIR: tmpdir }; delete tmuxEnv.TMUX;
  delete env.INVOCATION_ID; delete env.BYX_PROFILE; delete env.TMUX; if (!("BYX_MAX_TERMINALS" in extra)) delete env.BYX_MAX_TERMINALS;      // the host's own cap must not decide what the test expects
  const made = [];
  const open = (o = {}) => { const { createTerminals } = require("../server/terminals"); const T = createTerminals({ dataDir: path.join(dir, "terminals"), env, log: () => {}, pollMs: 50, ...o }); made.push(T); return T; };
  t.after(() => {
    for (const T of made) { try { T.stop(); } catch { /* gone */ } }
    try { cp.execFileSync(TMUX, ["-L", sock, "kill-server"], { stdio: "ignore", env: tmuxEnv }); } catch { /* no server */ }
    for (const p of pidsWith("sleep", mark)) { try { process.kill(p, "SIGKILL"); } catch { /* gone */ } }
    fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(tmpdir, { recursive: true, force: true });
  });
  return { dir, sock, mark, env, open, agents: () => pidsWith(bin), kids: () => pidsWith("sleep", mark), sessions: () => { try { return cp.execFileSync(TMUX, ["-L", sock, "ls", "-F", "#{session_name}"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: tmuxEnv }).trim().split("\n").filter(Boolean); } catch { return []; } } };
}
const started = (T, id) => until(() => { const t = T._T.get(id); return t && t.p && t.pid && t.sessionStarted && t.status === "idle"; }, 15000, id + " to start");

test("tmux: two terminals survive a restart of Byx (killed outright) and are re-attached with the same pids; no third agent is started", { skip: SKIP, timeout: 90000 }, async (t) => {
  const s = setup(t);
  // the first Byx is its own process, killed with SIGKILL once both terminals run (no detach, no exit handler: the worst case)
  const script = path.join(s.dir, "first.js");
  fs.writeFileSync(script, [
    "const { createTerminals } = require(" + JSON.stringify(path.join(ROOT, "server", "terminals.js")) + ");",
    "const T = createTerminals({ dataDir: " + JSON.stringify(path.join(s.dir, "terminals")) + ", env: process.env, log: () => {}, pollMs: 50 });",
    "const a = T.create({ cwd: " + JSON.stringify(s.dir) + ", name: 'a' }), b = T.create({ cwd: " + JSON.stringify(s.dir) + ", name: 'b' });",
    "const iv = setInterval(() => { const x = T._T.get(a.id), y = T._T.get(b.id); if (x.sessionStarted && y.sessionStarted && x.pid && y.pid) { clearInterval(iv); process.stdout.write(JSON.stringify({ a: [a.id, x.pid, x.sid], b: [b.id, y.pid, y.sid] }) + '\\n'); } }, 50);",
  ].join("\n"));
  const child = cp.spawn(process.execPath, [script], { env: s.env, stdio: ["ignore", "pipe", "inherit"] });
  let out = ""; child.stdout.on("data", (d) => { out += d; });
  const first = JSON.parse(await until(() => out.includes("\n") && out.split("\n")[0], 30000, "the first Byx"));
  await sleep(600);      // (terminals.json is written 300 ms after a change)
  child.kill("SIGKILL"); await new Promise((r) => child.on("exit", r));
  assert.ok(alive(first.a[1]) && alive(first.b[1]), "both agents outlived the Byx that started them");
  assert.deepEqual(s.sessions().sort(), ["byx-" + first.a[0], "byx-" + first.b[0]].sort());
  // b's conversation changed while it ran (/clear gives a running Claude Code a new id): its lock still names the one it was started with
  const lockFile = path.join(s.dir, "terminals", first.b[0] + ".tmux.lock"), lock = JSON.parse(fs.readFileSync(lockFile, "utf8"));
  fs.writeFileSync(lockFile, JSON.stringify({ ...lock, sid: "00000000-0000-4000-8000-000000000000" }));
  const before = s.agents().sort((x, y) => x - y);
  assert.equal(before.length, 2, "two agents run"); assert.equal(s.kids().length, 2, "with one child each");

  // the next Byx: re-attaches both, with the same pids and conversations, and a working screen
  const reads = [], T = s.open({ refreshModels: (a) => reads.push(a) });
  for (const k of ["a", "b"]) {
    const [id, pid, sid] = first[k], r = await until(() => T._T.get(id).p && T._T.get(id), 15000, id + " re-attached");
    assert.equal(r.pid, pid, id + ": the same agent pid"); assert.equal(r.sid, sid, id + ": the same conversation");
    await until(() => r.sessionStarted && r.status === "idle", 10000, id + " idle again");
    assert.match(r.buf, /fake agent \d+ ready/, id + ": the screen was seeded from the session");
  }
  assert.deepEqual(s.agents().sort((x, y) => x - y), before, "no third agent was started, and none restarted");
  assert.equal(s.kids().length, 2);
  // the session starts read again from the events files are old news, not a chat start: no account's model list is read for them
  assert.deepEqual(reads, [], "a re-attach reads no model list");
  // typing still reaches the agent through the new client
  await T.typeLine(first.a[0], "hello there");
  await until(() => /you said: hello there/.test(T._T.get(first.a[0]).buf), 10000, "the echo");
  // a resume of a re-attached terminal is a no-op; a fresh Byx's launch of a running session attaches instead of starting a second one
  T.resume(first.a[0]); assert.equal(s.agents().length, 2);
  assert.deepEqual(T.orphans(), [], "no orphans: every session has its terminal");
  assert.deepEqual(T.capacity(), { running: 2, max: 4, tmux: true });
});

test("tmux: a chat that survives a restart of Byx gets the new Byx's live-browser port and key in its key file; its environment never held the key (B13)", { skip: SKIP, timeout: 90000 }, async (t) => {
  const s = setup(t), tdir = path.join(s.dir, "terminals");
  const script = path.join(s.dir, "first-lb.js");
  fs.writeFileSync(script, [
    "const { createTerminals } = require(" + JSON.stringify(path.join(ROOT, "server", "terminals.js")) + ");",
    "const TEST_CHROME_DIR = " + JSON.stringify(TEST_CHROME_DIR) + ";",
    "const lb = require(" + JSON.stringify(path.join(ROOT, "v2", "livebrowser.js")) + ").createLiveBrowser({ slots: [], chromeDir: TEST_CHROME_DIR, log: () => {} });",
    "const T = createTerminals({ dataDir: " + JSON.stringify(tdir) + ", env: process.env, log: () => {}, pollMs: 50, browserMcp: (id, file) => lb.mcpFor(id, { url: 'http://127.0.0.1:41001', file, script: 'browser-mcp.js' }) });",
    "const a = T.create({ cwd: " + JSON.stringify(s.dir) + ", name: 'a' });",
    "const iv = setInterval(() => { const x = T._T.get(a.id); if (x.sessionStarted && x.pid) { clearInterval(iv); process.stdout.write(JSON.stringify({ id: a.id, pid: x.pid, key: lb.keyFor(a.id) }) + '\\n'); } }, 50);",
  ].join("\n"));
  const child = cp.spawn(process.execPath, [script], { env: s.env, stdio: ["ignore", "pipe", "inherit"] });
  let out = ""; child.stdout.on("data", (d) => { out += d; });
  const first = JSON.parse(await until(() => out.includes("\n") && out.split("\n")[0], 30000, "the first Byx"));
  await sleep(600); child.kill("SIGKILL"); await new Promise((r) => child.on("exit", r));
  const kf = path.join(tdir, first.id + ".browser.key.json");
  assert.deepEqual(JSON.parse(fs.readFileSync(kf, "utf8")), { url: "http://127.0.0.1:41001", key: first.key });
  if (process.platform === "linux") {
    const env = fs.readFileSync("/proc/" + first.pid + "/environ", "utf8").split("\0");
    assert.ok(env.includes("BYX_BROWSER_FILE=" + kf), "the agent was given the file"); assert.equal(env.some((l) => l.startsWith("BYX_BROWSER_KEY=") || l.includes(first.key)), false, "and never the key");
  }
  // the next Byx: a new secret, and a new port (41002). The re-attach makes the grant again; rewrite() is what server.js runs once listening.
  const { createLiveBrowser } = require("../v2/livebrowser"); const lb2 = createLiveBrowser({ slots: [], chromeDir: TEST_CHROME_DIR, log: () => {} }); let port = 0;
  const T = s.open({ browserMcp: (id, file) => lb2.mcpFor(id, { url: () => port ? "http://127.0.0.1:" + port : "", file, script: "browser-mcp.js" }) });
  const r = await until(() => T._T.get(first.id).p && T._T.get(first.id), 15000, "re-attached"); assert.equal(r.pid, first.pid, "the same agent, not a new one");
  port = 41002; assert.equal(lb2.rewrite(), 1);
  const now = JSON.parse(fs.readFileSync(kf, "utf8")); assert.deepEqual(now, { url: "http://127.0.0.1:41002", key: lb2.keyFor(first.id) }); assert.notEqual(now.key, first.key, "the old key is gone from the file");
  assert.equal(fs.statSync(kf).mode & 0o777, 0o600, "owner-only");
  assert.equal(!!T._T.get(first.id).browserRestart, false, "a chat that reads the key file needs no restart notice");
});

test("tmux: a chat started by a Byx from before the key file is flagged browserRestart after the next Byx re-attaches it (its old key is in its environment)", { skip: SKIP, timeout: 90000 }, async (t) => {
  const s = setup(t), tdir = path.join(s.dir, "terminals");
  const script = path.join(s.dir, "old-lb.js");
  fs.writeFileSync(script, [
    "const { createTerminals } = require(" + JSON.stringify(path.join(ROOT, "server", "terminals.js")) + ");",
    "const TEST_CHROME_DIR = " + JSON.stringify(TEST_CHROME_DIR) + ";",
    "const lb = require(" + JSON.stringify(path.join(ROOT, "v2", "livebrowser.js")) + ").createLiveBrowser({ slots: [], chromeDir: TEST_CHROME_DIR, log: () => {} });",
    // the older Byx: no key file, the key in the environment
    "const T = createTerminals({ dataDir: " + JSON.stringify(tdir) + ", env: process.env, log: () => {}, pollMs: 50, browserMcp: (id) => lb.mcpFor(id, { url: 'http://127.0.0.1:41001', script: 'browser-mcp.js' }) });",
    "const a = T.create({ cwd: " + JSON.stringify(s.dir) + ", name: 'a' });",
    "const iv = setInterval(() => { const x = T._T.get(a.id); if (x.sessionStarted && x.pid) { clearInterval(iv); process.stdout.write(JSON.stringify({ id: a.id, pid: x.pid }) + '\\n'); } }, 50);",
  ].join("\n"));
  const child = cp.spawn(process.execPath, [script], { env: s.env, stdio: ["ignore", "pipe", "inherit"] });
  let out = ""; child.stdout.on("data", (d) => { out += d; });
  const first = JSON.parse(await until(() => out.includes("\n") && out.split("\n")[0], 30000, "the older Byx"));
  await sleep(600); child.kill("SIGKILL"); await new Promise((r) => child.on("exit", r));
  assert.equal(fs.existsSync(path.join(tdir, first.id + ".browser.key.json")), false, "the older Byx made no key file");
  const { createLiveBrowser } = require("../v2/livebrowser"); const lb2 = createLiveBrowser({ slots: [], chromeDir: TEST_CHROME_DIR, log: () => {} });
  const T = s.open({ browserMcp: (id, file) => lb2.mcpFor(id, { url: "http://127.0.0.1:41002", file, script: "browser-mcp.js" }) });
  const r = await until(() => T._T.get(first.id).p && T._T.get(first.id), 15000, "re-attached"); assert.equal(r.pid, first.pid);
  assert.equal(r.browserRestart, true, "flagged: the chat must be restarted to use its browser");
  assert.equal(T.list().find((x) => x.id === first.id).browserRestart, true, "and the chat's info says so (the banner reads it)");
});

test("tmux: the cap recycles the terminal idle longest, and its whole session goes", { skip: SKIP, timeout: 90000 }, async (t) => {
  const s = setup(t, { BYX_MAX_TERMINALS: "2" });
  const T = s.open();
  const a = T.create({ cwd: s.dir, name: "a" }); await started(T, a.id);
  await sleep(100);
  const b = T.create({ cwd: s.dir, name: "b" }); await started(T, b.id);
  T._T.get(a.id).idleSince = Date.now() - 60000; T._T.get(b.id).idleSince = Date.now() - 1000;
  const aPid = T._T.get(a.id).pid;
  const c = T.create({ cwd: s.dir, name: "c" }); await started(T, c.id);
  await until(() => !alive(aPid), 10000, "a's agent to end");
  assert.equal(T._T.get(a.id).p, null); assert.equal(T.info(T._T.get(a.id)).closedIdle.why, "recycled");
  assert.ok(T._T.get(b.id).p); await until(() => s.agents().length === 2 && s.kids().length === 2, 10000, "two agents and two children");
  assert.deepEqual(s.sessions().sort(), ["byx-" + b.id, "byx-" + c.id].sort(), "a's tmux session is gone");
});

test("tmux: Stop leaves no process behind (the agent, its child and the session); an orphan session is listed and stopped the same way", { skip: SKIP, timeout: 90000 }, async (t) => {
  const s = setup(t);
  const T = s.open();
  const a = T.create({ cwd: s.dir, name: "a" }); await started(T, a.id);
  assert.equal(s.kids().length, 1);
  T.kill(a.id);
  await until(() => s.agents().length === 0 && s.kids().length === 0 && s.sessions().length === 0, 10000, "everything to end");
  // an orphan: a terminal removed while Byx was away (here: its row dropped from a second Byx's state)
  const b = T.create({ cwd: s.dir, name: "b" }); await started(T, b.id);
  T.detach(); await sleep(600);
  const state = path.join(s.dir, "terminals", "terminals.json"), rows = JSON.parse(fs.readFileSync(state, "utf8"));
  fs.writeFileSync(state, JSON.stringify(Array.isArray(rows) ? rows.filter((r) => r.id !== b.id) : { ...rows, terminals: (rows.terminals || []).filter((r) => r.id !== b.id) }));
  const T2 = s.open();
  await until(() => T2.orphans().length === 1, 5000, "the orphan");
  assert.equal(T2.orphans()[0].name, "byx-" + b.id);
  // a new chat never takes the orphan over: it gets an id of its own and an agent of its own
  const orphanPid = T2.orphans()[0].pid, c = T2.create({ cwd: s.dir, name: "c" }); await started(T2, c.id);
  assert.notEqual(c.id, b.id); assert.notEqual(T2._T.get(c.id).pid, orphanPid); assert.equal(s.agents().length, 2); assert.equal(T2.orphans().length, 1); T2.kill(c.id);
  assert.equal(T2.stopOrphan("byx-" + b.id), true);
  await until(() => s.agents().length === 0 && s.kids().length === 0 && s.sessions().length === 0, 10000, "the orphan to end");
});

test("tmux: with the macOS socket folder (<data>/tmux, TMUX_TMPDIR) every call reaches the same server; the folder is owner-only", { skip: SKIP, timeout: 30000 }, async (t) => {
  const { createTmux, socketPath } = require("../src/terminals/tmux.ts");
  const dir = shortTmp("byxs-"), sock = "byxtest" + process.pid + "s", env = { ...process.env }; delete env.TMUX_TMPDIR; delete env.TMUX;
  const lines = [], tx = createTmux({ bin: TMUX, dataDir: dir, socket: sock, env, log: (l) => lines.push(l), platform: "darwin" });
  t.after(() => { try { tx.run(["kill-server"]); } catch { /* gone */ } fs.rmSync(dir, { recursive: true, force: true }); });
  assert.equal(tx.socketDir, path.join(dir, "tmux")); assert.deepEqual(lines, []);
  assert.equal(fs.statSync(tx.socketDir).mode & 0o777, 0o700);
  tx.run(["new-session", "-d", "-s", "byx-t1", "-x", "80", "-y", "24", "--", "sleep", "30"]);
  assert.ok(fs.existsSync(socketPath(tx.socketDir, process.getuid(), sock)), "the socket is in <data>/tmux/tmux-<uid>/");
  assert.equal(fs.existsSync(path.join("/tmp", "tmux-" + process.getuid(), sock)), false, "and not in /tmp");
  assert.deepEqual(tx.list().map((p) => p.name), ["byx-t1"]); assert.ok(tx.alive("byx-t1"));
  tx.kill("byx-t1"); await until(() => !tx.alive("byx-t1"), 5000, "the session to end");
});

test("tmux: with no start time to compare, a Codex chat is still re-attached after its conversation id changed (Codex picks the id itself); a Claude Code chat with another id is an orphan", { skip: SKIP, timeout: 90000 }, async (t) => {
  const s = setup(t), codex = path.join(s.dir, "codex.cmd"); fs.copyFileSync(path.join(ROOT, "test", "fixtures", "tmux-agent.js"), codex); fs.chmodSync(codex, 0o755);      // (.cmd: never run just to ask for its flags, agents/codex.ts)
  const opts = { codexBin: codex, accountDir: (name) => (name === "codex" ? path.join(s.dir, "codex-home") : null) };
  const T = s.open(opts), a = T.create({ cwd: s.dir, name: "a" }), b = T.create({ cwd: s.dir, name: "b", account: "codex" });
  await started(T, a.id); await until(() => T._T.get(b.id).pid > 0 && s.sessions().length === 2, 15000, "the Codex chat to start");
  T.detach(); await sleep(600);
  // what a machine with no readable start time leaves: a lock without one. And both conversations have another id by now.
  const data = path.join(s.dir, "terminals"), state = path.join(data, "terminals.json"), rows = JSON.parse(fs.readFileSync(state, "utf8")), list = Array.isArray(rows) ? rows : rows.terminals;
  for (const id of [a.id, b.id]) { const f = path.join(data, id + ".tmux.lock"), l = JSON.parse(fs.readFileSync(f, "utf8")); assert.ok(l.sid, "the lock names the conversation it was written for"); fs.writeFileSync(f, JSON.stringify({ ...l, procStart: null })); }
  for (const row of list) row.sid = row.id === a.id ? "11111111-1111-4111-8111-111111111111" : "22222222-2222-4222-8222-222222222222";
  fs.writeFileSync(state, JSON.stringify(rows));
  const T2 = s.open(opts);
  assert.ok(T2._T.get(b.id).p, "the Codex chat is re-attached: its id is not what its lock is compared with");
  assert.ok(!T2._T.get(a.id).p, "the Claude Code chat is not"); assert.deepEqual(T2.orphans().map((o) => o.name), ["byx-" + a.id]);
  assert.equal(T2.stopOrphan("byx-" + a.id), true); T2.kill(b.id);
  await until(() => s.agents().length === 0 && s.sessions().length === 0, 10000, "everything to end");
});
