// Settings > Crosstalk, the engine (src/accounts/crosstalk.ts, crosstalk-guard.ts): the fixed `claude plugin` commands and Crosstalk's shared setup.json. A stand-in claude
// (test/fixtures/crosstalk-claude.js) takes the commands; every folder is a temporary one. The guard's format is claude-crosstalk's setup-json notes (PR #11, commit 0a691a7).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path"), os = require("os"), cp = require("child_process");
const { createCrosstalk } = require("../src/accounts/crosstalk.ts");

const STAND_IN = path.join(__dirname, "fixtures", "crosstalk-claude.js");
function rig(t, { env: extra = {}, accounts, limits } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ct-")), shared = path.join(root, "shared"), log = path.join(root, "log.jsonl");
  const dirs = { default: path.join(root, ".claude"), work: path.join(root, ".claude-work"), home: path.join(root, ".claude-home") };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  const env = { ...process.env, CLAUDE_CROSSTALK_DIR: shared, STANDIN_LOG: log, STANDIN_DEFAULT: dirs.default, ANTHROPIC_API_KEY: "sk-nope", ...extra };
  delete env.CLAUDE_CROSSTALK_USAGE_STOP; delete env.CLAUDE_CROSSTALK_NAME;
  Object.assign(env, extra);
  const engine = createCrosstalk({
    accounts: () => accounts || Object.keys(dirs).map((id) => ({ id, label: id, kind: "claude", signedIn: true })), dirOf: (id) => (id === "default" ? "" : dirs[id]), cwd: root, home: root, env, limits,
    find: () => "claude", spawn: (_bin, args, opts) => cp.spawn(process.execPath, [STAND_IN, ...args], opts),
  });
  t.after(() => { engine.stop(); fs.rmSync(root, { recursive: true, force: true }); });
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
  const setupFile = path.join(shared, "setup.json");
  const read = () => JSON.parse(fs.readFileSync(setupFile, "utf8"));
  return { root, shared, dirs, engine, calls, setupFile, read };
}
const rowOf = (view, id) => view.accounts.find((a) => a.id === id);

test("a first install turns both guard rules off before claude starts, and an existing Crosstalk folder is left as it is", async (t) => {
  const r = rig(t);
  const res = await r.engine.install("work");
  assert.equal(res.ok, true);
  const install = r.calls().find((c) => c.args[1] === "install");
  assert.deepEqual(install.args, ["plugin", "install", "crosstalk", "--marketplace", "svumo/claude-crosstalk", "--scope", "user"]);
  assert.equal(install.configDir, r.dirs.work);
  assert.equal(fs.realpathSync(install.cwd), fs.realpathSync(r.root));
  assert.ok(!install.env.includes("ANTHROPIC_API_KEY"));
  assert.equal(install.git, "0");
  assert.deepEqual(JSON.parse(install.setup), { usageStop: 0, usageLarge: false });
  assert.equal(rowOf(r.engine.view(), "work").guard.state, "off");

  const old = rig(t);
  fs.mkdirSync(old.shared); const text = '{ "usageStop": 80,   "names": {} }';
  fs.writeFileSync(old.setupFile, text);
  await old.engine.install("work"); await old.engine.update("work");
  assert.equal(fs.readFileSync(old.setupFile, "utf8"), text);
  assert.deepEqual(fs.readdirSync(old.shared), ["setup.json"]);
  const g = rowOf(old.engine.view(), "work").guard;
  assert.deepEqual([g.state, g.stop], ["on", 80]);
});

test("a confirmed failed first install takes the guard file back; a time-out leaves it and says unknown or not installed only as read", async (t) => {
  const bad = rig(t, { env: { STANDIN_FAIL: "1" } });
  const res = await bad.engine.install("work");
  assert.equal(res.ok, false);
  assert.equal(res.error, "could not clone the marketplace");
  assert.equal(fs.existsSync(bad.shared), false);
  const slow = rig(t, { env: { STANDIN_HANG: "1" }, limits: { changeMs: 600 } });
  const out = await slow.engine.install("work");
  assert.equal(out.ok, false);
  assert.equal(fs.existsSync(slow.setupFile), true);
});

test("the guard switch changes one account only and keeps every other key", async (t) => {
  const r = rig(t);
  fs.mkdirSync(r.shared);
  fs.writeFileSync(r.setupFile, JSON.stringify({ usageStop: 93, usageProfiles: { work: 80, personal: 0 }, usageLarge: { stop: 85, context: 60 }, names: { x: "y" } }));
  await r.engine.install("work"); await r.engine.install("home");
  assert.equal(rowOf(r.engine.view(), "work").guard.scope, "account");
  r.engine.guard("work", false);
  assert.deepEqual(r.read(), { usageStop: 93, usageProfiles: { work: 0, personal: 0 }, usageLarge: { stop: 85, context: 60 }, names: { x: "y" } });
  assert.equal(rowOf(r.engine.view(), "work").guard.state, "off");
  assert.equal(rowOf(r.engine.view(), "home").guard.state, "on");
  r.engine.guard("work", true);
  assert.deepEqual(r.read().usageProfiles, { personal: 0 });
  // shared rule off: on needs an entry of its own
  fs.writeFileSync(r.setupFile, JSON.stringify({ usageStop: 0, usageLarge: false }));
  r.engine.guard("home", true);
  assert.deepEqual(r.read(), { usageStop: 0, usageLarge: false, usageProfiles: { home: 93 } });
  fs.writeFileSync(r.setupFile, "{ nope");
  assert.throws(() => r.engine.guard("home", false), { code: "invalid" });
  assert.equal(fs.readFileSync(r.setupFile, "utf8"), "{ nope");
});

test("an older Crosstalk shows the shared setting, has no switch, and is partly on with only one rule off", async (t) => {
  const r = rig(t, { env: { STANDIN_VERSION: "1.9.1" } });
  fs.mkdirSync(r.shared); fs.writeFileSync(r.setupFile, JSON.stringify({ usageStop: 0, usageProfiles: { work: 0 } }));
  await r.engine.install("work");
  const g = rowOf(r.engine.view(), "work").guard;
  assert.deepEqual([g.scope, g.state], ["shared", "partly"]);
  assert.throws(() => r.engine.guard("work", false), { code: "older" });
});

test("update refreshes the list first, remove keeps the shared folder, another copy is left alone, a signed-out account starts nothing, one change at a time", async (t) => {
  const r = rig(t, { accounts: [{ id: "work", label: "work", kind: "claude", signedIn: true }, { id: "home", label: "home", kind: "claude", signedIn: false }] });
  await r.engine.install("work");
  const before = r.calls().length;
  await r.engine.update("work");
  assert.deepEqual(r.calls().slice(before).map((c) => c.args.join(" ")), ["plugin list --json", "plugin marketplace update claude-crosstalk", "plugin update crosstalk@claude-crosstalk --scope user", "plugin list --json"]);
  const first = r.engine.remove("work");
  await assert.rejects(r.engine.install("work"), { code: "busy" });
  await first;
  assert.ok(r.calls().some((c) => c.args.join(" ") === "plugin uninstall crosstalk@claude-crosstalk --scope user --keep-data"));
  assert.ok(fs.existsSync(r.setupFile));
  fs.writeFileSync(path.join(r.dirs.work, "plugins.json"), JSON.stringify([{ id: "crosstalk@somewhere-else", version: "1.0.0", scope: "user", enabled: true }]));
  const n = r.calls().length;
  await r.engine.remove("work");
  assert.ok(!r.calls().slice(n).some((c) => c.args[1] === "uninstall"));
  assert.equal(rowOf(r.engine.view(), "work").state, "other_copy");
  const m = r.calls().length;
  await r.engine.install("home");
  assert.equal(r.calls().length, m);
  assert.equal(rowOf(r.engine.view(), "home").state, "signed_out");
});

const plugins = (dir, list) => fs.writeFileSync(path.join(dir, "plugins.json"), JSON.stringify(list));
const copy = (scope, id = "crosstalk@claude-crosstalk") => ({ id, version: "1.10.0", scope, enabled: true });

test("remove succeeds when the same plugin is also installed for a project, and the row then shows that copy", async (t) => {
  const r = rig(t);
  plugins(r.dirs.work, [copy("user"), copy("project")]);
  const res = await r.engine.remove("work");
  assert.equal(res.ok, true);
  assert.equal(rowOf(r.engine.view(), "work").state, "other_copy");
});

test("install reads the account first: another copy is left alone and no folder is made; an installed one runs nothing", async (t) => {
  const r = rig(t);
  for (const list of [[copy("user", "crosstalk@somewhere-else")], [copy("project")]]) {
    plugins(r.dirs.work, list);
    const res = await r.engine.install("work");
    assert.equal(res.ok, false);
    assert.match(res.error, /left alone/);
    assert.equal(rowOf(r.engine.view(), "work").state, "other_copy");
  }
  plugins(r.dirs.work, [copy("user")]);
  assert.deepEqual(await r.engine.install("work"), { id: "work", ok: true, already: true });
  fs.writeFileSync(path.join(r.dirs.work, "plugins.json"), '{"not":"a list"}');
  assert.equal((await r.engine.install("work")).ok, false);
  assert.ok(r.calls().every((c) => c.args[1] === "list"));
  assert.equal(fs.existsSync(r.shared), false);
});

test("the note about the guard says only what can be known, also after a restart", async (t) => {
  const r = rig(t);
  assert.equal((await r.engine.install("work")).kept, false);
  assert.equal(r.engine.view().setup, "new");
  r.engine.guard("work", true);
  assert.equal(r.engine.view().setup, "");
  const again = createCrosstalk({ accounts: () => [{ id: "work", label: "work", kind: "claude", signedIn: true }, { id: "home", label: "home", kind: "claude", signedIn: true }], dirOf: (id) => r.dirs[id], cwd: r.root, home: r.root,
    env: { ...process.env, CLAUDE_CROSSTALK_DIR: r.shared, STANDIN_LOG: path.join(r.root, "log.jsonl"), STANDIN_DEFAULT: r.dirs.default }, find: () => "claude", spawn: (_bin, args, opts) => cp.spawn(process.execPath, [STAND_IN, ...args], opts) });
  t.after(() => again.stop());
  assert.equal((await again.check()).setup, "");
  assert.equal((await again.install("home")).kept, true);      // the folder was there and nothing was written
  assert.equal(again.view().setup, "");
});

test("when the connection drops during an install, the next account still waits for it and is installed", async (t) => {
  const { runChanges } = await import("../web/src/lib/crosstalk.js");
  const r = rig(t);
  const get = async () => JSON.parse(JSON.stringify({ ok: true, ...r.engine.view() }));
  const out = [];
  let posts = 0, gets = 0;
  await runChanges({
    op: "install", ids: ["work", "home"], view: await get(), onView() {}, onStart() {}, onDone: (id, o) => out.push([id, o.failed || o.change.ok]),
    post: async (body) => { posts++; r.engine.start(body.op, body.id).done.catch(() => {}); return { ok: false, lost: true, error: "Load failed" }; },
    get: async () => (++gets % 3 === 0 ? null : get()),      // some reads drop too
    wait: () => new Promise((res) => setTimeout(res, 50)),
  });
  assert.equal(posts, 2);
  assert.deepEqual(out, [["work", true], ["home", true]]);
  assert.equal(rowOf(r.engine.view(), "home").state, "installed");

  const lost = [];
  await runChanges({ op: "update", ids: ["work", "home"], view: await get(), onView() {}, onStart() {}, onDone: (id, o) => lost.push(o.failed), tries: 3,
    post: async () => ({ ok: false, lost: true }), get: async () => null, wait: async () => {} });
  assert.match(lost[0], /could not be reached/);
  assert.match(lost[1], /^Not tried/);
});
