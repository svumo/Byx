"use strict";
// lib/doneSound.js: which chats ding when they stop working, which tab plays, per-device prefs, and lib/chime.js (with and without an AudioContext).
const test = require("node:test"), assert = require("node:assert/strict"), path = require("path"), { pathToFileURL } = require("url");
const lib = (n, q = "") => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", n)).href + q);
const store = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } };
};
const T = (id, status) => ({ id, status });
// locks: null so no Web Locks API is used unless a test passes a fake one (node 24 has a real navigator.locks). wait() moves the test's clock on by 10 ms.
const setup = async () => {
  const { createDoneSound } = await lib("doneSound.js"); const clock = { t: 100000 };
  const mk = (storage = store(), o = {}) => createDoneSound({ storage, now: () => clock.t, locks: null, wait: () => { clock.t += 10; return Promise.resolve(); }, ...o });
  return { clock, mk };
};
// the Web Locks API as far as the page uses it, shared by every tab of the "browser": request(name, [{ ifAvailable }], cb) holds a lock until cb's promise settles; query() lists what is held.
// drop(prefix) is a tab that closed or crashed: the browser frees its locks.
const fakeLocks = () => {
  const held = new Map();
  return {
    held,
    request(name, a, b) {
      const opts = typeof a === "function" ? {} : a, cb = typeof a === "function" ? a : b;
      if (held.has(name)) { if (opts.ifAvailable) return Promise.resolve(cb(null)); throw new Error("the fake has no queue for " + name); }
      held.set(name, true); return Promise.resolve(cb({ name })).finally(() => held.delete(name));
    },
    query: async () => ({ held: [...held.keys()].map((name) => ({ name, mode: "exclusive", clientId: "c" })), pending: [] }),
    drop(part) { for (const k of [...held.keys()]) if (k.includes(part)) held.delete(k); },
  };
};
const tick = () => new Promise((r) => setTimeout(r, 5));
const never = () => new Promise(() => {});
test("running -> idle, needs_you or failed returns the id once; idle -> idle and a repeat render return nothing", async () => {
  for (const to of ["idle", "needs_you", "failed"]) {
    const { clock, mk } = await setup(), d = mk();
    assert.deepEqual(await d.observe([T("a", "running")], [], false), []);
    clock.t += 5000;
    assert.deepEqual(await d.observe([T("a", to)], [], false), ["a"], to);
    clock.t += 5000;
    assert.deepEqual(await d.observe([T("a", to)], [], false), [], "a repeat render");
  }
  const { clock, mk } = await setup(), d = mk();
  await d.observe([T("a", "idle")], [], false); clock.t += 5000;
  assert.deepEqual(await d.observe([T("a", "idle")], [], false), [], "idle -> idle");
  await d.observe([T("a", "needs_you")], [], false); clock.t += 5000;
  assert.deepEqual(await d.observe([T("a", "idle")], [], false), [], "needs_you -> idle is not a finish");
});

test("the first sight of a chat never dings, also after prime()", async () => {
  const { clock, mk } = await setup();
  for (const s of ["idle", "failed", "needs_you", "running"]) assert.deepEqual(await mk().observe([T("x", s)], [], false), [], s);
  const p = mk(); p.prime([T("a", "running"), T("b", "idle")]);
  assert.deepEqual(await p.observe([T("a", "running"), T("b", "idle")], [], false), []);
  clock.t += 5000;
  assert.deepEqual(await p.observe([T("a", "idle"), T("b", "idle")], [], false), ["a"], "a chat that was running when primed still dings when it ends");
  // finished while the setting was off: prime() keeps up, so turning it on later does not ding for it
  const q = mk(); q.prime([T("c", "running")]); clock.t += 5000; q.prime([T("c", "idle")]); clock.t += 5000;
  assert.deepEqual(await q.observe([T("c", "idle")], [], false), []);
});

test("a chat on screen in a visible, focused window is quiet; in the background it dings; alsoViewed makes it ding too", async () => {
  const { clock, mk } = await setup();
  const run = async (viewing, opts, onScreen = ["a"]) => { const d = mk(store()); await d.observe([T("a", "running")], onScreen, viewing, opts); clock.t += 5000; return d.observe([T("a", "idle")], onScreen, viewing, opts); };
  assert.deepEqual(await run(true), [], "viewing");
  assert.deepEqual(await run(false), ["a"], "not viewing");
  assert.deepEqual(await run(true, { alsoViewed: true }), ["a"], "alsoViewed");
  assert.deepEqual(await run(true, {}, ["b"]), ["a"], "another chat is on screen");
});

test("two chats finishing in one call are one chime; a third 1 s later is dropped; one after the gap dings", async () => {
  const { clock, mk } = await setup(), d = mk();
  await d.observe([T("a", "running"), T("b", "running"), T("c", "running")], [], false); clock.t += 5000;
  assert.deepEqual(await d.observe([T("a", "idle"), T("b", "failed"), T("c", "running")], [], false), ["a", "b"]);
  clock.t += 1000;
  assert.deepEqual(await d.observe([T("a", "idle"), T("b", "failed"), T("c", "idle")], [], false), [], "inside gapMs");
  await d.observe([T("c", "running")], [], false); clock.t += 2000;
  assert.deepEqual(await d.observe([T("c", "idle")], [], false), ["c"], "after gapMs");
});

test("without Web Locks there is no claim: every tab plays, nothing is written to storage, and a storage error plays", async () => {
  const { clock, mk } = await setup(), st = store(), one = mk(st), two = mk(st);
  assert.equal(one.path, "none");
  const step = (d, s) => d.observe([T("a", s)], [], false);
  await step(one, "running"); await step(two, "running"); clock.t += 5000;
  assert.deepEqual(await step(one, "idle"), ["a"]);
  assert.deepEqual(await step(two, "idle"), ["a"], "no claim: the second tab plays as well");
  assert.equal([...Array(st.length).keys()].some((i) => st.key(i).startsWith("byx.v2.dingClaim:")), false, "and no claim entry is written");
  const bad = { getItem() { throw new Error("off"); }, setItem() { throw new Error("full"); }, removeItem() { throw new Error("off"); } }, d = mk(bad);
  await step(d, "running"); clock.t += 5000;
  assert.deepEqual(await step(d, "idle"), ["a"], "storage error: it plays");
});

test("Web Locks: the first tab to take the lock plays; the other finds it taken however late it hears of the same finish; the claim lasts until the chat runs again", async () => {
  const { clock, mk } = await setup(), A = "byx.v2.dingClaim:a:idle:";
  for (const order of ["one first", "two first"]) {
    const locks = fakeLocks(), st = store(), one = mk(st, { locks, wait: never }), two = mk(st, { locks, wait: never }), [first, second] = order === "one first" ? [one, two] : [two, one];
    const step = (d, s) => d.observe([T("a", s)], [], false);
    await step(one, "running"); await step(two, "running"); clock.t += 5000;
    assert.deepEqual(await step(first, "idle"), ["a"], order);
    assert.ok(locks.held.has(A), "the claim is held");
    clock.t += 3600000;      // an hour on (a tab that was hung and woke up): it is still the same finish
    assert.deepEqual(await step(second, "idle"), [], order + ": the other tab hears of it far later and does not play it again");
    assert.equal([...Array(st.length).keys()].some((i) => st.key(i).startsWith("byx.v2.dingClaim:")), false, "nothing is written to storage");
    // the chat runs again: the claim is let go, and the next finish is claimed afresh by whichever tab gets there
    await step(first, "running"); await tick(); assert.equal(locks.held.has(A), false, "released when its holder sees the chat run again");
    await step(second, "running"); clock.t += 5000;
    const x = await step(second, "idle"), y = await step(first, "idle");
    assert.equal(x.length + y.length, 1, order + ": the next finish plays once in all: " + JSON.stringify([x, y]));
  }
  // the same tab finishing the same chat again plays again (it let the claim go when it saw the chat run)
  const solo = mk(store(), { locks: fakeLocks(), wait: never });
  await solo.observe([T("b", "running")], [], false); clock.t += 5000; assert.deepEqual(await solo.observe([T("b", "idle")], [], false), ["b"]);
  await solo.observe([T("b", "running")], [], false); clock.t += 2000; assert.deepEqual(await solo.observe([T("b", "idle")], [], false), ["b"], "again, even inside the gap-free second");
  // a chat that is gone from the list lets go too
  const locks = fakeLocks(), g = mk(store(), { locks, wait: never });
  await g.observe([T("c", "running")], [], false); clock.t += 5000; await g.observe([T("c", "idle")], [], false); assert.ok(locks.held.has("byx.v2.dingClaim:c:idle:"));
  await g.observe([], [], false); await tick(); assert.equal(locks.held.size, 0, "the chat went away: nothing is held for it");
  // the safety cap lets a claim go after claimMaxMs even when the chat never runs again
  const cap = fakeLocks(), fired = []; const c = mk(store(), { locks: cap, claimMaxMs: 777, wait: (ms) => { fired.push(ms); return Promise.resolve(); } });
  await c.observe([T("d", "running")], [], false); clock.t += 5000; await c.observe([T("d", "idle")], [], false); await tick();
  assert.deepEqual(fired, [777]); assert.equal(cap.held.size, 0, "after the cap the lock is free");
  // locks that throw: it plays
  const broken = { request() { throw new Error("no locks here"); } }, f = mk(store(), { locks: broken });
  await f.observe([T("e", "running")], [], false); clock.t += 5000; assert.deepEqual(await f.observe([T("e", "idle")], [], false), ["e"]);
});

test("S1: a claim kept by a tab that missed the chat running again does not block the next turn's chime; the same turn still plays once", async () => {
  const { clock, mk } = await setup();
  const turns = [
    ["idle", { turns: 1 }, { turns: 2 }],
    ["needs_you", { turns: 1, needs: { at: 111 } }, { turns: 1, needs: { at: 222 } }],      // a second ask inside the same turn
    ["failed", { turns: 1, failure: { at: 111 } }, { turns: 1, failure: { at: 222 } }],      // a failed turn does not raise the turn count
  ];
  for (const [status, first, second] of turns) {
    const locks = fakeLocks(), a = mk(store(), { locks, wait: never }), b = mk(store(), { locks, wait: never });
    const step = (d, s, o = {}) => d.observe([{ ...T("x", s), ...o }], [], false);
    await step(a, "running"); await step(b, "running"); clock.t += 5000;
    assert.deepEqual(await step(a, status, first), ["x"], status);
    assert.deepEqual(await step(b, status, first), [], status + ": the same turn plays once");
    clock.t += 5000; await step(b, "running"); clock.t += 5000;      // a's socket was reconnecting: it never sees this turn running, and keeps its claim
    assert.deepEqual(await step(b, status, second), ["x"], status + ": the next turn chimes");
    assert.deepEqual(await step(a, status, second), [], status + ": and a, coming back, does not add a second one");
  }
});

test("S2: a claim granted after the same tab already saw the chat running again is let go at once and not kept", async () => {
  const { clock, mk } = await setup(), locks = fakeLocks(), a = mk(store(), { locks, wait: never }), b = mk(store(), { locks, wait: never });
  const step = (d, s, o) => d.observe([T("x", s)], [], false, o);
  await step(a, "running"); await step(b, "running"); clock.t += 5000;
  const p = step(a, "idle"); step(a, "running");      // two renders back to back: "running" is drawn before the lock is granted
  await p; await tick();
  assert.deepEqual([...locks.held.keys()], [], "nothing is held for a chat that is running");
  await step(b, "idle"); await step(b, "running"); await tick(); clock.t += 5000;
  assert.deepEqual(await step(a, "idle", { canPlay: () => false }), []);
  assert.deepEqual(await step(b, "idle"), ["x"], "the next finish plays in the tab that can play");
});

test("S2: when the claimMaxMs timer fires, the tab forgets the claim too", async () => {
  const { clock, mk } = await setup(), locks = fakeLocks(), seen = []; let fire;
  const d = mk(store(), { locks, trace: (e) => seen.push(e), wait: () => new Promise((r) => { fire = r; }) });
  await d.observe([T("x", "running")], [], false); clock.t += 5000;
  assert.deepEqual(await d.observe([T("x", "idle")], [], false), ["x"]); assert.equal(locks.held.size, 1);
  fire(); await tick();
  assert.equal(locks.held.size, 0, "the lock is free");
  assert.ok(seen.some((e) => e.ev === "expire" && e.id === "x"), "and the tab no longer counts it as its own");
});

test("S3: a finish that arrives while the check for a quiet one is pending joins that check and chimes; the quiet one starts no gap", async () => {
  const { clock, mk } = await setup(), locks = fakeLocks(), back = mk(store(), { locks, wait: never }), front = mk(store(), { locks, wait: never });
  const list = (x, y, z = "running") => [T("x", x), T("y", y), T("z", z)];
  await back.observe(list("running", "running"), [], false);
  front.viewing(["x"]); clock.t += 5000;
  const p = back.observe(list("idle", "running"), [], false);
  clock.t += 100;
  const q = back.observe(list("idle", "idle"), [], false);
  assert.deepEqual(await p, ["y"], "y is played by the check that was pending");
  assert.deepEqual(await q, [], "one chime for both calls");
  clock.t += 500;
  assert.deepEqual(await back.observe(list("idle", "idle", "idle"), [], false), [], "and after a chime the gap applies as before");
  // a check that ends quiet leaves no gap behind
  await back.observe(list("running", "running"), [], false); clock.t += 5000;
  assert.deepEqual(await back.observe(list("idle", "running"), [], false), [], "x is shown in the front tab");
  clock.t += 100;
  assert.deepEqual(await back.observe(list("idle", "idle"), [], false), ["y"], "y right after a quiet finish still chimes");
});

test("a tab that cannot play now (no click yet) never takes the claim: the tab that can play plays, with and without locks", async () => {
  const { clock, mk } = await setup();
  for (const kind of ["no locks", "locks"]) {
    const st = store(), opts = kind === "locks" ? { locks: fakeLocks(), wait: () => new Promise(() => {}) } : {};
    const quiet = mk(st, opts), able = mk(st, opts), step = (d, s, canPlay) => d.observe([T("a", s)], [], false, { canPlay });
    await step(quiet, "running"); await step(able, "running"); clock.t += 5000;
    assert.deepEqual(await step(quiet, "idle", () => false), [], kind + ": it would drop the chime, so it plays nothing");
    assert.equal([...Array(st.length).keys()].some((i) => st.key(i).startsWith("byx.v2.dingClaim:")), false, kind + ": and wrote no claim");
    assert.deepEqual(await step(able, "idle", () => true), ["a"], kind + ": the tab that can play still gets it");
    // a canPlay that throws counts as "cannot"
    const x = mk(store(), opts); await step(x, "running"); clock.t += 5000;
    assert.deepEqual(await step(x, "idle", () => { throw new Error("no"); }), [], kind + ": a throwing canPlay");
    clock.t += 5000;
  }
});

const views = (locks) => [...locks.held.keys()].filter((k) => k.startsWith("byx.v2.dingView:"));
test("a tab that is not looking at a chat stays quiet for it while another tab of the browser is, whenever each hears of the finish; a chat nobody looks at still chimes", async () => {
  const { clock, mk } = await setup();
  for (const order of ["back hears first", "front hears first", "back hears it an hour late"]) {
    const locks = fakeLocks(), st = store(), front = mk(st, { locks, wait: never }), back = mk(st, { locks, wait: never });
    front.viewing(["a"]); back.viewing([]);      // the front tab is looked at and shows chat a; the other tab is behind
    assert.equal(views(locks).length, 1, "the front tab holds one 'shown' lock"); assert.ok(views(locks)[0].endsWith(":a"));
    const run = (d, onScreen, v) => d.observe([T("a", "running"), T("b", "running")], onScreen, v);
    await run(front, ["a"], true); await run(back, ["a"], false); clock.t += 5000;
    const fin = (d, onScreen, v, b = "running") => d.observe([T("a", "idle"), T("b", b)], onScreen, v);
    if (order === "front hears first") assert.deepEqual(await fin(front, ["a"], true), [], "the front tab is looking at a");
    if (order === "back hears it an hour late") clock.t += 3600000;
    assert.deepEqual(await fin(back, ["a"], false), [], order + ": the back tab does not play a (the front tab shows it; no waiting, no time window)");
    if (order !== "front hears first") assert.deepEqual(await fin(front, ["a"], true), [], order + ": and the front tab does not either");
    clock.t += 5000;
    assert.deepEqual(await fin(back, ["a"], false, "idle"), ["b"], order + ": b is shown nowhere: it chimes");
    assert.deepEqual(await fin(front, ["a"], true, "idle"), [], order + ": once in all");
    // 'Also for the chat I'm viewing' is a setting of the device: the back tab plays a as well
    clock.t += 5000; await run(front, ["a"], true); await run(back, ["a"], false); clock.t += 5000;
    assert.deepEqual(await back.observe([T("a", "idle"), T("b", "running")], ["a"], false, { alsoViewed: true }), ["a"], order + ": alsoViewed");
  }
  // the window loses focus (nobody looks): the 'shown' lock is let go and the other tab plays it
  const locks = fakeLocks(), st = store(), front = mk(st, { locks, wait: never }), back = mk(st, { locks, wait: never });
  front.viewing(["a"]); assert.equal(views(locks).length, 1); front.viewing(["a"]); assert.equal(views(locks).length, 1, "the same set again changes nothing");
  front.viewing([]); await tick(); assert.equal(views(locks).length, 0, "released at once");
  await front.observe([T("a", "running")], ["a"], false); await back.observe([T("a", "running")], [], false); clock.t += 5000;
  assert.deepEqual(await back.observe([T("a", "idle")], [], false), ["a"], "nobody looks: it chimes");
  // the front tab is closed or crashes: the browser frees its lock, so the other tab plays
  const l2 = fakeLocks(), f2 = mk(store(), { locks: l2, wait: never }), b2 = mk(store(), { locks: l2, wait: never });
  f2.viewing(["a"]); await b2.observe([T("a", "running")], [], false); clock.t += 5000; l2.drop("dingView:");
  assert.deepEqual(await b2.observe([T("a", "idle")], [], false), ["a"], "its tab is gone: nobody shows it");
  // a lock list that fails, or no query(): nobody is known to be looking elsewhere; with no Web Locks viewing() does nothing
  for (const bad of [{ request: fakeLocks().request, query: async () => { throw new Error("no"); } }, { request: fakeLocks().request }]) {
    const x = mk(store(), { locks: bad, wait: never }); await x.observe([T("q", "running")], [], false); clock.t += 5000;
    assert.deepEqual(await x.observe([T("q", "idle")], [], false), ["q"]); clock.t += 5000;
  }
  const none = mk(st); assert.doesNotThrow(() => { none.viewing(["a"]); none.viewing([]); });
  assert.equal([...Array(st.length).keys()].some((i) => st.key(i).startsWith("byx.v2.dingView:")), false, "and nothing is written to storage");
});

test("the trace says which claim path ran (locks or none) and what each tab decided", async () => {
  const { clock, mk } = await setup(), seen = [], d = mk(store(), { trace: (e) => seen.push(e) });
  assert.equal(d.path, "none"); assert.equal(seen[0].ev, "init"); assert.equal(seen[0].path, "none");
  await d.observe([T("a", "running")], ["a"], true); clock.t += 5000; await d.observe([T("a", "idle")], ["a"], true);
  const o = seen.find((e) => e.ev === "observe"); assert.deepEqual(o.looked, ["a:idle"]); assert.equal(o.viewing, true);
  clock.t += 5000; await d.observe([T("b", "running")], [], false); clock.t += 5000; await d.observe([T("b", "idle")], [], false);
  assert.ok(seen.some((e) => e.ev === "claim" && e.path === "none" && e.won === true && e.id === "b"), "the no-claim path is traced");
  const x = mk(store(), { locks: fakeLocks(), trace: (e) => seen.push(e), wait: () => new Promise(() => {}) }); assert.equal(x.path, "locks");
  await x.observe([T("c", "running")], [], false); clock.t += 5000; await x.observe([T("c", "idle")], [], false);
  assert.ok(seen.some((e) => e.ev === "claim" && e.path === "locks" && e.won === true && e.id === "c"));
  assert.doesNotThrow(() => mk(store(), { trace() { throw new Error("a broken trace"); } }));
});

test("createSoundPrefs: read once, kept in memory, refreshed by the storage event of another tab, changed by set()", async () => {
  const { createSoundPrefs } = await lib("doneSound.js"); let reads = 0;
  const m = new Map(), st = { getItem: (k) => { reads++; return m.has(k) ? m.get(k) : null; }, setItem: (k, v) => m.set(k, String(v)) };
  const listeners = [], win = { addEventListener: (t, f) => t === "storage" && listeners.push(f) };
  const p = createSoundPrefs({ storage: st, win }), seen = [];
  assert.deepEqual(p.get(), { on: false, alsoViewed: false }); assert.equal(reads, 1);
  for (let i = 0; i < 50; i++) p.get(); assert.equal(reads, 1, "get() never touches storage");
  p.subscribe((v) => seen.push(v));
  p.set({ on: true }); assert.deepEqual(p.get(), { on: true, alsoViewed: false }); assert.deepEqual(JSON.parse(m.get("byx.v2.doneSound")), { on: true, alsoViewed: false }); assert.equal(seen.length, 1);
  p.set({ alsoViewed: true }); assert.deepEqual(p.get(), { on: true, alsoViewed: true });
  m.set("byx.v2.doneSound", JSON.stringify({ on: false, alsoViewed: false }));      // another tab turned it off
  listeners[0]({ key: "something.else" }); assert.equal(p.get().on, true, "another key is ignored");
  listeners[0]({ key: "byx.v2.doneSound" }); assert.deepEqual(p.get(), { on: false, alsoViewed: false }); assert.equal(seen.at(-1).on, false);
  m.set("byx.v2.doneSound", JSON.stringify({ on: true })); listeners[0]({ key: null }); assert.equal(p.get().on, true, "storage cleared or replaced: read again");
  const bad = createSoundPrefs({ storage: { getItem() { throw new Error("x"); }, setItem() { throw new Error("y"); } }, win: null });
  assert.deepEqual(bad.get(), { on: false, alsoViewed: false }); assert.doesNotThrow(() => bad.set({ on: true })); assert.equal(bad.get().on, true, "with storage off it still works until reload");
});

test("claim and shown entries that an older build left in storage are removed once, when the instance is made; other keys stay", async () => {
  const { mk } = await setup(), st = store(); st.setItem("byx.v2.dingClaim:old:idle#zz", "1000"); st.setItem("byx.v2.dingClaim:old2:idle", "1000:zz"); st.setItem("byx.v2.dingView:t", "{}"); st.setItem("other", "keep");
  mk(st);
  assert.equal(st.getItem("byx.v2.dingClaim:old:idle#zz"), null); assert.equal(st.getItem("byx.v2.dingClaim:old2:idle"), null);
  assert.equal(st.getItem("other"), "keep"); assert.equal(st.getItem("byx.v2.dingView:t"), null, "the old storage heartbeat is removed too");
  assert.doesNotThrow(() => mk({ getItem() { throw new Error("x"); }, setItem() { throw new Error("x"); }, removeItem() { throw new Error("x"); }, key() { throw new Error("x"); }, length: 3 }), "a broken storage is not an error");
});

test("readSoundPrefs: defaults for missing, broken or wrong-typed values; round-trips through writeSoundPrefs", async () => {
  const { readSoundPrefs, writeSoundPrefs } = await lib("doneSound.js"), off = { on: false, alsoViewed: false };
  assert.deepEqual(readSoundPrefs(store()), off);
  for (const raw of ["{nope", "null", "7", "[]", JSON.stringify({ on: "yes", alsoViewed: 1 })]) { const s = store(); s.setItem("byx.v2.doneSound", raw); assert.deepEqual(readSoundPrefs(s), off, raw); }
  const s = store(); writeSoundPrefs(s, { on: true, alsoViewed: true });
  assert.deepEqual(readSoundPrefs(s), { on: true, alsoViewed: true }); assert.ok(JSON.parse(s.getItem("byx.v2.doneSound")).on === true);
  assert.deepEqual(readSoundPrefs({ getItem() { throw new Error("x"); } }), off);
  assert.doesNotThrow(() => writeSoundPrefs({ setItem() { throw new Error("x"); } }, { on: true }));
});

test("chime.js: with no AudioContext, playChime, primeAudio and unlockAudio do nothing and do not throw", async () => {
  const { playChime, primeAudio, unlockAudio } = await lib("chime.js", "?none");
  assert.equal(await playChime(), false); assert.equal(primeAudio(), false);
  assert.doesNotThrow(() => unlockAudio({ addEventListener() { throw new Error("no"); } })); assert.doesNotThrow(() => unlockAudio());
});

// a stand-in AudioContext: state and resume() are the test's to drive; it counts the oscillators that were started
function fakeAudio({ state = "suspended", resume = "pending" } = {}) {
  const made = { contexts: 0, starts: [] };
  class Ctx {
    constructor() { made.contexts++; this.state = state; this.currentTime = 0; this.destination = {}; made.last = this; }
    resume() { made.resumes = (made.resumes || 0) + 1; if (resume === "ok") { this.state = "running"; return Promise.resolve(); } return new Promise((r) => { this.release = () => { this.state = "running"; r(); }; }); }
    createOscillator() { const o = { type: "", frequency: { setValueAtTime(v) { o.freq = v; } }, connect() {}, start() { made.starts.push(o.freq); }, stop() {} }; return o; }
    createGain() { return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
  }
  globalThis.AudioContext = Ctx;
  return made;
}
const doc = () => { const l = new Map(); return { l, addEventListener: (t, f) => l.set(t, f), removeEventListener: (t) => l.delete(t), fire: (t) => l.get(t) && l.get(t)() }; };

test("chime.js: a chime on a context the browser keeps silent is dropped, not queued for the next click", async () => {
  const made = fakeAudio({ state: "suspended", resume: "pending" });
  try {
    const { playChime } = await lib("chime.js", "?silent");
    assert.equal(await playChime(), false, "no gesture yet: dropped");
    assert.equal(await playChime(), false);
    assert.deepEqual(made.starts, [], "no oscillator was made");
    made.last.release(); await new Promise((r) => setTimeout(r, 20));      // the first click: the browser lets the context run
    assert.deepEqual(made.starts, [], "and nothing plays late, when it wakes");
    assert.equal(await playChime(), true, "a later finish plays");
    assert.deepEqual(made.starts, [659.25, 880]);
  } finally { delete globalThis.AudioContext; }
});

test("chime.js: a suspended context that resume() wakes at once plays; the audio is made only on demand", async () => {
  const made = fakeAudio({ state: "suspended", resume: "ok" });
  try {
    const { playChime, primeAudio } = await lib("chime.js", "?wakes");
    assert.equal(made.contexts, 0, "importing makes no AudioContext");
    assert.equal(await playChime(), true); assert.deepEqual(made.starts, [659.25, 880]); assert.equal(made.contexts, 1);
    assert.equal(primeAudio(), true); assert.equal(made.contexts, 1, "one context is reused");
  } finally { delete globalThis.AudioContext; }
});

test("chime.js: unlockAudio makes no context while the setting is off, and keeps its listeners (the context is suspended again after each chime)", async () => {
  const made = fakeAudio({ state: "suspended", resume: "pending" });
  try {
    const { unlockAudio, canPlayNow } = await lib("chime.js", "?unlock"), d = doc(); let wanted = false;
    const off = unlockAudio(d, () => wanted);
    await d.fire("pointerdown"); assert.equal(made.contexts, 0, "setting off: no AudioContext"); assert.equal(d.l.size, 2); assert.equal(canPlayNow(), false);
    wanted = true;
    await d.fire("keydown"); assert.equal(made.contexts, 1); assert.equal(canPlayNow(), false, "Shift alone: the browser did not wake the context, so this tab cannot play yet");
    made.last.release(); await new Promise((r) => setTimeout(r, 10));
    assert.equal(canPlayNow(), true, "a click woke it: this tab can play"); assert.equal(d.l.size, 2, "the listeners stay for the next wake-up");
    off(); assert.equal(d.l.size, 0, "and the returned function removes them");
  } finally { delete globalThis.AudioContext; }
});

test("chime.js: the context is suspended after a chime ends, woken again for the next, and closed by releaseAudio (also when the setting goes off)", async () => {
  const made = fakeAudio({ state: "suspended", resume: "ok" });
  const C = globalThis.AudioContext;
  C.prototype.suspend = function () { made.suspends = (made.suspends || 0) + 1; this.state = "suspended"; return Promise.resolve(); };
  C.prototype.close = function () { made.closes = (made.closes || 0) + 1; this.state = "closed"; return Promise.resolve(); };
  try {
    const { playChime, releaseAudio, canPlayNow } = await lib("chime.js", "?release");
    assert.equal(canPlayNow(), false, "no context yet");
    assert.equal(await playChime(), true); assert.equal(made.last.state, "running", "running while it sounds"); assert.equal(canPlayNow(), true);
    await new Promise((r) => setTimeout(r, 700));
    assert.equal(made.suspends, 1, "suspended after the chime"); assert.equal(made.last.state, "suspended"); assert.equal(canPlayNow(), true, "this page was unlocked, so it can resume without a new click");
    assert.equal(await playChime(), true, "woken again"); assert.deepEqual(made.starts, [659.25, 880, 659.25, 880]); assert.equal(made.contexts, 1, "the same context");
    releaseAudio(); assert.equal(made.closes, 1); assert.equal(made.last.state, "closed"); assert.equal(canPlayNow(), false, "closed: the next sound needs a new context and a click");
    assert.doesNotThrow(() => releaseAudio(), "closing twice is fine");
    assert.equal(await playChime(), true); assert.equal(made.contexts, 2, "a new one after a release");
  } finally { delete globalThis.AudioContext; }
});

test("chime.js: an AudioContext constructor that throws never breaks the page: every call does nothing", async () => {
  globalThis.AudioContext = class { constructor() { throw new Error("no audio device"); } };
  try {
    const { playChime, primeAudio, unlockAudio, releaseAudio, canPlayNow } = await lib("chime.js", "?throws"), d = doc();
    assert.equal(await playChime(), false); assert.equal(primeAudio(), false); assert.equal(canPlayNow(), false);
    assert.doesNotThrow(() => releaseAudio());
    const off = unlockAudio(d); assert.doesNotThrow(() => d.fire("pointerdown")); await new Promise((r) => setTimeout(r, 10)); assert.equal(await playChime(), false); off();
  } finally { delete globalThis.AudioContext; }
});

test("chime.js: a context that never leaves 'suspended' (no GStreamer plugins, no gesture) drops the chime and cannot play", async () => {
  const made = fakeAudio({ state: "suspended", resume: "pending" });
  try {
    const { playChime, canPlayNow } = await lib("chime.js", "?nogst");
    assert.equal(await playChime(), false); assert.equal(canPlayNow(), false); assert.deepEqual(made.starts, []);
  } finally { delete globalThis.AudioContext; }
});

test("a chat whose turn ended but whose sub-agent or background job still runs is still running: the ding waits for the work to end", async () => {
  const { clock, mk } = await setup(), d = mk();
  await d.observe([T("a", "running")], [], false); clock.t += 5000;
  assert.deepEqual(await d.observe([{ id: "a", status: "idle", activity: { subagents: 0, background: 1, monitors: 0 } }], [], false), [], "Running · 1 background job: no ding");
  clock.t += 5000;
  assert.deepEqual(await d.observe([{ id: "a", status: "idle", activity: null }], [], false), ["a"], "the work ended: now it dings, once");
});

test("settleMs: a finish after background work dings only once the chat has stayed stopped that long; the next turn starting in the gap means no ding; a plain finish or a question dings at once", async () => {
  const { clock, mk } = await setup(), d = mk(store(), { settleMs: 3000 });
  const work = { id: "a", status: "idle", activity: { subagents: 0, background: 1, monitors: 0 } }, quiet = T("a", "idle");
  await d.observe([T("a", "running")], [], false); clock.t += 5000;
  await d.observe([work], [], false); clock.t += 5000;
  assert.equal(d.nextDue(), null, "nothing waits while it runs");
  assert.deepEqual(await d.observe([quiet], [], false), [], "the last job ended: held");
  assert.equal(d.nextDue(), 3000, "due in 3 s");
  clock.t += 140; assert.deepEqual(await d.observe([T("a", "running")], [], false), [], "the next turn started 0.14 s later");
  assert.equal(d.nextDue(), null, "nothing waits");
  clock.t += 20000; assert.deepEqual(await d.observe([quiet], [], false), ["a"], "that turn had no background work: it dings at once");
  // work again: held, then one ding after 3 s
  await d.observe([T("a", "running")], [], false); clock.t += 5000; await d.observe([work], [], false); clock.t += 5000;
  assert.deepEqual(await d.observe([quiet], [], false), []);
  clock.t += 2000; assert.deepEqual(await d.observe([quiet], [], false), [], "2 s: still held"); assert.equal(d.nextDue(), 1000);
  clock.t += 1000; assert.deepEqual(await d.observe([quiet], [], false), ["a"], "3 s stopped: one ding");
  assert.equal(d.nextDue(), null); clock.t += 5000; assert.deepEqual(await d.observe([quiet], [], false), [], "once");
  // a question is never held, even after background work
  await d.observe([T("a", "running")], [], false); clock.t += 5000; await d.observe([work], [], false); clock.t += 5000;
  assert.deepEqual(await d.observe([T("a", "needs_you")], [], false), ["a"], "needs you: at once");
  d.prime([T("a", "running")]); d.prime([quiet]); assert.equal(d.nextDue(), null, "with the sound off nothing is held");
  // a foreground sub-agent during the turn is not background work: the plain finish dings at once
  clock.t += 20000; await d.observe([T("a", "running")], [], false);
  clock.t += 2000; await d.observe([{ id: "a", status: "running", activity: { subagents: 1, background: 0, monitors: 0 } }], [], false);
  clock.t += 2000; assert.deepEqual(await d.observe([quiet], [], false), ["a"], "a foreground sub-agent in the turn: no hold");
});
