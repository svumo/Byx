"use strict";
// The cap on running terminals (BYX_MAX_TERMINALS) and idle closing (BYX_IDLE_CLOSE_MIN): src/terminals/capacity.ts with a fake clock, and the core with a fake pty.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const CAP = require("../src/terminals/capacity.ts");
const { createTerminals } = require("../terminals");

const term = (id, o = {}) => ({ id, name: id, p: {}, killed: false, status: "idle", sessionStarted: true, needsInput: null, permReq: null, changing: false, typing: 0, idleSince: 1000, lastInputAt: 0, viewedAt: 0, viewers: 0, ...o });
const never = () => false;

test("readLimits: 4 terminals and 30 minutes by default; the variables and the options; nonsense is ignored", () => {
  assert.deepEqual(CAP.readLimits({}), { max: 4, idleCloseMs: 30 * 60000 });
  assert.deepEqual(CAP.readLimits({ BYX_MAX_TERMINALS: "2", BYX_IDLE_CLOSE_MIN: "0" }), { max: 2, idleCloseMs: 0 }, "0 turns idle closing off");
  assert.deepEqual(CAP.readLimits({ BYX_MAX_TERMINALS: "lots", BYX_IDLE_CLOSE_MIN: "-5" }), { max: 4, idleCloseMs: 30 * 60000 });
  assert.equal(CAP.readLimits({ BYX_MAX_TERMINALS: "0" }).max, 4, "at least one"); assert.equal(CAP.readLimits({ BYX_MAX_TERMINALS: "9999" }).max, 64);
  assert.deepEqual(CAP.readLimits({ BYX_MAX_TERMINALS: "2" }, { max: 3, idleCloseMin: 1 }), { max: 3, idleCloseMs: 60000 }, "an option wins");
});

test("keepReason: busy, starting, waiting on you and queued input are never closed; a plain idle one may be", () => {
  const q = new Set(["tq"]), queued = (id) => q.has(id);
  assert.equal(CAP.keepReason(term("a"), queued), null);
  assert.equal(CAP.keepReason(term("a", { status: "busy" }), queued), "busy");
  assert.equal(CAP.keepReason(term("a", { status: "starting" }), queued), "starting");
  assert.equal(CAP.keepReason(term("a", { sessionStarted: false }), queued), "starting");
  assert.equal(CAP.keepReason(term("a", { needsInput: { message: "x" } }), queued), "waiting on you");
  assert.equal(CAP.keepReason(term("a", { permReq: { id: "r" } }), queued), "waiting on you");
  assert.equal(CAP.keepReason(term("a", { changing: true }), queued), "has a message queued");
  assert.equal(CAP.keepReason(term("a", { typing: 1 }), queued), "has a message queued");
  assert.equal(CAP.keepReason(term("tq"), queued), "has a message queued");
  assert.equal(CAP.keepReason(term("a", { p: null }), queued), "not running");
  assert.equal(CAP.keepReason(term("a", { killed: true }), queued), "not running");
});

test("pickRecycle: the one idle longest among those that may give way; none when every one must stay", () => {
  const list = [term("t1", { idleSince: 500, status: "busy" }), term("t2", { idleSince: 900 }), term("t3", { idleSince: 700 }), term("t4", { idleSince: 100, needsInput: { m: 1 } })];
  assert.equal(CAP.pickRecycle(list, never).id, "t3", "t1 is busy and t4 waits on you, so t3 (idle since 700) goes");
  assert.equal(CAP.pickRecycle(list, (id) => id === "t3").id, "t2", "queued input keeps t3");
  assert.equal(CAP.pickRecycle([term("a", { status: "busy" }), term("b", { status: "starting" })], never), null);
});

test("idleToClose: idle past the limit, not viewed in the last 5 minutes, by the same rules; off at 0", () => {
  const now = 100 * 60000, min = 60000;
  const list = [term("old", { idleSince: now - 31 * min }), term("fresh", { idleSince: now - 10 * min }), term("seen", { idleSince: now - 40 * min, viewedAt: now - 4 * min }),
    term("open", { idleSince: now - 40 * min, viewers: 1 }), term("typed", { idleSince: now - 40 * min, lastInputAt: now - 2 * min }), term("busy", { idleSince: now - 40 * min, status: "busy" }),
    term("seenLongAgo", { idleSince: now - 40 * min, viewedAt: now - 6 * min })];
  assert.deepEqual(CAP.idleToClose(list, { now, idleCloseMs: 30 * min, queued: never }).map((t) => t.id), ["old", "seenLongAgo"]);
  assert.deepEqual(CAP.idleToClose(list, { now, idleCloseMs: 0, queued: never }), []);
  assert.ok(CAP.recentlyViewed(term("x", { viewedAt: now - CAP.VIEWED_MS + 1 }), now)); assert.ok(!CAP.recentlyViewed(term("x", { viewedAt: now - CAP.VIEWED_MS }), now));
});

test("fullMessage: still says 'too many running terminals', with the numbers", () => {
  assert.match(CAP.fullMessage(4, 4), /^too many running terminals: 4 of 4 running/);
  assert.match(CAP.fullMessage(4, 4), /busy, waiting on you, starting or has a message queued/);
});

// ---- the core, with a fake pty (no real process) and a fake claude
function fakePty() {
  let pid = 4000; const spawned = [];
  return { spawned, spawn(file, args) { const ex = [], p = { pid: ++pid, args, killed: false, onData() {}, onExit(cb) { ex.push(cb); }, write() {}, resize() {}, kill() { p.killed = true; for (const f of ex) f({ exitCode: 0 }); } }; spawned.push(p); return p; } };
}
function core(t, o = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-cap-")); t.after(() => { try { T.stop(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });
  const bin = path.join(dir, process.platform === "win32" ? "claude.exe" : "claude"); fs.writeFileSync(bin, "");
  const audits = [], pty = fakePty();
  const T = createTerminals({ dataDir: dir, env: { ...process.env, BYX_CLAUDE_BIN: bin, BYX_TMUX: "0" }, log: () => {}, pty, claudeBin: bin, audit: (e) => audits.push(e), maxTerminals: 2, idleCloseMin: 0, ...o });
  return { T, pty, audits, dir };
}
const ready = (T, id, o = {}) => { const t = T._T.get(id); Object.assign(t, { status: "idle", sessionStarted: true, idleSince: 1000, ...o }); return t; };

test("the cap: a third terminal recycles the one idle longest (closed (idle), an audit line), or is refused when none may go", async (t) => {
  const { T, pty, audits, dir } = core(t);
  const a = T.create({ cwd: dir, name: "a" }), b = T.create({ cwd: dir, name: "b" });
  ready(T, a.id, { idleSince: 2000 }); ready(T, b.id, { idleSince: 1000 });
  assert.deepEqual(T.capacity(), { running: 2, max: 2, tmux: false });
  const c = T.create({ cwd: dir, name: "c" });
  assert.equal(T._T.get(b.id).p, null, "b (idle longest) was closed"); assert.ok(T._T.get(a.id).p, "a runs on"); assert.ok(T._T.get(c.id).p);
  assert.deepEqual(T.info(T._T.get(b.id)).closedIdle.why, "recycled"); assert.equal(T.info(T._T.get(a.id)).closedIdle, undefined);
  assert.equal(audits.length, 1); assert.equal(audits[0].kind, "terminal"); assert.match(audits[0].what, new RegExp("Closed terminal " + b.id + " \\(b\\).*to make room for a new chat \\(2 may run at once\\)"));
  assert.deepEqual(T.capacity(), { running: 2, max: 2, tmux: false });
  // now a is busy and c is still starting: nothing may give way
  ready(T, a.id, { status: "busy" });
  assert.throws(() => T.create({ cwd: dir, name: "d" }), (e) => /too many running terminals: 2 of 2 running/.test(e.message) && e.code === "at_capacity");
  // queued input keeps a terminal too
  ready(T, a.id); ready(T, c.id); T.setQueued(() => true);
  assert.throws(() => T.resume(b.id), /too many running terminals/);
  T.setQueued(() => false); T.resume(b.id);
  assert.ok(T._T.get(b.id).p, "resumed"); assert.equal(T.info(T._T.get(b.id)).closedIdle, undefined, "the note goes once it runs again");
  assert.equal(pty.spawned.length, 4);
});

test("idle closing: a terminal idle past BYX_IDLE_CLOSE_MIN closes on the tick, unless it was viewed in the last 5 minutes", async (t) => {
  const { T, audits, dir } = core(t, { idleCloseMin: 1, maxTerminals: 4, pollMs: 20 });
  const a = T.create({ cwd: dir, name: "a" }), b = T.create({ cwd: dir, name: "b" }), c = T.create({ cwd: dir, name: "c" });
  const long = Date.now() - 2 * 60000;
  ready(T, a.id, { idleSince: long }); ready(T, b.id, { idleSince: long }); ready(T, c.id, { idleSince: Date.now() });
  T.viewed(b.id);
  for (let i = 0; i < 50 && T._T.get(a.id).p; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(T._T.get(a.id).p, null, "a closed"); assert.equal(T.info(T._T.get(a.id)).closedIdle.why, "idle");
  assert.ok(T._T.get(b.id).p, "b was viewed a moment ago"); assert.ok(T._T.get(c.id).p, "c is not idle long enough");
  assert.equal(audits.length, 1); assert.match(audits[0].what, new RegExp("Closed terminal " + a.id + " \\(a\\) after 2 minutes idle\\. Resume it to continue"));
  // a raw Terminal tab open counts as viewing while it stays open
  const detach = T.attach(c.id, () => {}); ready(T, c.id, { idleSince: long });
  const tt = T._T.get(c.id); tt.viewedAt = 0;
  assert.equal(tt.viewers, 1); assert.deepEqual(CAP.idleToClose([tt], { now: Date.now(), idleCloseMs: 60000, queued: never }), [], "open in a Terminal tab");
  detach(); assert.equal(tt.viewers, 0); assert.ok(CAP.recentlyViewed(tt, Date.now()), "and for 5 minutes after it closes");
  detach(); assert.equal(tt.viewers, 0, "a second detach does not count twice");
});

test("the page: capacityText says 'N of M running'; closedIdleText labels only a stopped row Byx closed", async () => {
  const { pathToFileURL } = require("node:url");
  const F = await import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "fleet.js")).href);
  assert.equal(F.capacityText({ running: 2, max: 4 }), "2 of 4 running"); assert.equal(F.capacityText(null), ""); assert.equal(F.capacityText({ running: 1 }), "");
  assert.equal(F.closedIdleText({ live: false, closedIdle: { why: "idle", at: 1 } }), "closed (idle), resume to continue");
  assert.match(F.closedIdleText({ live: false, closedIdle: { why: "recycled", at: 1 } }), /resume to continue$/);
  assert.equal(F.closedIdleText({ live: true, closedIdle: { why: "idle", at: 1 } }), ""); assert.equal(F.closedIdleText({ live: false }), "");
  assert.equal(F.buildAgents({ terminals: [{ id: "t1", cwd: "/p", live: false, status: "stopped", closedIdle: { why: "idle", at: 1 } }] })[0].closedNote, "closed (idle), resume to continue");
});
