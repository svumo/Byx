// The outbox (web/src/lib/outbox.js): queued follow-ups go out for every chat of an engine when its turn is over, whichever chat is on screen, once and in order.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path"), { pathToFileURL } = require("url");
const imp = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", f)).href);
const tickAll = () => new Promise((r) => setTimeout(r, 0));

async function make(o = {}) {
  const { createOutbox } = await imp("lib/outbox.js");
  const s = { t: 1000, list: [{ id: "t1", status: "running" }, { id: "t2", status: "idle" }], sent: [], failed: [], fn: null, reply: () => ({ type: "v2_term_ack" }) };
  s.box = createOutbox({ now: () => s.t, terms: () => s.list, call: async (m) => { s.sent.push([m.id, m.text]); return s.reply(m); }, onFail: (id, why) => s.failed.push([id, why]), setTimer: (fn) => { s.fn = fn; return 1; }, clearTimer: () => { s.fn = null; }, ...o });
  s.tick = async () => { if (s.fn) s.fn(); await tickAll(); };
  return s;
}

test("outbox: a message queued in a chat that is no longer on screen is sent when its turn is over, in order, and the timer stops after", async () => {
  const s = await make();
  s.box.watch((id) => id === "t2");      // the person is looking at t2
  s.box.queue.add("t1", { text: "first" }); s.box.queue.add("t1", { text: "second" }); s.box.arm();
  await s.tick(); assert.deepEqual(s.sent, [], "t1 still works");
  s.list[0].status = "idle"; await s.tick(); assert.deepEqual(s.sent, [["t1", "first"]]);
  await s.tick(); assert.equal(s.sent.length, 1, "the status still reads idle right after a send: wait");
  s.list[0].status = "running"; await s.tick(); s.list[0].status = "idle"; await s.tick();
  assert.deepEqual(s.sent, [["t1", "first"], ["t1", "second"]]);
  await s.tick(); assert.equal(s.fn, null, "nothing queued: no timer");
});

test("outbox: nothing goes out while paused, held, waiting for an answer or not connected", async () => {
  const s = await make(); let hold = true;
  s.box.hold((id) => id === "t1" && hold); s.list[0].status = "idle";
  s.box.queue.add("t1", { text: "a" }); s.box.arm();
  await s.tick(); assert.equal(s.sent.length, 0, "held");
  hold = false; const l = s.list; s.list = null; await s.tick(); assert.equal(s.sent.length, 0, "not connected"); assert.equal(s.box.queue.size("t1"), 1, "and kept");
  s.list = l; l[0].status = "needs_you"; await s.tick(); assert.equal(s.sent.length, 0);
  l[0].status = "idle"; s.box.queue.pause("t1"); await s.tick(); assert.equal(s.sent.length, 0); assert.equal(s.fn, null, "paused by Stop: no timer");
  s.box.queue.resume("t1"); s.box.arm(); await s.tick(); assert.deepEqual(s.sent, [["t1", "a"]]);
});

test("outbox: a failure is told by the view that shows the chat, else by onFail; it is kept and not tried again by itself; busy is tried again", async () => {
  const s = await make(); s.list[0].status = "idle"; let seen = "t2"; const told = [];
  s.box.watch((id, e) => { if (id !== seen) return false; told.push([id, e.type]); return true; });
  s.reply = () => ({ type: "v2_term_error", error: "no" });
  s.box.queue.add("t1", { text: "a" }); s.box.arm(); await s.tick();
  assert.deepEqual(s.failed, [["t1", "no"]]); assert.equal(s.box.queue.list("t1")[0].error, "no");
  await s.tick(); assert.equal(s.sent.length, 1, "no retry loop");
  seen = "t1"; s.t += 5000; s.box.queue.resume("t1"); s.box.arm(); await s.tick(); assert.equal(s.failed.length, 1, "the view said it"); assert.deepEqual(told.at(-1), ["t1", "failed"]);
  s.reply = () => ({ type: "v2_term_error", code: "busy", error: "busy" }); s.box.queue.resume("t1"); s.box.arm(); await s.tick();
  assert.equal(s.box.queue.list("t1")[0].error, ""); s.reply = () => ({ type: "v2_term_ack" }); s.t += 5000; await s.tick(); assert.equal(s.box.queue.size("t1"), 0);
});

test("outbox: the chat view uses the shared one, so leaving the chat does not hold its queue", async (t) => {
  t.after(require("./helpers/mini-dom.js").install());
  const src = require("fs").readFileSync(path.join(__dirname, "..", "web", "src", "app.js"), "utf8");
  assert.match(src, /term: createTermView\(\{[^\n]*outbox: \(\) => outbox/); assert.match(src, /mux: createMux\(\{[^\n]*outbox: \(\) => outbox, outboxFor/); assert.match(src, /remote: createRemoteChat\(\{[^\n]*outboxFor/);
});

test("outbox: a chat that was closed, or whose id now names another chat, gets nothing: its queue is dropped with a notice", async () => {
  const s = await make(); s.list = [{ id: "t5", status: "running", createdAt: 111 }];
  s.box.queue.add("t5", { text: "for the old chat" }); s.box.arm();
  const old = s.list; s.list = null; await s.tick();                                   // the link drops
  s.list = [{ id: "t5", status: "idle", createdAt: 222 }]; await s.tick();              // back: t5 is a new chat there
  assert.deepEqual(s.sent, [], "never into the other chat"); assert.equal(s.box.queue.size("t5"), 0); assert.match(s.failed[0][1], /closed before the message could be sent/);
  s.list = old; old[0].status = "idle"; s.box.queue.add("t5", { text: "a" }); s.box.queue.add("t5", { text: "b" }); s.box.arm(); s.box.queue.pause("t5");
  s.list = []; s.box.pump();
  assert.equal(s.box.queue.size("t5"), 0); assert.match(s.failed[1][1], /its 2 messages/, "a removed chat's queue is said, not dropped silently"); assert.equal(s.sent.length, 0);
});
