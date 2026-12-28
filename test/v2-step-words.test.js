// Learning mode's sentences (web/src/lib/stepWords.js, pure): what a step does, never why; anything unclear keeps the short label.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const lib = () => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "stepWords.js")).href);
const bash = (command, extra = {}, name = "Bash") => ({ type: "tool_use", id: "1", name, input: { command, ...extra }, label: command, status: "done" });

test("Claude's own description wins, then the built-in sentence", async () => {
  const { stepText, describe } = await lib();
  const item = (step) => ({ step, state: "done" });
  assert.equal(stepText(item(bash("git status", { description: "Check the work tree" })), { learning: true, extra: "other" }), "Check the work tree");
  assert.equal(stepText(item(bash("git status")), { learning: true }), "Shows which files have changed");
  assert.equal(stepText(item(bash("git status")), {}), "Ran git status");
  assert.equal(describe(bash("git status")).tool, "git");
});

test("Bash and PowerShell commands and Windows paths", async () => {
  const { describe } = await lib();
  const says = (c, name) => (describe(bash(c, {}, name)) || {}).text;
  assert.equal(says('cat "C:\\Users\\you\\My notes\\todo.txt"', "PowerShell"), "Shows what is in todo.txt");
  assert.equal(says("cat C:/work/app/a.js", "PowerShell"), "Shows what is in a.js");
  assert.equal(says("C:\\tools\\git.exe -C C:\\work\\app diff", "PowerShell"), "Shows the lines that changed");
  assert.equal(says("Get-ChildItem C:\\work\\app\\", "PowerShell"), "Lists the files in app");
  assert.equal(says('rg -n "a|b" src/'), "Searches src for “a|b”");
  assert.equal(says("tail -n 20 server.log"), "Shows the end of server.log");
  assert.equal(says("sed -i s/a/b/ x.js"), "Changes text inside x.js");
  assert.equal(says("npm run web:build"), "Runs the project's “web:build” script");
  assert.equal(says("node --test test/a.test.js"), "Runs the tests");
  assert.equal(says("python3 -m pytest"), "Runs the Python tool pytest");
  assert.equal(says("ssh -p 22 device-a uptime"), "Runs a command on another computer (device-a)");
  assert.equal(says("curl -s https://example.com/x"), "Reads from example.com");
  assert.equal(says("curl -d a=1 https://example.com/x"), "Sends data to example.com");
  assert.equal(says("gh pr view 12"), "Shows a pull request on GitHub");
});

test("a chained, piped, substituted or unknown command gets the short label", async () => {
  const { describe, stepText } = await lib();
  for (const c of ["git status && git push", "cat a | grep b", "echo $(cat a)", "cat `which x`", "ls; rm -rf x", "cat a > b", "A=1 node x.js", "frobnicate --all", "git frobnicate", "cat 'unclosed", "ls\nrm x"]) {
    assert.equal(describe(bash(c)), null, c);
    assert.equal(stepText({ step: bash(c), state: "done" }, { learning: true }), "Ran " + c.split("\n")[0], c);
  }
});

test("file, search, web, agent and edit tools are said in words, and none says why", async () => {
  const { describe } = await lib();
  const of = (name, input) => describe({ name, input }).text;
  assert.equal(of("Read", { file_path: "C:\\w\\a.js" }), "Reads the file a.js");
  assert.equal(of("Edit", { file_path: "/w/a.js" }), "Changes part of a.js");
  assert.equal(of("Write", { file_path: "/w/a.js" }), "Writes the file a.js");
  assert.equal(of("Grep", { pattern: "x" }), "Searches the files for “x”");
  assert.equal(of("WebSearch", { query: "x" }), "Searches the web for “x”");
  assert.equal(of("WebFetch", { url: "https://example.com/a" }), "Reads a web page on example.com");
  assert.equal(of("Task", { description: "Look around" }), "Hands a task to a helper agent");
});
