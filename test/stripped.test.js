"use strict";
// The guard for the terminal-only build (PR 1, "strip"): the code that automates Claude outside a person's own terminal, or reads account usage / credentials, stays out.
// The restored features (Library, Memory, MCP, Copilot, custom providers) are guarded by test/restored.test.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");

const GONE = ["workflow", "usage.js", "accounts-pool.js", "accountpool.js", "browsers.js",
  "terminal-guard.js", "terminal-move.js", "v2/term-guard.js", "v2/term-swap.js", "scripts/deploy.ps1", "scripts/panic.ps1", "import-host.js", "ci-clean.js"];

test("the cut files and folders do not exist", () => {
  for (const p of GONE) assert.equal(fs.existsSync(path.join(root, p)), false, p + " must not exist in this build");
  assert.equal(fs.readdirSync(root).some((f) => /^accounts?-?pool/i.test(f)), false, "no account pool file at the top level");
});

// The repo's own CI (docs/adr/0001-public-ci-and-release.md) builds, tests and releases code, and nothing else: exactly these three workflows, none that
// starts on its own (no schedule, no chain from another run or an outside call), and none that so much as names an AI CLI.
const WORKFLOWS = ["codeql.yml", "release.yml", "test.yml"];
test(".github/workflows holds exactly the CI, release and CodeQL workflows: nothing scheduled or chained, no AI CLI", () => {
  const dir = path.join(root, ".github", "workflows");
  assert.deepEqual(fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [], WORKFLOWS);
  for (const f of WORKFLOWS) {
    const yml = fs.readFileSync(path.join(dir, f), "utf8").replace(/^\s*#.*$/gm, "");
    assert.doesNotMatch(yml, /\bschedule["']?\s*:|workflow_run|repository_dispatch/, f + " must start only from a pull request, a push, a tag or by hand");
    assert.doesNotMatch(yml, /claude|codex|copilot|anthropic|openai/i, f + " must not run (or fetch) an AI CLI");
  }
});

// every .js / .mjs under the root, v2/ and web/src (not node_modules, tests, vendored or built files)
function sources() {
  const out = [], skip = new Set(["node_modules", "test", ".git", "public", "data", "backups", "dist", "vendor"]);
  (function walk(d, depth) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) { if (!skip.has(e.name) && depth < 6) walk(f, depth + 1); }
      else if (/\.(m?js)$/.test(e.name)) out.push(f);
    }
  })(root, 0);
  return out.filter((f) => { const r = path.relative(root, f).replace(/\\/g, "/"); return !r.includes("/") || r.startsWith("v2/") || r.startsWith("web/src/") || r.startsWith("scripts/"); });
}

test("no kept source talks to api.anthropic.com or the oauth usage endpoint, names an account pool, or reads .credentials.json", () => {
  const files = sources(); assert.ok(files.length > 40, "found the sources (" + files.length + ")");
  const bad = [];
  for (const f of files) {
    const src = fs.readFileSync(f, "utf8"), r = path.relative(root, f).replace(/\\/g, "/");
    for (const [name, re] of [["api.anthropic.com", /api\.anthropic\.com/], ["oauth/usage", /oauth\/usage/], ["accountpool", /account[-_ ]?pool/i], [".credentials.json", /\.credentials\.json/]]) if (re.test(src)) bad.push(r + " mentions " + name);
  }
  assert.deepEqual(bad, [], "ToS-risky strings found:\n" + bad.join("\n"));
});

test("terminals.js starts only the interactive claude: no headless flags, no Agent SDK", () => {
  const t = fs.readFileSync(path.join(root, "terminals.js"), "utf8");
  assert.doesNotMatch(t, /["']-p["']|--print|--output-format|--input-format|@anthropic-ai\/claude-agent-sdk/);
  assert.doesNotMatch(t, /runTurn|startLogin|loginCode|login-code/, "no turn runner and no login driver (the only /login text is the hint shown to the person)");
  // the core moved to src/terminals/: the same holds for every file there
  const files = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.ts$/.test(e.name)) files.push(p); } }; walk(path.join(root, "src", "terminals"));
  assert.ok(files.length >= 10, "the terminal core is there");
  for (const f of files) {
    const s = fs.readFileSync(f, "utf8");
    assert.doesNotMatch(s, /["']-p["']|--print|--output-format|--input-format|@anthropic-ai\/claude-agent-sdk/, f);
    assert.doesNotMatch(s, /runTurn|startLogin|loginCode|login-code/, f);
  }
});
