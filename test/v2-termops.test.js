// The model and mode chips: the server's rules (v2/term-ops.js) and the page's (web/src/lib/termControls.js) must agree, and every model the
// new-chat lists offer must pass the server check.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const OPS = require("../v2/term-ops");

const lib = async (f) => { const m = await import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href); (await import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "accounts.js")).href)).setAccounts(ACCOUNT_ROWS); return m; };
const ACCOUNT_ROWS = require("../accounts").ROWS.map((r) => ({ id: r.id, kind: r.kind, color: r.color, default: r.default }));       // the page's account table, as the server sends it

test("checkModel: Claude terminals take Claude Code's aliases and claude-* ids, glm terminals take glm ids, nothing else", () => {
  for (const m of ["sonnet", "opus", "haiku", "fable", "opus[1m]", "claude-haiku-4-5"]) assert.equal(OPS.checkModel("work", m).ok, true, m);
  for (const m of ["glm-5.3", "glm-5.3-highspeed", "glm-5.2-highspeed"]) assert.equal(OPS.checkModel("glm", m).ok, true, m);
  assert.equal(OPS.checkModel("glm", "haiku").ok, false, "a Claude alias on the glm terminal");
  assert.equal(OPS.checkModel("spare", "glm-5.3").ok, false, "a glm id on a Claude terminal");
  assert.equal(OPS.checkModel("", "haiku").ok, true, "no account = the default Claude account");
  for (const bad of ["", "   ", "haiku; calc", "haiku\n/exit", "../x", "a".repeat(80), null, undefined, 5]) assert.equal(OPS.checkModel("work", bad).ok, false, JSON.stringify(bad));
  assert.equal(OPS.checkModel("work", " haiku ").model, "haiku", "trimmed");
});

test("every model the new-chat lists offer passes the server check for its kind, and the mode choices are the server's modes", async () => {
  const { MODELS } = await lib("newChatModels.js"), C = await lib("termControls.js");
  for (const [id] of MODELS.claude) assert.equal(OPS.checkModel("work", id).ok, true, id);
  for (const [id] of MODELS.glm) assert.equal(OPS.checkModel("glm", id).ok, true, id);
  assert.deepEqual(C.MODE_CHOICES.map((m) => m.value).sort(), [...OPS.MODES].sort());
  assert.deepEqual(C.modelItems("work", "haiku").map((i) => i.value), MODELS.claude.map((m) => m[0]), "Claude terminals get the Claude aliases");
  assert.deepEqual(C.modelItems("glm", "glm-5.3").map((i) => i.value), MODELS.glm.map((m) => m[0]), "GLM terminals get the GLM list");
  assert.equal(C.modelItems("work", "haiku").find((i) => i.selected).value, "haiku");
});

test("checkMode accepts plan, acceptEdits, default and bypassPermissions only", () => {
  for (const m of OPS.MODES) assert.equal(OPS.checkMode(m).ok, true, m);
  assert.ok(OPS.MODES.includes("bypassPermissions"), "the chat offers bypass, as the terminal does");
  for (const m of ["auto", "dontAsk", "", "PLAN", "bypass", null, 3]) assert.equal(OPS.checkMode(m).ok, false, String(m));
});

test("the page and the server agree on when a chip may change something (busy terminals are refused with a sentence)", async () => {
  const C = await lib("termControls.js");
  for (const what of ["model", "mode"]) for (const status of ["idle", "failed", "running", "needs_you", "starting", "stopped", undefined]) assert.equal(C.changeBlocked(what, status), OPS.changeBlocked(what, status), what + " " + status);
  assert.equal(OPS.changeBlocked("model", "idle"), ""); assert.equal(OPS.changeBlocked("mode", "stopped"), "", "a stopped terminal takes a mode for its next start");
  assert.match(OPS.changeBlocked("model", "stopped"), /Resume it first/); assert.match(OPS.changeBlocked("mode", "running"), /Claude is working/); assert.match(OPS.changeBlocked("mode", "needs_you"), /waiting for your answer/);
});

test("chip labels, messages and notes", async () => {
  const C = await lib("termControls.js");
  assert.equal(C.modelChipLabel("work", "haiku"), "Haiku"); assert.equal(C.modelChipLabel("glm", "glm-5.3-flash"), "GLM 5.3 Flash"); assert.equal(C.modelChipLabel("work", ""), "Model"); assert.equal(C.modelChipLabel("work", "claude-x"), "claude-x");
  assert.equal(C.modeLabel("plan"), "Plan only"); assert.equal(C.modeLabel("acceptEdits"), "Edits allowed"); assert.equal(C.modeLabel(undefined), "Asks first");
  assert.deepEqual(C.modelMessage("t1", "haiku"), { type: "v2_term_model", id: "t1", model: "haiku" }); assert.deepEqual(C.modeMessage("t1", "plan"), { type: "v2_term_mode", id: "t1", mode: "plan" });
  assert.match(C.changeNote({ op: "model", changed: true }, "Haiku"), /Model set to Haiku/); assert.match(C.changeNote({ op: "model", changed: false }, "Haiku"), /Already on/);
  assert.match(C.changeNote({ op: "mode", restarted: true }, "plan"), /Restarted in Plan only mode.*carries on/);
});
