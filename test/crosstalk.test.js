// Settings > Crosstalk, the engine (src/accounts/crosstalk.ts, crosstalk-guard.ts): the fixed `claude plugin` commands and Crosstalk's shared setup.json. A stand-in claude
// (test/fixtures/crosstalk-claude.js) takes the commands; every folder is a temporary one. The guard's format is claude-crosstalk's setup-json notes (PR #11, commit 15a49d9).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path"), os = require("os"), cp = require("child_process");
const { createCrosstalk } = require("../src/accounts/crosstalk.ts");

const STAND_IN = path.join(__dirname, "fixtures", "crosstalk-claude.js");
function rig(t, { env: extra = {}, accounts, limits, ...over } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ct-")), shared = path.join(root, "shared"), log = path.join(root, "log.jsonl");
  const dirs = { default: path.join(root, ".claude"), work: path.join(root, ".claude-work"), home: path.join(root, ".claude-home") };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  const env = { ...process.env, CLAUDE_CROSSTALK_DIR: shared, STANDIN_LOG: log, STANDIN_DEFAULT: dirs.default, ANTHROPIC_API_KEY: "sk-nope", ...extra };
  delete env.CLAUDE_CROSSTALK_USAGE_STOP; delete env.CLAUDE_CROSSTALK_NAME;
  Object.assign(env, extra);
  const engine = createCrosstalk({
    accounts: () => accounts || Object.keys(dirs).map((id) => ({ id, label: id, kind: "claude", signedIn: true })), dirOf: (id) => (id === "default" ? "" : dirs[id]), cwd: root, home: root, env, limits,
    find: () => "claude", spawn: (_bin, args, opts) => cp.spawn(process.execPath, [STAND_IN, ...args], opts), ...over,
  });
  t.after(async () => {
    engine.stop();
    // Windows lets go of a killed process's working folder a moment later
    for (let i = 0; ; i++) { try { fs.rmSync(root, { recursive: true, force: true }); return; } catch (e) { if (i > 100) throw e; await new Promise((r) => setTimeout(r, 50)); } }
  });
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
  assert.deepEqual(r.read().usageProfiles, { work: 80, personal: 0 }, "the person's own percentage is back");
  r.engine.guard("home", false); r.engine.guard("home", true);
  assert.deepEqual(r.read().usageProfiles, { work: 80, personal: 0 });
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
  assert.equal((await r.engine.install("work")).ok, true);
  assert.equal(r.engine.view().setup, "new");
  r.engine.guard("work", true);
  assert.equal(r.engine.view().setup, "");
  const again = createCrosstalk({ accounts: () => [{ id: "work", label: "work", kind: "claude", signedIn: true }, { id: "home", label: "home", kind: "claude", signedIn: true }], dirOf: (id) => r.dirs[id], cwd: r.root, home: r.root,
    env: { ...process.env, CLAUDE_CROSSTALK_DIR: r.shared, STANDIN_LOG: path.join(r.root, "log.jsonl"), STANDIN_DEFAULT: r.dirs.default }, find: () => "claude", spawn: (_bin, args, opts) => cp.spawn(process.execPath, [STAND_IN, ...args], opts) });
  t.after(() => again.stop());
  assert.equal((await again.check()).setup, "");
  assert.equal((await again.install("home")).ok, true);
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

// ---- the guard's format and names, what stops a write, and the states that must never read as "not installed"
const { guardOf, profileOf, writeGuard } = require("../src/accounts/crosstalk-guard.ts");
const WIN = process.platform === "win32", ROOTLESS = !WIN && process.getuid() !== 0;

test("the guard as Crosstalk 1.10.0 reads it: off only when nothing stops a chat, odd values are the defaults, and the first setting that is set wins", () => {
  const of = (setup, version = "1.10.0", env = {}) => { const g = guardOf({ problem: "", text: "", setup }, "work", version, env); return [g.state, g.stop, g.large && g.large.stop, g.locked]; };
  assert.deepEqual(of({}), ["on", 93, 85, ""]);
  assert.deepEqual(of({ usageStop: 0 }), ["off", 0, null, ""], "from 1.10.0 off turns the whole guard off");
  assert.deepEqual(of({ usageStop: 0 }, "1.9.1"), ["partly", 0, 85, ""], "before it the large-session rule still stops a chat");
  assert.deepEqual(of({ usageLarge: false }, "1.9.1"), ["partly", 93, null, ""]);
  assert.deepEqual(of({ usageStop: 0, usageLarge: false }, "1.9.1"), ["off", 0, null, ""]);
  assert.deepEqual(of({ usageStop: 0, usageLarge: { stop: 0 } }, "1.9.1"), ["off", 0, null, ""], "a stop of 0 is off as well");
  assert.deepEqual(of({ usageStop: 0, usageProfiles: { work: 80 } }), ["on", 80, 85, ""]);
  assert.deepEqual(of({ usageStop: "80", usageProfiles: { work: 101 }, usageLarge: { stop: "x", context: 0 } }), ["on", 93, 85, ""]);
  assert.deepEqual(of({ usageProfiles: { work: 80 } }, "1.10.0", { CLAUDE_CROSSTALK_USAGE_STOP: "off" }), ["off", 0, null, "env"]);
  assert.deepEqual(of({ usageProfiles: { work: 80 } }, "1.10.0", { CLAUDE_CROSSTALK_USAGE_STOP: "nonsense" }), ["on", 80, 85, ""]);
});

test("an account is called what Crosstalk calls it, with Windows and Unix folders alike", () => {
  const home = "C:\\Users\\you";
  assert.equal(profileOf("", {}, {}, home), "default");
  assert.equal(profileOf("C:\\Users\\you\\.claude-work", {}, {}, home), "work");
  assert.equal(profileOf("/home/you/.claude-My Work/", {}, {}, "/home/you"), "my-work");
  assert.equal(profileOf("C:\\Users\\you\\.claude-work", { names: { "c:/users/you/.claude-work/": "Studio" } }, {}, home), "studio");
  assert.equal(profileOf("/home/you/.claude-work", {}, { CLAUDE_CROSSTALK_NAME: "one" }, "/home/you"), "one");
});

test("the switch is refused, and setup.json left alone, when the variable is set, two accounts share a name, or the file is a link", async (t) => {
  const locked = rig(t, { env: { CLAUDE_CROSSTALK_USAGE_STOP: "70" } });
  await locked.engine.install("work");
  const text = fs.readFileSync(locked.setupFile, "utf8");
  assert.throws(() => locked.engine.guard("work", true), { code: "env" });
  assert.equal(fs.readFileSync(locked.setupFile, "utf8"), text);

  const same = rig(t);
  await same.engine.install("work"); await same.engine.install("home");
  const names = JSON.stringify({ names: { [same.dirs.home]: "work" } });
  fs.writeFileSync(same.setupFile, names);
  assert.throws(() => same.engine.guard("work", false), { code: "shared_name" });
  assert.equal(fs.readFileSync(same.setupFile, "utf8"), names);

  const linked = rig(t), real = path.join(linked.root, "real.json");
  await linked.engine.install("work");
  fs.renameSync(linked.setupFile, real); const was = fs.readFileSync(real, "utf8");
  try { fs.symlinkSync(real, linked.setupFile, "file"); } catch (e) { if (WIN && e.code === "EPERM") return t.diagnostic("Windows does not allow a file link here"); throw e; }
  assert.throws(() => linked.engine.guard("work", true), { code: "link" });
  assert.equal(fs.readFileSync(real, "utf8"), was);
  assert.ok(fs.lstatSync(linked.setupFile).isSymbolicLink());
});

test("a write keeps the file's permissions, and a folder closed to Byx is said in words with nothing left behind", { skip: !ROOTLESS && "needs Unix permissions and a user that is not root" }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ct-mode-")), file = path.join(dir, "setup.json");
  t.after(() => { fs.chmodSync(dir, 0o700); fs.rmSync(dir, { recursive: true, force: true }); });
  fs.writeFileSync(file, "{}"); fs.chmodSync(file, 0o600);
  writeGuard(dir, "work", false);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const text = fs.readFileSync(file, "utf8");
  fs.chmodSync(dir, 0o500);
  assert.throws(() => writeGuard(dir, "work", true), { code: "held" });
  assert.equal(fs.readFileSync(file, "utf8"), text);
  assert.deepEqual(fs.readdirSync(dir), ["setup.json"]);
});

test("a failed first install leaves the shared folder when something else is in it by then", async (t) => {
  const r = rig(t, { env: { STANDIN_FAIL: "touch" } });
  const res = await r.engine.install("work");
  assert.equal(res.ok, false);
  assert.match(res.error, /settings folder was made and left in place/);
  assert.deepEqual(fs.readdirSync(r.shared).sort(), ["other.json", "setup.json"]);
});

test("the answers of a real Claude Code are read right, and it took the commands Byx sends", async (t) => {
  const real = require("./fixtures/crosstalk-real.json"), r = rig(t);
  for (const [list, state, version] of [[real.notInstalled, "not_installed", ""], [real.installed, "installed", "1.10.0"], [real.afterRemove, "not_installed", ""]]) {
    plugins(r.dirs.work, list);
    const row = rowOf(await r.engine.check(), "work");
    assert.deepEqual([row.state, row.version], [state, version]);
  }
  plugins(r.dirs.work, real.notInstalled);
  for (const op of ["install", "update", "remove"]) assert.equal((await r.engine[op]("work")).ok, true);
  assert.deepEqual(r.calls().filter((c) => c.args[1] !== "list").map((c) => c.args), real.changes.map((c) => c.args));
  assert.ok(real.changes.every((c) => c.code === 0));
});

test("an update that fails says so, although the plugin is still in the list, and stops at the first failed command", async (t) => {
  const r = rig(t, { env: { STANDIN_FAIL: "update" } });
  await r.engine.install("work");
  const n = r.calls().length, res = await r.engine.update("work");
  assert.equal(res.ok, false);
  assert.match(res.error, /could not reach the marketplace/);
  assert.deepEqual(r.calls().slice(n).map((c) => c.args.slice(0, 3).join(" ")), ["plugin list --json", "plugin marketplace update", "plugin list --json"]);
  assert.equal(rowOf(r.engine.view(), "work").state, "installed");
});

test("a list that cannot be read is said as such by update and remove, and a command's success text is never shown as the error", async (t) => {
  const r = rig(t, { env: { STANDIN_FAIL: "unread" } });
  await r.engine.install("work");
  assert.equal((await r.engine.remove("work")).error, "The change could not be confirmed. Check again.");
  for (const op of ["update", "remove"]) assert.match((await r.engine[op]("work")).error, /could not read what is in this account/);
  assert.equal(rowOf(r.engine.view(), "work").state, "unknown");
});

test("switching on a guard that has a percentage of its own by now leaves it", (t) => {
  const { writeGuard } = require("../src/accounts/crosstalk-guard.ts"), dir = fs.mkdtempSync(path.join(os.tmpdir(), "ct-own-")), file = path.join(dir, "setup.json");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const text = JSON.stringify({ usageProfiles: { work: 80 } });
  fs.writeFileSync(file, text);
  writeGuard(dir, "work", true); writeGuard(dir, "work", true, 60);
  assert.equal(fs.readFileSync(file, "utf8"), text);
});

test("a check by another page leaves a finished change readable for a short while, then drops it", async (t) => {
  for (const keepMs of [10000, 0]) {
    const r = rig(t, { limits: { keepMs } });
    await r.engine.install("work");
    await r.engine.check();
    const c = rowOf(r.engine.view(), "work").change;
    assert.deepEqual(c && [c.ok, c.replaced], keepMs ? [true, true] : null, "marked, so a page shows the row and not the older result");
  }
  const r = rig(t, { limits: { keepMs: 10000 } }), now = Date.now;
  t.after(() => { Date.now = now; });
  await r.engine.install("work"); await r.engine.install("home");
  Date.now = () => now() + 60000;
  assert.equal(rowOf(r.engine.view(), "work").change.ok, true, "without a check it stays");
  Date.now = now;
  await r.engine.check();
  await r.engine.update("work");
  assert.deepEqual([rowOf(r.engine.view(), "work").change.replaced, rowOf(r.engine.view(), "home").change.replaced], [undefined, true], "a new change is shown again, the other stays marked");
  Date.now = () => now() + 60000;
  assert.equal(rowOf(r.engine.view(), "home").change, null, "gone by itself, with no further check");
});

test("a first setup that cannot be written leaves no folder behind", (t) => {
  const { firstSetup } = require("../src/accounts/crosstalk-guard.ts"), dir = fs.mkdtempSync(path.join(os.tmpdir(), "ct-first-")), folder = path.join(dir, "shared"), real = fs.writeFileSync;
  t.after(() => { fs.writeFileSync = real; fs.rmSync(dir, { recursive: true, force: true }); });
  fs.writeFileSync = () => { throw Object.assign(new Error("no space"), { code: "ENOSPC" }); };
  assert.throws(() => firstSetup(folder), /no space/);
  assert.equal(fs.existsSync(folder), false);
});

test("a slow check does not put back what an install changed meanwhile", async (t) => {
  const slow = path.join(os.tmpdir(), "ct-slow-" + process.pid);
  const r = rig(t, { env: { STANDIN_SLOW: slow }, accounts: [{ id: "work", label: "work", kind: "claude", signedIn: true }] });
  fs.writeFileSync(slow, "");
  t.after(() => fs.rmSync(slow, { force: true }));
  const check = r.engine.check();
  for (let i = 0; i < 400 && fs.existsSync(slow); i++) await new Promise((res) => setTimeout(res, 10));
  assert.equal((await r.engine.install("work")).ok, true);
  await check;
  assert.equal(rowOf(r.engine.view(), "work").state, "installed");
  assert.equal(rowOf(r.engine.view(), "work").guard.scope, "account");
});

test("an install that exits with an error but is in the list afterwards counts as installed", async (t) => {
  const r = rig(t, { env: { STANDIN_FAIL: "late" } });
  assert.equal((await r.engine.install("work")).ok, true);
  assert.equal(rowOf(r.engine.view(), "work").state, "installed");
  assert.equal(rowOf(r.engine.view(), "work").change.error, "");
});

test("a list that never comes or cannot be read is a time-out or unknown, never not installed, and nothing is changed on it", async (t) => {
  const slow = rig(t, { env: { STANDIN_HANG: "list" }, limits: { statusMs: 500 } });
  assert.ok((await slow.engine.check()).accounts.every((a) => a.state === "timeout"));
  assert.equal((await slow.engine.install("work")).ok, false);
  assert.ok(slow.calls().every((c) => c.args[1] === "list"));
  assert.equal(fs.existsSync(slow.shared), false);
  const odd = rig(t);
  fs.writeFileSync(path.join(odd.dirs.work, "plugins.json"), '{"not":"a list"}');
  assert.equal(rowOf(await odd.engine.check(), "work").state, "unknown");
  const none = rig(t, { find: () => null });
  assert.ok((await none.engine.check()).accounts.every((a) => a.state === "no_claude"));
  assert.deepEqual(none.calls(), []);
});

test("an account with its own key is offered and flagged as billed; other tools' accounts are not listed; at most four checks run at once", async (t) => {
  let now = 0, most = 0;
  const claude = Array.from({ length: 6 }, (_, n) => ({ id: "a" + n, label: "a" + n, kind: "claude", signedIn: true }));
  const r = rig(t, { accounts: [...claude, { id: "work", label: "work", kind: "claude", signedIn: null, ownAccess: true }, { id: "cop", kind: "copilot", signedIn: true }, { id: "cdx", kind: "codex", signedIn: true }],
    dirOf: (id) => path.join(r.root, ".claude-" + id),
    spawn: (_bin, args, opts) => { most = Math.max(most, ++now); const c = cp.spawn(process.execPath, [STAND_IN, ...args], opts); c.once("exit", () => now--); return c; } });
  for (const a of claude) fs.mkdirSync(path.join(r.root, ".claude-" + a.id));
  const v = await r.engine.check();
  assert.deepEqual(v.accounts.map((a) => [a.id, a.billed, a.state]), [...claude.map((a) => [a.id, false, "not_installed"]), ["work", true, "not_installed"]]);
  assert.ok(most > 1 && most <= 4, "at once: " + most);
  assert.equal((await r.engine.install("work")).ok, true);
});

test("stop() ends a change that is still running and leaves no process", async (t) => {
  const kids = [];
  const r = rig(t, { env: { STANDIN_HANG: "1" }, spawn: (_bin, args, opts) => { const c = cp.spawn(process.execPath, [STAND_IN, ...args], opts); kids.push(c); return c; } });
  const done = r.engine.install("work");
  for (let i = 0; i < 200 && !r.calls().some((c) => c.args[1] === "install"); i++) await new Promise((res) => setTimeout(res, 25));
  r.engine.stop();
  assert.equal((await done).ok, false);
  for (let i = 0; i < 200 && kids.some((c) => c.exitCode === null && c.signalCode === null); i++) await new Promise((res) => setTimeout(res, 25));
  assert.ok(kids.length >= 2 && kids.every((c) => c.exitCode !== null || c.signalCode !== null));
});

test("Windows: a claude.cmd in a folder with spaces gets the fixed arguments; a path with a percent sign is refused", { skip: !WIN && "Windows only" }, async (t) => {
  const r = rig(t, { find: () => path.join(r.root, "with spaces", "claude.cmd"), spawn: undefined });
  fs.mkdirSync(path.join(r.root, "with spaces"));
  fs.writeFileSync(path.join(r.root, "with spaces", "claude.cmd"), '@"' + process.execPath + '" "' + STAND_IN + '" %*\r\n');
  assert.equal((await r.engine.install("work")).ok, true);
  assert.deepEqual(r.calls().find((c) => c.args[1] === "install").args, ["plugin", "install", "crosstalk", "--marketplace", "svumo/claude-crosstalk", "--scope", "user"]);
  const bad = rig(t, { find: () => path.join(bad.root, "100%", "claude.cmd"), spawn: undefined });
  assert.equal(rowOf(await bad.engine.check(), "work").state, "unknown");
  assert.deepEqual(bad.calls(), []);
});
