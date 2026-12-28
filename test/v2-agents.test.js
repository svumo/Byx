"use strict";
// Sub-agents by name (src/terminals/bridge/agents.ts): the summary's `work`, one agent's conversation, and that no request can reach another file.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");

const T0 = Date.parse("2026-01-01T10:00:00Z"), ts = (s) => new Date(T0 + s * 1000).toISOString();
const j = (o) => JSON.stringify(o);
const use = (id, name, input, at = 1) => j({ type: "assistant", uuid: "a-" + id, timestamp: ts(at), message: { id: "m-" + id, role: "assistant", content: [{ type: "tool_use", id, name, input }] } });
const res = (id, extra, at = 2, isError = false) => j({ type: "user", uuid: "r-" + id, timestamp: ts(at), toolUseResult: extra, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok", is_error: isError }] } });
const note = (id, useId, status, at = 5) => j({ type: "queue-operation", timestamp: ts(at), content: "<task-notification><task-id>" + id + "</task-id><tool-use-id>" + useId + "</tool-use-id><status>" + status + "</status></task-notification>" });
const launch = (n, id) => [use("toolu_" + n, "Agent", { description: "Call " + n, run_in_background: true }), res("toolu_" + n, { status: "async_launched", isAsync: true, agentId: id })];

function agentFile(sub, id, meta, lines) {
  fs.writeFileSync(path.join(sub, "agent-" + id + ".jsonl"), (lines || [j({ type: "user", uuid: id + "-u", isSidechain: true, timestamp: ts(3), message: { role: "user", content: "Task of " + id } })]).join("\n") + "\n");
  if (meta) fs.writeFileSync(path.join(sub, "agent-" + id + ".meta.json"), j(meta));
}

function rig({ live = true, status = "busy", bcast = () => {} } = {}) {
  const B = require("../v2/terminal-bridge");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agt-")), transcript = path.join(dir, "s.jsonl"), eventsFile = path.join(dir, "e.jsonl"), sub = path.join(dir, "s", "subagents");
  fs.mkdirSync(sub, { recursive: true }); fs.writeFileSync(transcript, ""); fs.writeFileSync(eventsFile, "");
  const t = { id: "t1", name: "probe", cwd: dir, status, needsInput: null, p: live ? { pid: 42 } : null, subs: new Set(), eventsFile, transcript, account: "work", model: "", permissionMode: "default", source: "ui", createdAt: T0, turns: 1, sid: "s", launchedAt: T0 };
  const terms = { get: (id) => (id === "t1" ? t : null), list: () => [terms.info(t)], noteWork() {}, info: (x) => ({ ...x, live: !!x.p }) };
  const bridge = B.createBridge({ terms, dataDir: dir, bcast, accounts: ["work"], now: () => T0 + 60000, log: () => {} });
  const add = (...lines) => fs.appendFileSync(transcript, lines.join("\n") + "\n");
  return { t, dir, sub, transcript, bridge, add, sum: () => bridge.summaries().find((s) => s.id === "t1") };
}

/** 7 agents (a1 foreground, a2 to a5 in the background, a5 then failed, a6 nested under a2, a7 from a script) and one background shell. */
function seven(r) {
  const meta = (n, more = {}) => ({ agentType: "general-purpose", description: "Agent " + n, toolUseId: "toolu_" + n, ...more });
  r.add(use("toolu_1", "Agent", { description: "Call 1" }), ...launch(2, "a2"), ...launch(3, "a3"), ...launch(4, "a4"), ...launch(5, "a5"),
    use("toolu_job", "Bash", { command: "npm run watch\necho", run_in_background: true }), res("toolu_job", { backgroundTaskId: "b1" }));
  agentFile(r.sub, "a1", meta(1));
  agentFile(r.sub, "a2", meta(2));
  agentFile(r.sub, "a3", meta(3));
  agentFile(r.sub, "a4", null);                                                            // no info file: the call's description
  agentFile(r.sub, "a5", meta(5));
  agentFile(r.sub, "a6", { agentType: "Explore", description: "Agent 6", parentAgentId: "a2" });
  agentFile(r.sub, "a7", { agentType: "Explore", description: "Agent 7", toolUseId: "repl_x", enclosingToolUseId: "toolu_script" });
}

test("the summary's work names the 7 agents and the job, while activity keeps its counts", () => {
  const r = rig(); seven(r); r.bridge.tick();
  const work = r.sum().work || [], by = Object.fromEntries(work.map((w) => [w.id, w]));
  assert.deepEqual(Object.keys(by).sort(), ["a1", "a2", "a3", "a4", "a5", "a6", "a7", "b1"]);
  assert.deepEqual(work.map((w) => w.state), Array(8).fill("running"));
  assert.equal(by.a1.name, "Agent 1"); assert.equal(by.a1.step, "toolu_1");
  assert.equal(by.a4.name, "Call 4");
  assert.equal(by.a6.parent, "a2"); assert.equal(by.a7.step, "toolu_script");
  assert.equal(by.b1.kind, "job"); assert.equal(by.b1.name, "npm run watch");
  assert.deepEqual(r.sum().activity, { subagents: 5, background: 1, monitors: 0 }, "the three counts are as before");
  r.add(note("a5", "toolu_5", "failed")); r.bridge.tick();
  assert.ok(!r.sum().work.some((w) => w.id === "a5"), "a failed agent is no longer running");
  assert.equal(r.bridge.agents.list("t1").find((a) => a.id === "a5").state, "failed");
});

test("agents with the same name get a number from the second on, in start order, and keep it when an earlier one ends", () => {
  const r = rig(); r.add(...launch(1, "a1"), ...launch(2, "a2"), ...launch(3, "a3"));
  for (const n of [1, 2, 3]) agentFile(r.sub, "a" + n, { agentType: "Explore", description: n === 3 ? "Other" : "Explore project area", toolUseId: "toolu_" + n });
  r.bridge.tick();
  const names = (list) => Object.fromEntries(list.map((a) => [a.id, a.name])), want = { a1: "Explore project area", a2: "Explore project area 2", a3: "Other" };
  assert.deepEqual(names(r.sum().work), want);
  r.add(note("a1", "toolu_1", "completed")); r.bridge.tick();
  assert.equal(names(r.sum().work).a2, "Explore project area 2");
  assert.deepEqual(names(r.bridge.agents.list("t1")), want);
});

test("an agent known only from its folder stops counting when the turn ends; a chat with no process reads stopped", () => {
  const r = rig(); agentFile(r.sub, "a9", { description: "Early", toolUseId: "repl_y" }); r.bridge.tick();
  assert.deepEqual(r.sum().work.map((w) => w.id), ["a9"]);
  r.t.status = "idle"; r.bridge.tick(); assert.deepEqual(r.sum().work, []);
  const s = rig({ live: false, status: "idle" }); s.add(...launch(2, "a2")); agentFile(s.sub, "a2", { description: "Gone", toolUseId: "toolu_2" }); s.bridge.tick();
  assert.deepEqual(s.sum().work, []);
  assert.deepEqual(s.bridge.agents.list("t1").map((a) => [a.id, a.state]), [["a2", "stopped"]]);
});

test("a Claude Code workflow is one job under its own name", () => {
  const r = rig();
  r.add(use("toolu_w", "Workflow", { script: "export const meta = { name: 'review-all' }" }), res("toolu_w", { status: "async_launched", taskId: "w1", taskType: "local_workflow" })); r.bridge.tick();
  assert.deepEqual(r.sum().work.map((w) => [w.kind, w.name]), [["job", "review-all"]]);
});

test("a sub-agent in the turn whose result never came ends at the last write of its file, not when it started", () => {
  const r = rig(); r.add(use("toolu_1", "Agent", { description: "Call 1" })); agentFile(r.sub, "a1", { description: "Agent 1", toolUseId: "toolu_1" });
  const last = (T0 + 40000) / 1000; fs.utimesSync(path.join(r.sub, "agent-a1.jsonl"), last, last); r.bridge.tick();
  r.t.status = "idle"; r.bridge.tick();
  const a = r.bridge.agents.list("t1").find((x) => x.id === "a1");
  assert.deepEqual([a.state, a.endedAt], ["stopped", T0 + 40000]); assert.ok(a.endedAt > a.startedAt);
});

test("a refused stop, or one of work that ended before, does not change how it ended", () => {
  const r = rig(); r.add(...launch(1, "a1"), ...launch(2, "a2"), ...launch(3, "a3"));
  for (const n of [1, 2, 3]) agentFile(r.sub, "a" + n, { description: "Agent " + n, toolUseId: "toolu_" + n });
  const stop = (id, refused) => [use("toolu_stop_" + id, "TaskStop", { task_id: id }, 8), res("toolu_stop_" + id, {}, 9, refused)];
  r.add(note("a1", "toolu_1", "completed"), note("a2", "toolu_2", "failed"), ...stop("a1", true), ...stop("a2", false), ...stop("a3", false)); r.bridge.tick();
  assert.deepEqual(Object.fromEntries(r.bridge.agents.list("t1").map((a) => [a.id, a.state])), { a1: "finished", a2: "failed", a3: "stopped" });
});

test("a very long task is cut on top with a sign, and stays whole among the messages", () => {
  const r = rig(); seven(r); const task = "Start " + "z".repeat(30000) + " end";
  agentFile(r.sub, "long", { description: "Long" }, [j({ type: "user", uuid: "long-u", isSidechain: true, timestamp: ts(3), message: { role: "user", content: task } })]);
  const s = r.bridge.agents.snapshot("t1", "long", 300);
  assert.equal(s.task, task.slice(0, 20000) + "…"); assert.ok(JSON.stringify(s.items).includes(task));
});

test("a large agent file opens on its newest part with the task apart; ids and links that leave the folder are not found", () => {
  const r = rig(); seven(r);
  const line = (i) => j({ type: "assistant", uuid: "x" + i, isSidechain: true, timestamp: ts(4), message: { id: "mx" + i, role: "assistant", content: [{ type: "text", text: "line " + i + " " + "y".repeat(1000) }] } });
  agentFile(r.sub, "big", { description: "Big" }, [j({ type: "user", uuid: "big-u", isSidechain: true, timestamp: ts(3), message: { role: "user", content: "The big task" } }), ...Array.from({ length: 6000 }, (_, i) => line(i))]);
  const s = r.bridge.agents.snapshot("t1", "big", 20000);
  assert.equal(s.task, "The big task"); assert.equal(s.partial, true);
  assert.ok(s.items.length < 4500 && /line 5999 /.test(s.items.at(-1).blocks[0].text));
  const outside = path.join(r.dir, "secret.jsonl"); fs.writeFileSync(outside, "{}\n");
  if (process.platform !== "win32") fs.symlinkSync(outside, path.join(r.sub, "agent-link.jsonl"));
  for (const id of ["nope", "../s", "a1/../a2", "link", ""]) assert.throws(() => r.bridge.agents.snapshot("t1", id), (e) => e.code === "no_such_agent", id);
});

test("a loaded credential is masked; two viewers share one reader that closes with the last", () => {
  const MASK = require("../server/credential-mask"), loaded = "made-up-loaded-value-123456";
  MASK.add("PROBE", loaded);
  try {
    const r = rig();
    r.add(use("toolu_1", "Agent", { description: "Uses " + loaded }));
    agentFile(r.sub, "a1", { description: "Uses " + loaded, toolUseId: "toolu_1" }, [j({ type: "user", uuid: "u1", isSidechain: true, timestamp: ts(3), message: { role: "user", content: "Key " + loaded } })]);
    r.bridge.tick();
    const got = [], one = (m) => got.push(m), two = () => {};
    r.bridge.handleWs({ type: "v2_term_agent_open", id: "t1", agent: "a1" }, { reply: one });
    r.bridge.handleWs({ type: "v2_term_agent_open", id: "t1", agent: "a1" }, { reply: two });
    assert.equal(r.bridge.agents.readers(), 1);
    assert.ok(!JSON.stringify([got, r.sum(), r.bridge.agents.list("t1")]).includes(loaded));
    fs.appendFileSync(path.join(r.sub, "agent-a1.jsonl"), j({ type: "assistant", uuid: "n1", isSidechain: true, timestamp: ts(9), message: { id: "mn", role: "assistant", content: [{ type: "text", text: "new " + loaded }] } }) + "\n");
    got.length = 0; r.bridge.tick();
    const items = got.find((m) => m.type === "v2_term_agent_items");
    assert.equal(items.upserts.length, 1); assert.ok(!JSON.stringify(items).includes(loaded));
    r.bridge.handleWs({ type: "v2_term_agent_close", id: "t1", agent: "a1" }, { reply: one }); assert.equal(r.bridge.agents.readers(), 1);
    r.bridge.handleWs({ type: "v2_term_agent_close", id: "t1", agent: "a1" }, { reply: two }); assert.equal(r.bridge.agents.readers(), 0);
  } finally { MASK._reset(); }
});

const said = (id, text, at = 9) => j({ type: "assistant", uuid: id, isSidechain: true, timestamp: ts(at), message: { id: "m" + id, role: "assistant", content: [{ type: "text", text }] } });

test("a second viewer, or an HTTP read, before the next tick takes nothing away from the first one", () => {
  const r = rig();
  r.add(...launch(1, "a1")); agentFile(r.sub, "a1", { description: "One", toolUseId: "toolu_1" }); r.bridge.tick();
  const got = [], open = (reply) => r.bridge.handleWs({ type: "v2_term_agent_open", id: "t1", agent: "a1" }, { reply });
  open((m) => got.push(m)); got.length = 0;
  const texts = () => JSON.stringify(got.filter((m) => m.type === "v2_term_agent_items"));
  fs.appendFileSync(path.join(r.sub, "agent-a1.jsonl"), said("n1", "BEFORE-THE-SECOND") + "\n");
  const second = []; open((m) => second.push(m));
  assert.match(texts(), /BEFORE-THE-SECOND/);
  assert.match(JSON.stringify(second), /BEFORE-THE-SECOND/);
  fs.appendFileSync(path.join(r.sub, "agent-a1.jsonl"), said("n2", "BEFORE-THE-GET") + "\n");
  r.add(note("a1", "toolu_1", "failed")); r.bridge.tick();
  got.length = 0;
  fs.appendFileSync(path.join(r.sub, "agent-a1.jsonl"), said("n3", "THIRD") + "\n");
  r.bridge.agents.snapshot("t1", "a1");
  assert.match(texts(), /THIRD/);
});

test("a viewer learns that the agent ended also when another one opened it first", () => {
  const r = rig();
  r.add(...launch(1, "a1")); agentFile(r.sub, "a1", { description: "One", toolUseId: "toolu_1" }); r.bridge.tick();
  const got = [];
  r.bridge.handleWs({ type: "v2_term_agent_open", id: "t1", agent: "a1" }, { reply: (m) => got.push(m) }); got.length = 0;
  r.add(note("a1", "toolu_1", "failed")); r.bridge.tick();
  r.bridge.handleWs({ type: "v2_term_agent_open", id: "t1", agent: "a1" }, { reply: () => {} });
  assert.ok(got.some((m) => m.info && m.info.state === "failed"));
});

test("an agent open on a stopped chat does not make the Server read its session file again", () => {
  const r = rig({ live: false, status: "idle" });
  r.add(...launch(1, "a1")); agentFile(r.sub, "a1", { description: "One", toolUseId: "toolu_1" }); r.bridge.tick();
  const real = fs.openSync; let reads = 0;
  fs.openSync = (file, ...more) => { if (file === r.transcript) reads++; return real(file, ...more); };
  try {
    r.bridge.handleWs({ type: "v2_term_agent_open", id: "t1", agent: "a1" }, { reply: () => {} });
    for (let i = 0; i < 5; i++) { r.bridge.tick(); r.bridge.agents.list("t1"); }
    assert.equal(reads, 1);
    r.add(note("a1", "toolu_1", "completed"));
    assert.equal(r.bridge.agents.list("t1")[0].state, "finished", "a changed file is read again");
    assert.equal(reads, 2);
  } finally { fs.openSync = real; }
});

test("a credential of two lines shows no part of itself, in a name or in what an agent does now", () => {
  const MASK = require("../server/credential-mask"), loaded = "made-up-first-line-111\nmade-up-second-line-222";
  MASK.add("TWO", loaded);
  try {
    const states = [], r = rig({ bcast: (m) => states.push(m) });
    r.add(use("toolu_job", "Bash", { command: "deploy --key '" + loaded + "'", run_in_background: true }), res("toolu_job", { backgroundTaskId: "b1" }),
      use("toolu_w", "Workflow", { script: "export const meta = { name: `" + loaded + "` }" }), res("toolu_w", { status: "async_launched", taskId: "w1", taskType: "local_workflow" }), ...launch(1, "a1"), ...launch(2, "a2"));
    const call = (id, input) => j({ type: "assistant", uuid: id, isSidechain: true, timestamp: ts(4), message: { id: "m" + id, role: "assistant", content: [input] } });
    agentFile(r.sub, "a1", { toolUseId: "toolu_1", description: loaded }, [call("c1", { type: "tool_use", id: "x", name: "Bash", input: { command: "deploy --key '" + loaded + "'" } })]);
    agentFile(r.sub, "a2", { toolUseId: "toolu_2", description: "Two" }, [call("c2", { type: "text", text: "Using " + loaded })]);
    r.bridge.tick();
    const shown = JSON.stringify([r.sum().work, r.bridge.agents.list("t1"), states]);
    assert.ok(states.some((m) => m.type === "v2_term_state" && m.work), "v2_term_state was sent");
    assert.ok(!shown.includes("made-up-first-line-111") && !shown.includes("made-up-second-line-222"), shown);
    assert.match(shown, /deploy --key '\[credential TWO\]/);
  } finally { MASK._reset(); }
});

/** GET on the bridge's own routes. -> { status, body } */
function http(r) {
  const { routesOf } = require("./helpers/routes"), { Readable } = require("node:stream"), handle = routesOf(r.bridge.routes);
  return async (p) => { const res = { statusCode: 200, setHeader() {}, end(b) { this.raw = String(b); } }; await handle(Object.assign(Readable.from([]), { method: "GET", headers: {} }), res, new URL(p, "http://x")); return { status: res.statusCode, body: JSON.parse(res.raw) }; };
}

test("an id that is not in the chat's own folder is not found, over HTTP and over the socket; a folder that is a link is not read", async () => {
  const r = rig(); seven(r); r.bridge.tick();
  const get = http(r), T = "/api/v2/term/t1/";
  assert.equal((await get(T + "transcript?agent=a2")).status, 200);
  for (const id of ["nope", "..%2F..%2Fs", "a1%2F..%2Fa2", "a1%00", "C%3A%5Cx", "..%5C..%5Cs", ""]) for (const p of ["transcript?agent=" + id, "call?call=toolu_1&agent=" + id]) {
    const a = await get(T + p); assert.deepEqual([a.status, a.body.code], [404, "no_such_agent"], p);
  }
  assert.equal((await get("/api/v2/term/t2/agents")).body.code, "no_such_terminal");
  for (const agent of ["nope", "../s", "", undefined, 5, { a: 1 }]) {
    const got = []; r.bridge.handleWs({ type: "v2_term_agent_open", id: "t1", agent }, { reply: (m) => got.push(m) });
    await new Promise((res) => setImmediate(res));
    assert.ok(got.length && got.every((m) => m.type === "v2_term_error"), JSON.stringify([agent, got]));
  }
  assert.equal(r.bridge.agents.readers(), 0);
  const s = rig(), away = path.join(s.dir, "other-chat"); fs.mkdirSync(away); agentFile(away, "z1", { description: "Another chat's" });
  fs.rmSync(s.sub, { recursive: true }); fs.symlinkSync(away, s.sub, "junction");      // a junction on Windows: no rights needed
  s.bridge.tick();
  assert.deepEqual([s.sum().work, s.bridge.agents.list("t1")], [[], []]);
  assert.equal((await http(s)("/api/v2/term/t1/transcript?agent=z1")).status, 404);
});

test("Show all of a sub-agent's call reads that agent's file, masked", async () => {
  const MASK = require("../server/credential-mask"), loaded = "made-up-loaded-value-123456"; MASK.add("PROBE", loaded);
  try {
    const r = rig(); r.add(...launch(1, "a1"));
    agentFile(r.sub, "a1", { description: "One", toolUseId: "toolu_1" }, [use("in1", "Bash", { command: "echo " + loaded }), res("in1", {}).replace('"ok"', j("said " + loaded))]);
    r.bridge.tick();
    const get = http(r), a = await get("/api/v2/term/t1/call?call=in1&agent=a1");
    assert.equal(a.status, 200); assert.match(a.body.output, /^said \[credential PROBE\]$/); assert.ok(!JSON.stringify(a.body).includes(loaded));
    assert.equal((await get("/api/v2/term/t1/call?call=in1")).body.code, "no_such_call", "without the agent: the chat's own file");
  } finally { MASK._reset(); }
});

test("the reader goes with a socket that closes, and an agent file that did not change is not read again", () => {
  const { EventEmitter } = require("node:events"), r = rig(), ws = new EventEmitter();
  r.add(...launch(1, "a1")); agentFile(r.sub, "a1", { description: "One", toolUseId: "toolu_1" }); r.bridge.tick();
  const mine = path.join(r.sub, "agent-a1.jsonl"), real = fs.openSync; let reads = 0;
  r.bridge.handleWs({ type: "v2_term_agent_open", id: "t1", agent: "a1" }, { reply: () => {}, ws });
  fs.openSync = (f, ...more) => { if (f === mine) reads++; return real(f, ...more); };
  try {
    for (let i = 0; i < 5; i++) r.bridge.tick(); assert.equal(reads, 0);
    fs.appendFileSync(mine, said("n1", "NEW") + "\n"); reads = 0; r.bridge.tick(); assert.equal(reads, 1);
  } finally { fs.openSync = real; }
  assert.equal(r.bridge.agents.readers(), 1); ws.emit("close"); assert.equal(r.bridge.agents.readers(), 0);
});
