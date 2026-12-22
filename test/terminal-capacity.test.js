"use strict";
// The cap on running terminals (BYX_MAX_TERMINALS) and idle closing (BYX_IDLE_CLOSE_MIN): src/terminals/capacity.ts with a fake clock, and the core with a fake pty.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const CAP = require("../src/terminals/capacity.ts");
const { createTerminals } = require("../server/terminals");

const term = (id, o = {}) => ({ id, name: id, p: {}, killed: false, status: "idle", sessionStarted: true, needsInput: null, permReq: null, changing: false, typing: 0, idleSince: 1000, lastInputAt: 0, viewedAt: 0, viewers: 0, ...o });
const never = () => false;

test("readLimits: 4 terminals and 30 minutes by default; the variables and the options; nonsense is ignored", () => {
  assert.deepEqual(CAP.readLimits({}), { max: 4, idleCloseMs: 30 * 60000 });
  assert.deepEqual(CAP.readLimits({ BYX_MAX_TERMINALS: "2", BYX_IDLE_CLOSE_MIN: "0" }), { max: 2, idleCloseMs: 0 }, "0 turns idle closing off");
  assert.deepEqual(CAP.readLimits({ BYX_MAX_TERMINALS: "lots", BYX_IDLE_CLOSE_MIN: "-5" }), { max: 4, idleCloseMs: 30 * 60000 });
  assert.equal(CAP.readLimits({ BYX_MAX_TERMINALS: "0" }).max, 4, "at least one"); assert.equal(CAP.readLimits({ BYX_MAX_TERMINALS: "9999" }).max, 64);
  assert.deepEqual(CAP.readLimits({ BYX_MAX_TERMINALS: "2" }, { max: 3, idleCloseMin: 1 }), { max: 3, idleCloseMs: 60000 }, "an option wins");
});

test("background agents: a fresh write under the session's subagents folder keeps an idle terminal, and the idle clock starts from the newest write", () => {
  const q = never, now = 10 * 60000;
  assert.equal(CAP.keepReason(term("a", { bgActiveAt: now - 60000 }), q, now), "background agents running");
  assert.equal(CAP.keepReason(term("a", { bgActiveAt: now - CAP.BG_FRESH_MS - 1 }), q, now), null, "an old write no longer holds it");
  assert.equal(CAP.idleSince(term("a", { idleSince: 1000, bgActiveAt: 5000 })), 5000);
  const idle = 30 * 60000;
  assert.deepEqual(CAP.idleToClose([term("a", { idleSince: 0, bgActiveAt: idle - 60000 })], { now: idle + 1000, idleCloseMs: idle, queued: q }).map((t) => t.id), [], "idle 30 min by its turn, but its agents wrote a minute ago");
  assert.deepEqual(CAP.idleToClose([term("a", { idleSince: 0, bgActiveAt: 1000 })], { now: idle + 2000, idleCloseMs: idle, queued: q }).map((t) => t.id), ["a"], "agents done 30 min ago");
  assert.equal(CAP.pickRecycle([term("a", { bgActiveAt: Date.now() }), term("b")], q).id, "b", "a terminal with working agents is not recycled");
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

test("idle closing: a terminal whose background agents are still writing under <session>/subagents is not closed on the tick", async (t) => {
  const { T, audits, dir } = core(t, { idleCloseMin: 1, maxTerminals: 4, pollMs: 20 });
  const a = T.create({ cwd: dir, name: "a" }), b = T.create({ cwd: dir, name: "b" });
  const long = Date.now() - 2 * 60000, tr = path.join(dir, "sess-a.jsonl"), sub = path.join(dir, "sess-a", "subagents", "workflows", "wf_1");
  fs.writeFileSync(tr, ""); fs.mkdirSync(sub, { recursive: true }); fs.writeFileSync(path.join(sub, "agent-1.jsonl"), "{}\n");
  ready(T, a.id, { idleSince: long, transcript: tr }); ready(T, b.id, { idleSince: long, transcript: path.join(dir, "sess-b.jsonl") });
  for (let i = 0; i < 50 && T._T.get(b.id).p; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(T._T.get(b.id).p, null, "b (no background agents) closed");
  assert.ok(T._T.get(a.id).p, "a runs on: its workflow agent wrote a moment ago");
  assert.ok(T._T.get(a.id).bgActiveAt > long, "bgActiveAt read from the subagents folder");
  assert.equal(audits.length, 1);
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

// ---- the memory watchdog (BYX_WATCHDOG_RSS_MAX, BYX_WATCHDOG_TOTAL_RSS_MAX, the kernel's pressure level)
const G = 1024 ** 3, M = 1024 ** 2;

test("parseSize and readMemLimits: sizes, percentages and off; on macOS 3G per terminal on the server profile only and 85% together; off on Linux unless set", () => {
  const mem = 16 * G, mac = (o) => ({ totalmem: mem, platform: "darwin", ...o }), lin = (o) => ({ totalmem: mem, platform: "linux", ...o });
  assert.equal(CAP.parseSize("3G", mem), 3 * G); assert.equal(CAP.parseSize("512m", mem), 512 * M); assert.equal(CAP.parseSize("1.5GB", mem), 1.5 * G); assert.equal(CAP.parseSize("2GiB", mem), 2 * G);
  assert.equal(CAP.parseSize("1048576", mem), M); assert.equal(CAP.parseSize("50%", mem), 8 * G);
  for (const off of ["0", "off", "OFF", "infinity"]) assert.equal(CAP.parseSize(off, mem), 0, off);
  for (const bad of ["", null, "lots", "-1G", "0%", "101%", "3 G", "1e9", "3X"]) assert.equal(CAP.parseSize(bad, mem), null, String(bad));
  assert.deepEqual(CAP.readMemLimits({}, mac({ server: true })), { perTerminal: 3 * G, total: Math.floor(mem * 0.85) });
  assert.deepEqual(CAP.readMemLimits({}, mac({ server: false })), { perTerminal: 0, total: Math.floor(mem * 0.85) }, "the desktop profile: no per-terminal limit by default");
  assert.deepEqual(CAP.readMemLimits({ BYX_WATCHDOG_RSS_MAX: "1G", BYX_WATCHDOG_TOTAL_RSS_MAX: "6G" }, mac({ server: false })), { perTerminal: G, total: 6 * G });
  assert.deepEqual(CAP.readMemLimits({ BYX_WATCHDOG_RSS_MAX: "off", BYX_WATCHDOG_TOTAL_RSS_MAX: "0" }, mac({ server: true })), { perTerminal: 0, total: 0 });
  assert.deepEqual(CAP.readMemLimits({ BYX_WATCHDOG_RSS_MAX: "nonsense" }, mac({ server: true })).perTerminal, 3 * G, "nonsense: the default");
  assert.deepEqual(CAP.readMemLimits({}, lin({ server: true })), { perTerminal: 0, total: 0 }, "Linux outside the slice: off unless set");
  assert.deepEqual(CAP.readMemLimits({ BYX_WATCHDOG_RSS_MAX: "2G" }, lin({ server: false })), { perTerminal: 2 * G, total: 0 }, "Linux with BYX_TMUX=0 or the desktop profile: on when set");
});

test("the watchdog and the systemd limits never both stop a chat: the scope and slice variables are not the watchdog's, and inside the slice the watchdog is off", () => {
  const mem = 16 * G, scopeVars = { BYX_TERMINAL_MEMORY_MAX: "1G", BYX_TERMINALS_MEMORY_MAX: "2G", BYX_TERMINALS_MEMORY_HIGH: "1G" };
  for (const platform of ["darwin", "linux"]) for (const server of [true, false]) {
    const plain = CAP.readMemLimits({}, { server, totalmem: mem, platform }), withScope = CAP.readMemLimits(scopeVars, { server, totalmem: mem, platform });
    assert.deepEqual(withScope, plain, platform + " server=" + server + ": BYX_TERMINAL(S)_MEMORY_* do not change the watchdog");
  }
  const both = { ...scopeVars, BYX_WATCHDOG_RSS_MAX: "1G", BYX_WATCHDOG_TOTAL_RSS_MAX: "2G" };
  assert.deepEqual(CAP.readMemLimits(both, { server: true, totalmem: mem, platform: "linux", slice: true }), { perTerminal: 0, total: 0 }, "in byx-terminals.slice the kernel's limits act, the watchdog does not, whatever is set");
});

test("memoryVerdict: a warning at 80%, a stop only on the second sample in a row over the limit (busy or not), a dip resets the count", () => {
  const lim = { perTerminal: G, total: 0 }, a = term("a", { status: "busy" }), b = term("b");
  let v = CAP.memoryVerdict([{ t: a, rss: 0.5 * G }, { t: b, rss: 0.85 * G }], lim, null);
  assert.deepEqual(v.warn, ["b"]); assert.deepEqual(v.stop, []); assert.equal(v.refuseNew, false);
  v = CAP.memoryVerdict([{ t: a, rss: 1.2 * G }, { t: b, rss: 0.85 * G }], lim, null, { prev: v.state });
  assert.deepEqual(v.stop, [], "one sample over is not enough (a spike)"); assert.deepEqual(v.warn.sort(), ["a", "b"]);
  const once = v.state;
  v = CAP.memoryVerdict([{ t: a, rss: 1.3 * G }, { t: b, rss: 0.85 * G }], lim, null, { prev: once });
  assert.deepEqual(v.stop, [{ id: "a", why: "terminal", rss: 1.3 * G }], "the second in a row: stopped, though it is busy"); assert.deepEqual(v.warn, ["b"], "a stopped one is not warned about");
  v = CAP.memoryVerdict([{ t: a, rss: 0.9 * G }], lim, null, { prev: once });
  assert.deepEqual(v.stop, []); assert.equal(v.state.over.get("a"), undefined, "back under: the count starts again");
  v = CAP.memoryVerdict([{ t: a, rss: 9 * G }], { perTerminal: 0, total: 0 }, null, { prev: once }); assert.deepEqual(v.stop, []); assert.deepEqual(v.warn, [], "both limits off");
});

test("memoryVerdict: all together over the total picks the biggest that may give way, never one busy or waiting on you; nothing when none may", () => {
  const lim = { perTerminal: 0, total: 4 * G };
  const s = [{ t: term("busy", { status: "busy" }), rss: 3 * G }, { t: term("asks", { needsInput: { m: 1 } }), rss: 2 * G }, { t: term("small"), rss: 0.2 * G }, { t: term("big"), rss: G }];
  let v = CAP.memoryVerdict(s, lim, null);
  assert.deepEqual(v.stop, [], "the first sample over"); assert.equal(v.state.totalOver, 1);
  v = CAP.memoryVerdict(s, lim, null, { prev: v.state });
  assert.deepEqual(v.stop, [{ id: "big", why: "total", rss: G }], "the biggest of those that may give way, one per sample");
  v = CAP.memoryVerdict(s, lim, null, { prev: v.state, queued: (id) => id === "big" }); assert.deepEqual(v.stop.map((x) => x.id), ["small"], "queued input keeps one");
  v = CAP.memoryVerdict(s.slice(0, 2), lim, null, { prev: v.state }); assert.deepEqual(v.stop, [], "only busy and waiting ones: none is stopped");
  v = CAP.memoryVerdict(s.slice(2), lim, null, { prev: v.state }); assert.equal(v.state.totalOver, 0, "under again");
  const both = CAP.memoryVerdict([{ t: term("x"), rss: 3 * G }, { t: term("y"), rss: 2 * G }], { perTerminal: 2.5 * G, total: 4 * G }, null, { prev: { over: new Map([["x", 1]]), totalOver: 1 } });
  assert.deepEqual(both.stop.map((x) => x.id + ":" + x.why), ["x:terminal"], "what x frees counts: the rest (2G) is under the total");
});

test("memoryVerdict: critical pressure (4) refuses new chats and closes idle terminals nobody looked at lately; 1 and 2 do nothing", () => {
  const now = 100 * 60000, s = [{ t: term("idle"), rss: M }, { t: term("seen", { viewedAt: now - 60000 }), rss: M }, { t: term("busy", { status: "busy" }), rss: M }];
  let v = CAP.memoryVerdict(s, { perTerminal: 0, total: 0 }, 4, { now });
  assert.equal(v.refuseNew, true); assert.deepEqual(v.close, ["idle"]);
  for (const p of [1, 2, null]) { v = CAP.memoryVerdict(s, { perTerminal: 0, total: 0 }, p, { now }); assert.equal(v.refuseNew, false); assert.deepEqual(v.close, []); }
  assert.match(CAP.pressureMessage(), /critically short of memory/); assert.equal(CAP.sizeText(1.5 * G), "1.5 GB"); assert.equal(CAP.sizeText(700 * M), "700 MB");
});

// The core with a fake pty and a fake process table: each spawned pid has a child (an MCP server) whose memory the test sets.
function memCore(t, { env = {}, pressure = () => 1, maxTerminals = 4 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-mem-")); t.after(() => { try { T.stop(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });
  const bin = path.join(dir, process.platform === "win32" ? "claude.exe" : "claude"); fs.writeFileSync(bin, "");
  const audits = [], pty = fakePty(), rss = new Map(), level = { now: pressure };
  const processTable = () => pty.spawned.filter((p) => !p.killed).flatMap((p) => [
    { pid: p.pid, ppid: 1, pgid: p.pid, uid: 501, stat: "S", tty: "ttys" + p.pid, rss: 100 * 1024, command: "claude" },
    { pid: p.pid + 50000, ppid: p.pid, pgid: p.pid + 50000, uid: 501, stat: "S", tty: "", rss: (rss.get(p.pid) || 0) / 1024, command: "mcp-server" },
  ]);
  const T = createTerminals({ dataDir: dir, env: { ...process.env, BYX_CLAUDE_BIN: bin, BYX_TMUX: "0", BYX_PROFILE: "", INVOCATION_ID: "", ...env }, log: () => {}, pty, claudeBin: bin, audit: (e) => audits.push(e),
    maxTerminals, idleCloseMin: 0, processTable, memoryPressure: () => level.now(), totalmem: 64 * G, memSampleMs: 1 });
  T.scheduler.add = () => () => {};      // no background tick: only sample() takes a sample, so a slow machine cannot slip one in between two
  const sample = async () => { await new Promise((r) => setTimeout(r, 3)); T._poll(); };
  return { T, pty, audits, dir, rss, level, sample };
}

test("the watchdog: a terminal at 80% gets a warning (memWarn, one audit line), over its limit twice in a row it is closed (memory) and can be resumed", async (t) => {
  const { T, pty, audits, dir, rss, sample } = memCore(t, { env: { BYX_WATCHDOG_RSS_MAX: "1G" } });
  const a = T.create({ cwd: dir, name: "a" }), b = T.create({ cwd: dir, name: "b" }); ready(T, a.id); ready(T, b.id, { status: "busy" });
  const pa = pty.spawned[0].pid, pb = pty.spawned[1].pid;
  rss.set(pa, 0.8 * G); await sample();
  const w = T.info(T._T.get(a.id)).memWarn; assert.ok(w && w.max === G && w.rss > 0.8 * G, JSON.stringify(w)); assert.equal(T.info(T._T.get(b.id)).memWarn, undefined);
  assert.equal(audits.length, 1); assert.match(audits[0].what, new RegExp("Terminal " + a.id + " \\(a\\) uses 919 MB, near its memory limit of 1 GB"));
  await sample(); assert.equal(audits.length, 1, "the warning is written once");
  rss.set(pb, 1.5 * G); await sample();
  assert.ok(T._T.get(b.id).p, "one sample over: still running");
  await sample();
  assert.equal(T._T.get(b.id).p, null, "the second sample over: closed, busy or not"); assert.equal(T.info(T._T.get(b.id)).closedIdle.why, "memory");
  assert.match(audits.at(-1).what, new RegExp("Closed terminal " + b.id + " \\(b\\): it used 1\\.6 GB, over its memory limit of 1 GB \\(BYX_WATCHDOG_RSS_MAX\\), on two samples in a row\\. Resume it to continue"));
  assert.ok(T._T.get(a.id).p, "a (under its limit) runs on");
  rss.set(pa, 0); await sample(); assert.equal(T.info(T._T.get(a.id)).memWarn, undefined, "under 80% again: the warning goes");
  T.resume(b.id); assert.ok(T._T.get(b.id).p, "resumed"); assert.equal(T.info(T._T.get(b.id)).closedIdle, undefined);
});

test("the watchdog: critical pressure refuses a new chat (memory_pressure) and closes an idle one; it starts again when the pressure eases", async (t) => {
  const { T, audits, dir, level, sample } = memCore(t, { env: { BYX_WATCHDOG_RSS_MAX: "off", BYX_WATCHDOG_TOTAL_RSS_MAX: "off" } });
  const a = T.create({ cwd: dir, name: "a" }), b = T.create({ cwd: dir, name: "b" }); ready(T, a.id); ready(T, b.id, { status: "busy" });
  level.now = () => 4; await sample();
  assert.equal(T.capacity().memoryLow, true);
  assert.throws(() => T.create({ cwd: dir, name: "c" }), (e) => /critically short of memory/.test(e.message) && e.code === "memory_pressure");
  assert.equal(T._T.get(a.id).p, null, "idle and not viewed: closed"); assert.equal(T.info(T._T.get(a.id)).closedIdle.why, "memory"); assert.ok(T._T.get(b.id).p, "busy: kept");
  assert.ok(audits.some((x) => /memory pressure is critical: new chats are refused/.test(x.what))); assert.ok(audits.some((x) => new RegExp("Closed terminal " + a.id + " \\(a\\): the machine's memory pressure is critical and it was idle").test(x.what)));
  level.now = () => 1; await sample();
  assert.equal(T.capacity().memoryLow, undefined); assert.ok(audits.some((x) => /no longer critical/.test(x.what)));
  assert.ok(T.create({ cwd: dir, name: "c" }).p, "new chats start again");
});

test("the watchdog: BYX_TERMINAL_MEMORY_MAX (the agent's systemd scope) alone never makes it stop a chat", async (t) => {
  const { T, pty, dir, rss, sample } = memCore(t, { env: { BYX_TERMINAL_MEMORY_MAX: "1G", BYX_TERMINALS_MEMORY_MAX: "2G", BYX_WATCHDOG_TOTAL_RSS_MAX: "off" } });
  const a = T.create({ cwd: dir, name: "a" }); ready(T, a.id);
  rss.set(pty.spawned[0].pid, 1.5 * G); for (let i = 0; i < 3; i++) await sample();
  assert.ok(T._T.get(a.id).p, "still running"); assert.equal(T.info(T._T.get(a.id)).memWarn, undefined);
});

test("the watchdog: all terminals together over BYX_WATCHDOG_TOTAL_RSS_MAX close the biggest idle one", async (t) => {
  const { T, audits, dir, rss, pty, sample } = memCore(t, { env: { BYX_WATCHDOG_RSS_MAX: "off", BYX_WATCHDOG_TOTAL_RSS_MAX: "2G" } });
  const a = T.create({ cwd: dir, name: "a" }), b = T.create({ cwd: dir, name: "b" }), c = T.create({ cwd: dir, name: "c" });
  ready(T, a.id); ready(T, b.id); ready(T, c.id, { status: "busy" });
  rss.set(pty.spawned[0].pid, 0.5 * G); rss.set(pty.spawned[1].pid, 0.9 * G); rss.set(pty.spawned[2].pid, 1.5 * G);
  await sample(); assert.ok(T._T.get(b.id).p); await sample();
  assert.equal(T._T.get(b.id).p, null, "b: the biggest that may give way (c is bigger but busy)"); assert.ok(T._T.get(a.id).p && T._T.get(c.id).p);
  assert.match(audits.at(-1).what, /terminals together used more than their limit of 2 GB \(BYX_WATCHDOG_TOTAL_RSS_MAX\)/);
});

test("the watchdog: a chat whose background agents wrote a moment ago is kept by critical pressure even with idle closing off; one without them closes", async (t) => {
  const { T, dir, level, sample } = memCore(t, { env: { BYX_WATCHDOG_RSS_MAX: "off", BYX_WATCHDOG_TOTAL_RSS_MAX: "off" } });
  const a = T.create({ cwd: dir, name: "a" }), b = T.create({ cwd: dir, name: "b" });
  const tr = path.join(dir, "sess-a.jsonl"), sub = path.join(dir, "sess-a", "subagents");
  fs.writeFileSync(tr, ""); fs.mkdirSync(sub, { recursive: true }); fs.writeFileSync(path.join(sub, "agent-1.jsonl"), "{}\n");
  ready(T, a.id, { transcript: tr }); ready(T, b.id, { transcript: path.join(dir, "sess-b.jsonl") });
  level.now = () => 4; await sample();
  assert.ok(T._T.get(a.id).bgActiveAt > 0, "the sampler read the subagents folder");
  assert.ok(T._T.get(a.id).p, "a: its agents wrote a moment ago"); assert.equal(T._T.get(b.id).p, null, "b: idle, nothing in the background");
});

test("session file: with idle closing off, a new chat recycles a finished chat, not the idle-longest one whose session file is still being written; critical pressure keeps it too", async (t) => {
  const { T, dir, level, sample } = memCore(t, { maxTerminals: 2, env: { BYX_WATCHDOG_RSS_MAX: "off", BYX_WATCHDOG_TOTAL_RSS_MAX: "off" } });
  const a = T.create({ cwd: dir, name: "a" }), b = T.create({ cwd: dir, name: "b" });
  const tra = path.join(dir, "sess-a.jsonl"), trb = path.join(dir, "sess-b.jsonl"), long = Date.now() - 40 * 60000, fresh = new Date(Date.now() - 30000);
  fs.writeFileSync(tra, "{}\n"); fs.writeFileSync(trb, "{}\n"); fs.utimesSync(tra, fresh, fresh); fs.utimesSync(trb, new Date(long), new Date(long));
  ready(T, a.id, { transcript: tra, idleSince: long }); ready(T, b.id, { transcript: trb, idleSince: long + 60000 });
  level.now = () => 4; await sample();
  assert.ok(T._T.get(a.id).transcriptAt > 0, "the sampler read the session file's time (idle closing is off)");
  assert.ok(T._T.get(a.id).p, "a: still writing, kept by critical pressure"); assert.equal(T._T.get(b.id).p, null, "b: finished, closed");
  level.now = () => 0; await sample(); T.resume(b.id);
  ready(T, b.id, { transcript: trb, idleSince: long + 60000 });
  const c = T.create({ cwd: dir, name: "c" });   // a is idle longest but still writing: b gives way, at once (idle closing is off)
  assert.ok(T._T.get(a.id).p, "a runs on"); assert.equal(T._T.get(b.id).p, null, "b was recycled"); assert.ok(T._T.get(c.id).p);
});

test("background agents: the walk finds the live write behind hundreds of older agent files, and in workflows/", async (t) => {
  const { T, dir, sample } = memCore(t, { env: { BYX_WATCHDOG_RSS_MAX: "off", BYX_WATCHDOG_TOTAL_RSS_MAX: "off" } });
  const a = T.create({ cwd: dir, name: "a" });
  const tr = path.join(dir, "sess-a.jsonl"), sub = path.join(dir, "sess-a", "subagents"), wf = path.join(sub, "workflows", "wf_1"), old = new Date(Date.now() - 3600000);
  fs.writeFileSync(tr, ""); fs.mkdirSync(wf, { recursive: true });
  for (let i = 0; i < 600; i++) for (const ext of [".jsonl", ".meta.json"]) { const f = path.join(sub, "agent-" + i + ext); fs.writeFileSync(f, "{}\n"); fs.utimesSync(f, old, old); }
  fs.writeFileSync(path.join(wf, "agent-live.jsonl"), "{}\n");
  ready(T, a.id, { transcript: tr }); await sample();
  assert.ok(Date.now() - T._T.get(a.id).bgActiveAt < 60000, "the fresh file in workflows/ was found, past 1200 older entries");
});

test("the page: a row closed for memory says so; memWarnText only for a running terminal with a warning", async () => {
  const { pathToFileURL } = require("node:url");
  const F = await import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "fleet.js")).href);
  assert.equal(F.closedIdleText({ live: false, closedIdle: { why: "memory", at: 1 } }), "closed (memory limit), resume to continue");
  assert.equal(F.memWarnText({ live: true, memWarn: { rss: 2.6 * G, max: 3 * G } }), "Uses 2.6 GB of its 3 GB memory limit. It is closed if it stays over the limit (Resume carries it on).");
  assert.equal(F.memWarnText({ live: false, memWarn: { rss: 2.6 * G, max: 3 * G } }), ""); assert.equal(F.memWarnText({ live: true }), ""); assert.equal(F.memWarnText({ live: true, memWarn: { rss: 1, max: 0 } }), "");
  assert.equal(F.memText(700 * M), "700 MB"); assert.equal(F.memText(1.5 * G), CAP.sizeText(1.5 * G), "the same rounding as the server");
  assert.match(F.closedWhy({ closedIdle: { why: "memory" } }), /too much memory/); assert.match(F.closedWhy({ closedIdle: { why: "recycled" } }), /new chat needed its place/); assert.match(F.closedWhy({ closedIdle: { why: "idle" } }), /^It was idle/);
  assert.match(F.buildAgents({ terminals: [{ id: "t1", cwd: "/p", live: true, status: "idle", memWarn: { rss: 900 * M, max: G } }] })[0].memNote, /^Uses 900 MB of its 1 GB memory limit/);
});

test("the watchdog is off for a test's own pty unless it brings a process table (fake pids are never matched with real processes)", async (t) => {
  const { T, dir } = core(t, { maxTerminals: 4 });
  T.create({ cwd: dir, name: "a" }); T._poll(); assert.deepEqual(T.capacity(), { running: 1, max: 4, tmux: false });
});
