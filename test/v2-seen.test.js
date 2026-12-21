"use strict";
// lib/seen.js: "ready to view" for a chat that finished while it was not on screen, and the count the page title shows.
const test = require("node:test"), assert = require("node:assert/strict"), path = require("path"), { pathToFileURL } = require("url");
const lib = () => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "seen.js")).href);
const store = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };

test("a chat that goes running -> idle off screen is ready until it is on screen; on screen it never becomes ready", async () => {
  const { createSeen } = await lib(); let t = 1000; const s = createSeen({ storage: store(), now: () => t });
  s.observe([{ id: "t1", status: "running" }, { id: "t2", status: "running" }], ["t2"], true);
  t += 5000; s.observe([{ id: "t1", status: "idle" }, { id: "t2", status: "idle" }], ["t2"], true);
  assert.equal(s.isReady("t1"), true); assert.equal(s.isReady("t2"), false); assert.equal(s.count(), 1);
  s.observe([{ id: "t1", status: "idle" }, { id: "t2", status: "idle" }], ["t1"], false);
  assert.equal(s.isReady("t1"), true, "a hidden page does not count as viewing");
  s.observe([{ id: "t1", status: "idle" }, { id: "t2", status: "idle" }], ["t1"], true);
  assert.equal(s.isReady("t1"), false); assert.equal(s.count(), 0);
});

test("after a reload: ready survives, a chat active since you last viewed it is ready, old chats from before the app first ran are not; running again clears it", async () => {
  const { createSeen } = await lib(); const st = store(); let t = 10000;
  const a = createSeen({ storage: st, now: () => t });
  a.observe([{ id: "t1", status: "running" }, { id: "t3", status: "idle", lastActiveAt: 9000 }], ["t3"], true);
  t = 20000; a.observe([{ id: "t1", status: "idle" }, { id: "t3", status: "idle", lastActiveAt: 9000 }], [], true);
  const b = createSeen({ storage: st, now: () => t });
  assert.equal(b.isReady("t1"), true, "kept across a reload");
  b.observe([{ id: "t1", status: "idle" }, { id: "t3", status: "idle", lastActiveAt: 60000 }, { id: "t4", status: "idle", lastActiveAt: 500 }], [], true);
  assert.equal(b.isReady("t3"), true, "active after you last saw it"); assert.equal(b.isReady("t4"), false, "older than this browser's first run");
  b.observe([{ id: "t1", status: "running" }, { id: "t3", status: "idle" }], [], true);
  assert.equal(b.isReady("t1"), false); assert.equal(b.count(), 1);
  b.observe([{ id: "t1", status: "running" }], [], true);
  assert.equal(b.isReady("t3"), false, "a chat that is gone is forgotten");
});

test("statusOf says ready for an idle terminal row the shared tracker holds as ready, and the count is what the page title adds", async () => {
  const { seen } = await lib(), { statusOf } = await import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "group.js")).href);
  const realNow = Date.now; let t = realNow(); Date.now = () => t;      // the shared tracker holds a finish after background work SETTLE_MS (lib/activity.js) on the real clock
  try {
    seen.observe([{ id: "r1", status: "running" }, { id: "r2", status: "running" }], [], true);
    seen.observe([{ id: "r1", status: "idle", activity: { subagents: 0, background: 1, monitors: 0 } }, { id: "r2", status: "needs_you" }], [], true);
    seen.observe([{ id: "r1", status: "idle" }, { id: "r2", status: "needs_you" }], [], true);
    assert.equal(statusOf({ id: "r1", cstatus: "idle" }), "idle", "its background job just ended: held a moment first"); assert.equal(seen.nextDue(), 3000);
    t += 3000; seen.observe([{ id: "r1", status: "idle" }, { id: "r2", status: "needs_you" }], [], true);
  } finally { Date.now = realNow; }
  assert.equal(statusOf({ id: "r1", cstatus: "idle" }), "ready"); assert.equal(statusOf({ id: "r2", cstatus: "needs_you" }), "needs");
  assert.equal(seen.count(), 1, "only the finished chat counts here; app.js adds the chats that need an answer");
  seen.observe([{ id: "r1", status: "idle" }], ["r1"], true);
  assert.equal(statusOf({ id: "r1", cstatus: "idle" }), "idle"); assert.equal(seen.count(), 0);
});


test("keep(id): a chat on a Server that is offline keeps its ready state, and an id kept by it is not wiped; a remote chat turns ready like a local one and opening it clears ready", async () => {
  const { createSeen } = await lib(); let t = 1000; const s = createSeen({ storage: store(), now: () => t });
  s.observe([{ id: "t1", status: "running" }, { id: "srv~t1", status: "running" }], [], true);
  t += 5000; s.observe([{ id: "t1", status: "running" }, { id: "srv~t1", status: "idle" }], [], true);
  assert.equal(s.isReady("srv~t1"), true);
  s.observe([{ id: "t1", status: "running" }], [], true);
  assert.equal(s.isReady("srv~t1"), false, "without keep, a chat missing from the list is forgotten");
  s.observe([{ id: "srv~t2", status: "running" }, { id: "t1", status: "running" }], [], true);
  s.observe([{ id: "srv~t2", status: "idle" }, { id: "t1", status: "running" }], [], true);
  assert.equal(s.isReady("srv~t2"), true);
  const keep = (id) => id.startsWith("srv~");
  s.observe([{ id: "t1", status: "running" }], [], true, { keep });
  assert.equal(s.isReady("srv~t2"), true, "kept while its Server is away"); assert.equal(s.count(), 1);
  s.observe([{ id: "srv~t2", status: "idle" }, { id: "t1", status: "running" }], [], true, { keep });
  assert.equal(s.isReady("srv~t2"), true, "back again: still ready");
  s.observe([{ id: "srv~t2", status: "idle" }, { id: "t1", status: "running" }], ["srv~t2"], true, { keep });
  assert.equal(s.isReady("srv~t2"), false, "opening it clears ready");
});

// ---- Linked Server lists: arrival order, the per-Server baseline, revoked and offline Servers
const machinesLib = () => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "machines.js")).href);
const srv = (status, chats) => [{ id: "srv", name: "Srv", status, chats }];
const chat = (n, status, lastAt) => ({ id: "t" + n, status, lastAt });
/** One pass as app.js makes it, with switching on. */
async function pass(s, local, raw, { localsLoaded = true, machinesLoaded = true, visible = [] } = {}) {
  const M = await machinesLib(), list = M.normalizeMachines(raw);
  return s.observe([...local, ...M.remoteSeenTerms(list)], visible, true, { keep: M.remoteKeep(list, machinesLoaded, localsLoaded), keepBase: M.remoteKeepBase(list, machinesLoaded), complete: localsLoaded && machinesLoaded });
}
const saved = (st) => JSON.parse(st.getItem("byx.v2.seen"));

test("a Linked Server's list that arrives before the local one keeps local ready and viewed state; once local terminals are loaded a missing one is forgotten", async () => {
  const { createSeen } = await lib(); const st = store(); let t = 10000;
  const a = createSeen({ storage: st, now: () => t });
  await pass(a, [{ id: "t1", status: "running" }, { id: "t2", status: "idle" }], [], { visible: ["t2"] });
  t = 20000; await pass(a, [{ id: "t1", status: "idle" }, { id: "t2", status: "idle" }], []);
  const b = createSeen({ storage: st, now: () => t });
  t = 30000; await pass(b, [], srv("connected", [chat(1, "idle", 5000)]), { localsLoaded: false });
  assert.equal(b.isReady("t1"), true, "local ready kept"); assert.ok(saved(st).seen.t2, "local viewed time kept");
  t = 40000; await pass(b, [{ id: "t2", status: "idle" }], srv("connected", [chat(1, "idle", 5000)]));
  assert.equal(b.isReady("t1"), false, "loaded and really gone: forgotten");
});

test("the first list from a Linked Server flags nothing; a later finish does, and so does activity after the baseline across a reload", async () => {
  const { createSeen } = await lib(); const st = store(); let t = 10000;
  const a = createSeen({ storage: st, now: () => t });
  t = 100000;
  const changed = await pass(a, [], srv("connected", [chat(1, "idle", 90000), chat(2, "running", 95000)]));
  assert.equal(a.isReady("srv~t1"), false, "an old chat, active after this browser's first run"); assert.equal(changed, false, "saving a baseline alone is not a change");
  assert.equal(saved(st).bases.srv, 100000, "saved at once");
  t = 101000; await pass(a, [], srv("connected", [chat(1, "idle", 90000), chat(2, "idle", 101000)]));
  assert.equal(a.isReady("srv~t2"), true); assert.equal(a.isReady("srv~t1"), false);
  t = 200000; const b = createSeen({ storage: st, now: () => t });
  await pass(b, [], srv("connected", [chat(1, "idle", 150000), chat(3, "idle", 99000)]));
  assert.equal(b.isReady("srv~t1"), true, "active after the baseline"); assert.equal(b.isReady("srv~t3"), false, "older than the baseline");
});

test("a Server whose clock is ahead flags nothing at first sight, also after a reload", async () => {
  const { createSeen } = await lib(); const st = store(); let t = 10000;
  const a = createSeen({ storage: st, now: () => t });
  const raw = srv("connected", [chat(1, "idle", 9000000), chat(2, "idle", 8000000)]);
  await pass(a, [], raw);
  const b = createSeen({ storage: st, now: () => t });
  await pass(b, [], raw);
  assert.equal(a.count() + b.count(), 0); assert.equal(saved(st).bases.srv, 9000000);
});

test("a malformed stored bases value is ignored", async () => {
  const { createSeen } = await lib();
  for (const bases of ["x", 7, null, [1], { srv: "9e9" , b: -1, c: null }]) {
    const st = store(); st.setItem("byx.v2.seen", JSON.stringify({ base: 1000, seen: {}, ready: [], bases }));
    const s = createSeen({ storage: st, now: () => 50000 });
    await pass(s, [], srv("connected", [chat(1, "idle", 40000)]));
    assert.equal(s.count(), 0, JSON.stringify(bases)); assert.deepEqual(saved(st).bases, { srv: 50000 }, JSON.stringify(bases));
  }
});

test("the baseline stays while a Server is offline, has no chats or has not been listed yet, and is dropped when it is revoked, unlinked or switching goes off", async () => {
  const { createSeen } = await lib(); const st = store(); let t = 10000;
  const s = createSeen({ storage: st, now: () => t });
  await pass(s, [], srv("connected", [chat(1, "idle", 5000)]));
  for (const [raw, o] of [[srv("offline", [chat(1, "idle", 5000)])], [srv("connected", [])], [[], { machinesLoaded: false }]]) {
    await pass(s, [{ id: "t1", status: "idle" }], raw, o); assert.equal(saved(st).bases.srv, 10000);
  }
  await pass(s, [], srv("revoked", [])); assert.deepEqual(saved(st).bases, {}, "revoked");
  await pass(s, [], srv("connected", [chat(1, "idle", 5000)])); await pass(s, [], []); assert.deepEqual(saved(st).bases, {}, "unlinked");
  await pass(s, [], srv("connected", [chat(1, "idle", 5000)]));
  s.observe([{ id: "t1", status: "idle" }], [], true, { complete: true });      // switching off: no keep, no keepBase
  assert.deepEqual(saved(st).bases, {}, "switching off");
  t = 90000; await pass(s, [], srv("connected", [chat(1, "idle", 50000)]));
  assert.equal(s.count(), 0, "switching on again flags no old chats");
});

test("count(filter) leaves out an offline Server's ready chat, which is kept and counted again after it reconnects", async () => {
  const { createSeen } = await lib(), M = await machinesLib(); let t = 1000; const s = createSeen({ storage: store(), now: () => t });
  const count = (raw) => s.count(M.remoteCounts(M.normalizeMachines(raw)));
  await pass(s, [{ id: "t9", status: "running" }], srv("connected", [chat(1, "running", 500)]));
  await pass(s, [{ id: "t9", status: "idle" }], srv("connected", [chat(1, "idle", 900)]));
  assert.equal(count(srv("connected", [])), 2);
  await pass(s, [{ id: "t9", status: "idle" }], srv("offline", [chat(1, "idle", 900)]));
  assert.equal(s.isReady("srv~t1"), true, "kept"); assert.equal(count(srv("offline", [])), 1, "not counted"); assert.equal(s.count(), 2, "count() is every ready chat");
  await pass(s, [{ id: "t9", status: "idle" }], srv("connected", [chat(1, "idle", 900)]));
  assert.equal(count(srv("connected", [])), 2);
});

test("a revoked Server's ready, viewed and last status are forgotten, also with no local chats; an empty list that is not complete forgets nothing", async () => {
  const { createSeen } = await lib(); const st = store(); let t = 1000; const s = createSeen({ storage: st, now: () => t });
  await pass(s, [], srv("connected", [chat(1, "running", 500), chat(2, "running", 500)]), { visible: [] });
  await pass(s, [], srv("connected", [chat(1, "idle", 600), chat(2, "running", 500)]), { visible: [] });
  t = 10000;      // past the save throttle, so the viewed time is in storage
  await pass(s, [], srv("connected", [chat(1, "idle", 600), chat(2, "running", 500), chat(3, "idle", 500)]), { visible: ["srv~t3"] });
  t = 20000;
  s.observe([], [], true, { keep: () => false, keepBase: () => false });
  assert.equal(s.isReady("srv~t1"), true, "not complete: nothing forgotten"); assert.ok(saved(st).seen["srv~t3"]); assert.ok(saved(st).bases.srv);
  await pass(s, [], srv("revoked", [chat(1, "idle", 600), chat(2, "running", 500)]));
  assert.equal(s.isReady("srv~t1"), false); assert.deepEqual(saved(st).seen, {}); assert.deepEqual(saved(st).bases, {});
  await pass(s, [], srv("connected", [chat(1, "idle", 600), chat(2, "idle", 700)]));
  assert.equal(s.count(), 0, "linked again: nothing ready at first sight, not read as running to idle");
});

test("a chat with background work still running is not Ready yet; it is once the work ends", async () => {
  const { createSeen } = await lib(); let t = 1000; const s = createSeen({ storage: store(), now: () => t });
  s.observe([{ id: "t1", status: "running" }], [], true);
  t += 5000; s.observe([{ id: "t1", status: "idle", activity: { subagents: 1, background: 0, monitors: 0 } }], [], true);
  assert.equal(s.isReady("t1"), false, "the UI still says Running · 1 sub-agent");
  t += 5000; s.observe([{ id: "t1", status: "idle" }], [], true);
  assert.equal(s.isReady("t1"), true);
});

test("settleMs: a finish after background work is Ready only once it has stayed stopped that long (the next turn starting a moment later flashes no Ready); a finish with none is Ready at once", async () => {
  const { createSeen } = await lib(); let t = 1000; const s = createSeen({ storage: store(), now: () => t, settleMs: 3000 });
  const work = { id: "t1", status: "idle", activity: { subagents: 0, background: 1, monitors: 0 } }, quiet = { id: "t1", status: "idle" };
  s.observe([{ id: "t1", status: "running" }], [], true);
  t += 5000; s.observe([work], [], true);
  t += 5000; assert.equal(s.observe([quiet], [], true), false); assert.equal(s.isReady("t1"), false, "held"); assert.equal(s.nextDue(), 3000);
  t += 140; s.observe([{ id: "t1", status: "running" }], [], true); assert.equal(s.isReady("t1"), false); assert.equal(s.nextDue(), null, "ran again: nothing waits");
  t += 20000; assert.equal(s.observe([quiet], [], true), true); assert.equal(s.isReady("t1"), true, "that turn had no background work: Ready at once"); assert.equal(s.nextDue(), null);
  // a foreground sub-agent during the turn is not background work: Ready at once
  s.observe([{ id: "t1", status: "running" }], ["t1"], true); t += 1000; s.observe([{ id: "t1", status: "running", activity: { subagents: 1, background: 0, monitors: 0 } }], [], true);
  t += 1000; assert.equal(s.observe([quiet], [], true), true); assert.equal(s.isReady("t1"), true, "a foreground sub-agent in the turn: no hold"); assert.equal(s.nextDue(), null);
  // work again, then a long quiet: Ready after 3 s
  s.observe([{ id: "t1", status: "running" }], ["t1"], true); t += 1000; s.observe([work], [], true); t += 1000; s.observe([quiet], [], true);
  t += 2999; s.observe([quiet], [], true); assert.equal(s.isReady("t1"), false, "not yet");
  t += 1; assert.equal(s.observe([quiet], [], true), true); assert.equal(s.isReady("t1"), true, "3 s stopped: Ready");
  // a chat put on screen while held is seen, not Ready later
  s.observe([{ id: "t1", status: "running" }], [], true); t += 1000; s.observe([work], [], true); t += 1000; s.observe([quiet], ["t1"], true);
  t += 5000; s.observe([quiet], [], true); assert.equal(s.isReady("t1"), false, "it was looked at"); assert.equal(s.nextDue(), null);
});
