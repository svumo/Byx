"use strict";
// The features restored after the terminal-only strip (Library, Memory, MCP, Copilot, custom providers, archive, projects) are present and load,
// the generic account table has no hard-coded people, and nothing that must stay cut came back. test/stripped.test.js guards the cut list.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path"), url = require("url");
const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

const SERVER_MODULES = ["server/library.js", "server/mcp.js", "server/copilot-events.js", "v2/copilot-transcript.js", "v2/custom-providers.js", "v2/claude-memory.js", "server/projects.js", "server/accounts.js"];
const WEB_MODULES = ["web/src/lib/mcpView.js", "web/src/lib/memoryData.js", "web/src/lib/providerForm.js", "web/src/lib/archive.js", "web/src/ui/library.js", "web/src/ui/claudeMemory.js", "web/src/ui/providers.js"];

test("the restored server modules exist and load", () => {
  for (const p of SERVER_MODULES) { assert.ok(fs.existsSync(path.join(root, p)), p + " is present"); assert.doesNotThrow(() => require(path.join(root, p)), p + " loads"); }
  assert.equal(typeof require("../server/library").createLibrary, "function");
  assert.equal(typeof require("../server/mcp").forTerminal, "function");
  assert.equal(typeof require("../server/copilot-events").createTranslator, "function");
  assert.equal(typeof require("../server/projects").createProject, "function");
});

test("the restored web modules exist and parse", async () => {
  for (const p of WEB_MODULES) assert.ok(fs.existsSync(path.join(root, p)), p + " is present");
  // DOM-free helpers import in node; the screens are syntax-checked by the build (npm run web:build) and by test/v2-web.test.js
  for (const p of ["web/src/lib/mcpView.js", "web/src/lib/memoryData.js", "web/src/lib/providerForm.js", "web/src/lib/archive.js"]) await import(url.pathToFileURL(path.join(root, p)).href);
});

test("the accounts table is generic: a default account, and only what BYX_ACCOUNTS or the data file lists", () => {
  const A = require("../server/accounts");
  A.configure("");
  assert.deepEqual(A.claudeIds(), ["default"]); assert.equal(A.defaultId(), "default");
  A.configure("work:Work:C:\\Users\\you\\.claude-work");
  assert.deepEqual(A.claudeIds(), ["default", "work"]); assert.equal(A.defaultId(), "default");
  A.configure("");
  const src = read("server/accounts.js") + read("web/src/lib/accounts.js");
  assert.doesNotMatch(src, /credentials\.json|api\.anthropic\.com|oauth\/usage/, "no credential reads, no usage calls");
});

test("nothing that must stay cut came back inside the restored files", () => {
  const FORBIDDEN = [[/api\.anthropic\.com/, "api.anthropic.com"], [/oauth\/usage/, "oauth/usage"], [/account[-_ ]?pool/i, "an account pool"], [/\.credentials\.json/, ".credentials.json"],
    [/\brunTurn\b/, "runTurn"], [/Local proxy/i, "the Local proxy preset"], [/93\s*%|compact-and-move/i, "the 93% guard"], [/require\(["'][^"']*\/?usage["']\)/, "the usage poller"], [/require\(["'][^"']*workflow[^"']*["']\)/, "workflow code"]];
  const bad = [];
  for (const p of [...SERVER_MODULES, ...WEB_MODULES]) { const src = read(p); for (const [re, name] of FORBIDDEN) if (re.test(src)) bad.push(p + " mentions " + name); }
  assert.deepEqual(bad, []);
  for (const p of ["workflow", "usage.js", "terminal-guard.js", "server/workflow", "server/usage.js", "server/terminal-guard.js", "v2/term-swap.js"]) assert.equal(fs.existsSync(path.join(root, p)), false, p + " stays cut");
});

test("the custom provider presets have no local proxy", () => {
  const src = read("v2/custom-providers.js"), block = src.slice(src.indexOf("const PRESETS"), src.indexOf("]).map") > 0 ? src.indexOf("].map") : undefined);
  assert.ok(block.length > 100, "found the preset list");
  assert.doesNotMatch(block, /proxy|127\.0\.0\.1|localhost|\[::1\]/i);
});

test("the Library, Memory and MCP docs are rewritten: no stale banner, listed as current, and they say what the setup code does", () => {
  const BANNER = "> **STALE DOCUMENTATION — to be replaced.**";
  for (const d of ["library", "memory", "mcp", "copilot", "codex", "accounts"]) assert.notEqual(read("docs/" + d + ".md").split(/\r?\n/)[0], BANNER, d + ".md was rewritten and is current");
  const readme = read("CONTRIBUTING.md");      // the README was rewritten; the table of stale pages moved to CONTRIBUTING.md
  assert.match(readme, /## Documentation status/);
  for (const d of ["library", "memory", "mcp"]) assert.match(readme, new RegExp("docs/" + d + "\\.md\\) \\| current"), d + " listed as current");
  for (const d of ["library", "memory", "mcp", "copilot", "codex", "accounts"]) assert.doesNotMatch(readme, new RegExp("docs/" + d + "\\.md\\)[^\\n]*stale"), d + " is not listed as stale");
});

test("the setup docs name what the code has: the routes, the consent rule's ADR, the glossary terms, and no sentence that a login folder is never read", () => {
  const glossary0 = read("docs/GLOSSARY.md");
  const lib = read("docs/library.md"), mcp = read("docs/mcp.md"), mem = read("docs/memory.md"), adr = read("docs/adr/0006-setup-scan-reads-login-folders.md");
  // every setup route a module registers is named in the page that describes it
  for (const [doc, src, route] of [[lib, "v2/setup-scan.js", "/api/v2/setup"], [lib, "v2/setup-adopt.js", "/api/v2/setup/adopt"], [lib, "v2/setup-adopt.js", "/api/v2/setup/item"], [mcp, "v2/setup-mcp.js", "/api/v2/setup/mcp"], [mem, "v2/setup-memory.js", "/api/v2/setup/memory"]]) {
    assert.ok(read(src).includes('"' + route + '"'), src + " still has " + route);
    assert.ok(doc.includes(route), "the docs name " + route);
  }
  // the ops the docs list are the ops the code answers
  for (const [doc, src, ops] of [[lib, "v2/setup-adopt.js", ["adopt", "adopt-all", "pick", "save", "undo", "use-store", "recover"]], [mcp, "v2/setup-mcp.js", ["adopt", "adopt-all", "only", "approve", "undo"]], [mem, "v2/setup-memory.js", ["adopt", "adopt-all", "alias", "undo"]]]) {
    const line = doc.split(/\r?\n/).filter((l) => l.startsWith("Code: ")).pop() || "";
    for (const op of ops) { assert.ok(read(src).includes('"' + op + '"'), src + " answers the op " + op); assert.ok(line.includes(op), "the docs list the op " + op); }
  }
  // the ADR says what is allowed after the yes and what never is, and the code points at it by its real number
  assert.match(adr, /Scan my setup/); assert.match(adr, /consent\.json/); assert.match(adr, /\.credentials\.json/); assert.match(adr, /auth\.json/); assert.match(adr, /never written/);
  assert.match(read("v2/setup-scan.js"), /docs\/adr\/0006-setup-scan-reads-login-folders\.md/);
  assert.doesNotMatch(read("v2/setup-scan.js") + read("v2/shared-setup.js"), /adr 0005/);
  assert.doesNotMatch(read("docs/codex.md"), /never reads `auth\.json` or `config\.toml`/);
  assert.match(read("docs/accounts.md"), /only after you press \*\*Scan my setup\*\*, and never a login/);
  // the promise names the two reads that need no yes, as long as the code still makes them (review of PR 88)
  const skillsSrc = read("v2/skills.js");
  assert.match(skillsSrc, /"SKILL\.md"/); assert.doesNotMatch(skillsSrc, /consent/i, "the skill list asks for no yes; if it does one day, drop the exception from the docs");
  for (const [name, t] of [["accounts.md", read("docs/accounts.md")], ["adr 0006", adr], ["CHANGELOG", read("CHANGELOG.md").split(/^## \[/m).find((s) => s.startsWith("2.7.0]")) || ""]]) {
    assert.match(t, /Library's skill list/, name + " names the skill list exception");
    assert.match(t, /Project memory/, name + " names the Project memory exception");
  }
  assert.doesNotMatch(read("CHANGELOG.md"), /Nothing inside a login folder is read until/);
  assert.doesNotMatch(adr, /read nothing inside a login folder beyond a few named things \(/);
  // a paragraph or a term right under a table row or another entry renders as part of it
  assert.doesNotMatch(read("docs/SETTINGS.md"), /^\|[^\n]*\|\r?\n(?!\|)\S/m, "SETTINGS.md: a blank line follows every table");
  assert.doesNotMatch(glossary0, /\S\r?\n\*\*[^*\n]+\*\*:\r?\n/, "GLOSSARY.md: a blank line stands before every term");
  const glossary = read("docs/GLOSSARY.md");
  for (const term of ["Store", "Scan", "Setup map", "Adopt"]) assert.match(glossary, new RegExp("^\\*\\*" + term + "\\*\\*:$", "m"), "the glossary has " + term);
  // no em dash in the new pages
  for (const [name, t] of [["library", lib], ["mcp", mcp], ["memory", mem], ["adr 0006", adr]]) assert.ok(!t.includes("\u2014"), name + " has no em dash");
});
