// Model lists (v2/model-lists.js, v2/model-sources.js) and the one model check (v2/term-ops.js).
"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const SRC = require("../v2/model-sources"), L = require("../v2/model-lists"), OPS = require("../v2/term-ops");
const ACC = require("../server/accounts");

const HELP = 'Configuration Settings:\n\n  `model`: AI model to use.\n    - "claude-sonnet-5.5"\n    - "gpt-6.2-sol"\n\n  `theme`: colours.\n    - "dark"\n';

test("a Copilot model in the fetched list is accepted by the check, an unlisted one refused", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-ml-"));
  const lists = L.createModelLists({ file: path.join(dir, "model-lists.json"), dataDir: dir, home: dir, find: () => "/x/copilot", version: async () => "1.0.0", run: async () => HELP });
  L.use(lists);
  try {
    assert.equal(OPS.checkModel("gpt-6.2-sol", "copilot").ok, false, "not known yet: the built-in names");
    const got = await lists.refresh("copilot");
    assert.deepEqual(got.models.map((m) => [m.id, m.group]), [["claude-sonnet-5.5", "Claude"], ["gpt-6.2-sol", "GPT"]]);
    assert.equal(OPS.checkModel("gpt-6.2-sol", "copilot").ok, true);
    assert.match(OPS.checkModel("gpt-9", "copilot").error, /not a model a Copilot terminal offers/);
    assert.doesNotMatch(fs.readFileSync(path.join(dir, "model-lists.json"), "utf8"), new RegExp(dir.replace(/\\/g, "\\\\")));
  } finally { L.use(null); }
});

test("nothing is read until a list is asked for; a failure keeps the last good list", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-ml-"));
  let runs = 0, out = HELP, clock = 1000000;
  const lists = L.createModelLists({ dataDir: dir, home: dir, now: () => clock, find: () => "/x/copilot", version: async () => "1.0.0", run: async () => { runs++; return out; } });
  assert.equal(runs, 0);
  assert.equal(lists.get("copilot").source, "builtin"); await lists.settled(); assert.equal(runs, 1);
  lists.get("copilot"); await lists.settled(); assert.equal(runs, 1, "fresh");
  clock += 25 * 3600 * 1000; out = "something else";
  assert.equal(lists.get("copilot").source, "tool"); await lists.settled(); assert.equal(runs, 2);
  assert.equal(lists.peek("copilot").models.length, 2);
  lists.get("copilot"); await lists.settled(); assert.equal(runs, 2, "a failed read is not retried for 10 minutes");
});

test("Claude: only the catalogue of the login's organisation, defaults first, newer requirement greyed", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-cat-")), folder = path.join(dir, "cache", "model-catalog"); fs.mkdirSync(folder, { recursive: true });
  const org = "11111111-2222-3333-4444-555555555555";
  const cat = (models) => JSON.stringify({ fetchedAt: 1, catalog: { config: { models, provider_alias_targets: { opus: { default: "claude-opus-6" } } } } });
  fs.writeFileSync(path.join(folder, org + "-ab-cc.json"), cat([{ id: "claude-opus-6", name: "Opus 6", section: "main", min_claude_code_version: "9.0.0" }]));
  fs.writeFileSync(path.join(folder, "other-ab-cc.json"), cat([{ id: "claude-x", name: "X", section: "main" }]));
  const got = SRC.claudeCatalog({ dir, orgId: org, version: "2.1.0" });
  assert.deepEqual(got.defaults.map((d) => d.id), ["sonnet", "fable", "opus", "haiku"]);
  assert.equal(got.defaults[2].label, "Opus 6");
  assert.deepEqual(got.models.map((m) => [m.id, m.why]), [["claude-opus-6", "Needs Claude Code 9.0.0 or newer"]]);
  assert.throws(() => SRC.claudeCatalog({ dir, orgId: "99999999-none" }));
});

test("Codex: hidden models out, by priority; a Windows shim runs its package script with Node or not at all", () => {
  const got = SRC.codexModels(JSON.stringify({ models: [{ slug: "b", visibility: "list", priority: 2 }, { slug: "h", visibility: "hide", priority: 0 }, { slug: "a", display_name: "A", visibility: "list", priority: 1 }] }));
  assert.deepEqual([got.defaults[0].id, got.models.map((m) => m.id)], ["auto", ["a", "b"]]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-shim-")), shim = path.join(dir, "codex.cmd");
  assert.equal(SRC.commandFor(shim, "codex", ["x"], "node"), null);
  const pkg = path.join(dir, "node_modules", "@openai", "codex"); fs.mkdirSync(path.join(pkg, "bin"), { recursive: true });
  fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ name: "@openai/codex", bin: { codex: "bin/codex.js" } })); fs.writeFileSync(path.join(pkg, "bin", "codex.js"), "");
  assert.deepEqual(SRC.commandFor(shim, "codex", ["x"], "node"), ["node", [path.join(pkg, "bin", "codex.js"), "x"]]);
});
