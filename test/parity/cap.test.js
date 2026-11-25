"use strict";
// Parity: the cap on running terminals through the real server (BYX_MAX_TERMINALS), the same on every OS. A new chat at the cap closes the one idle longest
// ("recycled", the row stays and says so, its processes end); when every running one is busy, a new chat is refused with the same message.
const test = require("node:test");
const assert = require("node:assert/strict");
const P = require("./helpers");

test("parity: the cap recycles the terminal idle longest, and refuses a new chat when every running one is busy", { timeout: 150000 }, async (t) => {
  const s = await P.boot(t, { prefix: "byx-par-cap-", env: { BYX_MAX_TERMINALS: "2" } });
  const c = await P.console(s); t.after(() => c.close());
  const start = async (name) => { const r = await c.ask({ type: "v2_term_create", project: "~", account: "default", name }, "v2_term_created"); assert.equal(r.type, "v2_term_created", JSON.stringify(r)); const x = await P.termWhere(s, r.terminal.id, (y) => y.live && y.status === "idle", 30000, name + " to start"); return { id: x.id, sid: x.sid, pids: await P.until(() => P.agentPids(s.home, x.sid), 10000, name + " pids") }; };
  const a = await start("a"); await P.sleep(300);
  const b = await start("b");
  assert.deepEqual((await s.req("GET", "/api/terminals")).json.capacity, { running: 2, max: 2, tmux: false });

  const cc = await start("c");
  const ra = await P.termWhere(s, a.id, (x) => !x.live && x.status === "stopped", 15000, "a to be recycled");
  assert.deepEqual(Object.keys(ra.closedIdle).sort(), ["at", "why"]); assert.equal(ra.closedIdle.why, "recycled");
  await P.until(() => !P.alive(a.pids.agent) && !P.alive(a.pids.kid), 15000, "a's agent and child to end");
  assert.ok(P.alive(b.pids.agent) && P.alive(cc.pids.agent), "b and c run on");
  assert.deepEqual((await s.req("GET", "/api/terminals")).json.capacity, { running: 2, max: 2, tmux: false });

  // both busy: nothing may give way
  for (const x of [b, cc]) { assert.equal((await c.ask({ type: "v2_term_send", id: x.id, text: "busy" }, "v2_term_ack")).type, "v2_term_ack"); await P.termWhere(s, x.id, (y) => y.status === "busy", 15000, x.id + " busy"); }
  const refused = await c.ask({ type: "v2_term_create", project: "~", account: "default", name: "d" }, "v2_term_created");
  assert.equal(refused.type, "v2_term_error"); assert.equal(refused.op, "create");
  assert.match(refused.error, /^too many running terminals: 2 of 2 running/);
  const http = await s.req("POST", "/api/terminals/new", { project: "~", name: "e" });
  assert.equal(http.status, 400); assert.match(http.json.error, /^too many running terminals: 2 of 2 running/);
  assert.equal((await s.req("GET", "/api/terminals")).json.terminals.length, 3, "a refused chat leaves no row");

  // an interrupt ends a busy turn, and then there is room again (the idle one is recycled)
  assert.equal((await c.ask({ type: "v2_term_interrupt", id: b.id }, "v2_term_ack")).type, "v2_term_ack");
  await P.termWhere(s, b.id, (y) => y.status === "idle", 15000, "b idle after the interrupt");
  const d = await c.ask({ type: "v2_term_create", project: "~", account: "default", name: "d" }, "v2_term_created");
  assert.equal(d.type, "v2_term_created", JSON.stringify(d));
  const rb = await P.termWhere(s, b.id, (x) => !x.live, 15000, "b recycled"); assert.equal(rb.closedIdle.why, "recycled");
});
