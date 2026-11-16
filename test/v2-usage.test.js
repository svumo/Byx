// The swap suggestion and the pushes of the usage service to the pages (the rules that used to live in v2/usage.js; the poller itself is tested in usage-service.test.js).
const test = require("node:test");
const assert = require("node:assert");
const U = require("../usage");
const { usageRig } = require("./helpers/usage-rig");

const row = (id, five, week, extra = {}) => ({ id, kind: "claude", name: "Claude · " + id, pct5h: five, pct7d: week == null ? null : week, ...extra });

test("suggestSwap: only at the stop point, to the same kind with the most headroom, never to an errored, stale or full account", () => {
  const acc = [row("spare", 94, 50), row("work", 31, 10), row("personal", 78, 20), { id: "glm", kind: "glm", pct5h: 5, pct7d: null }];
  assert.deepEqual(U.suggestSwap(acc, { current: "spare" }), { from: "spare", to: "work", fromPct: 94, toPct: 31, reason: "spare is at 94% of its 5h limit; work has 69% free" });
  assert.equal(U.suggestSwap(acc, { current: "personal" }), null, "78% is under the stop point");
  assert.equal(U.suggestSwap(acc, { current: "personal", threshold: 75 }).to, "work");
  assert.equal(U.suggestSwap(acc, { current: "nobody" }), null);
  assert.equal(U.suggestSwap(acc, { current: "glm" }), null, "glm is at 5%");
  assert.equal(U.suggestSwap([row("spare", 92, 1), row("work", 10, 1)], { current: "spare" }), null, "92% is under the shared stop point (93)");
  const noneFree = [row("spare", 95, 1), row("work", 94, 1), row("personal", 100, 1, { error: "x" })];
  assert.equal(U.suggestSwap(noneFree, { current: "spare" }), null, "nobody has room");
  const withErr = [row("spare", 95, 1), row("work", 10, 1, { error: "token expired" }), row("personal", 50, 1)];
  assert.equal(U.suggestSwap(withErr, { current: "spare" }).to, "personal", "an errored account is not offered");
  const withStale = [row("spare", 95, 1), row("work", 10, 1, { stale: true }), row("personal", 50, 1)];
  assert.equal(U.suggestSwap(withStale, { current: "spare" }).to, "personal", "an account whose numbers are stale is not offered either");
  const glmCur = [{ id: "glm", kind: "glm", pct5h: 97 }, row("work", 1, 1)];
  assert.equal(U.suggestSwap(glmCur, { current: "glm" }), null, "a different family is never suggested as a swap target");
  const weekFull = [row("spare", 10, 96), row("work", 31, 10)];
  assert.equal(U.suggestSwap(weekFull, { current: "spare" }).to, "work", "a full 7d window counts as full");
  assert.match(U.suggestSwap(weekFull, { current: "spare" }).reason, /7d limit/);
});

test("withSuggest attaches each account's own suggestion (the page does not repeat the rule)", () => {
  const rows = U.withSuggest([row("spare", 94, 50), row("work", 31, 10), row("personal", 78, 20)]);
  const by = Object.fromEntries(rows.map((a) => [a.id, a]));
  assert.equal(by.spare.suggest.to, "work"); assert.deepEqual(by.spare.suggest, U.suggestSwap(rows, { current: "spare" }));
  assert.equal(by.work.suggest, null); assert.equal(by.personal.suggest, null);
  assert.deepEqual(U.withSuggest([]), []);
  assert.equal(U.withSuggest([row("spare", 80, 1), row("work", 5, 1)], 75)[0].suggest.to, "work", "the threshold is passed down, not copied");
});

test("every poll is pushed to the listeners with copies the page cannot corrupt; a listener that throws does not stop the others or the poll", async (t) => {
  const logs = [];
  const R = usageRig(t, { spare: { five: 94 }, work: { five: 31 }, personal: { five: 78 } }, { svc: { log: (s) => logs.push(s) } });
  const pushed = []; R.svc.subscribe(() => { throw new Error("listener broke"); }); R.svc.subscribe((u) => pushed.push(u));
  await R.svc.poll();
  assert.equal(pushed.length, 1); assert.match(logs[0], /listener broke/);
  assert.deepEqual(pushed[0].accounts.map((a) => a.id), ["spare", "work", "personal"]); assert.equal(pushed[0].accounts[0].suggest.to, "work");
  const snap = R.svc.get(); snap.accounts[0].pct5h = 1; snap.accounts[0].meters.length = 0;
  assert.equal(R.svc.get().accounts[0].pct5h, 94, "get() hands out copies"); assert.equal(R.svc.get().accounts[0].meters.length, 1);
});

test("a poll with every account failing still finishes: rows carry the errors, nothing throws", async (t) => {
  const R = usageRig(t, { spare: { status: 500 }, work: { status: 500 }, personal: { status: 500 } });
  await R.svc.poll();
  assert.equal(R.svc.get().accounts.every((a) => a.stale && a.error), true); assert.equal(R.svc.get().stale, true);
});
