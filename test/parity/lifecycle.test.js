"use strict";
// Parity: a terminal's whole life through the real server, with the fake agent (test/fixtures/parity-agent.js), the same steps and the same answers on every OS:
// start (v2_term_create), the raw stream (/term-ws), send and the transcript items (/ws), a permission card held by Byx's own PermissionRequest hook and answered
// from the chat, Stop (nothing left running: the agent and its child), Resume (the same conversation), and Stop all (/api/terminals/kill-all).
const test = require("node:test");
const assert = require("node:assert/strict");
const P = require("./helpers");
const { expect } = require("./differences");

const textOf = (items) => JSON.stringify(items || []);

test("parity: start, send, permission card (allow, then deny), Stop, Resume, Stop all", { timeout: 170000 }, async (t) => {
  const s = await P.boot(t, { prefix: "byx-par-life-" });
  const c = await P.console(s); t.after(() => c.close());

  // the empty list: the same shape everywhere; only the backend differs (terminals.backend)
  const list = await c.ask({ type: "v2_term_list" }, "v2_term_list");
  assert.deepEqual(list.terminals, []);
  assert.deepEqual(list.capacity, { running: 0, max: 4, tmux: false }, "BYX_TMUX=0 here: the direct backend on every OS (restart.test.js covers tmux)");
  assert.deepEqual(list.modes, ["plan", "acceptEdits", "auto", "default"], "the console's picker: Auto, but no bypass (SG-11)");

  // start
  const made = await c.ask({ type: "v2_term_create", project: "~", account: "default", name: "parity one" }, "v2_term_created");
  assert.equal(made.type, "v2_term_created", JSON.stringify(made));
  const id = made.terminal.id; assert.match(id, /^t\d+$/); assert.equal(made.terminal.name, "parity one"); assert.equal(made.worktree, null);
  const idle = await P.termWhere(s, id, (x) => x.live && x.status === "idle" && x.pid, 30000, "the agent to start");
  assert.match(idle.sid, /^[0-9a-f-]{36}$/);
  const pids = await P.until(() => P.agentPids(s.home, idle.sid), 10000, "the agent's pid file");
  assert.ok(P.alive(pids.agent) && P.alive(pids.kid), "the agent and its child run");

  // the raw stream: hello, then the buffer so far
  const tw = await P.termWs(s, id); t.after(() => tw.close());
  await P.until(() => tw.msgs.find((m) => m.type === "hello"), 5000, "hello");
  assert.equal(tw.msgs.find((m) => m.type === "hello").info.id, id);
  await P.until(() => /parity agent \d+ ready/.test(tw.out), 10000, "the banner on /term-ws");

  // open the chat: a snapshot, then live items
  const snap = await c.ask({ type: "v2_term_open", id }, "v2_term_snapshot");
  assert.equal(snap.type, "v2_term_snapshot"); assert.equal(snap.id, id); assert.ok(Array.isArray(snap.items));

  // send
  const from = c.got.length;
  const ack = await c.ask({ type: "v2_term_send", id, text: "hello parity" }, "v2_term_ack");
  assert.equal(ack.type, "v2_term_ack", JSON.stringify(ack)); assert.equal(ack.op, "send");
  await P.until(() => tw.out.includes("you said: hello parity"), 15000, "the echo on /term-ws");
  // (the transcript file is made by the first turn, so the first answer comes as a fresh snapshot of the new file; later ones as items)
  await c.next((m) => m.id === id && ((m.type === "v2_term_items" && textOf(m.upserts).includes("you said: hello parity")) || (m.type === "v2_term_snapshot" && textOf(m.items).includes("you said: hello parity"))), 15000, "the answer as a transcript item", from);
  await P.termWhere(s, id, (x) => x.status === "idle" && x.turns >= 1, 10000, "idle after the turn");

  // a permission card, held by the PermissionRequest hook. This agent draws no dialog, so there is no "for this session" (v2/screen-needs.js hookList), and asking for it is refused
  for (const [choice, said] of [["allow_once", "permission: allow"], ["deny", "permission: deny"]]) {
    const at = c.got.length;
    assert.equal((await c.ask({ type: "v2_term_send", id, text: "perm" }, "v2_term_ack")).type, "v2_term_ack");
    const st = await c.next((m) => m.type === "v2_term_state" && m.id === id && m.status === "needs_you", 20000, "the permission card", at);
    assert.equal(st.needs.kind, "permission"); assert.deepEqual(st.needs.choices, ["allow_once", "deny"]);
    assert.match(String(st.needs.question || st.needs.message), /npm test/);
    assert.equal((await c.ask({ type: "v2_term_answer", id, choice: "allow_task" }, "v2_term_ack")).code, "not_offered");
    const ans = await c.ask({ type: "v2_term_answer", id, choice }, "v2_term_ack");
    assert.equal(ans.type, "v2_term_ack", JSON.stringify(ans)); assert.equal(ans.op, "answer");
    await P.until(() => tw.out.includes(said), 15000, "the agent to get '" + said + "'");
    await P.termWhere(s, id, (x) => x.status === "idle" && !x.needsInput, 10000, "idle after the answer");
  }
  // nothing is waiting: an answer is refused the same way everywhere
  assert.equal((await c.ask({ type: "v2_term_answer", id, choice: "allow_once" }, "v2_term_ack")).code, "no_prompt");

  // Stop: the row stays (stopped), the agent and its child are gone
  assert.equal((await c.ask({ type: "v2_term_stop", id }, "v2_term_ack")).op, "stop");
  const stopped = await P.termWhere(s, id, (x) => !x.live && x.status === "stopped", 15000, "stopped");
  assert.equal(stopped.pid, null);
  await P.until(() => !P.alive(pids.agent) && !P.alive(pids.kid), 15000, "the agent (" + pids.agent + ") and its child (" + pids.kid + ") to end");
  assert.equal((await c.ask({ type: "v2_term_send", id, text: "x" }, "v2_term_ack")).code, "not_running");

  // Resume: the same row and conversation, a new process
  assert.equal((await c.ask({ type: "v2_term_resume", id }, "v2_term_ack")).op, "resume");
  const back = await P.termWhere(s, id, (x) => x.live && x.status === "idle" && x.pid, 30000, "resumed");
  assert.equal(back.sid, idle.sid, "the same conversation");
  const pids2 = await P.until(() => { const p = P.agentPids(s.home, idle.sid); return p && p.agent !== pids.agent ? p : null; }, 10000, "the resumed agent's pids");

  // Stop all: two live terminals, one call, nothing left
  const two = await c.ask({ type: "v2_term_create", project: "~", account: "default", name: "parity two" }, "v2_term_created");
  const id2 = two.terminal.id, idle2 = await P.termWhere(s, id2, (x) => x.live && x.status === "idle", 30000, "the second agent");
  const pids3 = await P.until(() => P.agentPids(s.home, idle2.sid), 10000, "the second agent's pids");
  const all = await s.req("POST", "/api/terminals/kill-all", {});
  assert.equal(all.status, 200); assert.deepEqual(all.json, { ok: true, stopped: 2, closed: 0, failed: [] });
  await P.until(() => [pids2.agent, pids2.kid, pids3.agent, pids3.kid].every((p) => !P.alive(p)), 15000, "every agent and child to end");
  for (const x of [id, id2]) await P.termWhere(s, x, (y) => !y.live && y.status === "stopped", 15000, "stopped by Stop all");
  const after = await s.req("GET", "/api/terminals");
  assert.deepEqual(after.json.capacity, { running: 0, max: 4, tmux: false });
  assert.deepEqual(after.json.terminals.map((x) => [x.id, x.status, x.live]).sort(), [[id, "stopped", false], [id2, "stopped", false]].sort());
  assert.equal(expect("terminals.launcher") === "cmd" ? /\.cmd$/.test(s.env.BYX_CLAUDE_BIN) : !/\.cmd$/.test(s.env.BYX_CLAUDE_BIN), true, "the launcher in the table");
});
