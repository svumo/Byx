// Sorting a chat's tool calls into jobs (web/src/lib/jobs.js): one line per script, or per run of neighbouring plain calls.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const imp = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", f)).href);

const use = (id, name, input, extra = {}) => ({ type: "tool_use", id, name, input, label: "", status: "done", result: { text: "ok", isError: false }, ...extra });
const script = (id, input = { code: "x" }, extra = {}) => use(id, "REPL", input, { script: { state: "ended" }, ...extra });
const inner = (id, name, input, of, extra) => use(id, name, input, { inner: true, ...(of ? { scriptId: of } : {}), ...extra });
const failed = { status: "error", result: { text: "boom", isError: true } };

test("two scripts in a row are two jobs, titled by Claude's description or by their steps", async () => {
  const { jobsOf, jobView } = await imp("lib/jobs.js");
  const jobs = jobsOf([
    script("s1", { code: "a", description: "Check the tests" }), inner("1", "Read", { file_path: "/w/a.js" }, "s1"), inner("2", "Bash", { command: "npm test" }, "s1", failed),
    script("s2"), inner("3", "Read", { file_path: "/w/b.js" }, "s2"), inner("4", "Read", { file_path: "C:\\w\\c.js" }, "s2"),
  ]);
  assert.equal(jobs.length, 2);
  const [a, b] = jobs.map((j) => jobView(j));
  assert.equal(a.title, "Check the tests");
  assert.deepEqual(a.items.map((i) => i.id), ["1", "2"]);
  assert.equal(a.failed, 1);
  assert.equal(a.state, "failed");
  assert.equal(b.title, "Read 2 files");
  assert.equal(b.state, "done");
});

test("linked calls stay with their script across text; quiet calls neither count nor split; pictures follow their job", async () => {
  const { groupCalls } = await imp("lib/jobs.js");
  const call = (b) => ({ kind: "call", b });
  const out = groupCalls([
    call(use("p1", "Read", {})), call(use("q", "ToolSearch", {})), { kind: "shots", key: "shots:p1", call: "p1" }, call(use("p2", "Grep", {})),
    { kind: "text", key: "t1" },
    call(script("s1")), { kind: "thinking", key: "th" }, call(inner("1", "Read", {}, "s1")),
    { kind: "user", key: "u" }, call(use("p3", "Bash", {})),
  ]);
  assert.deepEqual(out.map((e) => (e.kind === "tools" ? e.steps.map((s) => s.id).join("+") : e.key)), ["p1+p2", "shots:p1", "t1", "s1+1", "th", "u", "p3"]);
});

test("unlinked inner calls join the only script without linked calls of their turn, else they are plain calls", async () => {
  const { jobsOf } = await imp("lib/jobs.js");
  const ids = (steps) => jobsOf(steps).map((j) => j.steps.map((s) => s.id).join("+"));
  assert.deepEqual(ids([script("s"), inner("1", "Read", {})]), ["s+1"]);
  assert.deepEqual(ids([script("a"), script("b"), inner("1", "Read", {})]), ["a", "b", "1"]);
});

test("the script is a step only when it failed, was stopped or lists no calls", async () => {
  const { jobsOf, jobView } = await imp("lib/jobs.js");
  const view = (steps, o) => jobView(jobsOf(steps)[0], o);
  assert.deepEqual(view([script("s"), inner("1", "Read", {}, "s")]).items.map((i) => i.id), ["1"]);
  assert.deepEqual(view([script("s")]).items.map((i) => i.id), ["s"]);
  const bad = view([script("s", { code: "x" }, { script: { state: "ended", failed: true } }), inner("1", "Read", { file_path: "a" }, "s")]);
  assert.deepEqual(bad.items.map((i) => i.id), ["s", "1"]);
  assert.equal(bad.failed, 1);
  assert.equal(bad.title, "Read 1 file");
  const stopped = view([script("s", { code: "x" }, { script: { state: "running" } }), inner("1", "Read", {}, "s")]);
  assert.equal(stopped.state, "stopped");
  assert.deepEqual(stopped.items.map((i) => i.id), ["s", "1"]);
});

test("a job is running while a call runs or the chat is working in it; one call's description titles it", async () => {
  const { jobsOf, jobView } = await imp("lib/jobs.js");
  const one = jobsOf([use("1", "Bash", { command: "npm test", description: "Run the tests" }, { status: "running", result: null })]);
  assert.equal(jobView(one[0], { live: true }).state, "running");
  assert.equal(jobView(one[0], { live: true }).title, "Run the tests");
  assert.equal(jobView(one[0]).state, "noresult");
  const two = jobsOf([use("1", "Read", { file_path: "/w/a.js" }), use("2", "Bash", { command: "ls -la" }, { status: "running", result: null })]);
  assert.equal(jobView(two[0], { live: true }).title, "Running ls -la");
  assert.equal(jobView(two[0]).title, "Read 1 file, ran 1 command");
});

test("a waiting call never opens or keys a job, running or not; a failed one is shown", async () => {
  const { jobsOf, jobView } = await imp("lib/jobs.js");
  const running = { status: "running", result: null };
  const jobs = jobsOf([script("s", { code: "x", description: "Check" }, { script: { state: "running" } }), inner("1", "Read", {}, "s"), use("p", "Poll", {}, running)]);
  assert.equal(jobs.length, 1);
  assert.equal(jobView(jobs[0], { live: true, current: true }).title, "Check");
  assert.deepEqual(jobsOf([use("p", "Poll", {}, running)]), []);
  const keys = (search) => jobsOf([use("t", "ToolSearch", {}, search), use("2", "Read", {}, running)]).map((j) => j.key);
  assert.deepEqual(keys(running), ["tools:2"]);
  assert.deepEqual(keys({}), ["tools:2"]);
  assert.equal(jobsOf([use("p", "Poll", {}, failed)]).length, 1);
});

test("a message Claude took while it worked does not end the turn: the script's later calls stay in its job above it, plain calls after it are a new job", async () => {
  const { groupCalls } = await imp("lib/jobs.js"), call = (b) => ({ kind: "call", b });
  const ids = (list) => groupCalls(list).map((e) => (e.kind === "tools" ? e.steps.map((s) => s.id).join("+") : e.key));
  const mid = { kind: "user", key: "mid", midTurn: true };
  assert.deepEqual(ids([call(script("s1")), call(inner("1", "Read", {}, "s1")), mid, call(inner("2", "Read", {}, "s1")), call(use("p", "Bash", {}))]), ["s1+1+2", "mid", "p"]);
  assert.deepEqual(ids([call(use("a", "Read", {})), mid, call(use("b", "Read", {}))]), ["a", "mid", "b"], "in the order it happened");
  assert.deepEqual(ids([call(script("s1")), { kind: "user", key: "u" }, call(inner("1", "Read", {}, "s1"))]), ["s1", "u", "1"], "a prompt of its own still ends it");
  const { buildTimeline } = await imp("lib/termData.js"), msg = (id, role, blocks, extra) => ({ type: "message", id, role, blocks, ...extra });
  const tl = buildTimeline([msg("a1", "assistant", [script("s1")]), msg("m", "user", [{ type: "text", text: "also this" }], { midTurn: true }), msg("a2", "assistant", [inner("1", "Read", {}, "s1")])]);
  assert.deepEqual(tl.map((e) => e.kind), ["tools", "user"]); assert.equal(tl[0].steps.length, 2);
});
