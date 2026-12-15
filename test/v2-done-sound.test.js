"use strict";
// lib/doneSound.js: which chats ding when they stop working, which tab plays, per-device prefs, and lib/chime.js (with and without an AudioContext).
const test = require("node:test"), assert = require("node:assert/strict"), path = require("path"), { pathToFileURL } = require("url");
const lib = (n, q = "") => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", n)).href + q);
const store = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } };
};
const T = (id, status) => ({ id, status });
// locks: null so the storage claim is used (node 24 has a real navigator.locks); settleMs 0 so a test does not wait for the 100 ms the page waits
const setup = async () => {
  const { createDoneSound } = await lib("doneSound.js"); const clock = { t: 100000 };
  const mk = (storage = store(), o = {}) => createDoneSound({ storage, now: () => clock.t, locks: null, settleMs: 0, ...o });
  return { clock, mk };
};
// the Web Locks API as far as the page uses it: request(name, { ifAvailable }, cb); a lock is held until cb's promise settles
const fakeLocks = () => {
  const held = new Set();
  return { held, request(name, opts, cb) { if (held.has(name)) return Promise.resolve(cb(null)); held.add(name); return Promise.resolve(cb({ name })).finally(() => held.delete(name)); } };
};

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

test("two instances on one storage play a change once; after claimMs it plays again; a storage error plays", async () => {
  const { clock, mk } = await setup(), st = store(), one = mk(st), two = mk(st);
  const step = (d, s) => d.observe([T("a", s)], [], false);
  await step(one, "running"); await step(two, "running"); clock.t += 5000;
  assert.deepEqual(await step(one, "idle"), ["a"]);
  assert.deepEqual(await step(two, "idle"), [], "claimed by the first");
  assert.ok([...Array(st.length).keys()].some((i) => st.key(i).startsWith("byx.v2.dingClaim:a:idle")));
  clock.t += 5000; await step(one, "running"); await step(two, "running"); clock.t += 1000;
  assert.deepEqual(await step(two, "idle"), ["a"], "the claim is older than claimMs");
  const bad = { getItem() { throw new Error("off"); }, setItem() { throw new Error("full"); } }, d = mk(bad);
  await step(d, "running"); clock.t += 5000;
  assert.deepEqual(await step(d, "idle"), ["a"], "storage error falls back to playing");
});

test("a tie: both tabs read 'no claim' before either writes, and only one plays (storage claim)", async () => {
  const { clock, mk } = await setup(), st = store(), key = "byx.v2.dingClaim:a:idle";
  let one, two, armed = false;
  // when the first tab reads the claim, the second tab runs its own read and write first: both have read "no claim" before either claim is settled
  const tabOne = { ...st, getItem(k) { const v = st.getItem(k); if (armed && k === key) { armed = false; secondRun = two.observe([T("a", "idle")], [], false); } return v; }, setItem: (k, v) => st.setItem(k, v), removeItem: (k) => st.removeItem(k), key: (i) => st.key(i), get length() { return st.length; } };
  let secondRun;
  one = mk(tabOne); two = mk(st);
  await one.observe([T("a", "running")], [], false); await two.observe([T("a", "running")], [], false); clock.t += 5000;
  armed = true;
  const first = await one.observe([T("a", "idle")], [], false), second = await secondRun;
  assert.equal(first.length + second.length, 1, "exactly one plays: " + JSON.stringify([first, second]));
});

test("Web Locks: the first tab to take the lock plays, the other finds it taken; the lock is held for claimMs", async () => {
  const { clock, mk } = await setup(), locks = fakeLocks(), release = [];
  const wait = () => new Promise((r) => release.push(r)), st = store();
  const one = mk(st, { locks, wait }), two = mk(st, { locks, wait });
  await one.observe([T("a", "running")], [], false); await two.observe([T("a", "running")], [], false); clock.t += 5000;
  const [x, y] = await Promise.all([one.observe([T("a", "idle")], [], false), two.observe([T("a", "idle")], [], false)]);
  assert.equal(x.length + y.length, 1, "one plays: " + JSON.stringify([x, y]));
  assert.ok(locks.held.has("byx.v2.dingClaim:a:idle"), "the lock is still held (claimMs not over)");
  release.forEach((r) => r());
  // the same chat in the same tab finishing again inside claimMs is its own claim, so it still plays
  const solo = mk(store(), { locks: fakeLocks(), wait: () => new Promise(() => {}) });
  await solo.observe([T("b", "running")], [], false); clock.t += 5000; assert.deepEqual(await solo.observe([T("b", "idle")], [], false), ["b"]);
  await solo.observe([T("b", "running")], [], false); clock.t += 2000; assert.deepEqual(await solo.observe([T("b", "idle")], [], false), ["b"], "own claim");
  // locks that throw: fall back to the storage claim, which plays
  const broken = { request() { throw new Error("no locks here"); } }, f = mk(store(), { locks: broken });
  await f.observe([T("c", "running")], [], false); clock.t += 5000; assert.deepEqual(await f.observe([T("c", "idle")], [], false), ["c"]);
});

test("old claim keys are cleaned up", async () => {
  const { clock, mk } = await setup(), st = store(); st.setItem("byx.v2.dingClaim:old:idle", "1000:zz"); st.setItem("other", "keep");
  const d = mk(st); await d.observe([T("a", "running")], [], false); clock.t += 5000; await d.observe([T("a", "idle")], [], false);
  assert.equal(st.getItem("byx.v2.dingClaim:old:idle"), null); assert.equal(st.getItem("other"), "keep");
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

test("chime.js: unlockAudio makes no context while the setting is off, and leaves its listeners until the context runs", async () => {
  const made = fakeAudio({ state: "suspended", resume: "pending" });
  try {
    const { unlockAudio } = await lib("chime.js", "?unlock"), d = doc(); let wanted = false;
    unlockAudio(d, () => wanted);
    await d.fire("pointerdown"); assert.equal(made.contexts, 0, "setting off: no AudioContext, listeners kept"); assert.equal(d.l.size, 2);
    wanted = true;
    await d.fire("keydown"); assert.equal(made.contexts, 1); assert.equal(d.l.size, 2, "Shift alone: the browser did not wake the context, so the listeners stay");
    made.last.release(); await new Promise((r) => setTimeout(r, 10));
    await d.fire("keydown"); assert.equal(d.l.size, 0, "once the context reports running, they are removed");
  } finally { delete globalThis.AudioContext; }
});
