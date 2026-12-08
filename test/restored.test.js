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

test("the docs for the restored screens carry the stale banner and the README lists them as stale", () => {
  const BANNER = "> **STALE DOCUMENTATION — to be replaced.**";
  for (const d of ["library", "memory", "mcp"]) assert.equal(read("docs/" + d + ".md").split(/\r?\n/)[0], BANNER, d + ".md starts with the banner");
  for (const d of ["copilot", "codex", "accounts"]) assert.notEqual(read("docs/" + d + ".md").split(/\r?\n/)[0], BANNER, d + ".md was rewritten and is current");
  const readme = read("CONTRIBUTING.md");      // the README was rewritten; the table of stale pages moved to CONTRIBUTING.md
  assert.match(readme, /## Documentation status/);
  for (const d of ["library", "memory", "mcp"]) assert.match(readme, new RegExp("docs/" + d + "\\.md\\).*stale"), d + " listed as stale");
  for (const d of ["copilot", "codex", "accounts"]) assert.doesNotMatch(readme, new RegExp("docs/" + d + "\\.md\\)[^\\n]*stale"), d + " is not listed as stale");
});
