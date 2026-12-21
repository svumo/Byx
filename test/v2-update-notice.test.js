// The update notice's console state (web/src/lib/updateNotice.js): what Byx Desktop's shell says about a newer version (update_status), whether the What's new ring is on,
// and how often the window asks. A fake shell and fake storage: no window, no timers of its own.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");

const lib = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", f)).href);

const status = (o = {}) => ({ auto: true, version: null, notes: "", phase: "idle", percent: null, error: null, ...o });
const memory = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => void m.set(k, String(v)), removeItem: (k) => void m.delete(k), m }; };
/** A fake shell: answers the status it is given; counts the calls. */
const fakeShell = (first) => {
  const s = { calls: { status: 0, install: 0, setAuto: [] }, now: first, present: true };
  s.has = () => s.present;
  s.status = async () => { s.calls.status++; return s.now; };
  s.install = async () => { s.calls.install++; };
  s.setAuto = async (on) => { s.calls.setAuto.push(on); return on; };
  return s;
};
const fakeTimers = () => { const t = { set(fn, ms) { t.last = { fn, ms }; return 1; }, clear() { t.last = null; }, last: null }; return t; };
const make = async (shell, storage, extra = {}) => {
  const { createUpdateNotice } = await lib("lib/updateNotice.js");
  return createUpdateNotice({ shell, storage, timers: fakeTimers(), ...extra });
};

test("a newer version nobody has looked at rings; looking stops it, also after a reload; a later version rings again", async () => {
  const storage = memory(), shell = fakeShell(status({ version: "2.3.0", notes: "A thing." }));
  const n = await make(shell, storage);
  assert.equal(n.ring(), false, "nothing known before the first answer");
  await n.refresh();
  assert.equal(n.ring(), true, "a version, nothing seen");
  assert.equal(n.get().version, "2.3.0");
  n.markSeen();
  assert.equal(n.ring(), false, "looked at");
  assert.equal(n.get().version, "2.3.0", "the banner still has it");
  const again = await make(shell, storage);
  await again.refresh();
  assert.equal(again.ring(), false, "still off for a new instance on the same storage (a reload)");
  shell.now = status({ version: "2.4.0" });
  await again.refresh();
  assert.equal(again.ring(), true, "a later version rings again");
  assert.equal(again.ringVersion(), "2.4.0");
});

test("with no shell (a Server's browser console) the status is never asked and nothing rings", async () => {
  const shell = fakeShell(status({ version: "2.3.0" }));
  shell.present = false;
  const n = await make(shell, memory());
  await n.refresh();
  n.start();
  assert.equal(shell.calls.status, 0);
  assert.equal(n.ring(), false);
  assert.equal(n.get(), null);
});

test("it asks every second while an update is being worked on, and every 5 minutes otherwise", async () => {
  const { FAST_MS, SLOW_MS } = await lib("lib/updateNotice.js");
  assert.deepEqual([FAST_MS, SLOW_MS], [1000, 5 * 60 * 1000]);
  const shell = fakeShell(status({ version: "2.3.0" })), timers = fakeTimers();
  const { createUpdateNotice } = await lib("lib/updateNotice.js");
  const n = createUpdateNotice({ shell, storage: memory(), timers });
  await n.refresh();
  assert.equal(n.interval(), SLOW_MS, "idle");
  for (const phase of ["checking", "asking", "downloading", "installing"]) {
    shell.now = status({ version: "2.3.0", phase, percent: phase === "downloading" ? 10 : null });
    await n.refresh();
    assert.equal(n.interval(), FAST_MS, phase);
  }
  shell.now = status({ version: "2.3.0", phase: "failed", error: "It did not work." });
  await n.refresh();
  assert.equal(n.interval(), SLOW_MS, "failed waits for a click, no need to ask every second");
  shell.now = status({ version: "2.3.0", phase: "downloading", percent: 40 });
  n.start();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(timers.last.ms, FAST_MS, "the next ask is scheduled one second out");
  shell.now = status({ version: "2.3.0" });
  await timers.last.fn();
  assert.equal(timers.last.ms, SLOW_MS, "and back to the slow interval when idle");
  n.stop();
  assert.equal(timers.last, null);
});

test("a hidden window skips the ask: the poll helper decides", async () => {
  let hidden = true;
  const shell = fakeShell(status({ version: "2.3.0" })), timers = fakeTimers();
  const poll = (fn) => () => { if (!hidden) return fn(); };
  const { createUpdateNotice } = await lib("lib/updateNotice.js");
  const n = createUpdateNotice({ shell, storage: memory(), timers, poll });
  n.start();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(shell.calls.status, 1, "the first ask at load is not skipped");
  await timers.last.fn();
  assert.equal(shell.calls.status, 1, "a timer tick while hidden asks nothing");
  hidden = false;
  await timers.last.fn();
  assert.equal(shell.calls.status, 2);
});

test("a version that arrives while What's new is open and the window is visible counts as looked at", async () => {
  let viewing = false;
  const shell = fakeShell(status()), storage = memory();
  const n = await make(shell, storage, { viewing: () => viewing });
  await n.refresh();
  shell.now = status({ version: "2.3.0" });
  viewing = true;
  await n.refresh();
  assert.equal(n.ring(), false, "seen on arrival");
  shell.now = status({ version: "2.4.0" });
  viewing = false;
  await n.refresh();
  assert.equal(n.ring(), true, "page not open: it rings");
  viewing = true;
  n.look();
  assert.equal(n.ring(), false, "opening What's new marks it");
});

test("listeners hear about a change, not about the same answer again", async () => {
  const shell = fakeShell(status({ version: "2.3.0" })), seen = [];
  const n = await make(shell, memory());
  n.subscribe((s) => seen.push(s.phase + ":" + n.ring()));
  await n.refresh(); await n.refresh();
  assert.deepEqual(seen, ["idle:true"], "the second, equal answer is silent");
  shell.now = status({ version: "2.3.0", phase: "downloading", percent: 5 });
  await n.refresh();
  shell.now = status({ version: "2.3.0", phase: "downloading", percent: 6 });
  await n.refresh();
  assert.deepEqual(seen, ["idle:true", "downloading:true", "downloading:true"]);
});

test("install and the switch go through the shell; a failed save is told, and the switch is not changed", async () => {
  const shell = fakeShell(status({ version: "2.3.0" }));
  const n = await make(shell, memory());
  await n.refresh();
  await n.install();
  assert.equal(shell.calls.install, 1);
  assert.equal(await n.setAuto(false), false);
  assert.deepEqual(shell.calls.setAuto, [false]);
  assert.equal(n.get().auto, false);
  shell.setAuto = async () => { throw new Error("disk full"); };
  await assert.rejects(() => n.setAuto(true), /disk full/);
  assert.equal(n.get().auto, false, "still what it was");
  shell.install = async () => { throw new Error("An update is already in progress."); };
  await n.install();
  assert.equal(n.get().error, "An update is already in progress.", "a refusal shows as the banner's sentence");
});

test("a status the shell sends in a wrong shape is cleaned, never trusted", async () => {
  const { cleanStatus } = await lib("lib/updateNotice.js");
  assert.deepEqual(cleanStatus(null), null);
  assert.deepEqual(cleanStatus("x"), null);
  const c = cleanStatus({ auto: "yes", version: 5, notes: { a: 1 }, phase: "exploding", percent: "40", error: 7 });
  assert.deepEqual(c, { auto: true, version: "", notes: "", phase: "idle", percent: null, error: "" });
  const ok = cleanStatus({ auto: false, version: "2.3.0", notes: "x".repeat(900), phase: "downloading", percent: 140.7, error: null });
  assert.equal(ok.auto, false);
  assert.equal(ok.notes.length, 300, "never longer than the shell makes it");
  assert.equal(ok.percent, 100);
  assert.equal(cleanStatus({ version: "<b>2.3.0</b>", phase: "idle" }).version, "", "a version that is not a version is no offer");
});
