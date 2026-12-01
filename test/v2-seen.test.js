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
  seen.observe([{ id: "r1", status: "running" }, { id: "r2", status: "running" }], [], true);
  seen.observe([{ id: "r1", status: "idle" }, { id: "r2", status: "needs_you" }], [], true);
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
