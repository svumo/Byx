"use strict";
// lib/doneSound.js: which chats ding when they stop working, which tab plays, per-device prefs, and lib/chime.js (with and without an AudioContext).
const test = require("node:test"), assert = require("node:assert/strict"), path = require("path"), { pathToFileURL } = require("url");
const lib = (n, q = "") => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", n)).href + q);
const store = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } };
};
const T = (id, status) => ({ id, status });
// locks: null so the storage claim is used (node 24 has a real navigator.locks). The settle time passes on the test's clock (10 ms each), as it does in the page, so a tab that comes after another
// one has a later claim time.
const setup = async () => {
  const { createDoneSound } = await lib("doneSound.js"); const clock = { t: 100000 };
  const mk = (storage = store(), o = {}) => createDoneSound({ storage, now: () => clock.t, locks: null, settleMs: 0, wait: () => { clock.t += 10; return Promise.resolve(); }, ...o });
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

test("a tie: both tabs claim at the same moment and both wait for each other's entry, and only one plays (storage claim)", async () => {
  const { clock, mk } = await setup();
  for (let round = 0; round < 25; round++) {      // the tab ids are random, so both orders are tried
    const gates = [], st = store(), wait = () => new Promise((r) => gates.push(r)), one = mk(st, { wait }), two = mk(st, { wait }), key = (s) => ({ id: "a", status: s });
    await one.observe([T("a", "running")], [], false); await two.observe([T("a", "running")], [], false); clock.t += 5000;
    const x = one.observe([T("a", "idle")], [], false), y = two.observe([T("a", "idle")], [], false);      // both write their entry (same time) before either has waited
    await new Promise((r) => setTimeout(r, 5)); gates.forEach((r) => r());
    const [a, b] = await Promise.all([x, y]);
    assert.equal(a.length + b.length, 1, "exactly one plays: " + JSON.stringify([a, b]));
  }
  // a write that reaches the other tab late: the tab that waited sees the earlier entry of the other, so both agree on the same winner
  const st = store(), early = mk(st), late = mk(st); await early.observe([T("b", "running")], [], false); await late.observe([T("b", "running")], [], false); clock.t += 5000;
  assert.deepEqual(await early.observe([T("b", "idle")], [], false), ["b"]); assert.deepEqual(await late.observe([T("b", "idle")], [], false), [], "the later claim loses");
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

test("a tab that cannot play now (no click yet) never takes the claim: the tab that can play plays, with locks and with storage", async () => {
  const { clock, mk } = await setup();
  for (const kind of ["storage", "locks"]) {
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

test("a tab that is not looking at a chat stays quiet for it while another tab of the browser is; a chat nobody looks at still chimes", async () => {
  const { clock, mk } = await setup();
  for (const kind of ["storage", "locks"]) {
    const st = store(), opts = kind === "locks" ? { locks: fakeLocks(), wait: () => new Promise(() => {}) } : {};
    const front = mk(st, opts), back = mk(st, opts);
    front.viewing(["a"]); back.viewing([]);      // the front tab is looked at and shows chat a; the other tab is behind
    assert.equal([...Array(st.length).keys()].filter((i) => st.key(i).startsWith("byx.v2.dingView:")).length, 1, kind + ": the front tab told the others");
    await front.observe([T("a", "running"), T("b", "running")], ["a"], true); await back.observe([T("a", "running"), T("b", "running")], ["a"], false); clock.t += 5000;
    // no matter which tab hears of the finish first, or how late: the back tab does not play a (no waiting involved)
    assert.deepEqual(await back.observe([T("a", "idle"), T("b", "running")], ["a"], false), [], kind + ": the back tab stays quiet for a");
    assert.deepEqual(await front.observe([T("a", "idle"), T("b", "running")], ["a"], true), [], kind + ": and so does the front tab");
    clock.t += 5000;
    assert.deepEqual(await back.observe([T("a", "idle"), T("b", "idle")], ["a"], false), ["b"], kind + ": b is not looked at by anyone: it chimes");
    assert.deepEqual(await front.observe([T("a", "idle"), T("b", "idle")], ["a"], true), [], kind + ": once");
    // alsoViewed: the other tab plays it as well
    clock.t += 5000; await front.observe([T("a", "running")], ["a"], true); await back.observe([T("a", "running")], ["a"], false); clock.t += 5000;
    assert.deepEqual(await back.observe([T("a", "idle")], ["a"], false, { alsoViewed: true }), ["a"], kind + ": alsoViewed");
    clock.t += 5000;
  }
});

test("the 'shown' entry: kept fresh by the heartbeat, gone when the tab stops being looked at, expired when the tab went away, harmless when storage is off", async () => {
  const { clock, mk } = await setup(), st = store(), front = mk(st), back = mk(st), step = (d, s) => d.observe([T("a", s)], [], false);
  const entries = () => [...Array(st.length).keys()].map((i) => st.key(i)).filter((k) => k.startsWith("byx.v2.dingView:"));
  front.viewing([]); assert.equal(entries().length, 0, "nothing written while nobody looks");
  front.viewing(["a", "a"]); assert.equal(entries().length, 1); const k = entries()[0]; assert.deepEqual(JSON.parse(st.getItem(k)).ids, ["a"]);
  const before = st.getItem(k); clock.t += 1000; front.viewing(["a"]); assert.equal(st.getItem(k), before, "the same set again soon is not written again");
  clock.t += 2000; front.viewing(["a"]); assert.notEqual(st.getItem(k), before, "but it is refreshed every few seconds");
  await step(back, "running"); clock.t += 1000; assert.deepEqual(await step(back, "idle"), [], "looked at in the front tab");
  front.viewing([]); assert.equal(entries().length, 0, "the window lost focus: the entry is removed at once");
  clock.t += 5000; await step(back, "running"); clock.t += 3000; assert.deepEqual(await step(back, "idle"), ["a"], "nobody looks: it chimes");
  front.viewing(["a"]); clock.t += 5000; await step(back, "running"); clock.t += 11000;      // the front tab was closed or crashed: its entry is not renewed
  assert.deepEqual(await step(back, "idle"), ["a"], "an expired entry is ignored");
  st.setItem("byx.v2.dingView:zz", "{nope"); clock.t += 5000; await step(back, "running"); clock.t += 3000; assert.deepEqual(await step(back, "idle"), ["a"], "a broken entry is ignored");
  const off = mk({ getItem() { throw new Error("off"); }, setItem() { throw new Error("full"); }, removeItem() { throw new Error("x"); } });
  assert.doesNotThrow(() => off.viewing(["a"])); assert.doesNotThrow(() => off.viewing([]));
});

test("the trace says which claim path ran and what each tab decided", async () => {
  const { clock, mk } = await setup(), seen = [], d = mk(store(), { trace: (e) => seen.push(e) });
  assert.equal(d.path, "storage"); assert.equal(seen[0].ev, "init"); assert.equal(seen[0].path, "storage");
  await d.observe([T("a", "running")], ["a"], true); clock.t += 5000; await d.observe([T("a", "idle")], ["a"], true);
  const o = seen.find((e) => e.ev === "observe"); assert.deepEqual(o.looked, ["a:idle"]); assert.equal(o.viewing, true);
  clock.t += 5000; await d.observe([T("b", "running")], [], false); clock.t += 5000; await d.observe([T("b", "idle")], [], false);
  assert.ok(seen.some((e) => e.ev === "claim" && e.path === "storage" && e.won === true && e.id === "b"), "the storage claim is traced with its path");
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
