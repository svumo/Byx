// Model lists (v2/model-lists.js, v2/model-sources.js) and the one model check (v2/term-ops.js).
"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const SRC = require("../v2/model-sources"), L = require("../v2/model-lists"), OPS = require("../v2/term-ops");
const ACC = require("../server/accounts");

const DAY = 24 * 3600 * 1000;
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

// ---- one list per case, on a fake CLI: run(args) answers or throws
const ORG = "11111111-2222-4333-8444-555555555555";
function rig(over = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-ml-")), clock = { t: 1e12 }, logs = [], updates = [], file = path.join(dir, "model-lists.json");
  const mk = () => L.createModelLists({ file, dataDir: dir, home: dir, env: {}, now: () => clock.t, find: (k) => "/x/" + k, version: async () => "1.0.0", run: async () => HELP, onUpdate: (l) => updates.push(l), log: (s) => logs.push(s), ...over });
  return { dir, file, clock, logs, updates, mk, lists: mk() };
}
const catalogue = (dir, name, models, targets = {}, fetchedAt = 5) => { const f = path.join(dir, ".claude", "cache", "model-catalog"); fs.mkdirSync(f, { recursive: true }); fs.writeFileSync(path.join(f, name), JSON.stringify({ fetchedAt, catalog: { config: { models, provider_alias_targets: targets } } })); };

test("a slow refresh does not hold up the answer, and the new list is sent when it arrives; one run at a time per account", async () => {
  let release, runs = 0; const gate = new Promise((r) => { release = r; });
  const r = rig({ run: async () => { runs++; await gate; return HELP; } });
  assert.equal(r.lists.get("copilot").source, "builtin"); assert.deepEqual(r.updates, []);
  const a = r.lists.refresh("copilot"), b = r.lists.refresh("copilot"); assert.equal(a, b);
  release(); await a; await r.lists.settled();
  assert.equal(runs, 1); assert.equal(r.updates.length, 1); assert.deepEqual([r.updates[0].account, r.updates[0].source, r.updates[0].models.length], ["copilot", "tool", 2]);
});

test("a changed shape, a failed command, a timeout and too much output keep the last good list, and a restart still has it; with none, the built-in one", async () => {
  let run = async () => HELP; const r = rig({ run: (o) => run(o) });
  await r.lists.refresh("copilot");
  const bad = [async () => "nothing like it", async () => { throw new Error("exit 1"); }, async () => { throw Object.assign(new Error("killed"), { killed: true, signal: "SIGTERM" }); }, async () => { throw Object.assign(new Error("maxBuffer"), { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" }); }];
  for (run of bad) {
    const got = await r.lists.refresh("copilot"); assert.deepEqual([got.source, got.models.length], ["tool", 2]);
    assert.equal((await rig({ run }).lists.refresh("copilot")).source, "builtin");
  }
  assert.equal(r.mk().peek("copilot").models.length, 2, "read back from the file");
  if (process.platform !== "win32") assert.equal(fs.statSync(r.file).mode & 0o077, 0, "owner only");
  fs.writeFileSync(r.file, "{half"); assert.equal(r.mk().peek("copilot").source, "builtin", "a broken file is no list");
});

test("the real runner: no shell, the cleaned environment, and output over 2 MB is an error", async () => {
  const seen = [];
  await SRC.runTool({ bin: "/x/codex", kind: "codex", args: ["debug", "models"], env: { A: "1" }, cwd: "/w", execFile: async (...a) => { seen.push(a); return ""; } });
  assert.deepEqual(seen[0].slice(0, 2), ["/x/codex", ["debug", "models"]]); assert.deepEqual([seen[0][2].shell, seen[0][2].timeout, seen[0][2].maxBuffer, seen[0][2].cwd], [false, 15000, 2 * 1024 * 1024, "/w"]);
  const node = (code) => SRC.runTool({ bin: process.execPath, kind: "codex", args: ["-e", code], env: process.env, cwd: os.tmpdir() });
  assert.equal(await node("process.stdout.write('ok')"), "ok");
  await assert.rejects(node("process.stdout.write('x'.repeat(3 << 20))")); await assert.rejects(node("process.exit(3)"));
});

test("a list is read again only when asked for and over a day old, when the tool's version changed, or on Refresh; never at start", async () => {
  let runs = 0, version = "1.0.0"; const r = rig({ run: async () => { runs++; return HELP; }, version: async () => version });
  const ask = async (lists) => { lists.get("copilot"); await lists.settled(); return runs; };
  assert.equal(await ask(r.lists), 1);
  r.clock.t += 3 * DAY; const again = r.mk(); again.peek("copilot"); again.forResume("copilot"); await again.settled(); assert.equal(runs, 1, "a start and a look run nothing");
  assert.equal(await ask(again), 2, "over a day old"); assert.equal(await ask(again), 2);
  version = "1.1.0"; assert.equal(await ask(again), 3, "the tool was updated");
  await again.refresh("copilot"); assert.equal(runs, 4, "Refresh");
});

test("Codex: --bundled when the first command fails; the account's own folder, no OpenAI key, an empty folder inside Byx's data", async () => {
  const calls = [], out = JSON.stringify({ models: [{ slug: "gpt-6", display_name: "GPT-6", visibility: "list", priority: 1 }] });
  const r = rig({ env: { OPENAI_API_KEY: "sk-x", KEEP: "1" }, run: async (o) => { calls.push(o); if (!o.args.includes("--bundled")) throw new Error("offline"); return out; } });
  const got = await r.lists.refresh("codex");
  assert.deepEqual(calls.map((c) => c.args), [["debug", "models"], ["debug", "models", "--bundled"]]); assert.deepEqual(got.models.map((m) => m.label), ["GPT-6"]); assert.equal(got.defaults[0].id, "auto");
  assert.equal(calls[0].env.CODEX_HOME, path.join(r.dir, ".codex")); assert.equal(calls[0].env.OPENAI_API_KEY, undefined); assert.equal(calls[0].env.KEEP, "1");
  assert.ok(calls[0].cwd.startsWith(r.dir)); assert.deepEqual(fs.readdirSync(calls[0].cwd), []);
});

test("Codex: a --bundled list is no proof that a model is gone: it never replaces a good list, moves no resume, refuses no model and replaces no saved choice", async () => {
  const M = require("../src/terminals/bridge/model.ts"), W = await import(require("url").pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "modelList.js")).href);
  const out = (...ids) => JSON.stringify({ models: ids.map((slug) => ({ slug, visibility: "list" })) }); let online = false, runs = 0;
  const r = rig({ run: async (o) => { runs++; if (o.args.includes("--bundled")) return out("gpt-6"); if (!online) throw new Error("offline"); return out("gpt-6", "gpt-6.2"); } }), chat = { model: "gpt-6.2", pinned: "gpt-6.2" };
  L.use(r.lists);
  try {
    const got = await r.lists.refresh("codex"); assert.deepEqual(got.models.map((m) => m.id), ["gpt-6"], "with nothing saved it is shown");
    assert.deepEqual(M.resumeChoice(chat, r.lists.forResume("codex"), r.clock.t), { model: "gpt-6.2", note: "" }); assert.equal(OPS.checkModel("gpt-6.2", "codex").ok, true); assert.equal(OPS.checkModel("a b", "codex").ok, false);
    assert.equal(W.pickFrom(got, "gpt-6.2"), "gpt-6.2"); assert.equal(W.pickFrom(got, ""), "auto"); assert.deepEqual(W.modelRows(got, { current: "gpt-6.2" }).filter((x) => x.selected).map((x) => x.id), ["gpt-6.2"]);
    assert.deepEqual(M.resumeChoice(chat, r.mk().forResume("codex"), r.clock.t).model, "gpt-6.2", "after a restart too");
    r.lists.get("codex"); await r.lists.settled(); assert.equal(runs, 2, "not asked again at once");
    online = true; r.clock.t += 11 * 60000; r.lists.get("codex"); await r.lists.settled(); assert.deepEqual(r.lists.peek("codex").models.map((m) => m.id), ["gpt-6", "gpt-6.2"], "the full list is tried again after 10 minutes, not after a day");
    const at = r.lists.peek("codex").fetchedAt; assert.equal(OPS.checkModel("gpt-9", "codex").ok, false, "a full list decides");
    online = false; r.clock.t += 2 * DAY; const kept = await r.lists.refresh("codex"); assert.deepEqual([kept.models.length, kept.fetchedAt], [2, at], "the good list stays, with its own date");
  } finally { L.use(null); }
});

test("Claude: of two catalogues that disagree only the login's own is used, tok- and badges files never; the newest of several; none that match = built-in", async () => {
  const r = rig({ version: async () => "2.1.0" }), M = (id, name, section = "main", x = {}) => ({ id, name, section, ...x });
  fs.writeFileSync(path.join(r.dir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "you@example.com", organizationUuid: ORG } }));
  const targets = { sonnet: { default: "claude-sonnet-5-5" }, opus: { default: "claude-opus-5-6" }, fable: { default: "claude-fable-5-2" }, haiku: { default: "claude-haiku-5-5" } };
  catalogue(r.dir, "99999999-0000-4000-8000-000000000000-aa-cc.json", [M("claude-other-1", "Other")], {}, 99);
  catalogue(r.dir, "tok-" + ORG + "-cc.json", [M("claude-tok-1", "Tok")], {}, 99); catalogue(r.dir, ORG + "-aa-cc.badges.json", [M("claude-badge-1", "Badge")], {}, 99);
  assert.equal((await r.lists.refresh("default")).source, "builtin");
  catalogue(r.dir, ORG + "-aa-cc.json", [M("claude-stale-1", "Stale")], {}, 1);
  catalogue(r.dir, ORG + "-bb-cc.json", [M("claude-opus-4-1", "Opus 4.1", "deprecated"), M("claude-opus-5-5", "Opus 5.5", "overflow"), M("claude-opus-5-6", "Opus 5.6"), M("claude-sonnet-5-5", "Sonnet 5.5"), M("claude-fable-5-2", "Fable 5.2", "main", { disabled: true }), M("claude-haiku-5-5", "Haiku 5.5"), M("claude-x-1", "Extra 1"), M("claude-new-9", "New 9", "main", { min_claude_code_version: "9.9.9" }), M("claude-odd", "Odd", "secret")], targets, 7);
  const got = await r.lists.refresh("default");
  assert.deepEqual(got.defaults.map((d) => d.label), ["Sonnet 5.5", "Fable 5.2", "Opus 5.6", "Haiku 5.5"]);
  assert.deepEqual(got.models.map((m) => m.section), ["deprecated", "older", "current", "current", "current", "current", "current", "current"]);
  assert.equal(r.lists.forResume("default").asOf, 7, "when Claude Code fetched it"); assert.equal("asOf" in r.lists.peek("default"), false);
  L.use(r.lists);
  try {
    assert.match(OPS.checkModel("claude-new-9", "default").error, /^New 9 cannot be used: Needs Claude Code 9\.9\.9 or newer$/); assert.match(OPS.checkModel("fable", "default").error, /Fable 5\.2 cannot be used/);
    for (const ok of ["opus", "opus[1m]", "claude-opus-5-5", "claude-opus-5-5[1m]"]) assert.equal(OPS.checkModel(ok, "default").ok, true, ok);
    assert.equal(OPS.checkModel("claude-stale-1", "default").ok, false);
  } finally { L.use(null); }
  // nothing private leaves: the answer, the saved file and the log
  await r.lists.refresh("copilot");
  const all = JSON.stringify([got, r.updates, r.logs]) + fs.readFileSync(r.file, "utf8");
  for (const secret of [ORG, "you@example.com", r.dir, JSON.stringify(r.dir).slice(1, -1)]) assert.ok(!all.includes(secret), secret);
  // another login in the same folder does not inherit the list
  fs.writeFileSync(path.join(r.dir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "two@example.com", organizationUuid: "22222222-2222-4333-8444-555555555555", accountUuid: "b" } }));
  assert.equal(r.lists.peek("default").source, "builtin");
});

test("an unknown installed version disables nothing", () => {
  assert.equal(SRC.newer("9.0.0", null), false); assert.equal(SRC.newer("2.1.10", "2.1.9"), true); assert.equal(SRC.newer("2.1.9", "2.1.10 (Claude Code)"), false);
});

test("the same check at start and on a change: a listed model passes, an unlisted one is refused in plain words, per account; a sign-in, no model and a take-over skip it", async () => {
  const { createTerminals } = require("../server/terminals");
  const home2 = fs.mkdtempSync(path.join(os.tmpdir(), "byx-ml-cp2-"));
  ACC.configure("copilot=cp2:Copilot two:" + home2);
  const two = HELP.replace("gpt-6.2-sol", "gemini-4-pro"), r = rig({ run: async (o) => (o.env.COPILOT_HOME === home2 ? two : HELP) }); L.use(r.lists);
  const pty = { n: 0, spawn() { this.n++; return { pid: 9000 + this.n, onData() {}, onExit() {}, resize() {}, write() {}, kill() {} }; } };
  const terms = createTerminals({ pty, claudeBin: "C:\\fake\\claude.exe", copilotBin: "C:\\fake\\copilot.exe", dataDir: path.join(r.dir, "terms"), hookScript: "h.js", nodeBin: "node", pollMs: 1000000, killPtyGroup: async () => true, env: { PATH: "x", USERPROFILE: r.dir, HOME: r.dir, BYX_MAX_TERMINALS: "20" } });
  const start = (account, model, x = {}) => terms.create({ cwd: r.dir, account, model, ...x });
  try {
    await r.lists.refresh("copilot"); await r.lists.refresh("cp2");
    assert.equal(start("copilot", "gpt-6.2-sol").model, "gpt-6.2-sol"); assert.equal(OPS.checkModel("gpt-6.2-sol", "copilot").ok, true);
    assert.throws(() => start("copilot", "gpt-9"), /gpt-9 is not a model a Copilot terminal offers/); assert.equal(OPS.checkModel("gpt-9", "copilot").ok, false);
    assert.throws(() => start("cp2", "gpt-6.2-sol"), /not a model a Copilot terminal offers/); assert.equal(start("cp2", "gemini-4-pro").model, "gemini-4-pro");
    assert.equal(start("copilot", "").model, ""); assert.equal(start("copilot", "gpt-9", { resumeSid: "00000000-0000-4000-8000-000000000001" }).model, "gpt-9");
    ACC.setExtra([{ id: "ds", kind: "api", label: "DS", color: "#ffffff", modelList: ["vendor/model", "m@v1"], terminal: { dir: ".byx/providers/ds", baseUrl: "https://x.example", keyEnv: [], getKey: () => "k", models: {} } }]);
    for (const ok of ["vendor/model", "m@v1"]) { assert.equal(start("ds", ok).model, ok); assert.equal(OPS.checkModel(ok, "ds").ok, true); }
    for (const no of ["a b", "a\nb", "a;b", "$(x)", "a|b", "`x`", "-m", "--model", "x".repeat(101)]) assert.throws(() => start("ds", no), /bad model name|not a model/, JSON.stringify(no));
    const l = r.lists.get("ds"); assert.deepEqual([l.source, l.models.map((m) => m.id)], ["settings", ["vendor/model", "m@v1"]], "the names in its settings, and nothing is run");
  } finally { terms.stop(); L.use(null); ACC.setExtra([]); ACC.configure(""); }
});

test("an added provider: Refresh asks its own model list address through the checked fetch; one without an address keeps its settings", async () => {
  const asked = [], rows = [{ id: "ds", modelsUrl: "https://x.example/models" }, { id: "bare", modelsUrl: "" }];
  const providers = { list: () => rows, test: async (p) => { asked.push(p.id); return { ok: true, models: ["one", "vendor/two"] }; } };
  const row = (id) => ({ id, kind: "api", label: id, color: "#ffffff", modelList: ["old"], terminal: { dir: ".byx/providers/" + id, baseUrl: "https://x.example", keyEnv: [], getKey: () => "k", models: {} } });
  ACC.setExtra([row("ds"), row("bare")]); const r = rig({ providers });
  try {
    r.lists.get("ds"); await r.lists.settled(); assert.deepEqual(asked, [], "only on Refresh");
    assert.deepEqual((await r.lists.refresh("ds")).models.map((m) => m.id), ["one", "vendor/two"]);
    assert.deepEqual((await r.lists.refresh("bare")).models.map((m) => m.id), ["old"]); assert.deepEqual(asked, ["ds"]);
  } finally { ACC.setExtra([]); }
});

test("an added provider: the models picked in Settings come first, before and after a Refresh, in the web's own order, so a new chat starts on the first of them", async () => {
  const web = (f) => import(require("url").pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href), A = await web("accounts.js"), N = await web("newChatModels.js");
  const models = { haiku: "c-fast", sonnet: "b-big", opus: "d-best" }, row = { id: "ds", kind: "api", label: "ds", color: "#ffffff", modelList: ["a-small", "b-big"], models, terminal: { dir: ".byx/providers/ds", baseUrl: "https://x.example", keyEnv: [], getKey: () => "k", models } };
  ACC.setExtra([row]); A.setAccounts([row]);
  const r = rig({ providers: { list: () => [{ id: "ds", modelsUrl: "https://x.example/models" }], test: async () => ({ ok: true, models: ["a-small", "z-new", "d-best"] }) } });
  try {
    const before = r.lists.peek("ds"); assert.deepEqual(before.models.map((m) => m.id), ["b-big", "d-best", "c-fast", "a-small"]); assert.deepEqual(before.models.map((m) => m.id), A.accountModelList("ds").map((m) => m[0]));
    assert.equal(N.termModel("api:ds", "", before), "b-big"); assert.equal(N.termModel("api:ds", ""), "b-big");
    const after = await r.lists.refresh("ds"); assert.deepEqual(after.models.map((m) => m.id), ["b-big", "d-best", "c-fast", "a-small", "z-new"]);
    assert.equal(N.termModel("api:ds", "", after), "b-big"); assert.equal(N.termModel("api:ds", "z-new", after), "z-new", "a saved choice stays");
  } finally { ACC.setExtra([]); A.setAccounts([]); }
});

test("v2_models and v2_models_refresh answer in one shape, only for an account a chat may start on; a list that arrives later is pushed to every page", async () => {
  const { createV2 } = require("../v2"), dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-ml-v2-")), sent = [], out = [];
  const v2 = createV2({ dataDir: dir, home: dir, projScan: () => [], bcast: (m) => sent.push(m), sendJson: () => {}, writeAllowed: () => true, createAccounts: () => ["copilot"], log: () => {} });
  const inst = L.lists(), list = { account: "copilot", source: "tool", fetchedAt: 1, defaults: [], models: [] }, asked = [];
  inst.get = (a) => { asked.push("get " + a); return list; }; inst.refresh = async (a) => { asked.push("refresh " + a); return list; };
  try {
    const say = async (m) => { out.length = 0; assert.equal(v2.handleWs(m, { reply: (x) => out.push(x), login: "", ws: {} }), true); await new Promise((r) => setImmediate(r)); return out[0]; };
    assert.deepEqual(await say({ type: "v2_models", account: "copilot", rid: 4 }), { type: "v2_models", ...list, rid: 4 });
    assert.deepEqual(await say({ type: "v2_models_refresh", account: "copilot" }), { type: "v2_models", ...list });
    for (const account of ["default", "nobody", undefined, 7]) assert.equal((await say({ type: "v2_models_refresh", account })).error, "unknown account");
    assert.deepEqual(asked, ["get copilot", "refresh copilot"]); assert.deepEqual(sent.filter((m) => m.type === "v2_models"), []);
  } finally { L.use(null); if (v2.stop) v2.stop(); }
});

test("a failed Refresh says so on its own answer and keeps the list and its time; the next good one says nothing", async () => {
  let out = HELP; const r = rig({ run: async () => { if (!out) throw new Error("/secret/path"); return out; } });
  const good = await r.lists.refresh("copilot"); assert.equal(good.failed, undefined);
  out = ""; r.clock.t += 60000;
  const bad = await r.lists.refresh("copilot"); assert.equal(bad.failed, true); assert.deepEqual([bad.fetchedAt, bad.models.length], [good.fetchedAt, 2]); assert.doesNotMatch(JSON.stringify(bad), /secret/);
  assert.equal(r.lists.peek("copilot").failed, undefined, "only on that answer");
  out = HELP; assert.equal((await r.lists.refresh("copilot")).failed, undefined);
});

test("an added provider that is added, edited, removed and added again under the same id: its list is always the current one, with and without an earlier Refresh, on the server and on an open page", async () => {
  const web = (f) => import(require("url").pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href), W = await web("modelList.js"), N = await web("newChatModels.js");
  const { createV2 } = require("../v2"), { createCustomProviders } = require("../v2/custom-providers"), dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-ml-prov-"));
  for (const refreshed of [false, true]) {
    let offered = ["far-1"];
    const custom = createCustomProviders({ file: path.join(dir, refreshed + ".json"), lookup: async () => [{ address: "93.184.216.34", family: 4 }], fetchFn: async () => ({ status: 200, ok: true, json: async () => ({ data: offered }) }) });
    const v2 = createV2({ dataDir: path.join(dir, String(refreshed)), home: dir, projScan: () => [], bcast: (m) => { if (m.type === "v2_models") W.putList("", m); }, sendJson: () => {}, writeAllowed: () => true, createAccounts: () => ACC.chatIds(), customProviders: custom, log: () => {} });
    const row = { id: "ds", baseUrl: "https://a.example/api", modelsUrl: "https://a.example/models", key: "k".repeat(20), models: { sonnet: "a-main" }, modelList: ["a-main", "a-2"] };
    const ask = (type) => new Promise((res) => v2.handleWs({ type, account: "ds" }, { reply: (m) => { W.putList("", m); res(m); }, login: "", ws: {} }));
    const is = (want, say) => { const got = [L.lists().get("ds"), W.listFor("", "ds")].map((l) => l && l.models.map((m) => m.id)); assert.deepEqual(got, [want, want], say + (refreshed ? ", refreshed before" : "")); assert.equal(N.termModel("api:ds", "", W.listFor("", "ds")), want[0], say + ": what New chat starts on"); };
    const again = async () => { if (refreshed) await ask("v2_models_refresh"); };
    try {
      custom.saveProvider(row); is(["a-main", "a-2"], "added");
      await ask("v2_models"); await again(); if (refreshed) is(["a-main", "far-1"], "Refresh");
      custom.saveProvider({ ...row, models: { sonnet: "b-main" }, modelList: ["b-main"] }); is(["b-main"], "models edited"); await again();
      custom.saveProvider({ ...row, models: { sonnet: "b-main" }, modelList: ["b-main"], modelsUrl: "https://a.example/v2/models" }); is(["b-main"], "models address edited"); await again();
      custom.saveProvider({ ...row, models: { sonnet: "b-main" }, modelList: ["b-main"], baseUrl: "https://a.example/other" }); is(["b-main"], "endpoint edited"); await again();
      custom.removeProvider("ds"); custom.saveProvider({ ...row, baseUrl: "https://c.example/api", modelsUrl: "", models: { sonnet: "c-main" }, modelList: ["c-main"] }); is(["c-main"], "removed and added again");
    } finally { if (v2.stop) v2.stop(); L.use(null); ACC.setExtra([]); W.forgetLists(); }
  }
});

test("a Refresh still running while its provider is edited does not bring the old names back", async () => {
  let release; const gate = new Promise((r) => { release = r; }), row = (name) => ({ id: "ds", kind: "api", label: "ds", color: "#ffffff", modelList: [name], models: {}, terminal: { dir: ".byx/providers/ds", baseUrl: "https://x.example", keyEnv: [], getKey: () => "k", models: {} } });
  ACC.setExtra([row("old")]);
  const r = rig({ providers: { list: () => [{ id: "ds", modelsUrl: "https://x.example/models" }], test: async () => { await gate; return { ok: true, models: ["old-far"] }; } } });
  try { const p = r.lists.refresh("ds"); ACC.setExtra([row("new")]); release(); await p; assert.deepEqual(r.lists.get("ds").models.map((m) => m.id), ["new"]); } finally { ACC.setExtra([]); }
});

test("the page asks for its lists again once its account table was read again (a routed folder's names, another login)", async () => {
  const web = (f) => import(require("url").pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href), W = await web("modelList.js"), A = await web("accounts.js"), sent = [], link = { origin: "", send: (m) => { sent.push(m.account); return true; } };
  try {
    W.askList(link, "default"); W.askList({ ...link, origin: "https://s" }, "default"); W.askList(link, "default"); assert.equal(sent.length, 2);
    await A.loadAccounts({ storage: null, fetchFn: async () => ({ ok: true, json: async () => ({ ok: true, accounts: [{ id: "default", kind: "claude", label: "Claude", color: "#ffffff", default: true }] }) }) });
    W.askList(link, "default"); W.askList({ ...link, origin: "https://s" }, "default"); assert.equal(sent.length, 3, "this computer's only");
  } finally { W.forgetLists(); A.setAccounts([]); }
});

// An account added in Settings is asked for its list before it is signed in. That failure belongs to the empty folder: once the folder holds a login the list is read at once.
function signInCase() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-ml-"));
  const st = { key: "", signedIn: false, runs: 0, fail: true, clock: 1000000, lines: [] };
  const accounts = { get: (id) => ({ id, kind: "copilot" }), defaultId: () => "work", route: () => null, terminalDir: () => dir, configDir: () => dir, identity: () => ({ signedIn: st.signedIn, who: "", key: st.key }) };
  const lists = L.createModelLists({ dataDir: dir, home: dir, accounts, now: () => st.clock, find: () => "/x/copilot", version: async () => "1.0.0", log: (s) => st.lines.push(s),
    run: async () => { st.runs++; if (st.fail) throw new Error("not signed in"); return HELP; } });
  return { st, lists };
}

test("a read that failed before the sign-in does not hold back the read after it", async () => {
  const { st, lists } = signInCase();
  assert.equal(lists.get("work").source, "builtin"); await lists.settled(); assert.equal(st.runs, 1);
  lists.get("work"); await lists.settled(); assert.equal(st.runs, 1, "the same empty folder: not tried again for 10 minutes");
  st.signedIn = true; st.key = "login-1"; st.fail = false;
  assert.equal(lists.get("work").source, "builtin", "the answer at once is still the built-in list"); await lists.settled();
  assert.equal(st.runs, 2, "the login changed: read now"); assert.equal(lists.peek("work").source, "tool");
});

test("a failed read of a signed-in account still waits 10 minutes, and a new login ends the wait", async () => {
  const { st, lists } = signInCase(); st.signedIn = true; st.key = "login-1";
  lists.get("work"); await lists.settled(); lists.get("work"); await lists.settled(); assert.equal(st.runs, 1);
  st.clock += 11 * 60 * 1000; lists.get("work"); await lists.settled(); assert.equal(st.runs, 2, "after 10 minutes");
  st.key = "login-2"; lists.get("work"); await lists.settled(); assert.equal(st.runs, 3, "another login in the folder");
});

test("a list that cannot be read is logged for a signed-in account only", async () => {
  const { st, lists } = signInCase();
  assert.equal((await lists.refresh("work")).failed, true); assert.deepEqual(st.lines, [], "not signed in yet: nothing to report");
  st.signedIn = true; st.key = "login-1";
  await lists.refresh("work"); assert.deepEqual(st.lines, ["model lists: could not read the copilot list of work"]);
});

test("a chat start reads a list that is not there yet, without asking the tool for its version, and not again while a failed read is held back", async () => {
  let runs = 0, versions = 0, ok = false;
  const r = rig({ version: async () => { versions++; return "1.0.0"; }, run: async () => { runs++; if (!ok) throw new Error("offline"); return HELP; } });
  assert.equal(r.lists.start("copilot"), true); await r.lists.settled();
  assert.equal(runs, 1); assert.equal(versions, 0, "no second CLI run for a version at a chat start");
  for (let i = 0; i < 5; i++) { assert.equal(r.lists.start("copilot"), false, "held back after the failure"); await r.lists.settled(); }
  assert.equal(runs, 1, "five more chat starts read nothing"); assert.equal(r.logs.filter((l) => /could not read/.test(l)).length, 1, "and log nothing more");
  r.clock.t += 11 * 60 * 1000; ok = true;
  assert.equal(r.lists.start("copilot"), true, "tried again after the hold-back"); await r.lists.settled();
  assert.equal(runs, 2); assert.equal(r.lists.peek("copilot").source, "tool");
  assert.equal(r.lists.start("copilot"), false, "a list that is there is left alone"); await r.lists.settled(); assert.equal(runs, 2);
});

test("a chat start on a bundled Codex list asks for the full one again, once the hold-back is over", async () => {
  const out = JSON.stringify({ models: [{ slug: "gpt-6", display_name: "GPT-6", visibility: "list", priority: 1 }] });
  let online = false, full = 0;
  const r = rig({ run: async (o) => { if (o.args.includes("--bundled")) return out; full++; if (!online) throw new Error("offline"); return out; } });
  await r.lists.refresh("codex", null);
  assert.equal(r.lists.peek("codex").bundled, true); assert.equal(full, 1);
  assert.equal(r.lists.start("codex"), false, "just read: held back"); await r.lists.settled(); assert.equal(full, 1);
  r.clock.t += 11 * 60 * 1000; online = true;
  assert.equal(r.lists.start("codex"), true); await r.lists.settled();
  assert.equal(full, 2); assert.equal(r.lists.peek("codex").bundled, undefined, "the full list now");
});
