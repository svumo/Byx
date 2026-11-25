"use strict";
// Parity: idle closing through the real server (BYX_IDLE_CLOSE_MIN=1, the smallest setting), the same on every OS: a terminal nobody looked at or typed into for a
// minute is closed by Byx, the row says "closed (idle)", its processes end and the audit log has a line. One that is busy is left alone.
const test = require("node:test");
const assert = require("node:assert/strict");
const P = require("./helpers");

test("parity: idle close after a minute closes the idle terminal (not the busy one), with an audit line", { timeout: 170000 }, async (t) => {
  const s = await P.boot(t, { prefix: "byx-par-idle-", env: { BYX_IDLE_CLOSE_MIN: "1" } });
  const c = await P.console(s); t.after(() => c.close());
  const start = async (name) => { const r = await c.ask({ type: "v2_term_create", project: "~", account: "default", name }, "v2_term_created"); assert.equal(r.type, "v2_term_created", JSON.stringify(r)); const x = await P.termWhere(s, r.terminal.id, (y) => y.live && y.status === "idle", 30000, name + " to start"); return { id: x.id, sid: x.sid, pids: await P.until(() => P.agentPids(s.home, x.sid), 10000, name + " pids") }; };
  const quiet = await start("quiet"), busy = await start("busy");
  assert.equal((await c.ask({ type: "v2_term_send", id: busy.id, text: "busy" }, "v2_term_ack")).type, "v2_term_ack");
  await P.termWhere(s, busy.id, (y) => y.status === "busy", 15000, "busy");
  const t0 = Date.now();
  const closed = await P.termWhere(s, quiet.id, (x) => !x.live, 120000, "the idle terminal to be closed");
  assert.equal(closed.status, "stopped"); assert.equal(closed.closedIdle.why, "idle");
  assert.ok(Date.now() - t0 > 30000, "not before its minute was up");
  await P.until(() => !P.alive(quiet.pids.agent) && !P.alive(quiet.pids.kid), 15000, "its agent and child to end");
  const b = await P.termWhere(s, busy.id, () => true); assert.equal(b.live, true, "the busy one runs on"); assert.equal(b.status, "busy");
  const audit = await s.req("GET", "/api/v2/security");
  assert.equal(audit.status, 200, audit.body);
  assert.ok(audit.json.audit.some((e) => e.kind === "terminal" && e.who === "byx" && String(e.what).includes(quiet.id)), "the audit log names the terminal Byx closed: " + JSON.stringify(audit.json.audit.slice(0, 5)));
});
