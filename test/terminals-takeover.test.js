// Take over a conversation open in a Claude Code terminal outside pi-web: the outside process is closed (only the one the detector reports, read fresh), then the
// conversation continues in pi-web with --resume. Nothing else is ever killed.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { createTerminals } = require("../terminals");

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const SID = "11111111-2222-4333-8444-555555555555";
function fakePty() {
  const spawned = [];
  return { spawned, spawn(file, args, opts) { const h = { file, args, opts }; h.p = { pid: 4000 + spawned.length, onData() {}, onExit: (cb) => (h.exit = cb), resize() {}, write() {}, kill: () => { if (h.exit) h.exit({ exitCode: 0 }); } }; spawned.push(h); return h.p; } };
}
function stub() { const s = { running: new Map(), asked: [], get(sid, opts) { s.asked.push(opts || null); return s.running.get(String(sid).toLowerCase()) || null; }, list() { return [...s.running.values()]; } }; return s; }
function make(over = {}) {
  const dir = tmp("tk-"), cwd = tmp("tk-cwd-"), pty = fakePty(), out = stub(), killed = [];
  const killOutside = over.killOutside || (async (pid) => { killed.push(pid); if (!over.stays) out.running.clear(); return true; });
  const m = createTerminals({ pty, claudeBin: "C:\\fake\\claude.exe", dataDir: dir, hookScript: "C:\\x\\terminal-hook.js", nodeBin: "C:\\node\\node.exe", env: { PATH: "x", USERPROFILE: dir }, outside: out, killOutside, takeOverPollMs: 1 });
  return { m, dir, cwd, pty, out, killed };
}
const open = (out, sid, cwd, pid = 777, account = "") => out.running.set(sid, { sid, pid, account, cwd, name: "my work", startedAt: 1700000000000 });

test("takeOver of a terminal row: the outside process is closed, then the same conversation resumes here", async () => {
  const { m, cwd, pty, out, killed } = make();
  const t = m.create({ cwd, name: "a" }); m.kill(t.id); const before = pty.spawned.length;
  open(out, t.sid, cwd, 777);
  const r = await m.takeOver({ id: t.id });
  assert.deepEqual(killed, [777]); assert.equal(r.id, t.id); assert.equal(pty.spawned.length, before + 1, "one new process");
  const args = pty.spawned.at(-1).args; assert.ok(args.includes("--resume") && args.includes(t.sid), "it resumes the same conversation: " + args.join(" "));
  assert.equal(out.asked[0] && out.asked[0].fresh, true, "the session files are read fresh before anything is closed");
});

test("takeOver of an outside session that has no row: a new row resumes it in its folder and account", async () => {
  const { m, cwd, pty, out, killed } = make();
  open(out, SID, cwd, 888, "");
  const t = await m.takeOver({ sid: SID });
  assert.deepEqual(killed, [888]); assert.equal(t.sid, SID); assert.equal(t.cwd, path.resolve(cwd)); assert.equal(t.name, "my work");
  const args = pty.spawned.at(-1).args; assert.ok(args.includes("--resume") && args.includes(SID));
});

test("takeOver refuses without killing anything: not open outside any more, already running here, a bad id, or the process will not close", async () => {
  const a = make();
  await assert.rejects(a.m.takeOver({ sid: SID }), /not open outside/); assert.deepEqual(a.killed, []);
  await assert.rejects(a.m.takeOver({ sid: "nope" }), /no conversation/); await assert.rejects(a.m.takeOver({ id: "t99" }), /no such terminal/); assert.deepEqual(a.killed, []);
  const live = a.m.create({ cwd: a.cwd, name: "live" }); open(a.out, live.sid, a.cwd);
  await assert.rejects(a.m.takeOver({ id: live.id }), /already running in pi-web/); assert.deepEqual(a.killed, [], "a conversation we run ourselves is never 'taken over'");
  const b = make({ stays: true }); open(b.out, SID, b.cwd, 999);
  await assert.rejects(b.m.takeOver({ sid: SID }), (e) => e.code === "running_outside" && /999/.test(e.message)); assert.equal(b.pty.spawned.length, 0, "nothing started while the other process is still there");
});
