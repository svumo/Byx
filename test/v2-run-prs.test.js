// web/src/lib/runPrs.js: the run page's "Made so far" lists the run's PRs with GitHub links.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const lib = () => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "runPrs.js")).href);

test("runPrs: PRs from PR steps and fan-ins, deduped, sorted, marked merged by the merge step; non-GitHub links dropped", async () => {
  const { runPrs } = await lib();
  const u = (n) => "https://github.com/demo/app/pull/" + n;
  const run = { nodes: {
    a: { output: { pr: { number: 12, url: u(12), branch: "ccf/one" } } },
    b: { output: { pr: { number: 11, url: u(11), branch: "ccf/two" } } },
    c: { output: { items: [{ pr: { number: 12, url: u(12), branch: "ccf/one" } }, { pr: { number: 13, url: "javascript:alert(1)" } }] } },
    d: { output: { merged: { prs: [11] } } },
    e: { output: null }, f: {} } };
  assert.deepEqual(runPrs(run), [{ number: 11, url: u(11), branch: "ccf/two", merged: true }, { number: 12, url: u(12), branch: "ccf/one", merged: false }]);
  assert.deepEqual(runPrs(null), []);
});
