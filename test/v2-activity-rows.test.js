// What one tool call is and says (web/src/lib/activityRows.js, pure). The sorting into jobs is test/v2-jobs.test.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const lib = () => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "activityRows.js")).href);

test("Copilot's bash session tools sort as commands, like the PowerShell ones", async () => {
  const { kindOf } = await lib();
  for (const shell of ["bash", "powershell"]) for (const verb of ["read_", "write_", "stop_"]) assert.equal(kindOf({ name: verb + shell }), "run", verb + shell);
});

test("a running script is named by its description", async () => {
  const { nowText } = await lib();
  assert.equal(nowText({ name: "REPL", script: { state: "running" }, input: { code: "x", description: "Check the tests" } }), "Check the tests");
  assert.equal(nowText({ name: "REPL", input: { code: "x" } }), "Running a script");
});

test("the call to name is the newest running one that does real work, not the Poll that waits for it", async () => {
  const { workOf } = await lib();
  const s = { id: "s", name: "REPL", script: { state: "running" }, status: "done" }, poll = { id: "p", name: "Poll", status: "running" };
  assert.equal(workOf([s, poll]), s);
  assert.equal(workOf([poll]), poll);
});
