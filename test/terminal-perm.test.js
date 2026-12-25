// Permission prompts answered from the chat: the PermissionRequest hook (terminal-perm-hook.js) and the server's broker (terminal-perm.js), talking through files.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), { spawn } = require("child_process");
const P = require("../server/terminal-perm.js");
const HOOK = path.join(__dirname, "..", "server", "terminal-perm-hook.js");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "perm-t-"));

// waitFor allows 15 s: the hook is a fresh node process, and under a full suite on a loaded runner it took over 3 s to start
// runs the real hook script; resolves with { code, out, ms } when it exits
function runHook(dir, input, env = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now(), p = spawn(process.execPath, [HOOK, dir], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "ignore"] });
    let out = ""; p.stdout.on("data", (d) => (out += d)); p.on("close", (code) => resolve({ code, out: out.trim(), ms: Date.now() - t0 }));
    p.stdin.end(typeof input === "string" ? input : JSON.stringify(input));
  });
}
const bash = (extra = {}) => ({ session_id: "s", hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: "npm test", description: "run" }, permission_suggestions: [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "npm test" }], behavior: "allow", destination: "session" }, { type: "addRules", rules: [{ toolName: "Bash" }], behavior: "allow", destination: "localSettings" }], ...extra });
async function waitFor(fn, ms = 15000) { const t0 = Date.now(); for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error("timed out waiting"); await sleep(20); } }

test("describe: tool, a one-line label, a trimmed preview, and whether 'allow for this session' is on offer (only a session-scoped suggestion counts)", () => {
  const d = P.describe(bash());
  assert.equal(d.tool, "Bash"); assert.equal(d.label, "npm test"); assert.match(d.preview, /npm test/); assert.equal(d.canAlways, true);
  assert.equal(P.describe({ tool_name: "Write", tool_input: { file_path: "C:\\a\\b.txt", content: "x".repeat(50000) } }).preview.length, 4000, "a huge Write is cut");
  assert.equal(P.describe({ tool_name: "Bash", tool_input: { command: "x" }, permission_suggestions: [{ destination: "localSettings" }, { destination: "userSettings" }] }).canAlways, false, "never offered when it would be written to a settings file");
  assert.equal(P.describe({}).tool, ""); assert.equal(P.describe(null).canAlways, false);
  assert.equal(P.describe({ ...bash(), agent_id: "agent-7" }).agent, "agent-7", "a subagent's request says which (status.ts leaves it alone when the main turn moves on)"); assert.equal(P.describe(bash()).agent, "");
});

test("describe: the input goes along as valid, size-limited data, key fields first, and says when it was cut", () => {
  const d = P.describe({ tool_name: "Write", cwd: "/home/you/app", tool_input: { content: "x".repeat(50000), file_path: "a.txt" } });
  assert.equal(d.inputCut, true); assert.equal(d.input.file_path, "a.txt"); assert.equal(d.input.content.length, 4000); assert.equal(d.cwd, "/home/you/app");
  const small = P.describe(bash()); assert.deepEqual(small.input, { command: "npm test", description: "run" }); assert.equal(small.inputCut, false);
  const many = P.describe({ tool_input: { list: Array.from({ length: 41 }, (_, i) => i) } }); assert.equal(many.input.list.length, 40); assert.equal(many.inputCut, true);
  const deep = P.describe({ tool_input: { a: { b: { c: { d: { e: 1 } } } } } }); assert.equal(deep.inputCut, true);
  const huge = P.describe({ tool_input: { ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => ["k" + i, "\u0001".repeat(4000)])), command: "go" } });
  assert.ok(JSON.stringify(huge.input).length <= 16000); assert.equal(huge.input.command, "go"); assert.equal(huge.inputCut, true);
  const dir = tmp(), b = P.createPermBroker({ dir, alive: () => true }); b.prepare();
  fs.writeFileSync(path.join(dir, "aaaaaa.req.json"), JSON.stringify({ rid: "aaaaaa", pid: 1, at: 1, ...d, input: { content: "y".repeat(9000) }, inputCut: false }));
  const r = b.poll(); assert.equal(r.input.content.length, 4000); assert.equal(r.inputCut, true); assert.equal(r.cwd, "/home/you/app");
  fs.writeFileSync(path.join(dir, "aaaaaa.req.json"), JSON.stringify({ rid: "aaaaaa", pid: 1, at: 1, input: "nope", cwd: 7 }));
  const old = b.poll(); assert.ok(!("input" in old) && !("cwd" in old) && !("inputCut" in old));
});

test("decisionOutput: allow, allow for the session (only the session suggestions go back), deny with a message; anything else prints nothing", () => {
  const s = bash().permission_suggestions;
  assert.deepEqual(P.decisionOutput({ behavior: "allow" }, s), { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } });
  const always = P.decisionOutput({ behavior: "allow", always: true }, s).hookSpecificOutput.decision;
  assert.equal(always.updatedPermissions.length, 1); assert.equal(always.updatedPermissions[0].destination, "session");
  assert.deepEqual(P.decisionOutput({ behavior: "allow", always: true }, []).hookSpecificOutput.decision, { behavior: "allow" }, "asked for always with nothing to remember: a plain allow");
  assert.equal(P.decisionOutput({ behavior: "deny", message: "no thanks" }, s).hookSpecificOutput.decision.message, "no thanks");
  assert.ok(P.decisionOutput({ behavior: "deny" }, s).hookSpecificOutput.decision.message, "a deny always carries a reason");
  for (const bad of [null, undefined, {}, { behavior: "defer" }, { behavior: "maybe" }, "allow"]) assert.equal(P.decisionOutput(bad, s), null, JSON.stringify(bad));
});

test("optionsOf: Yes / Yes for this session (when offered) / No / answer in the terminal, numbered in order", () => {
  assert.deepEqual(P.optionsOf({ canAlways: true }).map((o) => [o.n, o.choice, o.via]), [[1, "allow_once", "allow"], [2, "allow_task", "always"], [3, "deny", "deny"], [4, null, "defer"]]);
  assert.deepEqual(P.optionsOf({ canAlways: false }).map((o) => [o.n, o.choice, o.via]), [[1, "allow_once", "allow"], [2, "deny", "deny"], [3, null, "defer"]]);
  const chrome = P.optionsOf({ canAlways: true, tool: "mcp__byx-browser__open_my_chrome" });
  assert.deepEqual(chrome.map((o) => [o.n, o.choice, o.via]), [[1, "allow_once", "allow"], [2, "deny", "deny"], [3, null, "defer"]], "opening your own Chrome is asked every time");
  assert.equal(P.optionsOf({ canAlways: true, tool: "mcp__byx-browser__navigate" }).length, 4, "other tools of the same server as before");
});

test("hook: holds until the chat answers, then prints the allow decision and cleans up its files", async () => {
  const dir = tmp(), b = P.createPermBroker({ dir }); b.prepare();
  const run = runHook(dir, bash());
  const req = await waitFor(() => b.poll());
  assert.equal(req.tool, "Bash"); assert.equal(req.label, "npm test"); assert.equal(req.canAlways, true);
  assert.equal(b.answer(req.rid, { behavior: "allow" }), true);
  const r = await run;
  assert.equal(r.code, 0); assert.deepEqual(JSON.parse(r.out).hookSpecificOutput.decision, { behavior: "allow" });
  assert.deepEqual(fs.readdirSync(dir), ["alive"], "request and answer files are gone");
});

test("hook: deny carries the message; 'always' sends the session suggestion back to Claude Code", async () => {
  const dir = tmp(), b = P.createPermBroker({ dir }); b.prepare();
  let run = runHook(dir, bash()); let req = await waitFor(() => b.poll());
  b.answer(req.rid, { behavior: "deny", message: "use the dev database" });
  let r = await run; assert.deepEqual(JSON.parse(r.out).hookSpecificOutput.decision, { behavior: "deny", message: "use the dev database" });
  run = runHook(dir, bash()); req = await waitFor(() => b.poll());
  b.answer(req.rid, { behavior: "allow", always: true });
  r = await run; const dec = JSON.parse(r.out).hookSpecificOutput.decision; assert.equal(dec.behavior, "allow"); assert.equal(dec.updatedPermissions[0].destination, "session");
});

test("hook: 'defer' (answer in the terminal) prints nothing, so Claude Code shows its own dialog", async () => {
  const dir = tmp(), b = P.createPermBroker({ dir }); b.prepare();
  const run = runHook(dir, bash()); const req = await waitFor(() => b.poll());
  b.answer(req.rid, { behavior: "defer" });
  const r = await run; assert.equal(r.code, 0); assert.equal(r.out, "");
});

test("hook: never holds Claude's own questions or plan approval (answering them would answer for the person), a missing server, or bad input", async () => {
  const dir = tmp(), b = P.createPermBroker({ dir }); b.prepare();
  for (const name of ["AskUserQuestion", "ExitPlanMode"]) { const r = await runHook(dir, bash({ tool_name: name })); assert.equal(r.out, "", name); assert.ok(r.ms < 8000, name + " returns at once (the hook's own wait is minutes; a slow machine can need seconds to start node)"); }
  for (const bad of ["not json", "{}", JSON.stringify({ tool_name: 5 }), ""]) { const r = await runHook(dir, bad); assert.equal(r.out, "", JSON.stringify(bad)); assert.equal(r.code, 0); }
  assert.equal(b.poll(), null, "none of them left a request behind");
  const stale = tmp(); fs.writeFileSync(path.join(stale, "alive"), ""); const old = new Date(Date.now() - 60000); fs.utimesSync(path.join(stale, "alive"), old, old);
  const r = await runHook(stale, bash()); assert.equal(r.out, ""); assert.ok(r.ms < 8000, "a stale heartbeat means no server: answers nothing at once"); assert.deepEqual(fs.readdirSync(stale), ["alive"]);
  const none = path.join(tmp(), "missing"); const r2 = await runHook(none, bash()); assert.equal(r2.out, "");
});

test("hook: gives up after its wait and prints nothing (the terminal's own dialog), leaving no files", async () => {
  const dir = tmp(), b = P.createPermBroker({ dir }); b.prepare();
  const t = setInterval(() => b.touch(), 200); t.unref();
  const r = await runHook(dir, bash(), { BYX_PERM_WAIT_MS: "1000" }); clearInterval(t);
  assert.equal(r.out, ""); assert.ok(r.ms >= 900 && r.ms < 4000, String(r.ms)); assert.deepEqual(fs.readdirSync(dir), ["alive"]);
});

test("hook: lets go when the server's heartbeat stops while it waits", async () => {
  const dir = tmp(), b = P.createPermBroker({ dir }); b.prepare();
  const r = await runHook(dir, bash(), { BYX_PERM_WAIT_MS: "60000", BYX_PERM_ALIVE_MS: "1000" });      // nobody touches `alive` again: it goes stale after 2 x 1 s
  assert.equal(r.out, ""); assert.ok(r.ms < 6000, String(r.ms));
});

test("broker: the oldest live request is the pending one; a request whose hook died is cleaned up; answer() only works on a pending request", () => {
  const dir = tmp(); let live = new Set([111, 222]);
  const b = P.createPermBroker({ dir, alive: (pid) => live.has(pid) }); b.prepare();
  const put = (rid, pid, at) => fs.writeFileSync(path.join(dir, rid + ".req.json"), JSON.stringify({ rid, pid, at, tool: "Bash", label: "x", preview: "y", canAlways: false }));
  assert.equal(b.poll(), null);
  put("bbbbbb", 222, 2000); put("aaaaaa", 111, 1000); put("cccccc", 999, 500);
  assert.equal(b.poll().rid, "aaaaaa", "oldest live one"); assert.equal(fs.existsSync(path.join(dir, "cccccc.req.json")), false, "the dead hook's file was removed");
  assert.equal(b.answer("zzzzzz", { behavior: "allow" }), false, "unknown id"); assert.equal(b.answer("../evil", { behavior: "allow" }), false, "no path tricks"); assert.equal(b.answer("aaaaaa", { behavior: "maybe" }), false);
  assert.equal(b.answer("aaaaaa", { behavior: "allow" }), true); assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "aaaaaa.res.json"), "utf8")).behavior, "allow");
  live = new Set([222]); fs.unlinkSync(path.join(dir, "aaaaaa.req.json")); assert.equal(b.poll().rid, "bbbbbb");
  fs.writeFileSync(path.join(dir, "dddddd.req.json"), "{half"); assert.equal(b.poll().rid, "bbbbbb", "a half-written file is skipped, not fatal");
  b.releaseAll(); assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "bbbbbb.res.json"), "utf8")).behavior, "defer", "shutdown hands waiting hooks back to Claude Code");
  b.prepare(); assert.deepEqual(fs.readdirSync(dir), ["alive"], "a new launch starts clean");
});
