// terminals.js and a conversation open in a Claude Code terminal outside pi-web: pi-web never starts a second process on it, whichever way the start comes.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { createTerminals } = require("../terminals");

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

test("a stopped terminal whose conversation is open outside pi-web is marked, and every resume is refused", () => {
  const { m, cwd, pty, out } = make();
  const t = m.create({ cwd, name: "a" }); m.kill(t.id); assert.equal(t.status, "stopped");
  assert.equal(m.info(t).outside, null, "nothing outside: not marked");
  open(out, t.sid, 777, "personal");
  const x = m.info(t).outside; assert.deepEqual(x, { pid: 777, account: "personal", since: 1700000000000 });
  const spawnedBefore = pty.spawned.length;
  assert.throws(() => m.resume(t.id), (e) => e.code === "running_outside" && e.noRetry === true && /outside pi-web/.test(e.message) && /777/.test(e.message));
  assert.throws(() => m.resume(t.id, { fresh: true }), (e) => e.code === "running_outside", "starting the same session id again is refused too");
  assert.equal(pty.spawned.length, spawnedBefore, "no process was started"); assert.equal(t.status, "stopped", "the row is untouched");
  assert.equal(out.asked.at(-1) && out.asked.at(-1).fresh, true, "the guard reads the session files fresh, not from the cache");
});

test("when the outside session closes, the same terminal resumes normally", () => {
  const { m, cwd, pty, out } = make();
  const t = m.create({ cwd, name: "a" }); m.kill(t.id); open(out, t.sid);
  assert.throws(() => m.resume(t.id), /outside pi-web/);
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

test("a terminal pi-web is running is never marked as outside, even if the session files list it", () => {
  const { m, cwd, out } = make(); const t = m.create({ cwd, name: "mine" });
  open(out, t.sid, t.pid); assert.equal(m.info(t).outside, null); assert.equal(m.info(t).live, true);
  const own = m.liveOwn(); assert.ok(own.sids.has(t.sid)); assert.ok(own.pids.has(t.p.pid));
});

test("outside() lists only sessions with no row here, so each conversation shows once", () => {
  const { m, cwd, out } = make(); const t = m.create({ cwd, name: "known" }); m.kill(t.id);
  open(out, t.sid, 1); open(out, U(8), 2, "spare");
  assert.deepEqual(m.outside().map((x) => x.sid), [U(8)]);
  assert.equal(m.info(t).outside.pid, 1, "the known conversation is reported on its row");
  assert.deepEqual(createTerminals({ pty: fakePty(), claudeBin: "x", dataDir: tmp("to2-"), env: { PATH: "x", USERPROFILE: "x" } }).outside(), [], "no detector, nothing outside");
});

test("the list the console reads carries the marker too", () => {
  const { m, cwd, out } = make(); const t = m.create({ cwd, name: "a" }); m.kill(t.id); open(out, t.sid);
  assert.equal(m.list().find((x) => x.id === t.id).outside.pid, 777);
});
