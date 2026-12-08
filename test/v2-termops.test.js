// The model and mode chips: the server's rules (v2/term-ops.js) and the page's (web/src/lib/termControls.js) must agree, and every model the
// new-chat lists offer must pass the server check.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const OPS = require("../v2/term-ops");

const lib = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);

test("checkModel: a Claude terminal takes Claude Code's aliases and claude-* ids, nothing else", () => {
  for (const m of ["sonnet", "opus", "haiku", "fable", "opus[1m]", "claude-haiku-4-5"]) assert.equal(OPS.checkModel(m).ok, true, m);
  for (const m of ["glm-5.3", "glm-5.3-highspeed", "gpt-5"]) assert.equal(OPS.checkModel(m).ok, false, m);
  for (const bad of ["", "   ", "haiku; calc", "haiku\n/exit", "../x", "a".repeat(80), null, undefined, 5]) assert.equal(OPS.checkModel(bad).ok, false, JSON.stringify(bad));
  assert.equal(OPS.checkModel(" haiku ").model, "haiku", "trimmed");
});

test("every model the new-chat lists offer passes the server check, and the mode choices are the server's modes", async () => {
  const { MODELS } = await lib("newChatModels.js"), C = await lib("termControls.js");
  for (const [id] of MODELS.claude) assert.equal(OPS.checkModel(id).ok, true, id);
  assert.deepEqual(C.MODE_CHOICES.map((m) => m.value).sort(), [...OPS.MODES].sort());
  assert.deepEqual(C.modelItems("haiku").map((i) => i.value), MODELS.claude.map((m) => m[0]), "Claude aliases");
  assert.equal(C.modelItems("haiku").find((i) => i.selected).value, "haiku");
});

test("checkMode: plan, acceptEdits and default always; bypassPermissions only when the host opted in (BYX_ALLOW_BYPASS=1)", async () => {
  for (const m of ["plan", "acceptEdits", "default"]) { assert.equal(OPS.checkMode(m).ok, true, m); assert.equal(OPS.checkMode(m, true).ok, true, m); }
  assert.equal(OPS.checkMode("bypassPermissions").ok, false, "off by default");
  assert.equal(OPS.checkMode("bypassPermissions", true).ok, true, "on when allowed");
  assert.deepEqual(OPS.modesFor(false), ["plan", "acceptEdits", "default"]); assert.deepEqual(OPS.modesFor(true), OPS.MODES);
  for (const m of ["auto", "dontAsk", "", "PLAN", "bypass", null, 3]) assert.equal(OPS.checkMode(m, true).ok, false, String(m));
  const C = await lib("termControls.js");
  const vals = (items) => items.map((i) => i.value).sort();
  assert.deepEqual(vals(C.modeItems("default", ["plan", "acceptEdits", "default"])), ["acceptEdits", "default", "plan"], "the picker has no bypass unless the server lists it");
  assert.deepEqual(vals(C.modeItems("default", undefined)), ["acceptEdits", "default", "plan"]);
  assert.ok(C.modeItems("default", OPS.MODES).some((i) => i.value === "bypassPermissions"));
});

test("the page and the server agree on when a chip may change something (busy terminals are refused with a sentence)", async () => {
  const C = await lib("termControls.js");
  for (const what of ["model", "mode"]) for (const status of ["idle", "failed", "running", "needs_you", "starting", "stopped", undefined]) assert.equal(C.changeBlocked(what, status), OPS.changeBlocked(what, status), what + " " + status);
  assert.equal(OPS.changeBlocked("model", "idle"), ""); assert.equal(OPS.changeBlocked("mode", "stopped"), "", "a stopped terminal takes a mode for its next start");
  assert.match(OPS.changeBlocked("model", "stopped"), /Resume it first/); assert.match(OPS.changeBlocked("mode", "running"), /Claude is working/); assert.match(OPS.changeBlocked("mode", "needs_you"), /waiting for your answer/);
});

test("chip labels, messages and notes", async () => {
  const C = await lib("termControls.js");
  assert.equal(C.modelChipLabel("haiku"), "Haiku"); assert.equal(C.modelChipLabel(""), "Model"); assert.equal(C.modelChipLabel("claude-x"), "claude-x");
  assert.equal(C.modeLabel("plan"), "Plan only"); assert.equal(C.modeLabel("acceptEdits"), "Edits allowed"); assert.equal(C.modeLabel(undefined), "Asks first");
  assert.deepEqual(C.modelMessage("t1", "haiku"), { type: "v2_term_model", id: "t1", model: "haiku" }); assert.deepEqual(C.modeMessage("t1", "plan"), { type: "v2_term_mode", id: "t1", mode: "plan" });
  assert.match(C.changeNote({ op: "model", changed: true }, "Haiku"), /Model set to Haiku/); assert.match(C.changeNote({ op: "model", changed: false }, "Haiku"), /Already on/);
  assert.match(C.changeNote({ op: "mode", restarted: true }, "plan"), /Restarted in Plan only mode.*carries on/);
});
