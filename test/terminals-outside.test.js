// terminals.js and a conversation open in a Claude Code terminal outside Byx: Byx never starts a second process on it, whichever way the start comes.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { spawn } = require("child_process");
const { createTerminals } = require("../server/terminals");
const { createOutside } = require("../server/outside-sessions");

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const U = (n) => String(n).padStart(8, "0") + "-0000-4000-8000-000000000000";
function fakePty() {
  const spawned = [];
  return { spawned, spawn(file, args, opts) { const h = { file, args, opts }; h.p = { pid: 4000 + spawned.length, onData() {}, onExit: (cb) => (h.exit = cb), resize() {}, write() {}, kill: () => { if (h.exit) h.exit({ exitCode: 0 }); } }; spawned.push(h); return h.p; } };
}
// A detector whose answer the test controls; it records how it was asked.
function stub() { const s = { running: new Map(), asked: [], get(sid, opts) { s.asked.push(opts || null); return s.running.get(String(sid).toLowerCase()) || null; }, list() { return [...s.running.values()]; } }; return s; }
function make() {
  const dir = tmp("to-"), cwd = tmp("to-cwd-"), pty = fakePty(), out = stub();
  const m = createTerminals({ pty, claudeBin: "C:\\fake\\claude.exe", dataDir: dir, hookScript: "C:\\x\\terminal-hook.js", nodeBin: "C:\\node\\node.exe", env: { PATH: "x", USERPROFILE: dir }, outside: out });
  return { m, dir, cwd, pty, out };
}
const open = (out, sid, pid = 777, account = "work") => out.running.set(sid, { sid, pid, account, cwd: "C:\\proj", name: "outside", startedAt: 1700000000000 });

test("a stopped terminal whose conversation is open outside Byx is marked, and every resume is refused", () => {
  const { m, cwd, pty, out } = make();
  const t = m.create({ cwd, name: "a" }); m.kill(t.id); assert.equal(t.status, "stopped");
  assert.equal(m.info(t).outside, null, "nothing outside: not marked");
  open(out, t.sid, 777, "spare");
  const x = m.info(t).outside; assert.deepEqual(x, { pid: 777, account: "spare", since: 1700000000000 });
  const spawnedBefore = pty.spawned.length;
  assert.throws(() => m.resume(t.id), (e) => e.code === "running_outside" && e.noRetry === true && /outside byx/i.test(e.message) && /777/.test(e.message));
  assert.throws(() => m.resume(t.id, { fresh: true }), (e) => e.code === "running_outside", "starting the same session id again is refused too");
  assert.equal(pty.spawned.length, spawnedBefore, "no process was started"); assert.equal(t.status, "stopped", "the row is untouched");
  assert.equal(out.asked.at(-1) && out.asked.at(-1).fresh, true, "the guard reads the session files fresh, not from the cache");
});

test("when the outside session closes, the same terminal resumes normally", () => {
  const { m, cwd, pty, out } = make();
  const t = m.create({ cwd, name: "a" }); m.kill(t.id); open(out, t.sid);
  assert.throws(() => m.resume(t.id), /outside byx/i);
  out.running.clear();
  assert.equal(m.info(t).outside, null); m.resume(t.id);
  assert.equal(pty.spawned.length, 2); assert.equal(pty.spawned[1].args[0], "--resume"); assert.equal(pty.spawned[1].args[1], t.sid);
});

test("an account move or swap into a conversation that is open outside is refused, and leaves no half-made terminal behind", () => {
  const { m, cwd, out } = make(), s = U(5); open(out, s);
  assert.throws(() => m.create({ cwd, name: "swap", resumeSid: s }), (e) => e.code === "running_outside");
  assert.equal(m.list().length, 0, "the failed create left nothing in the list");
  out.running.clear(); const t = m.create({ cwd, name: "swap", resumeSid: s }); assert.equal(t.sid, s); assert.ok(t.p);
});

test("a terminal Byx is running is never marked as outside, even if the session files list it", () => {
  const { m, cwd, out } = make(); const t = m.create({ cwd, name: "mine" });
  open(out, t.sid, t.pid); assert.equal(m.info(t).outside, null); assert.equal(m.info(t).live, true);
  const own = m.liveOwn(); assert.ok(own.sids.has(t.sid)); assert.ok(own.pids.has(t.p.pid));
});

test("outside() lists only sessions with no row here, so each conversation shows once", () => {
  const { m, cwd, out } = make(); const t = m.create({ cwd, name: "known" }); m.kill(t.id);
  open(out, t.sid, 1); open(out, U(8), 2, "default");
  assert.deepEqual(m.outside().map((x) => x.sid), [U(8)]);
  assert.equal(m.info(t).outside.pid, 1, "the known conversation is reported on its row");
  assert.deepEqual(createTerminals({ pty: fakePty(), claudeBin: "x", dataDir: tmp("to2-"), env: { PATH: "x", USERPROFILE: "x" } }).outside(), [], "no detector, nothing outside");
});

test("the list the console reads carries the marker too", () => {
  const { m, cwd, out } = make(); const t = m.create({ cwd, name: "a" }); m.kill(t.id); open(out, t.sid);
  assert.equal(m.list().find((x) => x.id === t.id).outside.pid, 777);
});

// ---- closeOutside: Stop for a session running outside Byx. Real outside-sessions.js over real session files, a throwaway node child standing in for claude, and the real closer.
const FT = "133000000000000000";                                   // a process creation time (FILETIME) written in the session file
const FT_OTHER = "133000000000000000".replace(/^1330/, "1331");      // a different one: hours apart, far beyond the 2 s tolerance
function spawnChild() { return spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true }); }
const exited = (c) => (c.exitCode !== null || c.signalCode !== null ? Promise.resolve() : new Promise((r) => c.once("exit", r)));
function realOutside(actual) {
  const cfg = tmp("co-cfg-"), dir = tmp("co-"), cwd = tmp("co-cwd-"), pty = fakePty();
  const startTime = { sync: () => actual, async: async () => actual };       // what the live process's creation time reads as
  let m; const out = createOutside({ profiles: [{ account: "", dir: cfg }], startTime, ttlMs: 0, ownPids: () => m.liveOwn().pids, ownSids: () => m.liveOwn().sids });      // wired like server.js
  m = createTerminals({ pty, claudeBin: "C:\\fake\\claude.exe", dataDir: dir, hookScript: "C:\\x\\terminal-hook.js", nodeBin: "C:\\node\\node.exe", env: { PATH: "x", USERPROFILE: dir }, outside: out, takeOverPollMs: 20 });
  const write = (pid, sid, procStart = FT) => { fs.mkdirSync(path.join(cfg, "sessions"), { recursive: true }); fs.writeFileSync(path.join(cfg, "sessions", pid + ".json"), JSON.stringify({ pid, sessionId: sid, cwd, startedAt: 1700000000000, kind: "interactive", entrypoint: "cli", name: "ordinary terminal", procStart })); };
  return { m, cfg, cwd, pty, write };
}

test("closeOutside closes the process outside-sessions.js reports for that conversation, once its creation time is verified", async (t) => {
  const { m, write } = realOutside(FT), child = spawnChild(); t.after(() => { try { child.kill(); } catch {} });
  const bystander = spawnChild(); t.after(() => { try { bystander.kill(); } catch {} });
  write(child.pid, U(21)); write(bystander.pid, U(22));
  assert.equal(m.outside().length, 2);
  const r = await m.closeOutside({ sid: U(21).toUpperCase() });          // case does not matter, like the HTTP route
  assert.equal(r.sid, U(21)); assert.equal(r.pid, child.pid); assert.equal(r.account, "");
  await exited(child); assert.notEqual(child.exitCode === null && child.signalCode === null, true, "the child is gone");
  assert.equal(bystander.exitCode, null); assert.equal(bystander.signalCode, null, "another outside session is untouched");
  assert.deepEqual(m.outside().map((x) => x.sid), [U(22)]);
});

test("closeOutside refuses a pid whose creation time does not match the session file (a reused pid), and kills nothing", async (t) => {
  const { m, write } = realOutside(FT_OTHER), child = spawnChild(); t.after(() => { try { child.kill(); } catch {} });
  write(child.pid, U(23), FT);
  await assert.rejects(m.closeOutside({ sid: U(23) }), (e) => e.code === "not_outside" && e.noRetry === true);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(child.exitCode, null); assert.equal(child.signalCode, null, "the process that now owns the pid is alive");
});

test("closeOutside refuses an unknown or malformed conversation id, a conversation Byx runs itself, and with no detector", async (t) => {
  const { m, cwd, write } = realOutside(FT), child = spawnChild(), spare = spawnChild(); t.after(() => { try { child.kill(); spare.kill(); } catch {} });
  write(child.pid, U(24));
  await assert.rejects(m.closeOutside({ sid: U(25) }), (e) => e.code === "not_outside");
  for (const bad of [undefined, "", "nope", String(child.pid), "../../x"]) await assert.rejects(m.closeOutside({ sid: bad }), (e) => e.code === "bad_sid", String(bad));
  const own = m.create({ cwd, name: "mine" });                           // a session Byx runs: it can never be closed as "outside", even if a session file names it
  write(spare.pid, own.sid);
  await assert.rejects(m.closeOutside({ sid: own.sid }), (e) => e.code === "not_outside");
  await assert.rejects(createTerminals({ pty: fakePty(), claudeBin: "x", dataDir: tmp("co2-"), env: { PATH: "x", USERPROFILE: "x" } }).closeOutside({ sid: U(24) }), (e) => e.code === "not_outside");
  assert.equal(child.exitCode, null); assert.equal(spare.exitCode, null); assert.equal(child.signalCode, null); assert.equal(spare.signalCode, null, "nothing was closed");
});

test("closeOutside reports running_outside when the process will not close", async () => {
  const s = U(26), dir = tmp("co3-"), out = stub(); open(out, s, 4242);
  const stuck = createTerminals({ pty: fakePty(), claudeBin: "x", dataDir: dir, env: { PATH: "x", USERPROFILE: dir }, outside: out, killOutside: async () => true, takeOverPollMs: 1 });
  await assert.rejects(stuck.closeOutside({ sid: s }), (e) => e.code === "running_outside" && e.pid === 4242);
});

test("takeOver still closes the outside process and resumes the conversation here (through closeOutside)", async (t) => {
  const { m, write, pty, cwd } = realOutside(FT), child = spawnChild(); t.after(() => { try { child.kill(); } catch {} });
  write(child.pid, U(27));
  const row = await m.takeOver({ sid: U(27) });
  await exited(child);
  assert.equal(row.sid, U(27)); assert.equal(row.cwd, path.resolve(cwd));
  const args = pty.spawned.at(-1).args; assert.ok(args.includes("--resume") && args.includes(U(27)), args.join(" "));
});

test("a chat created with auto: true (the Server's own background work) says so in its info, and keeps it after a restart", async () => {
  const { m, dir, cwd } = make();
  const bg = m.create({ cwd, name: "bg", auto: true }), mine = m.create({ cwd, name: "mine" });
  assert.equal(m.info(bg).auto, true); assert.equal(m.info(mine).auto, false);
  m.kill(bg.id); m.kill(mine.id);
  const state = () => { try { return fs.readdirSync(dir, { recursive: true }).map((f) => path.join(dir, String(f))).filter((f) => f.endsWith("terminals.json")).map((f) => fs.readFileSync(f, "utf8")).join(""); } catch { return ""; } };
  for (let i = 0; i < 100 && !(state().includes('"auto": true') && state().includes('"mine"')); i++) await new Promise((r) => setTimeout(r, 30));
  const again = createTerminals({ pty: fakePty(), claudeBin: "C:\\fake\\claude.exe", dataDir: dir, hookScript: "C:\\x\\terminal-hook.js", nodeBin: "C:\\node\\node.exe", env: { PATH: "x", USERPROFILE: dir }, outside: stub() });
  assert.equal(again.info(again.get(bg.id)).auto, true, "kept across a restart");
  assert.equal(again.info(again.get(mine.id)).auto, false);
});
