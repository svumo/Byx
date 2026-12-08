"use strict";
// src/sysstats/sampler.ts on a fake clock and fake timers, with a stub reader: the minute tick always runs, the live tick only while someone watches and
// graceMs after the last one leaves, the rings stop at their size, the live ring is emptied when the live tick stops, and two samples never run at once.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createSysStats } = require("../src/sysstats/sampler.ts");
const { CAPS, cheap, full, proc, HOST } = require("./fixtures/sysstats");

// Timers that run only when the test moves the clock. Each records whether it was unref'd.
function clock() {
  let t = 0, seq = 0; const timers = new Map();
  const setTimer = (fn, ms) => { const h = { id: ++seq, at: t + ms, fn, unrefd: false, unref() { this.unrefd = true; } }; timers.set(h.id, h); return h; };
  const clearTimer = (h) => { if (h) timers.delete(h.id); };
  const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };      // lets a reader that answers on a later turn finish
  async function advance(ms) {
    const end = t + ms;
    for (;;) {
      await flush();
      const next = [...timers.values()].sort((a, b) => a.at - b.at)[0];
      if (!next || next.at > end) break;
      t = next.at; timers.delete(next.id); next.fn();
    }
    t = end; await flush();
  }
  return { now: () => t, setTimer, clearTimer, advance, timers, flush };
}
function stub(c, { slow = 0 } = {}) {
  const calls = { cheap: 0, full: 0, inFlight: 0, maxInFlight: 0 };
  const wrap = async (kind, make) => { calls[kind]++; calls.inFlight++; calls.maxInFlight = Math.max(calls.maxInFlight, calls.inFlight); if (slow) await new Promise((r) => setImmediate(r)); calls.inFlight--; return make(); };
  const n = () => c.now() / 1000;
  return { calls, reader: { caps: CAPS, host: () => HOST, cheap: () => wrap("cheap", () => cheap({ t: c.now(), busy: n(), idle: n() })), full: () => wrap("full", () => full({ t: c.now(), busy: n(), idle: n() }, [proc({ pid: 7, ticks: c.now() / 10 })])) } };
}
const make = (c, reader, o = {}) => createSysStats({ reader, terminals: { list: () => [{ id: "t1", pid: 7, live: true }] }, now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer, selfPid: 7, ...o });

test("sampler: no reader means not supported, and nothing runs", async () => {
  const c = clock(), s = createSysStats({ now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer });
  s.start(); const off = s.subscribe(() => {}); await c.advance(120000);
  assert.equal(s.supported, false); assert.equal(s.caps, null); assert.equal(c.timers.size, 0); assert.equal(s.snapshot(), null);
  assert.deepEqual(s.history(), { minute: [], live: [] }); off(); s.stop();
});

test("sampler: the minute tick always runs (unref'd), and fills a ring of 60 points; no live tick without a subscriber", async () => {
  const c = clock(), { reader, calls } = stub(c), s = make(c, reader), got = [];
  s.start(); await c.advance(0);
  assert.equal(calls.cheap, 1, "a baseline at start"); assert.ok([...c.timers.values()].every((h) => h.unrefd), "timers never keep Byx up");
  await c.advance(60000); assert.equal(s.history().minute.length, 1); assert.equal(s.history().minute[0].cpu, 50);
  await c.advance(70 * 60000);
  assert.equal(s.history().minute.length, 60, "an hour"); assert.equal(calls.full, 0, "nobody watched"); assert.equal(s.live, false);
  const off = s.subscribe((e) => got.push(e)); await c.advance(60000); off();
  assert.ok(got.some((e) => e.minute), "a subscriber gets the minute points too");
  s.stop(); assert.equal(c.timers.size, 0); assert.deepEqual(s.history().minute, []);
});

test("sampler: the live tick starts with the first subscriber, pushes a snapshot every liveMs, and stops graceMs after the last leaves; its ring is then emptied", async () => {
  const c = clock(), { reader, calls } = stub(c), logs = [], s = make(c, reader, { log: (l) => logs.push(l) }), a = [], b = [];
  s.start(); await c.advance(0);
  const offA = s.subscribe((e) => a.push(e)); await c.advance(0);
  assert.equal(s.live, true); assert.equal(calls.full, 1, "the first sample at once"); assert.equal(a.length, 1); assert.equal(a[0].snapshot.cpu.pct, null, "nothing to compare with yet");
  await c.advance(5000); assert.equal(a[1].snapshot.cpu.pct, 50); assert.equal(a[1].snapshot.terminals[0].id, "t1"); assert.equal(a[1].snapshot.self.cpu, 100);
  const offB = s.subscribe((e) => b.push(e)); await c.advance(5000);
  assert.equal(calls.full, 3, "a second subscriber does not start a second tick"); assert.equal(b.length, 1);
  offA(); offA(); await c.advance(20000); assert.equal(s.live, true, "one still watching");
  offB(); await c.advance(9000); assert.equal(s.live, true, "within the grace period");
  const offC = s.subscribe(() => {}); await c.advance(0); offC();               // a reload: back within the grace period, nothing restarts
  await c.advance(9999); assert.equal(s.live, true);
  const before = calls.full; await c.advance(10001);
  assert.equal(s.live, false); assert.deepEqual(s.history().live, []); assert.equal(s.snapshot(), null);
  await c.advance(60000); assert.ok(calls.full <= before + 2, "no more live samples");
  s.subscribe(() => {}); await c.advance(0); assert.equal(s.snapshot().cpu.pct, null, "a fresh start: the old counters were dropped");
  await c.advance(400 * 1000); assert.equal(s.history().live.length, 60, "the live ring stops at 60");
  assert.ok(logs.some((l) => /^sample took \d+ ms/.test(l)), "the sample time is logged every 5 min");
  s.stop(); assert.equal(c.timers.size, 0);
});

test("sampler: readers that answer later (promises) never run two samples at once, and a failing reader is logged and does not stop the ticks", async () => {
  const c = clock(), { reader, calls } = stub(c, { slow: 1 }), s = make(c, reader, { liveMs: 60000 });
  s.start(); s.subscribe(() => {}); await c.advance(10 * 60000);
  assert.equal(calls.maxInFlight, 1); assert.ok(calls.full >= 5 && calls.cheap >= 5);
  s.stop();
  const c2 = clock(), logs = []; let n = 0;
  const bad = { caps: CAPS, host: () => HOST, cheap: () => { n++; throw new Error("boom"); }, full: () => Promise.reject(new Error("gone")) };
  const s2 = make(c2, bad, { log: (l) => logs.push(l) }); s2.start(); s2.subscribe(() => {}); await c2.advance(5 * 60000);
  assert.ok(n >= 5, "the minute tick goes on"); assert.ok(logs.some((l) => /boom/.test(l)) && logs.some((l) => /gone/.test(l))); assert.ok(logs.length <= 6, "only the first few failures are logged");
  s2.stop();
});
