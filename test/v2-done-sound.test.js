"use strict";
// lib/doneSound.js: which chats ding when they stop working, per-device prefs, and lib/chime.js without an AudioContext.
const test = require("node:test"), assert = require("node:assert/strict"), path = require("path"), { pathToFileURL } = require("url");
const lib = (n) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", n)).href);
const store = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } };
};
const T = (id, status) => ({ id, status });
const setup = async (opts = {}) => {
  const { createDoneSound } = await lib("doneSound.js"); const clock = { t: 100000 };
  const mk = (storage = store(), o = {}) => createDoneSound({ storage, now: () => clock.t, ...o });
  return { clock, mk, storage: store() };
};

test("running -> idle, needs_you or failed returns the id once; idle -> idle and a repeat render return nothing", async () => {
  for (const to of ["idle", "needs_you", "failed"]) {
    const { clock, mk } = await setup(), d = mk();
    assert.deepEqual(d.observe([T("a", "running")], [], false), []);
    clock.t += 5000;
    assert.deepEqual(d.observe([T("a", to)], [], false), ["a"], to);
    clock.t += 5000;
    assert.deepEqual(d.observe([T("a", to)], [], false), [], "a repeat render");
  }
  const { clock, mk } = await setup(), d = mk();
  d.observe([T("a", "idle")], [], false); clock.t += 5000;
  assert.deepEqual(d.observe([T("a", "idle")], [], false), [], "idle -> idle");
  d.observe([T("a", "needs_you")], [], false); clock.t += 5000;
  assert.deepEqual(d.observe([T("a", "idle")], [], false), [], "needs_you -> idle is not a finish");
});

test("the first sight of a chat never dings, also after prime()", async () => {
  const { clock, mk } = await setup(), d = mk();
  for (const s of ["idle", "failed", "needs_you", "running"]) assert.deepEqual(mk().observe([T("x", s)], [], false), [], s);
  const p = mk(); p.prime([T("a", "running"), T("b", "idle")]);
  assert.deepEqual(p.observe([T("a", "running"), T("b", "idle")], [], false), []);
  clock.t += 5000;
  assert.deepEqual(p.observe([T("a", "idle"), T("b", "idle")], [], false), ["a"], "a chat that was running when primed still dings when it ends");
  // finished while the setting was off: prime() keeps up, so turning it on later does not ding for it
  const q = mk(); q.prime([T("c", "running")]); clock.t += 5000; q.prime([T("c", "idle")]); clock.t += 5000;
  assert.deepEqual(q.observe([T("c", "idle")], [], false), []);
});

test("a chat on screen in a visible, focused window is quiet; in the background it dings; alsoViewed makes it ding too", async () => {
  const { clock, mk } = await setup();
  const run = (viewing, opts, onScreen = ["a"]) => { const d = mk(store()); d.observe([T("a", "running")], onScreen, viewing, opts); clock.t += 5000; return d.observe([T("a", "idle")], onScreen, viewing, opts); };
  assert.deepEqual(run(true), [], "viewing");
  assert.deepEqual(run(false), ["a"], "not viewing");
  assert.deepEqual(run(true, { alsoViewed: true }), ["a"], "alsoViewed");
  assert.deepEqual(run(true, {}, ["b"]), ["a"], "another chat is on screen");
});

test("two chats finishing in one call are one chime; a third 1 s later is dropped; one after the gap dings", async () => {
  const { clock, mk } = await setup(), d = mk();
  d.observe([T("a", "running"), T("b", "running"), T("c", "running")], [], false); clock.t += 5000;
  assert.deepEqual(d.observe([T("a", "idle"), T("b", "failed"), T("c", "running")], [], false), ["a", "b"]);
  clock.t += 1000;
  assert.deepEqual(d.observe([T("a", "idle"), T("b", "failed"), T("c", "idle")], [], false), [], "inside gapMs");
  d.observe([T("c", "running")], [], false); clock.t += 2000;
  assert.deepEqual(d.observe([T("c", "idle")], [], false), ["c"], "after gapMs");
});

test("two instances on one storage play a change once; after claimMs it plays again; a storage error plays", async () => {
  const { clock, mk } = await setup(), st = store(), one = mk(st), two = mk(st);
  const step = (d, s) => d.observe([T("a", s)], [], false);
  step(one, "running"); step(two, "running"); clock.t += 5000;
  assert.deepEqual(step(one, "idle"), ["a"]);
  assert.deepEqual(step(two, "idle"), [], "claimed by the first");
  assert.ok([...Array(st.length).keys()].some((i) => st.key(i).startsWith("byx.v2.dingClaim:a:idle")));
  clock.t += 5000; step(one, "running"); step(two, "running"); clock.t += 1000;
  assert.deepEqual(step(two, "idle"), ["a"], "the claim is older than claimMs");
  const bad = { getItem() { throw new Error("off"); }, setItem() { throw new Error("full"); } }, d = mk(bad);
  step(d, "running"); clock.t += 5000;
  assert.deepEqual(step(d, "idle"), ["a"], "storage error falls back to playing");
});

test("old claim keys are cleaned up", async () => {
  const { clock, mk } = await setup(), st = store(); st.setItem("byx.v2.dingClaim:old:idle", "1000:zz"); st.setItem("other", "keep");
  const d = mk(st); d.observe([T("a", "running")], [], false); clock.t += 5000; d.observe([T("a", "idle")], [], false);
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

test("chime.js: with no AudioContext, playChime and unlockAudio do nothing and do not throw", async () => {
  const { playChime, unlockAudio } = await lib("chime.js");
  assert.doesNotThrow(() => playChime()); assert.doesNotThrow(() => unlockAudio({ addEventListener() { throw new Error("no"); } })); assert.doesNotThrow(() => unlockAudio());
});
