// /btw follow-ups: the running cost total per terminal, and "New chat from this" (promote an answered side question into a real chat).
const test = require("node:test");
const assert = require("node:assert/strict");
const B = require("../v2/btw.js");

const SID = "0a567733-6c6f-4c3f-8d18-cc50333413bf";
const T1 = { id: "t1", sid: SID, cwd: "C:\\work\\proj", account: "personal", model: "", status: "running" };
const rig = (over = {}) => {
  const started = [], terms = { get: (id) => (id === "t1" ? T1 : null) };
  let n = 0; const run = over.run || (async () => ({ text: "answer " + ++n, cost: 0.01 }));
  const promote = over.promote === undefined ? async (a) => { started.push(a); return { type: "v2_term_created", terminal: { id: "t7" } }; } : over.promote;
  const svc = B.createBtw({ terminals: terms, configDirFor: () => "C:\\cfg\\personal", run, promote, now: (() => { let t = 1000; return () => ++t; })(), log: () => {} });
  return { svc, started };
};
const wsCall = (svc, m) => new Promise((res) => { const got = []; svc.handleWs(m, { reply: (r) => res(r) }); });

test("cost: each answered question adds to the terminal's running total, which survives clearing the card and is per terminal", async () => {
  const { svc } = rig(); assert.equal(svc.spent("t1"), 0);
  await svc.ask("t1", "one"); await svc.ask("t1", "two");
  assert.ok(Math.abs(svc.spent("t1") - 0.02) < 1e-9);
  svc.clear("t1"); assert.ok(Math.abs(svc.spent("t1") - 0.02) < 1e-9, "clearing the card does not erase what was spent");
  assert.equal(svc.spent("t9"), 0);
  const l = await wsCall(svc, { type: "v2_btw_list", id: "t1", rid: 1 }); assert.ok(Math.abs(l.spent - 0.02) < 1e-9);
  const d = await wsCall(svc, { type: "v2_btw_ask", id: "t1", text: "three", rid: 2 }); assert.equal(d.type, "v2_btw_done"); assert.ok(Math.abs(d.spent - 0.03) < 1e-9);
});

test("cost: a failed question costs nothing on the books", async () => {
  const { svc } = rig({ run: async () => { throw new Error("boom"); } });
  const ex = await svc.ask("t1", "q"); assert.equal(ex.state, "error"); assert.equal(svc.spent("t1"), 0);
});

test("promote: starts a chat from the answered exchange (question and answer in the first message) and hands back the new terminal", async () => {
  const { svc, started } = rig();
  const ex = await svc.ask("t1", "what did we decide about the cache?");
  const out = await svc.promote("t1", ex.id);
  assert.equal(out.terminal.id, "t7"); assert.equal(started.length, 1);
  assert.equal(started[0].id, "t1"); assert.match(started[0].name, /^Side: what did we decide/);
  assert.match(started[0].text, /side question \(\/btw\)/); assert.match(started[0].text, /what did we decide about the cache\?/); assert.match(started[0].text, /answer 1/);
  assert.match(started[0].text, /wait for my next message/i, "the new chat must not act on its own");
});

test("promote: refused for an exchange that is unknown, still working or failed, and when the server cannot start chats", async () => {
  let release; const { svc } = rig({ run: () => new Promise((r) => { release = () => r({ text: "late", cost: 0 }); }) });
  const p = svc.ask("t1", "slow"); const working = svc.list("t1")[0];
  await assert.rejects(svc.promote("t1", working.id), (e) => e.code === "bad_request");
  await assert.rejects(svc.promote("t1", "nope"), (e) => e.code === "bad_request");
  release(); await p;
  const bad = rig({ run: async () => { throw new Error("x"); } }); const e1 = await bad.svc.ask("t1", "q");
  await assert.rejects(bad.svc.promote("t1", e1.id), (e) => e.code === "bad_request");
  const none = rig({ promote: null }); const e2 = await none.svc.ask("t1", "q");
  await assert.rejects(none.svc.promote("t1", e2.id), (e) => e.code === "unavailable");
});

test("ws: v2_btw_promote answers with the new terminal, or an error with a code", async () => {
  const { svc } = rig(); const ex = await svc.ask("t1", "q");
  const ok = await wsCall(svc, { type: "v2_btw_promote", id: "t1", exchange: ex.id, rid: 3 }); assert.deepEqual([ok.type, ok.rid, ok.terminal.id], ["v2_btw_promoted", 3, "t7"]);
  const no = await wsCall(svc, { type: "v2_btw_promote", id: "t1", exchange: "zzz", rid: 4 }); assert.deepEqual([no.type, no.code, no.rid], ["v2_btw_error", "bad_request", 4]);
  const bad = await wsCall(svc, { type: "v2_btw_promote", id: "../x", exchange: ex.id, rid: 5 }); assert.equal(bad.code, "bad_request");
});
