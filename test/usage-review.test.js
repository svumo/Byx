// Regression tests for the code-review findings on the usage service (PR #58): expired windows, the refresh limiter, Crosstalk flags over API numbers,
// auth failures versus other failures, a forced refresh after a re-login, and the loopback-only test URL.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const ACC = require("../accounts");
const U = require("../usage");
const { usageRig } = require("./helpers/usage-rig");

const MIN = 60000, DEFAULT_URL = "https://api.anthropic.com/api/oauth/usage";
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
const ok = (body) => ({ status: 200, ok: true, headers: { get: () => null }, json: async () => body });
const win = (utilization, resetsAtMs) => ({ utilization, resets_at: new Date(resetsAtMs).toISOString() });

test("an API window whose reset time has passed is unknown, not full: no block, stale, and re-polled", async (t) => {
  let clock = null, body = null;
  const R = usageRig(t, { spare: { five: 1 }, work: { five: 1 }, personal: { five: 1 } }, { fetch: (url, init, id) => (id === "spare" && body ? ok(body()) : null) });
  clock = R.clock; body = () => ({ five_hour: win(100, clock.t - 1000), seven_day: win(20, clock.t + 3600e3) });
  await R.svc.poll();
  const d = R.row("spare");
  assert.equal(d.percent5h, null, "the old 100% says nothing about the new window"); assert.equal(d.percent7d, 20);
  assert.equal(d.stale, true); assert.match(d.staleReason, /5h window has already reset/);
  assert.deepEqual(d.meters.map((m) => m.label), ["7d"]);
  const st = (await R.svc.status(true)).find((x) => x.name === "spare");
  assert.equal(st.ok, true, "not blocked"); assert.equal(st.percent, 20); assert.equal(st.kind, "seven_day");
  const win5 = R.svc.windowFor("spare"); assert.equal(win5.kind, "seven_day");
  body = () => ({ five_hour: win(3, clock.t + 3600e3), seven_day: win(20, clock.t + 3600e3) });
  R.clock.t += 20000; await R.svc.poll({ onlyStale: true });
  assert.equal(R.row("spare").percent5h, 3); assert.equal(R.row("spare").stale, false, "fresh numbers clear it");
});

test("a window that resets while the numbers sit in the cache turns unknown on its own (API and Crosstalk records)", async (t) => {
  const R = usageRig(t, { spare: { five: 90 }, work: { five: 20 }, personal: { five: 30 } });
  await R.svc.poll(); R.clock.t += 4 * 3600e3;                                  // the rig's windows reset in 3 h
  const d = R.row("spare"); assert.equal(d.percent5h, null); assert.equal(d.stale, true);
  const C = usageRig(t, {}, { svc: { api: false } });
  C.record("spare", { kind: "five_hour", percent: 99, resetsAt: new Date(C.clock.t + 2 * MIN).toISOString() });
  await C.svc.poll(); assert.equal(C.row("spare").percent5h, 99);
  assert.equal(C.svc.windowFor("spare").percent, 99);
  C.clock.t += 3 * MIN;
  assert.equal(C.svc.windowFor("spare"), null, "a record whose window is over is not used");
  const st = (await C.svc.status(true)).find((x) => x.name === "spare"); assert.equal(st.percent, null); assert.doesNotMatch(st.why, /%/, "not held back for a full window that is over");
});

test("Crosstalk stop flags apply on top of API numbers: the fuller wins, an expired flag does not", async (t) => {
  const R = usageRig(t, { spare: { five: 20, seven: 10 }, work: { five: 20 }, personal: { five: 20 } });
  await R.svc.poll();
  const bump = () => { R.clock.t += 6000; };                                    // the service re-reads Crosstalk's files every 5 s
  R.flag("spare", { percent: 97 }); bump();
  let d = R.row("spare");
  assert.equal(d.percent5h, 97, "the flag is fuller than the API's 20%"); assert.equal(d.source, "api"); assert.equal(d.meters.find((m) => m.label === "5h").percent, 97);
  const st = (await R.svc.status(true)).find((x) => x.name === "spare"); assert.equal(st.ok, false); assert.equal(st.percent, 97);
  assert.equal(R.svc.windowFor("spare").percent, 97);
  R.flag("spare", { percent: 5 }); bump(); assert.equal(R.row("spare").percent5h, 20, "a lower flag does not hide the API's number");
  R.flag("spare", { percent: 99, kind: "seven_day" }); bump(); d = R.row("spare");
  assert.equal(d.percent7d, 99); assert.equal(d.percent5h, 20, "5h and 7d stay apart");
  R.flag("spare", { percent: 99, resetsAt: new Date(R.clock.t - 1000).toISOString() }); bump();
  assert.equal(R.row("spare").percent5h, 20, "a flag whose window is over is ignored");
});

test("refresh() does not report success for a joined stale-only poll: it waits, then runs a full poll", async (t) => {
  let gate = null, release = null;
  const R = usageRig(t, { spare: { five: 10 }, work: { five: 20, status: 500 }, personal: { five: 30 } }, {
    fetch: (url, init, id) => (gate && id === "work" ? gate.then(() => ok({ five_hour: win(5, Date.now() + 3600e3) })) : null) });
  await R.svc.poll();                                                            // work is stale
  assert.equal(R.calls.length, 3);
  gate = new Promise((res) => { release = res; });
  const quick = R.svc.poll({ onlyStale: true }); await settle();
  assert.deepEqual(R.calls.slice(3).map((c) => c.id), ["work"]);
  let done = null; const p = R.svc.refresh().then((r) => { done = r; });
  await settle(); assert.equal(done, null, "still waiting for the stale-only poll");
  assert.equal(R.calls.length, 4, "the refresh has not started its own poll yet");
  release(); await quick; await p;
  assert.equal(done.refreshed, true); assert.equal(R.calls.length, 4 + 3, "then a full poll of every account ran");
  const again = await R.svc.refresh(); assert.equal(again.refreshed, false, "the full poll counted for the 15 s limit");
});

test("a stale-only poll alone does not use up the manual refresh", async (t) => {
  const R = usageRig(t, { spare: { five: 10 }, work: { five: 20, status: 500 }, personal: { five: 30 } });
  await R.svc.poll(); await R.svc.poll({ onlyStale: true });
  const r = await R.svc.refresh(); assert.equal(r.refreshed, true); assert.equal(R.calls.length, 3 + 1 + 3);
});

test("a forced refresh that names an account re-reads its login and skips the 15 s limit (once per 5 s)", async (t) => {
  const R = usageRig(t, { spare: { five: 10, status: 401 }, work: { five: 20 }, personal: { five: 30 } });
  await R.svc.refresh();
  assert.equal(R.row("spare").signedOut, true);
  R.cfg.spare.status = 200; R.clock.t += 3000;
  assert.equal((await R.svc.refresh()).refreshed, false, "an ordinary refresh is limited");
  assert.equal((await R.svc.refresh({ force: true })).refreshed, false, "force without an account is ignored");
  assert.equal((await R.svc.refresh({ force: true, account: "nobody" })).refreshed, false, "so is an unknown account");
  const f = await R.svc.refresh({ force: true, account: "spare" });
  assert.equal(f.refreshed, true); assert.equal(R.row("spare").signedOut, false, "the same token is tried again after a login change"); assert.equal(R.row("spare").percent5h, 10);
  R.clock.t += 2000; assert.equal((await R.svc.refresh({ force: true, account: "spare" })).refreshed, false, "held to once per 5 s per account");
  R.clock.t += 4000; assert.equal((await R.svc.refresh({ force: true, account: "spare" })).refreshed, true);
});

test("PI_USAGE_URL is honoured only for loopback hosts; anything else is ignored and logged once", async (t) => {
  const used = async (env, svc = {}) => {
    const logs = [], R = usageRig(t, { spare: { five: 1 } }, { env, svc: { accounts: ["spare"], log: (m) => logs.push(m), ...svc } });
    await R.svc.poll(); return { url: R.calls[0].url, logs };
  };
  assert.equal((await used({})).url, DEFAULT_URL);
  assert.equal((await used({ PI_USAGE_URL: "http://127.0.0.1:4555/usage" })).url, "http://127.0.0.1:4555/usage");
  assert.equal((await used({ PI_USAGE_URL: "http://localhost:4555/usage" })).url, "http://localhost:4555/usage");
  assert.equal((await used({ PI_USAGE_URL: "http://[::1]:4555/usage" })).url, "http://[::1]:4555/usage");
  for (const bad of ["https://evil.example/usage", "http://127.0.0.1.evil.example/usage", "http://127.0.0.1@evil.example/usage", "http://10.0.0.5/usage", "file:///etc/passwd", "not a url"]) {
    const r = await used({ PI_USAGE_URL: bad }); assert.equal(r.url, DEFAULT_URL, bad); assert.equal(r.logs.filter((m) => /PI_USAGE_URL ignored/.test(m)).length, 1, bad + " is logged once");
  }
  assert.equal((await used({}, { usageUrl: "https://evil.example/x" })).url, DEFAULT_URL, "the option is held to the same rule");
  assert.equal(U.createUsage({ api: false, accounts: [], env: { PI_USAGE_URL: "http://example.com/" }, log: () => {} }).limitPct, U.DEFAULT_GUARD_PCT);
});

test("loginChanged() forgets a rejected token so the next poll tries again", async (t) => {
  const R = usageRig(t, { spare: { five: 10, status: 401 }, work: { five: 20 }, personal: { five: 30 } });
  await R.svc.poll(); R.cfg.spare.status = 200; R.clock.t += MIN; await R.svc.poll();
  assert.equal(R.calls.filter((c) => c.id === "spare").length, 1, "the rejected token is not sent again");
  R.svc.loginChanged("spare"); await R.svc.poll(); assert.equal(R.row("spare").signedOut, false);
});
