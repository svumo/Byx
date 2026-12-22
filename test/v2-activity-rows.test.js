// The activity card's sorting (web/src/lib/activityRows.js, pure): a card's tool calls -> headline, time and one row per kind of work.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const lib = () => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "activityRows.js")).href);

const NOW = 1_000_000_000;
let n = 0;
const call = (name, input = {}, extra = {}) => ({ type: "tool_use", id: "c" + (++n), name, input, label: "", status: "done", result: { text: "", isError: false }, ...extra });
const running = (name, input, extra) => call(name, input, { status: "running", result: null, ...extra });
const failed = (name, input, text = "boom") => call(name, input, { status: "error", result: { text, isError: true } });
const mcp = (tool) => call("mcp__github__" + tool, {}, { mcp: { server: "github", tool } });
const read = (f) => call("Read", { file_path: "/w/" + f });
const edit = (f, add, del) => call("Edit", { file_path: "/w/" + f }, add == null ? {} : { lines: { add, del } });
const preview = () => [mcp("list_issues"), mcp("get_issue"), call("Grep", { pattern: "hidden items" }), call("Grep", { pattern: "hidden items" }),
  read("cart.js"), read("prices.js"), read("checkout.js"), read("README.md"), edit("cart.js", 12, 4), edit("cart.css", 6, 1),
  running("Bash", { command: "npm test", description: "Running the tests" }, { startedAt: NOW - 42000 })];
const kinds = (c) => c.rows.map((r) => r.kind);
const row = (c, kind) => c.rows.find((r) => r.kind === kind);

test("the preview's working state: one row per kind of work, in order of first appearance", async () => {
  const { activityCard } = await lib();
  const c = activityCard(preview(), { live: true, now: NOW });
  assert.deepEqual(kinds(c), ["mcp", "find", "read", "edit", "run"]);
  assert.equal(row(c, "mcp").word, "github"); assert.equal(row(c, "mcp").count, 2);
  assert.equal(row(c, "read").count, 4);
  assert.deepEqual(row(c, "edit").lines, { add: 18, del: 5 }); assert.equal(row(c, "edit").word, "Edited");
  const run = c.rows.at(-1);
  assert.equal(run.word, "Running"); assert.equal(run.names, "npm test"); assert.equal(run.time, 42000);
  assert.equal(c.state, "working"); assert.equal(c.headline, "Running the tests"); assert.equal(c.elapsed, 42000);
});

test("finished and failed states, unknown tools, an edit without a count, missing times, old MCP names", async () => {
  const { activityCard } = await lib();
  const done = activityCard([edit("a.js", 1, 0), edit("a.js", 2, 1), call("Bash", { command: "npm test" }, { startedAt: NOW - 5000, endedAt: NOW })], { now: NOW + 60000 });
  assert.equal(done.state, "done"); assert.equal(done.headline, "Finished"); assert.equal(done.sub, "1 file changed"); assert.equal(done.elapsed, 5000);
  assert.equal(row(done, "edit").count, 1); assert.equal(row(done, "run").word, "Ran");

  const bad = activityCard([call("Bash", { command: "git status" }), failed("Bash", { command: "npm test" }, "Tests: 1 test failed, 3 passed")], {});
  assert.equal(bad.state, "failed"); assert.equal(bad.sub, "1 test failed");
  assert.equal(row(bad, "run").word, "Failed"); assert.equal(row(bad, "run").names, "npm test: 1 test failed"); assert.equal(row(bad, "run").tally, "1 of 2");

  const other = activityCard([call("Frobnicate"), call("TodoWrite"), edit("a.js", 1, 1), edit("b.js"), call("mcp__my_srv__do_it")], {});
  assert.deepEqual(kinds(other), ["other", "edit", "mcp"]);
  assert.equal(row(other, "other").names, "Frobnicate, TodoWrite");
  assert.equal(row(other, "edit").lines, null, "one edit without a count: no sum");
  assert.equal(row(other, "mcp").word, "my_srv");
  assert.equal(other.elapsed, null); assert.ok(other.rows.every((r) => r.time == null));

  const names = activityCard([running("shell", { command: "ls" }), call("view", { path: "a" }), call("glob", { pattern: "*" }), call("create", { path: "n" }), call("web_fetch", { url: "https://example.com/x" }), call("task", { description: "look" })], { live: true });
  assert.deepEqual(kinds(names), ["run", "read", "find", "edit", "web", "agent"]);
});

test("a call without a result in a stopped chat says so and has no ticking time", async () => {
  const { activityCard } = await lib();
  const c = activityCard([running("Bash", { command: "sleep 9" }, { startedAt: NOW - 9000 })], { live: false, now: NOW });
  assert.equal(c.rows[0].state, "noresult"); assert.equal(c.rows[0].word, "No result"); assert.equal(c.rows[0].time, null); assert.equal(c.elapsed, null); assert.equal(c.ticking, false);
});

const script = (state, extra) => call("REPL", { code: "x" }, { script: { state }, startedAt: NOW - 3000, ...extra });
const inner = (scriptId) => call("Read", { file_path: "/w/i.js" }, { inner: true, ...(scriptId ? { scriptId } : {}) });

test("scripts: running shows, replaced by its calls, ambiguous, failed or empty ones stay", async () => {
  const { activityCard } = await lib();
  const r = script("running");
  const live = activityCard([r], { live: true, now: NOW });
  assert.equal(live.rows[0].word, "Running"); assert.equal(live.rows[0].names, "script"); assert.equal(live.rows[0].time, 3000);

  const s = script("ended", { endedAt: NOW });
  const linked = activityCard([s, inner(s.id)], { now: NOW });
  assert.deepEqual(kinds(linked), ["read"]); assert.equal(linked.elapsed, 3000, "the hidden script still counts for the time"); assert.equal(linked.rows[0].time, null);

  assert.deepEqual(kinds(activityCard([script("ended"), inner()], {})), ["read"], "the only unlinked script, unlinked calls follow");
  assert.deepEqual(kinds(activityCard([script("ended"), script("ended"), inner()], {})), ["run", "read"], "which of two made the call is unknown: both stay");
  assert.equal(activityCard([script("ended"), script("ended"), inner()], {}).rows[0].count, 2);
  const f = script("ended", { status: "error" });
  assert.deepEqual(kinds(activityCard([f, inner(f.id)], {})), ["run", "read"]);
  assert.deepEqual(kinds(activityCard([script("ended")], {})), ["run"], "a script with no calls");
});

test("Poll and ToolSearch: hidden once finished, shown while running or failed; nothing left is no card", async () => {
  const { activityCard } = await lib();
  assert.equal(activityCard([call("Poll"), call("ToolSearch")], {}), null);
  assert.deepEqual(kinds(activityCard([running("Poll")], { live: true })), ["other"]);
  assert.deepEqual(kinds(activityCard([failed("Poll")], {})), ["other"]);
});

test("one Windows file named with both kinds of slash counts once; an edit that failed shows no +/-", async () => {
  const { activityCard } = await lib();
  const two = activityCard([call("Read", { file_path: "C:\\w\\a.js" }), call("Read", { file_path: "C:/w/a.js" })], {});
  assert.equal(two.rows[0].count, 1); assert.equal(two.rows[0].names, "a.js");
  const bad = activityCard([call("apply_patch", {}, { files: ["a.js"], lines: { add: 3, del: 1 }, status: "error", result: { text: "no", isError: true } })], {});
  assert.equal(bad.rows[0].lines, null); assert.equal(bad.rows[0].items[0].lines, null);
});

test("the headline names the script that still runs, not the Poll that waits for it", async () => {
  const { activityCard } = await lib();
  const s = script("running"), poll = running("Poll", {});
  const c = activityCard([s, poll], { live: true, current: true, now: NOW });
  assert.equal(c.headline, "Running a script");
  assert.equal(activityCard([running("Bash", { command: "npm test" }), running("ToolSearch", {})], { live: true, now: NOW }).headline, "Running npm test");
  assert.equal(activityCard([poll], { live: true, current: true, now: NOW }).headline, "Waiting", "nothing else runs");
  assert.equal(activityCard([poll], { live: true, current: true, now: NOW, doing: s }).headline, "Running a script", "the script runs in an earlier card");
});

test("Copilot's bash session tools sort under Running, like the PowerShell ones", async () => {
  const { kindOf } = await lib();
  for (const shell of ["bash", "powershell"]) for (const verb of ["read_", "write_", "stop_"]) assert.equal(kindOf(call(verb + shell)), "run", verb + shell);
});

test("a script that was still running when the chat was killed is stopped, not done", async () => {
  const { activityCard } = await lib();
  const s = script("running");
  const c = activityCard([s], { live: false, now: NOW });
  assert.equal(c.rows[0].state, "stopped"); assert.equal(c.rows[0].word, "Stopped"); assert.equal(c.rows[0].names, "script"); assert.equal(c.rows[0].items[0].time, null);
  assert.equal(c.headline, "Stopped"); assert.equal(c.elapsed, null); assert.equal(c.ticking, false);
  assert.deepEqual(kinds(activityCard([s, inner(s.id)], { live: false, now: NOW })), ["run", "read"], "it stays listed beside the calls it made");
});
