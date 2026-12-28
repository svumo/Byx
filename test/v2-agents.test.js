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

function rig({ live = true, status = "busy" } = {}) {
  const B = require("../v2/terminal-bridge");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agt-")), transcript = path.join(dir, "s.jsonl"), eventsFile = path.join(dir, "e.jsonl"), sub = path.join(dir, "s", "subagents");
  fs.mkdirSync(sub, { recursive: true }); fs.writeFileSync(transcript, ""); fs.writeFileSync(eventsFile, "");
  const t = { id: "t1", name: "probe", cwd: dir, status, needsInput: null, p: live ? { pid: 42 } : null, subs: new Set(), eventsFile, transcript, account: "work", model: "", permissionMode: "default", source: "ui", createdAt: T0, turns: 1, sid: "s", launchedAt: T0 };
  const terms = { get: (id) => (id === "t1" ? t : null), list: () => [terms.info(t)], noteWork() {}, info: (x) => ({ ...x, live: !!x.p }) };
  const bridge = B.createBridge({ terms, dataDir: dir, bcast() {}, accounts: ["work"], now: () => T0 + 60000, log: () => {} });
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
