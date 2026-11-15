// v2 usage: section normalising, the 60 s poller (cache, stale on failure, no overlap, pushes to listeners) and the swap suggestion.
const test = require("node:test");
const assert = require("node:assert");
const U = require("../v2/usage");

const claude = (name, five, week, extra = {}) => ({ id: "claude-" + name, title: "Claude · " + name, subtitle: "max", meters: [{ label: "5h", percent: five, resetAt: 1700000000000 }, ...(week == null ? [] : [{ label: "7d", percent: week, resetAt: 1700600000000 }]), { label: "7d opus", percent: 5 }], ...extra });

test("normalize maps claude-<name> to the account, picks the 5h and 7d meters, rounds, and keeps errors", () => {
  const r = U.normalize([claude("spare", 61.6, 40), { id: "claude-personal", title: "Claude · personal", meters: [], error: "not logged in" }, { id: "glm", title: "GLM", meters: [{ label: "Tokens", percent: 12 }] }, { id: "github", title: "GitHub", meters: [] }, null, { nope: 1 }]);
  assert.deepEqual(r.map((a) => [a.id, a.kind]), [["spare", "claude"], ["personal", "claude"], ["glm", "glm"], ["github", "github"]]);
  assert.equal(r[0].pct5h, 62); assert.equal(r[0].pct7d, 40); assert.equal(r[0].resetAt, 1700000000000); assert.equal(r[0].resetAt7d, 1700600000000); assert.equal(r[0].subtitle, "max");
  assert.equal(r[0].meters.length, 3);
  assert.equal(r[1].pct5h, null); assert.equal(r[1].error, "not logged in");
  assert.equal(r[2].pct5h, 12, "no 5h label: the first meter stands in");
  assert.deepEqual(U.normalize(undefined), []);
});

test("suggestSwap: only at the threshold, to the same kind with the most headroom, never to an errored or full account", () => {
  const acc = U.normalize([claude("spare", 94, 50), claude("work", 31, 10), claude("personal", 78, 20), { id: "glm", title: "GLM", meters: [{ label: "Tokens", percent: 5 }] }]);
  assert.deepEqual(U.suggestSwap(acc, { current: "spare" }), { from: "spare", to: "work", fromPct: 94, toPct: 31, reason: "spare is at 94% of its 5h limit; work has 69% free" });
  assert.equal(U.suggestSwap(acc, { current: "personal" }), null, "78% is under the 90% threshold");
  assert.equal(U.suggestSwap(acc, { current: "personal", threshold: 75 }).to, "work");
  assert.equal(U.suggestSwap(acc, { current: "nobody" }), null);
  assert.equal(U.suggestSwap(acc, { current: "glm" }), null, "glm is at 5%");
  const noneFree = U.normalize([claude("spare", 95, 1), claude("work", 92, 1), claude("personal", 100, 1, { error: "x" })]);
  assert.equal(U.suggestSwap(noneFree, { current: "spare" }), null, "nobody has room");
  const withErr = U.normalize([claude("spare", 95, 1), claude("work", 10, 1, { error: "token expired" }), claude("personal", 50, 1)]);
  assert.equal(U.suggestSwap(withErr, { current: "spare" }).to, "personal", "an errored account is not offered");
  const glmCur = U.normalize([{ id: "glm", title: "GLM", meters: [{ label: "Tokens", percent: 97 }] }, claude("work", 1, 1)]);
  assert.equal(U.suggestSwap(glmCur, { current: "glm" }), null, "a different family is never suggested as a swap target");
});

test("the server attaches each account's own suggestion to the rows it pushes (the page does not repeat the rule)", async () => {
  const p = U.createUsagePoller({ load: async () => [claude("spare", 94, 50), claude("work", 31, 10), claude("personal", 78, 20), { id: "glm", title: "GLM", meters: [{ label: "Tokens", percent: 5 }] }], setTimer: () => ({ unref() {} }), clearTimer() {} });
  await p.poll(); const by = Object.fromEntries(p.get().accounts.map((a) => [a.id, a]));
  assert.equal(by.spare.suggest.to, "work"); assert.deepEqual(by.spare.suggest, U.suggestSwap(p.get().accounts, { current: "spare" }));
  assert.equal(by.work.suggest, null); assert.equal(by.personal.suggest, null, "78% is under the threshold"); assert.equal(by.glm.suggest, null);
  assert.deepEqual(U.withSuggest([]), []);
});

test("poller: polls on start and on the interval, pushes each success, keeps the last numbers (stale) when a poll fails, never overlaps", async () => {
  let n = 0, fail = false, release; const pushed = [], logs = [], timers = [];
  const gate = () => new Promise((r) => { release = r; });
  let mode = "now";
  const load = async () => { n++; if (fail) throw new Error("boom " + n); if (mode === "gated") await gate(); return [claude("spare", n, null)]; };
  let t = 1000;
  const p = U.createUsagePoller({ load, now: () => t, onUpdate: (u) => pushed.push(u), log: (s) => logs.push(s), setTimer: (fn, ms) => { timers.push({ fn, ms }); return { unref() {} }; }, clearTimer: () => timers.pop() });
  assert.deepEqual(p.get(), { accounts: [], at: 0, stale: true });
  p.start(); p.start();                                   // a second start does nothing
  await p.poll();
  assert.equal(n, 1, "start polled once straight away (and the explicit poll joined it)");
  assert.equal(timers.length, 1); assert.equal(timers[0].ms, 60000);
  assert.equal(pushed.length, 1); assert.equal(pushed[0].accounts[0].pct5h, 1); assert.equal(pushed[0].stale, false); assert.equal(pushed[0].at, 1000);
  t = 2000; await timers[0].fn();
  assert.equal(n, 2); assert.equal(p.get().accounts[0].pct5h, 2); assert.equal(p.get().at, 2000);
  fail = true; t = 3000; await p.poll();
  assert.equal(p.get().stale, true); assert.equal(p.get().accounts[0].pct5h, 2, "last good numbers kept"); assert.equal(p.get().at, 2000);
  assert.equal(pushed.length, 2, "a failed poll pushes nothing"); assert.match(logs[0], /usage poll failed: boom 3/);
  fail = false; mode = "gated";
  const a = p.poll(), b = p.poll();
  assert.equal(n, 4, "two overlapping polls share one load"); release(); await Promise.all([a, b]);
  assert.equal(p.get().stale, false);
  const snap = p.get(); snap.accounts[0].pct5h = 99; assert.notEqual(p.get().accounts[0].pct5h, 99, "get() hands out copies");
  p.stop(); assert.equal(timers.length, 0);
});

test("poller survives a throwing listener and a non-array load result", async () => {
  const logs = [];
  const p = U.createUsagePoller({ load: async () => "garbage", onUpdate: () => { throw new Error("listener broke"); }, log: (s) => logs.push(s), setTimer: () => ({ unref() {} }), clearTimer() {} });
  await p.poll();
  assert.deepEqual(p.get().accounts, []); assert.equal(p.get().stale, false); assert.match(logs[0], /listener broke/);
});
