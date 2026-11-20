// /btw: a side question about a terminal chat's session, answered by a forked, tool-less headless Claude (v2/btw.js).
// Verified by hand on Claude Code 2.1.329 (2026-11-19): `claude -p --resume <sid> --fork-session --tools "" --strict-mcp-config --no-session-persistence`
// answers from the session, leaves the original transcript byte for byte unchanged, writes no new transcript file, and cannot run a tool.
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("events");
const { PassThrough } = require("stream");
const B = require("../v2/btw.js");

const SID = "0a567733-6c6f-4c3f-8d18-cc50333413bf";
function fakeSpawn(script = {}) {
  const calls = [];
  const fn = (exe, args, opts) => {
    const p = new EventEmitter(); p.stdout = new PassThrough(); p.stderr = new PassThrough(); p.stdin = new PassThrough(); p.pid = 123; let stdin = "";
    p.stdin.on("data", (d) => { stdin += d; }); p.kill = () => { p.killed = true; setImmediate(() => p.emit("close", 1)); };
    calls.push({ exe, args, opts, get stdin() { return stdin; }, proc: p });
    p.stdin.on("finish", () => setImmediate(() => {
      if (script.hang) return;
      if (script.stderr) p.stderr.write(script.stderr);
      p.stdout.write(script.stdout !== undefined ? script.stdout : JSON.stringify({ type: "result", is_error: false, result: "pineapple", session_id: "fork-1", total_cost_usd: 0.0044 }));
      p.stdout.end(); p.emit("close", script.code || 0);
    }));
    return p;
  };
  fn.calls = calls; return fn;
}

test("claudeSide: exactly the arguments that were verified to work, the question on stdin, in the terminal's folder and account", async () => {
  const spawnFn = fakeSpawn(), run = B.claudeSide({ bin: "C:\\bin\\claude.exe", spawnFn, env: { PATH: "x", KEEP: "1" } });
  const r = await run({ sid: SID, cwd: "C:\\work\\proj", configDir: "C:\\cfg\\personal", model: "claude-sonnet-5-5", prompt: "what did we decide?" });
  assert.deepEqual([r.text, r.cost], ["pineapple", 0.0044]);
  const c = spawnFn.calls[0];
  assert.equal(c.exe, "C:\\bin\\claude.exe"); assert.equal(c.opts.shell, false); assert.equal(c.opts.cwd, "C:\\work\\proj"); assert.equal(c.opts.env.CLAUDE_CONFIG_DIR, "C:\\cfg\\personal"); assert.equal(c.opts.env.KEEP, "1");
  const a = c.args, at = (k) => a[a.indexOf(k) + 1];
  assert.equal(a[0], "-p"); assert.equal(at("--resume"), SID); assert.ok(a.includes("--fork-session")); assert.equal(at("--output-format"), "json"); assert.equal(at("--model"), "claude-sonnet-5-5");
  assert.equal(at("--tools"), "", "no built-in tools at all"); assert.ok(a.includes("--strict-mcp-config"), "no MCP / connector tools"); assert.ok(a.includes("--no-session-persistence"), "no transcript file left behind");
  assert.ok(a.includes("--disable-slash-commands")); assert.equal(at("--permission-mode"), "dontAsk");
  assert.ok(!a.includes("what did we decide?"), "the question is never an argument (a variadic flag would swallow it)"); assert.match(c.stdin, /what did we decide\?/);
  assert.match(c.stdin, /side question/i, "the model is told this is a side question");
});

test("claudeSide: no model flag when the terminal has none; an unknown or missing session never spawns", async () => {
  const spawnFn = fakeSpawn(), run = B.claudeSide({ bin: "claude", spawnFn });
  await run({ sid: SID, cwd: "C:\\w", prompt: "q" }); assert.ok(!spawnFn.calls[0].args.includes("--model"));
  for (const sid of ["", "not-a-uuid", "../x", undefined, "0a567733-6c6f-4c3f-8d18-cc50333413bf; rm -rf"]) await assert.rejects(run({ sid, cwd: "C:\\w", prompt: "q" }), /session/i, String(sid));
  for (const model of ["--evil", "a b", "x;y", "m".repeat(80)]) await assert.rejects(run({ sid: SID, cwd: "C:\\w", prompt: "q", model }), /model/i, model);
  assert.equal(spawnFn.calls.length, 1, "nothing else was started");
});

test("claudeSide: failures say why (exit code and what claude printed), the reply is capped, a hang is killed, an abort kills it", async () => {
  await assert.rejects(B.claudeSide({ bin: "c", spawnFn: fakeSpawn({ code: 1, stdout: "", stderr: "Session not found" }) })({ sid: SID, cwd: "C:\\w", prompt: "q" }), /exited 1.*Session not found/);
  await assert.rejects(B.claudeSide({ bin: "c", spawnFn: fakeSpawn({ stdout: JSON.stringify({ is_error: true, result: "Usage limit reached" }) }) })({ sid: SID, cwd: "C:\\w", prompt: "q" }), /Usage limit reached/);
  await assert.rejects(B.claudeSide({ bin: "c", spawnFn: fakeSpawn({ stdout: "not json" }) })({ sid: SID, cwd: "C:\\w", prompt: "q" }), /unexpected/i);
  await assert.rejects(B.claudeSide({ bin: "c", maxOut: 50, spawnFn: fakeSpawn({ stdout: JSON.stringify({ result: "x".repeat(500) }) }) })({ sid: SID, cwd: "C:\\w", prompt: "q" }), /too large/);
  const hang = fakeSpawn({ hang: true }); await assert.rejects(B.claudeSide({ bin: "c", spawnFn: hang, timeoutMs: 30 })({ sid: SID, cwd: "C:\\w", prompt: "q" }), /too long/); assert.equal(hang.calls[0].proc.killed, true);
  const ac = new AbortController(), h2 = fakeSpawn({ hang: true }), p = B.claudeSide({ bin: "c", spawnFn: h2 })({ sid: SID, cwd: "C:\\w", prompt: "q", signal: ac.signal }); setTimeout(() => ac.abort(), 20);
  await assert.rejects(p, /cancelled/); assert.equal(h2.calls[0].proc.killed, true);
});

// ---- the service
const T1 = { id: "t1", sid: SID, cwd: "C:\\work\\proj", account: "personal", model: "claude-sonnet-5-5", status: "running" };
const rigSvc = (over = {}) => {
  const asked = [], terms = { get: (id) => (id === "t1" ? T1 : id === "t2" ? { ...T1, id: "t2", sid: "" } : null) };
  let n = 0; const run = over.run || (async (a) => { asked.push(a); return { text: "answer " + ++n, cost: 0.01 }; });
  const svc = B.createBtw({ terminals: terms, configDirFor: (acc) => (acc === "personal" ? "C:\\cfg\\personal" : null), run, now: (() => { let t = 1000; return () => ++t; })(), log: () => {}, ...over.opts });
  return { svc, asked };
};

test("parse: /btw <question> only, with the question trimmed; a plain message or a lookalike is not a side question", () => {
  assert.deepEqual(B.parseBtw("/btw what is the plan?"), { question: "what is the plan?" }); assert.deepEqual(B.parseBtw("  /BTW   hi  "), { question: "hi" });
  assert.deepEqual(B.parseBtw("/btw"), { question: "" }); assert.deepEqual(B.parseBtw("/btw\nline one\nline two"), { question: "line one\nline two" });
  for (const no of ["hello /btw x", "/btwx y", "/btw-x y", "btw hi", "", "/bt w", "//btw x", undefined, null, 5]) assert.equal(B.parseBtw(no), null, String(no));
});

test("ask: runs in the terminal's folder and account with its model, records the exchange, returns it, and keeps the main session untouched", async () => {
  const { svc, asked } = rigSvc();
  const ex = await svc.ask("t1", "what is the plan?");
  assert.deepEqual([ex.q, ex.a, ex.state, ex.cost], ["what is the plan?", "answer 1", "done", 0.01]); assert.ok(ex.id && ex.at);
  assert.deepEqual([asked[0].sid, asked[0].cwd, asked[0].configDir, asked[0].model], [SID, "C:\\work\\proj", "C:\\cfg\\personal", "claude-sonnet-5-5"]); assert.match(asked[0].prompt, /what is the plan\?/);
  assert.deepEqual(svc.list("t1").map((e) => e.a), ["answer 1"]); assert.deepEqual(svc.list("t9"), []);
});

test("ask: refused for an unknown terminal, one with no session yet, an empty or huge question, and a second question while one is running (one in flight per terminal)", async () => {
  let release, hold = true; const { svc } = rigSvc({ run: () => (hold ? new Promise((r) => { release = r; }) : Promise.resolve({ text: "later", cost: 0 })) });
  await assert.rejects(svc.ask("t9", "x"), (e) => e.code === "no_such_terminal"); await assert.rejects(svc.ask("t2", "x"), (e) => e.code === "no_session");
  await assert.rejects(svc.ask("t1", "   "), (e) => e.code === "bad_request"); await assert.rejects(svc.ask("t1", "x".repeat(4001)), (e) => e.code === "bad_request"); await assert.rejects(svc.ask("t1", 5), (e) => e.code === "bad_request");
  const first = svc.ask("t1", "one"); await new Promise((r) => setImmediate(r));
  assert.equal(svc.list("t1")[0].state, "working"); await assert.rejects(svc.ask("t1", "two"), (e) => e.code === "busy");
  hold = false; release({ text: "done", cost: 0 }); assert.equal((await first).state, "done"); assert.equal((await svc.ask("t1", "three")).a, "later", "a finished question frees the slot");
});

test("ask: a failure becomes an exchange in the error state with the reason, and the next question works", async () => {
  let fail = true; const { svc } = rigSvc({ run: async () => { if (fail) throw new Error("claude exited 1: Session not found"); return { text: "ok", cost: 0 }; } });
  const bad = await svc.ask("t1", "q1"); assert.deepEqual([bad.state, bad.error], ["error", "claude exited 1: Session not found"]); assert.equal(bad.a, undefined);
  fail = false; assert.equal((await svc.ask("t1", "q2")).a, "ok"); assert.deepEqual(svc.list("t1").map((e) => e.state), ["error", "done"]);
});

test("cancel stops the running question; clear forgets the terminal's side chat; only the last 20 exchanges are kept", async () => {
  let aborted = false; const { svc } = rigSvc({ run: ({ signal }) => new Promise((_, rej) => { signal.addEventListener("abort", () => { aborted = true; rej(new Error("cancelled")); }); }) });
  const p = svc.ask("t1", "slow"); await new Promise((r) => setImmediate(r)); assert.equal(svc.cancel("t1"), true); const ex = await p; assert.equal(aborted, true); assert.deepEqual([ex.state, ex.error], ["error", "cancelled"]); assert.equal(svc.cancel("t1"), false, "nothing left to cancel");
  const r2 = rigSvc(); for (let i = 0; i < 25; i++) await r2.svc.ask("t1", "q" + i);
  const l = r2.svc.list("t1"); assert.equal(l.length, 20); assert.equal(l[0].q, "q5"); assert.equal(l[19].q, "q24"); r2.svc.clear("t1"); assert.deepEqual(r2.svc.list("t1"), []);
});

test("ws: v2_btw_ask answers with the finished exchange, v2_btw_list with the history, v2_btw_cancel and v2_btw_clear ack; bad input gets a coded error; other message types are not ours", async () => {
  const { svc } = rigSvc(), got = []; const ctx = { reply: (o) => got.push(o) };
  assert.equal(svc.handleWs({ type: "v2_sync" }, ctx), false); assert.equal(svc.handleWs({ type: "v2_term_send" }, ctx), false);
  const wait = async (fn) => { for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 5)); return fn(); };
  assert.equal(svc.handleWs({ type: "v2_btw_ask", id: "t1", text: "hello", rid: 4 }, ctx), true);
  const done = await wait(() => got.find((m) => m.type === "v2_btw_done")); assert.deepEqual([done.id, done.rid, done.exchange.a], ["t1", 4, "answer 1"]);
  svc.handleWs({ type: "v2_btw_list", id: "t1", rid: 5 }, ctx); assert.deepEqual(got.find((m) => m.type === "v2_btw_list").exchanges.map((e) => e.q), ["hello"]);
  svc.handleWs({ type: "v2_btw_ask", id: "../x", text: "q", rid: 6 }, ctx); assert.equal((await wait(() => got.find((m) => m.type === "v2_btw_error" && m.rid === 6))).code, "bad_request");
  svc.handleWs({ type: "v2_btw_ask", id: "t9", text: "q", rid: 7 }, ctx); assert.equal((await wait(() => got.find((m) => m.type === "v2_btw_error" && m.rid === 7))).code, "no_such_terminal");
  svc.handleWs({ type: "v2_btw_clear", id: "t1", rid: 8 }, ctx); assert.equal(got.find((m) => m.type === "v2_btw_ack" && m.rid === 8).op, "clear"); assert.deepEqual(svc.list("t1"), []);
  svc.handleWs({ type: "v2_btw_cancel", id: "t1", rid: 9 }, ctx); assert.equal(got.find((m) => m.type === "v2_btw_ack" && m.rid === 9).cancelled, false);
});
