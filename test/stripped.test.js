"use strict";
// The leak guard of this build: what automates Claude outside a person's own terminal, reads account usage or credentials, or belongs to a build with more
// features than this one stays out. Pattern rules, not a hand list, so a new file or sentence of the same kind is caught too.
// The restored features (Library, Memory, MCP, Copilot, custom providers) are guarded by test/restored.test.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");

// ---- every file of the checkout, as "dir/name" (not dependencies, runtime state or build output)
const SKIP = new Set(["node_modules", "data", "backups", "dist", "vendor", "target", "gen", "engine-dist", "node", "build", "coverage", "local", "graphify-out"]);
const FILES = (function walk(dir, out) {
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = dir ? dir + "/" + e.name : e.name;
    if (e.isDirectory()) { if (!SKIP.has(e.name) && (!e.name.startsWith(".") || rel === ".github")) walk(rel, out); }
    else out.push(rel);
  }
  return out;
})("", []);
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const CODE = /\.(m?js|ts|css|html|rs)$/, TEXT = /\.(m?js|ts|css|html|rs|md|json|toml|ya?ml|ps1|sh|zsh|cmd)$/;
const outside = (rel) => !rel.startsWith("test/") && !rel.startsWith("public/") && !/(^|\/)(package-lock\.json|Cargo\.lock)$/.test(rel);

// ---- 1. files that must not exist, by shape of their path
const FORBIDDEN_PATHS = [
  ["the private layer", /^private\//],
  ["the workflow engine", /^workflow\//],
  ["a workflow file", /(^|\/)workflows?[^/]*\.(m?js|ts|css|ps1)$/i],
  ["a workflow in .github that is not CI yaml", /^\.github\/workflows\/(?!.*\.ya?ml$)/],
  ["tasks", /^v2\/tasks(\/|\.)/],
  ["quick change", /^v2\/quick[^/]*\.(m?js|ts)$/],
  ["an engine-side /btw (public /btw types into the terminal)", /^v2\/btw\.(m?js|ts)$/],
  ["account usage in the engine (v2/server-usage.js is the machine's own CPU and memory)", /^(?!v2\/server-usage\.js$)((server|v2|src|scripts)\/(.*\/)?)?[^/]*usage[^/]*\.(m?js|ts)$/i],
  ["the terminal guard or move", /(^|\/)terminal-(guard|move)[^/]*\.(m?js|ts)$/],
  ["the term swap or guard", /(^|\/)term-(swap|guard)[^/]*\.(m?js|ts)$/],
  ["a deploy or panic script", /(^|\/)(deploy|panic)[^/]*\.(ps1|sh)$/i],
  ["an account pool", /(^|\/)accounts?[-_]?pool/i],
  ["a cut helper", /(^|\/)(browsers|import-host|ci-clean)\.(m?js|ts)$/],
];
const forbidden = (rel) => FORBIDDEN_PATHS.filter(([, re]) => re.test(rel)).map(([why]) => rel + ": " + why);

test("the path rules catch private-named files and leave public look-alikes alone", () => {
  for (const p of ["private/app.js", "workflow/engine.js", "web/src/ui/workflows.js", ".github/workflows/run.js", "v2/tasks/store.js", "v2/tasks.js", "v2/quickchange.js", "v2/btw.js",
    "usage.js", "server/usage.js", "v2/usage-guard.js", "src/accounts/usage.ts", "terminal-guard.js", "terminal-move.js", "v2/term-guard.js", "v2/term-swap.js", "scripts/deploy.ps1", "scripts/panic.ps1",
    "accounts-pool.js", "v2/accountpool.js", "browsers.js", "scripts/import-host.js", "scripts/ci-clean.js"])
    assert.notDeepEqual(forbidden(p), [], p + " must be caught");
  for (const p of [".github/workflows/ci.yml", ".github/workflows/release.yaml", "v2/server-usage.js", "web/src/ui/usage.js", "web/src/lib/usageData.js", "web/src/ui/quickNew.js",
    "server/netguard.js", "web/src/lib/desktopGuard.js", "test/v2-server-usage.test.js"])
    assert.deepEqual(forbidden(p), [], p + " is public");
});

test("no file of this checkout has a private-named path", () => {
  assert.ok(FILES.length > 300, "found the checkout (" + FILES.length + ")");
  assert.deepEqual(FILES.flatMap(forbidden), []);
});

// ---- 2. words that must not appear, by where
// This computer's own Workflows (v2/flows/, API keys only) say their name on the page: these console files alone.
const OWN_WORKFLOWS = new Set(["features.js", "flowsView.js", "settingsNav.js"].map((n) => "web/src/lib/" + n).concat(["flows.js", "flowBuilder.js", "flowRun.js", "settingsFlows.js", "sidebarNav.js"].map((n) => "web/src/ui/" + n)));
const TEXT_RULES = [
  // the console: no private copy, and no kind of thing named after a private feature (lib/features.js alone knows the capability names)
  ["private copy in the console", (f) => /^web\/src\//.test(f), /Workflow memory|workflows have learned|task is ready for review/i],
  ["a private-named kind in the console", (f) => /^web\/src\//.test(f) && !OWN_WORKFLOWS.has(f) && f !== "web/src/lib/changelog.js" && f !== "web/src/lib/commandWords.js", /workflow/i],
  // reading a chat's shell commands knows GitHub's own `gh workflow` subcommand: that one table row, and nowhere else in the file
  ["a private-named kind in the command words", (f) => f === "web/src/lib/commandWords.js", /^(?!  workflow: \{ view: ).*workflow/i],
  // the changelog may name this computer's own Workflows in the line of the version that brought them, and nowhere else
  ["a private-named kind in the changelog", (f) => f === "web/src/lib/changelog.js", /^(?!.*"Version 2\.6\.0: Workflows,).*workflow/i],
  ["an account usage card in the console", (f) => /^web\/src\//.test(f), /["'`] usage["'`]|key: "usage"/],
  ["a private attachment type", (f) => f === "v2/attachments.js" || f === "v2/term-attach.js", /workflow/i],
  ["a private chat field in the protocol", (f) => f === "src/protocol.ts" || f === "src/terminals/bridge/status.ts", /\bworkflow\??\s*:/],
  // the server notes describe public code only
  ["private server notes", (f) => /^v2\/.*\.md$/.test(f), /usage_all|\/api\/v2\/usage\b|swap|terminal-move|term-guard|account ?pool|tasks lane|needs-you|deploy\.ps1|private codebase|workflow/i],
  ["Byx Desktop described as unreleased", (f) => f === "docs/COMPLIANCE.md", /^#+ .*\(planned\)|planned Byx Desktop|has \*\*not\*\* been released/im],
  ["a link to the old Desktop heading", (f) => /\.md$/.test(f), /#byx-desktop-planned/],
  // anywhere but the tests (and the changelog's one line about where Byx came from)
  ["a private repo", (f) => outside(f) && f !== "CHANGELOG.md", /private (codebase|(source )?repo\b)|source repo (stays|is) private|byx-priv/i],
  // The README tells where Byx started (pi-web); nowhere else names it.
  ["the old app name", (f) => outside(f) && f !== "CHANGELOG.md" && f !== "README.md", /pi-web/i],
  ["a private module named", (f) => outside(f) && CODE.test(f), /wfprojects|termsession|terminal-(move|guard)|term-(guard|swap)|(deploy|panic)\.ps1|quick change|tasks (inbox|lane)|\bworkflow\//i],
  // Crosstalk (a separate plugin) has a usage guard of its own, and the files of Settings > Crosstalk name it; Byx's code has none
  ["a private module named", (f) => outside(f) && CODE.test(f) && !/crosstalk/.test(f), /usage guard/i],
];

test("no private wording in the console, the server notes, the docs or the code comments", () => {
  const bad = [];
  for (const f of FILES.filter((x) => TEXT.test(x))) {
    const rules = TEXT_RULES.filter(([, where]) => where(f)); if (!rules.length) continue;
    read(f).split("\n").forEach((line, i) => { for (const [why, , re] of rules) { const m = new RegExp(re.source, re.flags.replace("m", "")).exec(line); if (m) bad.push(f + ":" + (i + 1) + " " + why + ' ("' + m[0] + '")'); } });
  }
  assert.deepEqual(bad, [], "private wording found:\n" + bad.join("\n"));
});

test("the committed build ships no private copy", () => {
  const dir = "public/v2/assets", js = fs.readdirSync(path.join(root, dir)).filter((f) => f.endsWith(".js"));
  assert.ok(js.length, "the build is there");
  for (const f of js) assert.deepEqual(read(dir + "/" + f).match(/Workflow memory|workflows have learned|task is ready for review|["'`] usage["'`]/gi), null, f);
});

// ---- 3. what the terms of use rule out
const SOURCES = FILES.filter((f) => outside(f) && /\.(m?js|ts|rs)$/.test(f));

test("no kept source talks to api.anthropic.com or the oauth usage endpoint, names an account pool, or reads .credentials.json", () => {
  assert.ok(SOURCES.length > 40, "found the sources (" + SOURCES.length + ")");
  for (const dir of ["server/", "src/", "desktop/", "v2/", "web/src/", "scripts/"]) assert.ok(SOURCES.some((f) => f.startsWith(dir)), "scans " + dir);
  assert.ok(SOURCES.some((f) => /^src\/.*\.ts$/.test(f)), "scans the TypeScript core");
  const bad = [];
  for (const f of SOURCES) {
    let src = read(f);
    if (f === "v2/flows/keys.js") src = src.replace('const HOST = "api.anthropic.com";', "").replace("// This is the one file of Byx that names api.anthropic.com.", "");      // the key's Test: Anthropic's model list, only when the person presses it
    if (f === "src/accounts/detect.ts") src = src.replace('has(dir, ".credentials.json")', "");      // asks only whether the file is there, to offer a login folder; never opened
    for (const [name, re] of [["api.anthropic.com", /api\.anthropic\.com/], ["oauth/usage", /oauth\/usage/], ["accountpool", /account[-_ ]?pool/i], [".credentials.json", /\.credentials\.json/]]) if (re.test(src)) bad.push(f + " mentions " + name);
  }
  assert.deepEqual(bad, [], "ToS-risky strings found:\n" + bad.join("\n"));
});

test("terminals.js starts only the interactive claude: no headless flags, no Agent SDK", () => {
  const headless = /["']-p["']|--print|--output-format|--input-format|@anthropic-ai\/claude-agent-sdk/, driver = /runTurn|startLogin|loginCode|login-code/;
  const files = ["server/terminals.js", ...FILES.filter((f) => /^src\/terminals\/.*\.ts$/.test(f))];
  assert.ok(files.length >= 10, "the terminal core is there");
  for (const f of files) {
    const s = read(f);
    assert.doesNotMatch(s, headless, f);
    assert.doesNotMatch(s, driver, f + ": no turn runner and no login driver (the only /login text is the hint shown to the person)");
  }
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

// Two other starts of claude without a terminal, and neither sends a prompt: Crosstalk's plugin commands and the Chrome check. Each stays in one module.
test("claude's plugin commands are run by one module only", () => {
  const engine = FILES.filter((f) => /^(src|v2|server|scripts|desktop)\/.*\.(m?js|ts)$/.test(f));
  assert.deepEqual(engine.filter((f) => /["']plugin["']\s*,\s*["'](install|update|uninstall|list|marketplace)["']/.test(read(f).replace(/^\s*\/\/.*$/gm, ""))), ["src/accounts/crosstalk.ts"]);
});

// only the files named here ask the Chrome check anything
const CHROME_CALLERS = ["src/accounts/chrome-open.ts", "v2/account-store.js"];
test("claude's Chrome server is started by one module only, and only named files call its check", () => {
  const engine = SOURCES.filter((f) => /^(server|v2|src|scripts)\//.test(f) && /\.(m?js|ts)$/.test(f));
  assert.deepEqual(engine.filter((f) => /--claude-in-chrome-mcp/.test(read(f).replace(/^\s*\/\/.*$/gm, ""))), ["src/accounts/chrome-browsers.ts"]);
  assert.deepEqual(engine.filter((f) => /\b(chromeBrowsers|CHROME_BROWSERS|browsers)\??\.check\(/.test(read(f).replace(/^\s*\/\/.*$/gm, ""))).sort(), CHROME_CALLERS);
});

// Workflows run claude headless on an API key the person added, and only when they press a button. These keep it that way.
test("only v2/flows/claude-step.js starts claude headless with a prompt, and nothing in v2/flows can start a run by itself or use a plan login", () => {
  const engine = SOURCES.filter((f) => /^(server|v2|src)\//.test(f) && /\.(m?js|ts)$/.test(f));
  assert.deepEqual(engine.filter((f) => f !== "v2/flows/claude-step.js" && /--output-format|--input-format|--permission-prompt-tool|claude-agent-sdk/.test(read(f).replace(/\/\/[^\n]*/g, ""))), []);
  const flows = engine.filter((f) => f.startsWith("v2/flows/"));
  assert.ok(flows.length >= 8, "the flows are there");
  const bad = /setTimeout|setInterval|setImmediate|\bcron\b|schedul\w*\(|webhook[\w]*\(|CLAUDE_CODE_OAUTH_TOKEN|claudeAiOauth|\.credentials\.json|terminalDir|configDir\(/;
  // Three exact exceptions, none of which can start anything. procs.js: the short wait, after a process has exited, for what it left behind. store.js: the
  // delayed write of a run's progress. claude-step.js: the plan token's variable name, in the list a step gets as empty.
  const source = (f) => read(f).replace(/\/\/[^\n]*/g, "");
  const allowed = { "v2/flows/procs.js": "timer = setTimeout(() => finish(code), graceMs);", "v2/flows/store.js": "const timer = setTimeout(flush, wait, row.id);", "v2/flows/claude-step.js": '"CLAUDE_CODE_OAUTH_TOKEN", ' };
  assert.deepEqual(flows.filter((f) => bad.test(source(f).replace(allowed[f] || "", ""))), []);
  for (const f of ["v2/flows/procs.js", "v2/flows/store.js"]) assert.doesNotMatch(source(f), /require\("\.\/(runner|index)"\)|claude-step/);
  assert.deepEqual(flows.filter((f) => /runner\.start\(/.test(read(f))), ["v2/flows/index.js"], "a run starts from the start button's route only");
});
