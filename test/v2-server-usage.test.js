"use strict";
// v2/server-usage.js through createV2: GET /api/v2/server-usage answers the UsageReply shape (src/sysstats/types.ts), and v2_server_usage_sub gives one socket the pushes until it
// says on:false or closes. The protocol refuses an on that is not a boolean before it gets here (src/protocol.ts).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { EventEmitter } = require("events");
const { createV2 } = require("../v2");
const { createServerUsage } = require("../v2/server-usage");
const P = require("../src/protocol.ts");
const { CAPS } = require("./fixtures/sysstats");

// A sampler stand-in: push() sends an event to every subscriber, as sampler.ts does on a tick.
function fakeStats({ supported = true } = {}) {
  const subs = new Set(), calls = { start: 0, stop: 0 };
  return { calls, subs, supported, caps: supported ? CAPS : null, snapshot: () => (supported ? { t: 1 } : null), history: () => ({ minute: [{ t: 0 }], live: supported ? [{ t: 1, cpu: { pct: 7, cores: [7] }, procs: { top: [{ pid: 1 }] } }, { t: 2 }] : [] }),
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); }, start() { calls.start++; }, stop() { calls.stop++; }, push(e) { for (const fn of [...subs]) fn(e); } };
}
function rig(t, stats) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-usage-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const v2 = createV2({ dataDir: path.join(dir, "data"), home: dir, projScan: () => [], bcast: () => { throw new Error("usage never goes through bcast"); }, sendJson: (res, code, o) => { res.code = code; res.body = o; return res; },
    writeAllowed: () => true, log: () => {}, sysStats: stats });
  const get = (url) => new Promise((resolve) => { const req = new EventEmitter(); req.method = "GET"; req.headers = {}; const res = {}; Promise.resolve(v2.handleApi(req, res, new URL(url, "http://x"))).then(() => resolve(res)); });
  const sock = () => { const ws = new EventEmitter(), got = []; return { ws, got, ctx: { ws, login: "me", reply: (o) => got.push(o) } }; };
  return { v2, get, sock };
}

test("GET /api/v2/server-usage: the reply's shape, with a sampler and without one", async (t) => {
  const st = fakeStats(), r = rig(t, st);
  const res = await r.get("/api/v2/server-usage");
  assert.equal(res.code, 200);
  assert.deepEqual(Object.keys(res.body).sort(), ["caps", "history", "now", "ok", "snapshot", "supported"]);
  assert.equal(res.body.ok, true); assert.equal(res.body.supported, true); assert.deepEqual(res.body.caps, CAPS); assert.equal(typeof res.body.now, "number");
  assert.deepEqual(res.body.snapshot, { t: 1 }); assert.deepEqual(res.body.history, { minute: [{ t: 0 }], live: [{ t: 1, cpu: { pct: 7 } }, { t: 2, cpu: null }] }, "the live history keeps only the time and the CPU %");
  const none = await rig(t, null).get("/api/v2/server-usage");
  assert.deepEqual({ ...none.body, now: 0 }, { ok: true, supported: false, caps: null, now: 0, snapshot: null, history: { minute: [], live: [] } });
  assert.equal((await rig(t, fakeStats({ supported: false })).get("/api/v2/server-usage")).body.supported, false);
});

test("v2_server_usage_sub: one subscription per socket, pushes only to it, ended by on:false and by the socket closing; V2.start/stop start and stop the sampler", (t) => {
  const st = fakeStats(), r = rig(t, st), a = r.sock(), b = r.sock();
  r.v2.start(); assert.equal(st.calls.start, 1);
  assert.equal(r.v2.handleWs({ type: "v2_server_usage_sub", on: true }, a.ctx), true);
  assert.deepEqual(a.got, [{ type: "v2_server_usage", snapshot: { t: 1 } }], "the latest snapshot at once");
  r.v2.handleWs({ type: "v2_server_usage_sub", on: true }, a.ctx); assert.equal(st.subs.size, 1, "a second on:true changes nothing");
  st.push({ minute: { t: 60 } });
  assert.deepEqual(a.got.at(-1), { type: "v2_server_usage", minute: { t: 60 } }); assert.equal(b.got.length, 0, "a socket that did not ask gets nothing");
  r.v2.handleWs({ type: "v2_server_usage_sub", on: true }, b.ctx); assert.equal(st.subs.size, 2);
  r.v2.handleWs({ type: "v2_server_usage_sub", on: false }, a.ctx); assert.equal(st.subs.size, 1);
  const n = a.got.length; st.push({ snapshot: { t: 5 } }); assert.equal(a.got.length, n, "unsubscribed"); assert.deepEqual(b.got.at(-1), { type: "v2_server_usage", snapshot: { t: 5 } });
  b.ws.emit("close"); assert.equal(st.subs.size, 0, "closing the socket unsubscribes");
  r.v2.handleWs({ type: "v2_server_usage_sub", on: true }, a.ctx); assert.equal(st.subs.size, 1, "on again after off");
  r.v2.stop(); assert.equal(st.subs.size, 0); assert.equal(st.calls.stop, 1);
  assert.equal(r.v2.handleWs({ type: "v2_server_usage_sub", on: "yes" }, a.ctx), true, "a bad on is swallowed if it ever got this far"); assert.equal(st.subs.size, 0);
});

test("v2_server_usage_sub: with no reader nothing subscribes; the protocol refuses an on that is not a boolean and needs no CSRF token for it", (t) => {
  const st = fakeStats({ supported: false }), r = rig(t, st), a = r.sock();
  r.v2.handleWs({ type: "v2_server_usage_sub", on: true }, a.ctx); assert.equal(st.subs.size, 0); assert.deepEqual(a.got, []);
  assert.equal(P.checkClient({ type: "v2_server_usage_sub", on: true }, "ws").ok, true);
  for (const on of ["true", 1, {}, []]) assert.equal(P.checkClient({ type: "v2_server_usage_sub", on }, "ws").ok, false, JSON.stringify(on));
  r.v2.handleWs({ type: "v2_server_usage_sub" }, a.ctx); assert.equal(st.subs.size, 0, "a missing on (the protocol lets an absent field through) subscribes nothing");
  assert.ok([...P.WS_READ_ONLY_TYPES].includes("v2_server_usage_sub"));
  const u = createServerUsage({ stats: st, sendJson: () => {} }); assert.equal(u.handleWs({ type: "v2_sync" }, a.ctx), false, "other types go on down the chain");
});
