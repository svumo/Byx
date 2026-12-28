"use strict";
// Parity: what a restart of Byx does to running terminals (the server killed outright, the worst case), through the real server and the fake agent.
// The one intended difference is in test/parity/differences.js: terminals.backend and terminals.restart. With tmux (Linux, macOS) the agents keep running and
// the new server re-attaches them with the same pids and a working screen; on Windows (ConPTY) they end with the server, the rows come back "stopped" and
// Resume continues the same conversation. Either way nothing is left running that Byx does not know about, and Stop all ends everything.
const { shortTmp } = require("../helpers/short-tmp");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), cp = require("child_process");
const P = require("./helpers");
const { expect } = require("./differences");

const BACKEND = expect("terminals.backend"), AFTER = expect("terminals.restart");
const TMUX = BACKEND === "tmux" ? require("../../src/terminals/tmux.ts").findTmux(process.env) : null;
const tmuxOk = (() => {
  if (!TMUX) return false;
  try { const v = /tmux\s+(\d+)\.(\d+)/.exec(cp.execFileSync(TMUX, ["-V"], { encoding: "utf8" })); return !!v && (+v[1] > 3 || (+v[1] === 3 && +v[2] >= 2)); } catch { return false; }
})();
const SKIP = BACKEND === "tmux" && !tmuxOk && "the table expects tmux on this OS and tmux 3.2+ is not installed (install it to run this test)";

test("parity: a restart of Byx (killed outright): terminals " + AFTER + " afterwards (" + BACKEND + "), nothing unknown left running, Stop all ends everything", { skip: SKIP, timeout: 170000 }, async (t) => {
  const env = {};
  let tmuxEnv = null, sock = null;
  if (BACKEND === "tmux") {
    sock = "byxpar" + process.pid + Math.random().toString(36).slice(2, 6);
    const tmpdir = shortTmp("byxp-");      // a short socket folder of this test's own (sun_path is 104 bytes on macOS)
    Object.assign(env, { BYX_TMUX: "1", BYX_TMUX_BIN: TMUX, BYX_TMUX_SOCKET: sock, TMUX_TMPDIR: tmpdir });
    tmuxEnv = { ...process.env, TMUX_TMPDIR: tmpdir }; delete tmuxEnv.TMUX;
    t.after(() => { try { cp.execFileSync(TMUX, ["-L", sock, "kill-server"], { stdio: "ignore", env: tmuxEnv }); } catch { /* no server */ } fs.rmSync(tmpdir, { recursive: true, force: true }); });
  }
  const sessions = () => { if (!tmuxEnv) return []; try { return cp.execFileSync(TMUX, ["-L", sock, "ls", "-F", "#{session_name}"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: tmuxEnv }).trim().split("\n").filter(Boolean).sort(); } catch { return []; } };

  let s = await P.boot(t, { prefix: "byx-par-rs-", env });
  let c = await P.console(s);
  assert.deepEqual((await s.req("GET", "/api/terminals")).json.capacity, { running: 0, max: 4, tmux: BACKEND === "tmux" });
  const rows = [];
  for (const name of ["a", "b"]) {
    const r = await c.ask({ type: "v2_term_create", project: "~", account: "default", name }, "v2_term_created"); assert.equal(r.type, "v2_term_created", JSON.stringify(r));
    const x = await P.termWhere(s, r.terminal.id, (y) => y.live && y.status === "idle", 30000, name + " to start");
    rows.push({ id: x.id, sid: x.sid, pids: await P.until(() => P.agentPids(s.home, x.sid), 10000, name + " pids") });
  }
  assert.equal((await c.ask({ type: "v2_term_send", id: rows[0].id, text: "before" }, "v2_term_ack")).type, "v2_term_ack");
  await P.termWhere(s, rows[0].id, (y) => y.status === "idle" && y.turns >= 1, 15000, "the first turn");
  assert.deepEqual(sessions(), BACKEND === "tmux" ? rows.map((r) => "byx-" + r.id).sort() : []);
  c.close(); await P.sleep(700);      // (terminals.json is written 300 ms after a change)

  s = await s.restart({ kill: true });
  c = await P.console(s); t.after(() => c.close());
  const list = (await s.req("GET", "/api/terminals")).json;
  assert.deepEqual(list.orphans, [], "every tmux session has its row");
  if (AFTER === "running") {
    for (const r of rows) {
      const x = await P.termWhere(s, r.id, (y) => y.live && y.status === "idle", 20000, r.id + " re-attached");
      assert.equal(x.sid, r.sid, "the same conversation");
      assert.deepEqual(P.agentPids(s.home, r.sid), r.pids, "the same agent, not a new one");
      assert.ok(P.alive(r.pids.agent) && P.alive(r.pids.kid), "the agent and its child kept running");
    }
    const tw = await P.termWs(s, rows[0].id); t.after(() => tw.close());
    await P.until(() => /parity agent \d+ ready/.test(tw.out), 10000, "the screen, seeded from the session");
    assert.equal((await c.ask({ type: "v2_term_send", id: rows[0].id, text: "after" }, "v2_term_ack")).type, "v2_term_ack");
    await P.until(() => tw.out.includes("you said: after"), 15000, "typing reaches the re-attached agent");
    assert.deepEqual((await s.req("GET", "/api/terminals")).json.capacity, { running: 2, max: 4, tmux: true });
  } else {
    for (const r of rows) {
      const x = await P.termWhere(s, r.id, () => true, 5000, r.id);
      assert.equal(x.live, false); assert.equal(x.status, "stopped"); assert.equal(x.sid, r.sid);
      await P.until(() => !P.alive(r.pids.agent) && !P.alive(r.pids.kid), 15000, r.id + ": the agent and its child ended with the server");
    }
    assert.deepEqual((await s.req("GET", "/api/terminals")).json.capacity, { running: 0, max: 4, tmux: false });
    assert.equal((await c.ask({ type: "v2_term_resume", id: rows[0].id }, "v2_term_ack")).op, "resume");
    const x = await P.termWhere(s, rows[0].id, (y) => y.live && y.status === "idle", 30000, "resumed");
    assert.equal(x.sid, rows[0].sid, "Resume continues the same conversation");
  }

  const all = await s.req("POST", "/api/terminals/kill-all", {});
  assert.equal(all.status, 200); assert.equal(all.json.failed.length, 0);
  for (const r of rows) await P.termWhere(s, r.id, (y) => !y.live, 15000, r.id + " stopped by Stop all");
  const pidsNow = rows.map((r) => P.agentPids(s.home, r.sid)).filter(Boolean);
  await P.until(() => pidsNow.every((p) => !P.alive(p.agent) && !P.alive(p.kid)), 15000, "every agent and child to end");
  await P.until(() => sessions().length === 0, 10000, "no tmux session left");});

test("parity: a restart of Byx with a message waiting in Claude's queue: terminals " + AFTER + ", so it " + (AFTER === "running" ? "keeps waiting" : "comes back as a draft") + ", and nothing is typed", { skip: SKIP, timeout: 170000 }, async (t) => {
  const env = {};
  if (BACKEND === "tmux") {
    const sock = "byxparq" + process.pid + Math.random().toString(36).slice(2, 6), tmpdir = shortTmp("byxq-");
    Object.assign(env, { BYX_TMUX: "1", BYX_TMUX_BIN: TMUX, BYX_TMUX_SOCKET: sock, TMUX_TMPDIR: tmpdir });
    const tmuxEnv = { ...process.env, TMUX_TMPDIR: tmpdir }; delete tmuxEnv.TMUX;
    t.after(() => { try { cp.execFileSync(TMUX, ["-L", sock, "kill-server"], { stdio: "ignore", env: tmuxEnv }); } catch { /* no server */ } fs.rmSync(tmpdir, { recursive: true, force: true }); });
  }
  let s = await P.boot(t, { prefix: "byx-par-q-", env });
  let c = await P.console(s);
  const made = await c.ask({ type: "v2_term_create", project: "~", account: "default", name: "q" }, "v2_term_created"); assert.equal(made.type, "v2_term_created", JSON.stringify(made));
  const id = made.terminal.id, x = await P.termWhere(s, id, (y) => y.live && y.status === "idle", 30000, "the chat to start");
  assert.equal((await c.ask({ type: "v2_term_send", id, text: "busy" }, "v2_term_ack")).type, "v2_term_ack");
  await P.termWhere(s, id, (y) => y.status === "busy", 15000, "a turn that goes on");
  assert.equal((await c.ask({ type: "v2_term_send", id, mid: "m-q", text: "waiting message" }, "v2_term_ack")).type, "v2_term_ack");
  const trFile = require("path").join(made.terminal.cwd, ".parity", x.sid + ".jsonl");
  const typed = () => fs.readFileSync(trFile, "utf8").split("\n").filter((l) => l.includes('"waiting message"')).length;
  await P.until(() => typed() === 1, 15000, "it waits in the agent's queue");
  const queueNow = async () => (await c.ask({ type: "v2_term_open", id }, "v2_term_snapshot")).queue;
  await P.until(async () => (await queueNow()).waiting.length === 1, 10000, "shown as waiting");
  c.close(); await P.sleep(700);

  s = await s.restart({ kill: true });
  c = await P.console(s); t.after(() => c.close());
  if (AFTER === "running") {
    await P.termWhere(s, id, (y) => y.live, 20000, "re-attached");
    await P.sleep(1500);
    const q = await queueNow(); assert.deepEqual([q.waiting.map((w) => w.text), q.returned], [["waiting message"], 0]);
  } else {
    await P.until(async () => (await queueNow()).returned === 1, 15000, "it comes back");
    assert.equal((await c.ask({ type: "v2_term_resume", id }, "v2_term_ack")).op, "resume");
    await P.termWhere(s, id, (y) => y.live && y.status === "idle", 30000, "resumed");
    const back = await c.ask({ type: "v2_term_returned", id }, "v2_term_ack"); assert.deepEqual(back.returned.map((m) => m.text), ["waiting message"]);
  }
  await P.sleep(1000);
  assert.equal(typed(), 1, "nothing was typed on start, re-attach or resume");
  assert.equal((await s.req("POST", "/api/terminals/kill-all", {})).status, 200);
});
