// The model and mode chips: the server's rules (v2/term-ops.js) and the page's (web/src/lib/termControls.js) must agree, and every model the
// new-chat lists offer must pass the server check.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const OPS = require("../v2/term-ops");
const ACC = require("../server/accounts");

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

test("checkMode: plan, acceptEdits, auto and default always; bypassPermissions only when the host opted in (BYX_ALLOW_BYPASS=1)", async () => {
  for (const m of ["plan", "acceptEdits", "auto", "default"]) { assert.equal(OPS.checkMode(m).ok, true, m); assert.equal(OPS.checkMode(m, true).ok, true, m); }
  assert.equal(OPS.checkMode("bypassPermissions").ok, false, "off by default");
  assert.equal(OPS.checkMode("bypassPermissions", true).ok, true, "on when allowed");
  assert.deepEqual(OPS.modesFor(false), ["plan", "acceptEdits", "auto", "default"]); assert.deepEqual(OPS.modesFor(true), ["plan", "acceptEdits", "auto", "default", "bypassPermissions"]); assert.deepEqual(OPS.modesFor(true), OPS.MODES);
  for (const m of ["dontAsk", "yolo", "", "PLAN", "bypass", null, 3]) assert.equal(OPS.checkMode(m, true).ok, false, String(m));
  const C = await lib("termControls.js");
  const vals = (items) => items.map((i) => i.value).sort();
  assert.deepEqual(vals(C.modeItems("default", ["plan", "acceptEdits", "auto", "default"], "claude")), ["acceptEdits", "auto", "default", "plan"], "the picker has no bypass unless the server lists it");
  assert.deepEqual(vals(C.modeItems("default", undefined)), ["acceptEdits", "default", "plan"], "no list from the server: no Auto and no bypass");
  assert.ok(C.modeItems("default", OPS.MODES).some((i) => i.value === "bypassPermissions"));
});

test("Auto: offered to a Claude account by default (no switch), never to Copilot, Codex or a provider", async () => {
  const C = await lib("termControls.js");
  assert.equal(OPS.checkMode("auto").ok, true, "the default Claude account");
  for (const a of ["copilot", "codex"]) { const r = OPS.checkMode("auto", true, a); assert.equal(r.ok, false, a); assert.match(r.error, /mode must be one of/); }
  ACC.setExtra([{ id: "ds", kind: "api", label: "DS", color: "#ffffff", terminal: { dir: ".byx/providers/ds", baseUrl: "https://x.example", keyEnv: [], getKey: () => "k", models: {} } }]);
  try { assert.equal(OPS.checkMode("auto", true, "ds").ok, false, "a provider account"); assert.equal(OPS.checkMode("plan", true, "ds").ok, true, "its other modes are unchanged"); } finally { ACC.setExtra([]); }
  const auto = { value: "auto", label: "Auto", hint: "runs what is safe" }, modes = ["plan", "acceptEdits", "auto", "default"];
  // "claude" is what every caller really passes (modelKind() in accounts.js: termChips.js, newChat.js, quickNew.js); "" is the same thing with no account known
  for (const claude of ["claude", ""]) {
    const items = C.modeItems("default", modes, claude), at = items.findIndex((i) => i.value === "auto");
    assert.ok(at > 0, "Auto is in the picker for kind " + JSON.stringify(claude));
    assert.deepEqual({ value: items[at].value, label: items[at].label, hint: items[at].hint }, auto);
    assert.equal(items[at - 1].value, "acceptEdits", "right after Edits allowed");
  }
  assert.ok(C.isClaudeKind("claude") && C.isClaudeKind("") && C.isClaudeKind(undefined)); for (const k of ["copilot", "codex", "api:glm", "api:ds"]) assert.ok(!C.isClaudeKind(k), k);
  assert.equal(C.modeItems("default", OPS.MODES, "claude").at(-1).value, "bypassPermissions", "Auto is before Bypass perms");
  assert.ok(!C.modeItems("default", ["plan", "acceptEdits", "default"], "claude").some((i) => i.value === "auto"), "an older Linked Server does not list it");
  for (const kind of ["copilot", "codex", "api:ds", "api:glm"]) assert.ok(!C.modeItems("default", modes, kind).some((i) => i.value === "auto"), kind);
  for (const i of C.modeItems("default", OPS.MODES, "claude")) assert.equal(OPS.checkMode(i.value, true).ok, true, i.value);
  assert.equal(C.modeItems("auto", modes, "claude").find((i) => i.selected).value, "auto");
});

test("Auto: the kind the callers pass comes from modelKind(): a Claude account is 'claude', a routed Claude folder (glm) and a provider are 'api:<id>', so only the first gets Auto", async () => {
  const C = await lib("termControls.js"), A = await lib("accounts.js"), modes = ["plan", "acceptEdits", "auto", "default"];
  A.setAccounts([{ id: "default", kind: "claude", default: true }, { id: "glm", kind: "claude", route: { provider: "Z.ai GLM", models: ["glm-5.3"] } }, { id: "ds", kind: "api", models: {}, modelList: [] }, { id: "cop", kind: "copilot" }, { id: "cdx", kind: "codex" }]);
  try {
    const kinds = Object.fromEntries(["default", "glm", "ds", "cop", "cdx", "nobody", ""].map((id) => [id, A.modelKind(id)]));
    assert.deepEqual(kinds, { default: "claude", glm: "api:glm", ds: "api:ds", cop: "copilot", cdx: "codex", nobody: "claude", "": "claude" });
    const hasAuto = (id) => C.modeItems("default", modes, A.modelKind(id)).some((i) => i.value === "auto");
    assert.equal(hasAuto("default"), true, "a Claude account"); assert.equal(hasAuto("nobody"), true, "no account known: a Claude chat");
    for (const id of ["glm", "ds", "cop", "cdx"]) assert.equal(hasAuto(id), false, id);
    // what a new chat starts in: a remembered Auto only on an account that has it, and only when the server lists it
    for (const [id, want] of [["default", "auto"], ["glm", "default"], ["ds", "default"], ["cop", "default"], ["cdx", "default"]]) assert.equal(C.startMode("auto", modes, A.modelKind(id)), want, id);
    assert.equal(C.startMode("auto", ["plan", "default"], "claude"), "default", "an older Linked Server");
    assert.equal(C.startMode("auto", undefined, "claude"), "default", "no list from the server");
    assert.equal(C.startMode("acceptEdits", modes, "claude"), "acceptEdits"); assert.equal(C.startMode("bypassPermissions", modes, "claude"), "default", "bypass is not listed"); assert.equal(C.startMode("acceptEdits", [], "claude"), "acceptEdits", "no list: as before");
  } finally { A.setAccounts([]); }
  // the server's side: Auto passes for a Claude folder, and is refused for the same folder once its settings.json routes it to another endpoint
  assert.equal(OPS.checkMode("auto", true, "default").ok, true);
  const route = ACC.route; ACC.route = () => ({ provider: "Z.ai GLM", models: ["glm-5.3"] });
  try { const r = OPS.checkMode("auto", true, "default"); assert.equal(r.ok, false, "a routed Claude folder"); assert.match(r.error, /mode must be one of/); assert.equal(OPS.checkMode("acceptEdits", true, "default").ok, true, "its other modes are unchanged"); } finally { ACC.route = route; }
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
  const na = C.changeNote({ op: "mode", mode: "default", restarted: true, notAvailable: true, wanted: "auto" }, "auto");
  assert.equal(na, "Auto is not available on this account or Claude Code version. It is in Asks first."); assert.doesNotMatch(na, /Restarted in/);
  assert.equal(C.changeNote({ op: "mode", mode: "plan", restarted: true, notAvailable: true, wanted: "auto" }, "auto"), "Auto is not available on this account or Claude Code version. It is in Plan only.", "the chat was in another mode and fell back: it does not say it stayed");
  // a queued mode: live only when Auto is neither wanted nor current (liveMode never presses Shift+Tab into or out of Auto), else it waits for the turn to end
  assert.equal(C.changeNote({ op: "mode", mode: "plan", queued: true }, "plan", "default"), "Plan only goes in as soon as it can (the turn carries on).");
  assert.equal(C.changeNote({ op: "mode", mode: "plan", queued: true }, "plan"), "Plan only goes in as soon as it can (the turn carries on).", "no current mode given: as before");
  assert.equal(C.changeNote({ op: "mode", mode: "auto", queued: true }, "auto", "default"), "Auto goes in when this turn ends.", "into Auto");
  assert.equal(C.changeNote({ op: "mode", mode: "default", queued: true }, "default", "auto"), "Asks first goes in when this turn ends.", "out of Auto");
  assert.equal(C.changeNote({ op: "mode", mode: "bypassPermissions", queued: true, answered: true }, "bypassPermissions", "default"), "Bypass perms goes in as soon as it can (the turn carries on); the waiting request was allowed.");
  assert.equal(C.changeNote({ op: "mode", mode: "default", queued: true, answered: true }, "default", "auto"), "Asks first goes in when this turn ends; the waiting request was allowed.");
});

test("a chat on a Linked Server is offered only the modes its own Server lists for its account, and a Server's refusal is said in plain words", async () => {
  const C = await lib("termControls.js"), global = ["plan", "acceptEdits", "auto", "default"], accounts = [{ name: "a", modes: ["plan", "default"] }, { name: "b", modes: global }, { name: "old" }];
  assert.deepEqual(C.accountModes(accounts, "a"), ["plan", "default"]); assert.equal(C.accountModes(accounts, "old"), null, "an older Server lists none"); assert.equal(C.accountModes(accounts, "nobody"), null); assert.equal(C.accountModes(null, "a"), null);
  const values = (items) => items.map((i) => i.value);
  // a remote Copilot account that has the same name as one of this computer's Claude accounts: no kind is looked up, the Server's list decides
  assert.deepEqual(values(C.modeItems("default", C.accountModes(accounts, "a") || global, "", C.accountModes(accounts, "a"))), ["plan", "default"]);
  assert.deepEqual(values(C.modeItems("default", C.accountModes(accounts, "b") || global, "", C.accountModes(accounts, "b"))), ["plan", "default", "acceptEdits", "auto"]);
  assert.deepEqual(values(C.modeItems("default", global, "", null)), ["plan", "default", "acceptEdits", "auto"], "no list of its own: the server's list, as before");
  assert.equal(C.modeRefusal("mode must be one of plan, default", "auto", true), "Auto is not available for this chat's account on this Server."); assert.equal(C.modeRefusal("the terminal is gone", "auto", true), "the terminal is gone");
  assert.equal(C.modeRefusal("mode must be one of plan, default", "auto"), "Auto is not available for this chat's account.", "a chat on this computer: no Server to name");
  assert.equal(C.modeRefusal("mode must be one of plan, default", "auto", false), "Auto is not available for this chat's account.");
});

test("chatModeItems: the Server's own list for the account decides a Linked Server's chat; a Server that sends none, or a chat with no account, falls back to this computer's lookup and the global list", async () => {
  const C = await lib("termControls.js"), values = (items) => items.map((i) => i.value), withAuto = ["plan", "acceptEdits", "auto", "default"], olderList = ["plan", "acceptEdits", "default"];
  const accounts = [{ name: "cp", modes: ["plan", "default"] }, { name: "old" }];
  assert.deepEqual(values(C.chatModeItems("default", withAuto, accounts, "cp", true, "claude")), ["plan", "default"], "the Server listed it: exactly that, whatever this computer calls the account");
  assert.deepEqual(values(C.chatModeItems("default", olderList, accounts, "old", true, "copilot")), ["plan", "default"], "no per-account list: this computer's kind and the global list; no Auto, and no Edits allowed for a Copilot name");
  assert.deepEqual(values(C.chatModeItems("default", withAuto, accounts, "old", true, "copilot")), ["plan", "default"], "a Server that lists Auto globally but nothing per account: a Copilot kind still gets no Auto");
  assert.deepEqual(values(C.chatModeItems("default", withAuto, accounts, "", true, "claude")), ["plan", "default", "acceptEdits", "auto"], "a chat with no account: the lookup said Claude, so as before");
  assert.deepEqual(values(C.chatModeItems("default", withAuto, null, "x", true, "codex")), ["plan", "default"], "no accounts at all (an older Server)");
  assert.deepEqual(values(C.chatModeItems("default", withAuto, accounts, "cp", false, "claude")), ["plan", "default"], "this computer's own chat is read the same way");
  // every account row carries modes and the chat's account matches none (or it has none): Auto is not known for any of them, so it is not offered
  const allListed = [{ name: "cp", modes: ["plan", "default"] }, { name: "cl", modes: withAuto }];
  assert.deepEqual(values(C.chatModeItems("default", withAuto, allListed, "gone", true, "claude")), ["plan", "default", "acceptEdits"], "the account is none of the rows");
  assert.deepEqual(values(C.chatModeItems("default", withAuto, allListed, "", true, "claude")), ["plan", "default", "acceptEdits"], "no account given");
  assert.deepEqual(values(C.chatModeItems("default", withAuto, allListed, "cl", true, "claude")), ["plan", "default", "acceptEdits", "auto"], "a matching row still decides");
  assert.deepEqual(C.serverModes(allListed, "gone", withAuto), ["plan", "acceptEdits", "default"]); assert.deepEqual(C.serverModes(accounts, "gone", withAuto), withAuto, "one row lists none (an older Server): the list as it came");
  assert.deepEqual(C.serverModes([], "x", withAuto), withAuto); assert.deepEqual(C.serverModes(null, "x", null), []);
});

test("changeWaits: open background work makes a change wait, like a busy turn (a restart would end it); the page agrees", async () => {
  assert.equal(OPS.changeWaits("idle", { agents: 0, jobs: 1, monitors: 0 }), true);
  assert.equal(OPS.changeWaits("idle", { agents: 1, jobs: 0, monitors: 0 }), true); assert.equal(OPS.changeWaits("failed", { agents: 0, jobs: 0, monitors: 2 }), true);
  assert.equal(OPS.changeWaits("idle", { agents: 0, jobs: 0, monitors: 0 }), false); assert.equal(OPS.changeWaits("idle"), false); assert.equal(OPS.changeWaits("idle", null), false);
  assert.equal(OPS.changeWaits("stopped", { agents: 1, jobs: 0, monitors: 0 }), false, "a stopped terminal has none, and takes a mode for its next start");
  assert.equal(OPS.changeWaits("running"), true);
  const C = await lib("termControls.js");
  for (const st of ["idle", "failed", "running", "needs_you", "starting", "stopped"]) for (const b of [undefined, { agents: 0, jobs: 0, monitors: 0 }, { agents: 0, jobs: 2, monitors: 0 }]) assert.equal(C.changeWaits(st, b), OPS.changeWaits(st, b), st + " " + JSON.stringify(b));
});
