// open_my_chrome (v2/chrome-tool.js): a chat opens only the Chrome of its own account, and only after its permission question was seen.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("stream");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createChromeTool } = require("../v2/chrome-tool");
const MCP = require("../scripts/browser-mcp");

const NAME = "mcp__byx-browser__open_my_chrome";
function world(o = {}) {
  const chats = { t1: { account: "a", p: {}, status: "busy", turnStart: 1 }, t2: { account: "b", p: {} }, t3: { account: "none", p: {} }, t4: { account: "a", p: null } };
  const asked = new Set(), opened = [];
  const open = { open: o.open || (async (id, target, before) => { if (before && !before()) return { code: "changed" }; opened.push(id + " " + target); return { code: "connected" }; }) };
  const audit = [];
  const tool = createChromeTool({ offered: (account) => account === "a" || account === "b", terms: { get: (id) => chats[id] || null, takeAsked: o.takeAsked || ((id) => asked.delete(id)) },
    chatOf: (req) => (req.headers.authorization === "Bearer key-" + req.headers["x-byx-terminal"] ? req.headers["x-byx-terminal"] : null), open, limitMs: o.limitMs, record: (e) => audit.push(e) });
  const post = async (id, { body = "{}", key = id, headers = {} } = {}) => {
    let out; const req = Object.assign(Readable.from([Buffer.from(body)]), { method: "POST", headers: { "x-byx-terminal": id, authorization: "Bearer key-" + key, ...headers } });
    await tool.handle(req, {}, { sendJson: (_r, status, j) => { out = { status, ...j }; } });
    return out;
  };
  return { chats, asked, opened, audit, post };
}

test("a chat opens only the Chrome of its own account, and only after the question was seen", async () => {
  const w = world();
  assert.equal((await w.post("t1")).ok, false, "no question seen");
  w.asked.add("t1");
  for (const body of ['{"account":"b"}', '{"folder":"x"}', '{"id":"t2"}', "[1]", "nonsense"]) assert.equal((await w.post("t1", { body })).ok, false, body);
  assert.equal((await w.post("t1", { key: "t2" })).status, 403);
  assert.equal((await w.post("t2", { key: "nope" })).status, 403);
  const r = await w.post("t1", { headers: { "x-byx-account": "b" } });
  assert.equal(r.ok, true);
  assert.deepEqual(w.opened, ["a open"]);
  assert.match(r.result.message, /run \/chrome\.$/);
  assert.equal((await w.post("t1")).ok, false, "one question, one opening");
  for (const id of ["t3", "t4", "t9"]) { w.asked.add(id); assert.equal((await w.post(id)).ok, false, id); }
  assert.equal(w.opened.length, 1);
});

test("an account that changes during the call opens nothing, and a call ends at its time limit", async () => {
  let w;
  w = world({ open: async (id, target, before) => { w.chats.t1.account = "b"; return { code: before() ? "connected" : "changed" }; } });
  w.asked.add("t1");
  assert.match((await w.post("t1")).error, /account changed/);
  const slow = world({ open: () => new Promise(() => {}), limitMs: 20 });
  slow.asked.add("t1");
  assert.match((await slow.post("t1")).result.message, /no connection was seen yet/);
});

test("every way Chrome can have been opened has a sentence of its own", async () => {
  for (const code of ["connected", "listed", "already", "not_yet", "signin", "no_extension", "unchecked"]) {
    const w = world({ open: async () => ({ code }) });
    w.asked.add("t1");
    assert.equal((await w.post("t1")).ok, true, code);
  }
});

test("a turn that was stopped, ended or replaced during the first read opens nothing", async () => {
  const cases = { "Stop in the chat": (t) => { t.interruptedAt = 5; }, "the turn ended": (t) => { t.status = "idle"; }, "a new prompt": (t) => { t.turnStart = 2; } };
  for (const [name, stop] of Object.entries(cases)) {
    let w, opened = 0;
    w = world({ open: async (id, target, before) => { stop(w.chats.t1); if (!before()) return { code: "changed" }; opened++; return { code: "connected" }; } });
    w.asked.add("t1");
    assert.match((await w.post("t1")).error, /turn was stopped/, name);
    assert.equal(opened, 0, name);
  }
});

test("a chat's opening leaves one audit line that names the account id only; a refused call leaves none", async () => {
  const w = world();
  Object.assign(w.chats.t1, { label: "Secret name", who: "you@example.com" });
  await w.post("t1");
  assert.deepEqual(w.audit, []);
  w.asked.add("t1");
  await w.post("t1");
  assert.deepEqual(w.audit.map((e) => e.what), ["A chat asked to open Chrome for the account a"]);
});

test("the tool is listed only when Byx set the flag, and its answer is the sentence alone", async () => {
  const list = async (env) => (await MCP.handle({ jsonrpc: "2.0", id: 1, method: "tools/list" }, undefined, env)).result.tools.map((t) => t.name);
  assert.ok(!(await list({})).includes("open_my_chrome"));
  assert.ok((await list({ BYX_BROWSER_CHROME: "1" })).includes("open_my_chrome"));
  const r = await MCP.handle({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "open_my_chrome", arguments: {} } }, async () => ({ ok: true, result: { message: "Done." } }), { BYX_BROWSER_CHROME: "1" });
  assert.deepEqual(r.result.content, [{ type: "text", text: "Done." }]);
  assert.equal(NAME, require("../v2/chrome-tool").TOOL_NAME);
});

// One chat with a question for this tool held; gone(): the hook ends with no answer from here.
function held(agent = "") {
  const { createStatus } = require("../src/terminals/status.ts");
  let req = { rid: "r1", tool: NAME, at: Date.now(), agent };
  const t = { id: "t1", p: {}, status: "busy", turns: 0, perm: { touch() {}, poll: () => req, answer: () => true } };
  const status = createStatus({ get: () => t, agentOf: () => ({}), notify() {}, info: () => ({}), persist() {}, log() {} });
  status.permPoll(t);
  return { t, status, gone: () => { req = null; status.permPoll(t); }, replace: () => { req = { rid: "r2", tool: "Bash", at: Date.now() }; status.permPoll(t); }, event: (name) => status.onEvent(t, { hook_event_name: name, t: Date.now() + 1 }) };
}

test("the note of a question goes when the question is refused or the turn moves past it", () => {
  const after = (end) => { const w = held(); end(w); return !!w.status.takeAsked("t1"); };
  assert.equal(after((w) => { w.status.answerPermission("t1", { via: "allow" }); w.gone(); }), true, "approved in the chat");
  assert.equal(after((w) => w.status.answerPermission("t1", { via: "deny" })), false, "refused in the chat");
  assert.equal(after((w) => w.status.settleNeeds("t1", Date.now() + 1000)), false, "the transcript went past it");
  assert.equal(after((w) => w.gone()), true, "the hook gave up: Claude Code's own dialog is still open");
  assert.equal(after((w) => w.replace()), true, "another request took its place");
  for (const name of ["Stop", "UserPromptSubmit", "Abort"]) {
    // handed to the Terminal tab and refused there: the turn's next event ends it
    assert.equal(after((w) => { w.status.answerPermission("t1", { via: "defer" }); w.event(name); }), false, name);
    assert.equal(after((w) => { w.gone(); w.event(name); }), false, "Esc or the turn's end after the hook went: " + name);
  }
  assert.equal(after((w) => { w.gone(); w.status.settleInterrupted("t1", Date.now()); }), false, "Esc seen in the transcript");
  assert.equal(after((w) => w.status.answerPermission("t1", { via: "defer" })), true, "still open in the Terminal tab");
});

test("a sub-agent's question keeps its note when the main turn moves on, like its card", () => {
  for (const name of ["Stop", "UserPromptSubmit"]) {
    const w = held("agent-1");
    w.event(name);
    assert.equal(w.status.answerPermission("t1", { via: "allow" }), true, name);
    assert.equal(w.status.takeAsked("t1"), "agent", name);
  }
  const w = held("agent-1");
  w.status.settleInterrupted("t1", Date.now());
  assert.equal(w.status.takeAsked("t1"), "", "interrupted main turn");
});

test("handing the question to the Terminal tab, or the hook giving up, starts its time again", (tc) => {
  tc.mock.timers.enable({ apis: ["Date"], now: 1000000 });
  const minutes = (n) => tc.mock.timers.tick(n * 60000);
  for (const [name, leave] of [["Answer in the terminal", (w) => w.status.answerPermission("t1", { via: "defer" })], ["the hook gave up", (w) => w.gone()]]) {
    const w = held();
    minutes(5); leave(w); minutes(5);
    assert.equal(w.status.takeAsked("t1"), "main", name);
    const late = held();
    leave(late); minutes(7);
    assert.equal(late.status.takeAsked("t1"), "", name + ", then too late");
  }
});

test("a Stop or an interrupt drops the note, whoever asked, held or not", () => {
  const stops = {
    "Stop in the chat": (w) => w.status.interrupt("t1", { person: true }),
    "an interrupt": (w) => w.status.interrupt("t1"),
    "Abort": (w) => w.event("Abort"),
    "Stop, then the transcript once the chat is idle": (w) => { w.status.interrupt("t1", { person: true }); w.t.status = "idle"; w.status.settleInterrupted("t1", Date.now()); },
    "the transcript alone, the chat already idle": (w) => { w.t.status = "idle"; w.status.settleInterrupted("t1", Date.now()); },
  };
  for (const [name, stop] of Object.entries(stops)) for (const agent of ["", "agent-1"]) for (const gone of [false, true]) {
    const w = held(agent);
    if (gone) w.gone();
    stop(w);
    assert.equal(w.status.takeAsked("t1"), "", name + " " + agent + (gone ? " hook gone" : ""));
  }
});

test("a question read only after the Stop it was asked before leaves no note", () => {
  const w = held("agent-1");
  w.status.interrupt("t1", { person: true });
  w.t.chromeAsk = undefined;
  w.status.permPoll(w.t);
  assert.equal(w.status.takeAsked("t1"), "");
});

test("the next prompt drops a sub-agent's note once its hook is gone", () => {
  const after = (run) => { const w = held("agent-1"); run(w); return w.status.takeAsked("t1"); };
  assert.equal(after((w) => { w.gone(); w.event("UserPromptSubmit"); }), "", "gone, then a prompt");
  assert.equal(after((w) => { w.event("UserPromptSubmit"); w.gone(); }), "", "a prompt, then gone");
  assert.equal(after((w) => { w.event("UserPromptSubmit"); w.status.answerPermission("t1", { via: "defer" }); }), "", "a prompt, then left to the Terminal tab");
  assert.equal(after((w) => { w.event("UserPromptSubmit"); w.status.answerPermission("t1", { via: "allow" }); }), "agent", "allowed in the chat after the main turn moved on");
  assert.equal(after((w) => { w.gone(); w.event("Stop"); }), "agent", "the main turn's end alone keeps it");
});

test("a sub-agent's question allowed in the chat keeps its note when a prompt comes before its call", () => {
  const after = (run, agent = "agent-1") => { const w = held(agent); w.status.answerPermission("t1", { via: "allow" }); run(w); return w.status.takeAsked("t1"); };
  assert.equal(after((w) => w.event("UserPromptSubmit")), "agent", "the hook not gone yet");
  assert.equal(after((w) => { w.gone(); w.event("UserPromptSubmit"); }), "agent", "the hook gone");
  assert.equal(after((w) => { w.event("UserPromptSubmit"); w.status.interrupt("t1", { person: true }); }), "", "a Stop still drops it");
  assert.equal(after((w) => w.event("UserPromptSubmit"), ""), "", "the main turn's own question still goes");
});

// Claude Code's session files, as much of them as the check reads. A sub-agent's is in <session>/subagents/.
// s: seconds from now, far more than a slow computer needs between making a line and asking the question
const line = (type, content, s, more = {}) => JSON.stringify({ type, timestamp: new Date(Date.now() + s * 1000).toISOString(), message: { id: more.msg || "m1", content }, ...more }) + "\n";
const call = (s = -50) => line("assistant", [{ type: "tool_use", id: "toolu_1", name: NAME, input: {} }], s);
const result = (s, id = "toolu_1") => line("user", [{ type: "tool_result", tool_use_id: id, is_error: true, content: "No, do it another way" }], s);
function session(tc, agent = "") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-asked-"));
  tc.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const main = path.join(dir, "s.jsonl"), own = agent ? path.join(dir, "s", "subagents", "agent-" + agent + ".jsonl") : main;
  fs.mkdirSync(path.dirname(own), { recursive: true });
  fs.writeFileSync(main, "");
  const w = held(agent);
  w.t.transcript = main;
  fs.writeFileSync(own, call());
  return { ...w, main, write: (text, file = own) => fs.appendFileSync(file, text) };
}

test("a transcript that moved past the question ends its note, also with no held request", (tc) => {
  for (const agent of ["", "a1"]) {
    const after = (text, leave = (w) => w.status.answerPermission("t1", { via: "defer" })) => { const w = session(tc, agent); leave(w); w.write(text); return w.status.takeAsked("t1"); };
    const who = agent ? "agent" : "main";
    assert.equal(after(""), who, who + ": Yes in the Terminal tab, the call has no result yet");
    assert.equal(after("", (w) => w.gone()), who, who + ": the hook gave up");
    assert.equal(after("", (w) => w.status.answerPermission("t1", { via: "always" }) || w.status.answerPermission("t1", { via: "allow" })), who, who + ": allowed in the chat");
    assert.equal(after(result(20, "toolu_other")), who, who + ": another tool's result");
    assert.equal(after(result(20)), "", who + ": refused with a reason");
    assert.equal(after(line("assistant", [{ type: "text", text: "Fine." }], 20, { msg: "m2" })), "", who + ": later content");
    assert.equal(after(line("user", "[Request interrupted by user for tool use]", 20)), "", who + ": interrupted");
  }
});

test("a file longer than the part read: it must reach back to the question, and a result whose call is before that part counts", (tc) => {
  const long = JSON.stringify({ type: "system", pad: "x".repeat(5 << 20) }) + "\n", old = line("system", "", -20);
  const other = line("assistant", [{ type: "tool_use", id: "toolu_2", name: "Bash", input: {} }], -10);
  for (const agent of ["", "a1"]) {
    const who = agent ? "agent" : "main", after = (text) => { const w = session(tc, agent); w.write(long + text); return w.status.takeAsked("t1"); };
    assert.equal(after(line("system", "", 20)), "", who + ": nothing older than the question");
    assert.equal(after(old), who, who + ": reaches back, nothing since");
    assert.equal(after(old + result(20)), "", who + ": a result whose call is not in the part read");
    assert.equal(after(old + other + result(20, "toolu_2")), who, who + ": another tool's result, its call in the part read");
  }
  const w = session(tc, "a1");
  w.write(long + line("system", "", 20), w.main);
  assert.equal(w.status.takeAsked("t1"), "", "the main file could hide an interrupt");
});

test("a script tool's inner calls, written when it ends, do not end the note; this tool's own result still does", (tc) => {
  const inner = (name, id) => line("assistant", [{ type: "tool_use", id, name, input: {} }], 20, { msg: "m7", isVirtual: true });
  const answer = (id) => line("user", [{ type: "tool_result", tool_use_id: id, content: "ok" }], 20, { isVirtual: true });
  for (const agent of ["", "a1"]) {
    const who = agent ? "agent" : "main", after = (text) => { const w = session(tc, agent); w.write(text); return w.status.takeAsked("t1"); };
    assert.equal(after(inner("Read", "toolu_3") + answer("toolu_3")), who, who + ": another tool's");
    assert.equal(after(inner(NAME, "toolu_4") + answer("toolu_4")), "", who + ": this tool's, answered");
  }
});

test("a sub-agent's note outlives what the main turn writes, not a main interrupt or a missing file of its own", (tc) => {
  const moved = session(tc, "a1");
  moved.write(line("assistant", [{ type: "text", text: "Meanwhile." }], 20, { msg: "m9" }), moved.main);
  assert.equal(moved.status.takeAsked("t1"), "agent");
  const stopped = session(tc, "a1");
  stopped.write(line("user", "[Request interrupted by user]", 20), stopped.main);
  assert.equal(stopped.status.takeAsked("t1"), "");
  const lost = session(tc, "a1");
  fs.rmSync(path.join(path.dirname(lost.main), "s"), { recursive: true });
  assert.equal(lost.status.takeAsked("t1"), "");
});

test("a sub-agent's call goes on when the main turn ends or a new one starts, and stops at a Stop", async () => {
  const run = async (change, { who = "agent", before = {} } = {}) => {
    let w;
    w = world({ takeAsked: () => who, open: async (id, target, ok) => { change(w.chats.t1); return { code: ok() ? "connected" : "changed" }; } });
    Object.assign(w.chats.t1, before);
    return (await w.post("t1")).ok;
  };
  assert.equal(await run((t) => { t.status = "idle"; t.turnStart = 2; }), true, "sub-agent");
  assert.equal(await run((t) => { t.status = "idle"; }, { who: "main" }), false, "main");
  assert.equal(await run((t) => { t.interruptedAt = 9; }), false, "Stop");
  assert.equal(await run((t) => { t.stoppedAt = 9; t.interruptedAt = 0; }), false, "a Stop whose mark is cleared already");
  for (const who of ["main", "agent"]) assert.equal(await run((t) => { t.interruptedAt = 0; }, { who, before: { interruptedAt: 5 } }), true, who + ": an old mark cleared");
});
