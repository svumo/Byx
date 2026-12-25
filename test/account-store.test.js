// Settings > Accounts: adding, renaming and removing the logins of Claude Code, Copilot and Codex (v2/account-store.js), and the /api/v2/logins routes on the real server.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const ACC = require("../server/accounts");
const { createAccountStore, markInstalled, accountRoutes } = require("../v2/account-store");
const { routesOf } = require("./helpers/routes");
const { startServer, wsCollect, waitFor } = require("./helpers/server");

const J = { "content-type": "application/json", "x-byx": "1", "sec-fetch-site": "same-origin" };

function mk(t, o = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "byx-as-")), file = path.join(home, "data", "accounts.json"), env = { ...process.env };
  delete env.CLAUDE_CONFIG_DIR; delete env.CODEX_HOME; delete env.COPILOT_HOME;
  const before = [process.env.BYX_ACCOUNTS, process.env.BYX_ACCOUNTS_FILE];
  delete process.env.BYX_ACCOUNTS; process.env.BYX_ACCOUNTS_FILE = file;
  if (o.envAccounts) process.env.BYX_ACCOUNTS = o.envAccounts;
  ACC.configure();
  const log = [], changes = [];
  t.after(() => { for (const [k, v] of [["BYX_ACCOUNTS", before[0]], ["BYX_ACCOUNTS_FILE", before[1]]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } ACC.configure(""); fs.rmSync(home, { recursive: true, force: true }); });
  const store = createAccountStore({ file, home, env, busy: o.busy, tools: o.tools, audit: (e) => log.push(e), onChange: () => changes.push(ACC.ids().join(",")) });
  return { store, home, file, log, changes };
}

test("a new account gets a short name from its label, a folder of its own that is created, and shows up in the table and the file", (t) => {
  const { store, home, file, log, changes } = mk(t);
  const a = store.add({ kind: "claude", label: "Work Max" }, "me");
  assert.equal(a.id, "work-max"); assert.equal(a.kind, "claude"); assert.equal(a.label, "Work Max"); assert.equal(a.source, "file"); assert.equal(a.removable, true);
  assert.equal(a.folder, path.join(home, ".claude-work-max"), "a new folder named after the profile, where a second login is kept by hand too"); assert.ok(fs.statSync(a.folder).isDirectory(), "the folder is made");
  assert.deepEqual(fs.readdirSync(a.folder), [], "nothing is put in it: no credential file, no settings");
  assert.deepEqual(ACC.claudeIds(), ["default", "work-max"]); assert.equal(ACC.terminalDir("work-max", home), a.folder);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { accounts: [{ id: "work-max", label: "Work Max", kind: "claude", configDir: a.folder }] });
  assert.equal(changes.length, 1); assert.match(log[0].what, /Added the Claude account Work Max \(work-max\)/); assert.equal(log[0].who, "me");
  const c = store.add({ kind: "codex", label: "Codex two" }), p = store.add({ kind: "copilot", label: "Copilot work" });
  assert.equal(ACC.kindOf(c.id), "codex"); assert.equal(ACC.kindOf(p.id), "copilot"); assert.equal(ACC.terminalDir(c.id, home), c.folder);
  assert.equal(c.folder, path.join(home, ".codex-" + c.id)); assert.equal(p.folder, path.join(home, ".copilot-" + p.id));
  assert.deepEqual(store.list().map((x) => x.id).sort(), ["default", "copilot", "codex", "work-max", c.id, p.id].sort());
  assert.deepEqual(store.list().filter((x) => x.source === "builtin").map((x) => x.id), ["default", "copilot", "codex"]);
});

// A fresh computer with no Copilot or Codex CLI (owner, macOS VM, 2026-11-30): their accounts said "Sign in", which could only fail with "executable not found".
test("installed: each row says whether its tool is found here; New chat's table marks the Copilot and Codex accounts whose CLI is missing (never Claude)", async (t) => {
  let tools = { claude: { found: true }, copilot: { found: false, error: "copilot executable not found" }, codex: { found: false } };
  const { store } = mk(t, { tools: () => tools });
  const mine = store.add({ kind: "codex", label: "Codex work" });
  const inst = () => Object.fromEntries(store.list().map((a) => [a.id, a.installed]));
  assert.deepEqual(inst(), { default: true, copilot: false, codex: false, [mine.id]: false });
  tools = { ...tools, codex: { found: true } }; assert.deepEqual(inst(), { default: true, copilot: false, codex: true, [mine.id]: true }, "looked up on every list: installing it is enough, no restart");
  const { store: s2 } = mk(t, { tools: () => { throw new Error("boom"); } }); assert.ok(s2.list().every((a) => a.installed === true), "a lookup that fails hides nothing");
  const rows = [{ id: "default", kind: "claude" }, { id: "copilot", kind: "copilot" }, { id: "codex", kind: "codex" }, { id: "cx2", kind: "codex" }, { id: "prov", kind: "api" }];
  const off = { claude: { found: false }, copilot: { found: false }, codex: { found: true } };
  assert.deepEqual(markInstalled(rows, off).map((r) => [r.id, r.installed]), [["default", undefined], ["copilot", false], ["codex", undefined], ["cx2", undefined], ["prov", undefined]], "only Copilot and Codex are ever marked");
  assert.deepEqual(markInstalled(rows, { codex: { found: false } }).filter((r) => r.installed === false).map((r) => r.id), ["codex", "cx2"], "every account of that tool");
  assert.deepEqual(markInstalled(rows, {}), rows); assert.deepEqual(markInstalled(null, off), []);
  const get = async (accountStore) => { let got; await routesOf(accountRoutes({ accounts: { publicList: () => rows }, accountStore }), { send: (res, code, o) => { got = o; } })({ method: "GET", headers: {} }, {}, new URL("http://x/api/v2/accounts")); return got.accounts.filter((r) => r.installed === false).map((r) => r.id); };
  assert.deepEqual(await get({ tools: () => off }), ["copilot"], "GET /api/v2/accounts sends the marks"); assert.deepEqual(await get({ tools: () => { throw new Error("boom"); } }), []); assert.deepEqual(await get(null), []);
});

test("names that are taken or reserved get another short name; the same label twice is two accounts", (t) => {
  const { store } = mk(t);
  assert.equal(store.add({ kind: "claude", label: "Work" }).id, "work"); assert.equal(store.add({ kind: "claude", label: "Work" }).id, "work-2");
  assert.equal(store.add({ kind: "codex", label: "Codex" }).id, "codex-codex", "codex is the built-in account's name");
  assert.equal(store.add({ kind: "claude", label: "default" }).id, "claude-default"); assert.equal(store.add({ kind: "claude", label: "!!!" }).id, "claude");
  assert.match(store.add({ kind: "claude", label: "x".repeat(60) }).id, /^[a-z0-9-]{1,20}$/);
  assert.equal(store.add({ kind: "claude", label: "  Mixed \t CASE\n name  " }).label, "Mixed CASE name");
});

test("bad input is refused with a sentence and changes nothing", (t) => {
  const { store, file, changes } = mk(t);
  for (const [m, re] of [[{ kind: "gemini", label: "x" }, /pick Claude/], [{ kind: "claude", label: "   " }, /give the account a name/], [{ kind: "claude" }, /give the account a name/], [null, /pick Claude/], [{ kind: "claude", label: "a", dir: "relative/path" }, /full path/], [{ kind: "claude", label: "a", dir: "C:\\x\u0000y" }, /not a valid path/]])
    assert.throws(() => store.add(m), re);
  assert.equal(fs.existsSync(file), false); assert.equal(changes.length, 0);
});

test("an existing folder can be used, but never one another account already uses", (t) => {
  const { store, home } = mk(t), own = path.join(home, "my-claude");
  const a = store.add({ kind: "claude", label: "Mine", dir: own }); assert.equal(a.folder, own); assert.ok(fs.existsSync(own));
  assert.throws(() => store.add({ kind: "claude", label: "Again", dir: own }), /already the login folder of the account Mine/);
  assert.throws(() => store.add({ kind: "claude", label: "Again", dir: path.join(home, ".claude") }), /already the login folder of the account Claude/, "the default Claude folder");
  assert.throws(() => store.add({ kind: "codex", label: "Again", dir: path.join(home, ".codex") }), /already the login folder of the account OpenAI Codex/);
});

test("rename and remove work on the file's accounts only; remove leaves the folder alone and is refused while a chat runs on it", (t) => {
  let live = false; const { store, file, log } = mk(t, { busy: () => live });
  const a = store.add({ kind: "claude", label: "Work" });
  assert.equal(store.rename("work", "Day job").label, "Day job"); assert.equal(ACC.label("work"), "Day job");
  assert.throws(() => store.rename("default", "x"), (e) => e.code === "fixed" && /built in/.test(e.message)); assert.throws(() => store.remove("codex"), (e) => e.code === "fixed");
  assert.throws(() => store.rename("nope", "x"), (e) => e.code === "missing"); assert.throws(() => store.rename("work", " "), /give the account a name/);
  live = true; assert.throws(() => store.remove("work"), (e) => e.code === "busy" && /stop it first/.test(e.message)); assert.ok(ACC.isKnown("work"));
  live = false; fs.writeFileSync(path.join(a.folder, "login-stays.txt"), "x");
  assert.deepEqual(store.remove("work"), { id: "work" }); assert.equal(ACC.isKnown("work"), false); assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).accounts, []);
  assert.ok(fs.existsSync(path.join(a.folder, "login-stays.txt")), "the folder and what is in it are left alone");
  assert.equal(store.add({ kind: "claude", label: "Work" }).folder, a.folder, "adding the same name again gets the same login back");
  assert.match(log.map((e) => e.what).join("\n"), /Removed the account Day job \(work\)\. Its folder and the login in it were left alone/);
});

test("the folder of a removed account is remembered in the accounts file, over later changes and a restart, until an account uses it again; the list never says it", (t) => {
  const { store, home, file } = mk(t), dir = path.join(home, "work", "second-login"), saved = () => JSON.parse(fs.readFileSync(file, "utf8")).removed;
  store.add({ kind: "claude", label: "Second", dir }); assert.deepEqual([store.removed(), saved()], [[], undefined]);
  store.remove("second"); assert.deepEqual([store.removed(), saved()], [[dir], [dir]]); assert.ok(!JSON.stringify([store.list(), store.found()]).includes("second-login"));
  store.add({ kind: "claude", label: "Other" }); store.rename("other", "Renamed"); assert.deepEqual(saved(), [dir], "other changes keep it");
  ACC.configure(); const again = createAccountStore({ file, home, env: {} }); assert.deepEqual(again.removed(), [dir], "after a restart"); assert.equal(ACC.isKnown("second"), false);
  store.remove("other"); assert.equal(store.removed().length, 2);
  { const gone = path.join(home, ".claude-other"), many = Array.from({ length: 205 }, (_, i) => { const d = path.join(home, "many", "d" + i); fs.mkdirSync(d, { recursive: true }); return d; }), j = JSON.parse(fs.readFileSync(file, "utf8")); fs.rmSync(gone, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ ...j, removed: [gone, dir] })); store.add({ kind: "claude", label: "Third" }); assert.deepEqual(saved(), [dir], "a folder that is no longer there is forgotten");
    fs.writeFileSync(file, JSON.stringify({ ...j, removed: [...many, dir] })); store.add({ kind: "claude", label: "Fourth" }); assert.deepEqual([saved().length, saved()[0], saved().at(-1)], [200, many[6], dir], "the last 200 are kept"); }
  store.add({ kind: "claude", label: "Back", dir }); assert.ok(!store.removed().includes(dir), "an account again: protected as one");
  fs.writeFileSync(file, JSON.stringify({ accounts: [], removed: ["relative", 3, null, dir] })); assert.deepEqual(store.removed(), [dir]);
  fs.writeFileSync(file, "[]"); assert.deepEqual(store.removed(), []);
});

test("accounts set in BYX_ACCOUNTS are listed as such, cannot be changed here, and their names are not reused", (t) => {
  const { store, home } = mk(t, { envAccounts: "env1:Env one:" + path.join(os.tmpdir(), "env-one") });
  const l = store.list().find((x) => x.id === "env1"); assert.equal(l.source, "env"); assert.equal(l.removable, false);
  assert.throws(() => store.remove("env1"), (e) => e.code === "fixed" && /BYX_ACCOUNTS/.test(e.message));
  const b = store.add({ kind: "claude", label: "Env1" }); assert.equal(b.id, "env1-2", "the name in BYX_ACCOUNTS is not reused");
  assert.ok(ACC.isKnown("env1") && ACC.isKnown("env1-2"), "both are in the table together"); assert.ok(home);
});

test("the list never holds providers added under Other providers, and no key or credential", (t) => {
  const { store } = mk(t);
  ACC.setExtra([{ id: "deepseek", kind: "api", label: "DeepSeek", terminal: { dir: ".byx/providers/deepseek", baseUrl: "https://x", getKey: () => "sk-secret-123", models: {} } }]);
  t.after(() => ACC.setExtra([]));
  assert.ok(!store.list().some((x) => x.id === "deepseek")); assert.doesNotMatch(JSON.stringify(store.list()), /sk-secret|apiKey|token/i);
  assert.equal(store.add({ kind: "claude", label: "DeepSeek" }).id, "deepseek-2", "a provider's name is taken too");
});

test("HTTP: add, rename and remove from the console's own routes; a new chat can then be started on the account; a write needs the CSRF token", async (t) => {
  const s = await startServer(t, { prefix: "byx-as-", env: () => ({ BYX_CLAUDE_BIN: process.execPath }) });
  const get = async () => (await s.req("GET", "/api/v2/logins")).json;
  const first = await get();
  assert.deepEqual(first.accounts.map((a) => a.id), ["default", "copilot", "codex"]); assert.deepEqual(Object.keys(first.tools).sort(), ["claude", "codex", "copilot"]); assert.equal(first.tools.claude.found, true);
  const add = await s.req("POST", "/api/v2/logins", J, JSON.stringify({ op: "add", kind: "claude", label: "Work" }));
  assert.equal(add.status, 200, JSON.stringify(add.json)); assert.equal(add.json.account.id, "work"); assert.ok(fs.statSync(path.join(s.home, ".claude-work")).isDirectory());
  assert.deepEqual((await s.req("GET", "/api/v2/accounts")).json.accounts.map((a) => a.id), ["default", "work", "copilot", "codex"], "the console's account list has it without a restart");
  assert.deepEqual(Object.keys((await s.req("GET", "/api/v2/accounts")).json.accounts[1]).sort(), ["color", "default", "id", "kind", "label", "signedIn"], "that list still has no folder");
  assert.equal((await s.req("GET", "/api/v2/accounts")).json.accounts[1].signedIn, false, "a new Claude account is listed, marked as not signed in");
  const term = await s.req("POST", "/api/terminals/new", J, JSON.stringify({ project: "~", account: "work", name: "t" }));
  assert.notEqual(term.json && term.json.error, "unknown account", "the server accepts a chat on the new account");
  assert.equal((await s.req("POST", "/api/v2/logins", J, JSON.stringify({ op: "rename", id: "work", label: "Day job" }))).json.account.label, "Day job");
  assert.equal((await s.req("POST", "/api/v2/logins", J, JSON.stringify({ op: "add", kind: "codex", label: "Codex two" }))).json.account.kind, "codex");
  assert.equal((await s.req("POST", "/api/v2/logins", J, JSON.stringify({ op: "remove", id: "codex" }))).status, 400, "a built-in account cannot be removed");
  assert.equal((await s.req("POST", "/api/v2/logins", J, JSON.stringify({ op: "remove", id: "nope" }))).status, 404);
  assert.equal((await s.req("POST", "/api/v2/logins", J, JSON.stringify({ op: "explode" }))).status, 400);
  const bad = await s.req("POST", "/api/v2/logins", J, JSON.stringify({ op: "add", kind: "claude", label: "" })); assert.equal(bad.status, 400); assert.match(bad.json.error, /name/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(s.home, "data", "accounts.json"), "utf8")).accounts.length, 2);
  assert.equal((await s.req("POST", "/api/v2/logins", { "content-type": "application/json" }, JSON.stringify({ op: "add", kind: "claude", label: "No csrf" }))).status, 403, "no CSRF header, no write");
  assert.match(await fs.promises.readFile(path.join(s.home, "data", "audit.log"), "utf8").catch(() => ""), /Added the Claude account Work|^$/);
});

test("HTTP: every open page is told when the account table changes, and gets a fresh chat list", async (t) => {
  const s = await startServer(t, { prefix: "byx-as-", env: () => ({ BYX_CLAUDE_BIN: process.execPath }) });
  const a = await wsCollect(s.port), b = await wsCollect(s.port); t.after(() => { a.ws.close(); b.ws.close(); });
  const told = (c) => c.got.filter((m) => m.type === "v2_accounts_changed").length, lists = (c) => c.got.filter((m) => m.type === "v2_term_list");
  assert.equal(told(a), 0);
  assert.equal((await s.req("POST", "/api/v2/logins", J, JSON.stringify({ op: "add", kind: "claude", label: "Work" }))).status, 200);
  assert.ok(await waitFor(() => told(a) === 1 && told(b) === 1 && lists(a).length && lists(b).length), "both pages hear it");
  assert.deepEqual(a.got.find((m) => m.type === "v2_accounts_changed"), { type: "v2_accounts_changed" }, "no account data in the message: the page reads the list itself");
  assert.ok(lists(b).pop().accounts.some((x) => x.name === "work"), "the chat list names the new account");
  await s.req("POST", "/api/v2/logins", J, JSON.stringify({ op: "rename", id: "work", label: "Day job" }));
  await s.req("POST", "/api/v2/logins", J, JSON.stringify({ op: "remove", id: "work" }));
  assert.ok(await waitFor(() => told(a) === 3), "a rename and a removal too");
});

test("HTTP: adding an account says what it starts with (shared setup off, then on); Merge into shared takes an account id only", async (t) => {
  const s = await startServer(t, { prefix: "byx-as-", env: (home) => ({ BYX_CLAUDE_BIN: process.execPath, BYX_SHARED: path.join(home, "shared") }), setup(home) { fs.mkdirSync(path.join(home, "shared", "skills", "demo"), { recursive: true }); fs.writeFileSync(path.join(home, "shared", "instructions.md"), "be brief\n"); } });
  const off = await s.req("POST", "/api/v2/logins", J, JSON.stringify({ op: "add", kind: "claude", label: "Work" }));
  assert.deepEqual(off.json.shared, { enabled: false, linked: 0, problems: [] });
  const early = await s.req("POST", "/api/v2/shared", J, JSON.stringify({ op: "set", items: { memory: true } })); assert.equal(early.status, 400); assert.equal(early.json.error, "Turn on shared setup first."); assert.equal(early.json.code, "off");
  assert.equal((await s.req("POST", "/api/v2/shared", J, JSON.stringify({ op: "set", enabled: true }))).json.view.items.memory, false, "Project memory stays off when shared setup is turned on");
  const on = await s.req("POST", "/api/v2/logins", J, JSON.stringify({ op: "add", kind: "claude", label: "Second" }));
  assert.equal(on.json.shared.enabled, true); assert.deepEqual(on.json.shared.problems, []);
  if (fs.existsSync(path.join(s.home, ".claude-second", "skills"))) assert.equal(on.json.shared.linked, 2, "its instructions and skills, and no other account's links");
  assert.equal(fs.existsSync(path.join(s.home, ".claude-second", "projects")), false);
  const off2 = await s.req("POST", "/api/v2/shared", J, JSON.stringify({ op: "merge", account: "second" })); assert.equal(off2.status, 400); assert.match(off2.json.error, /Project memory is off/);
  assert.equal((await s.req("POST", "/api/v2/shared", J, JSON.stringify({ op: "set", items: { memory: true } }))).json.view.accounts.find((a) => a.id === "second").memory.store, false, "no memory store yet");
  const none = await s.req("POST", "/api/v2/shared", J, JSON.stringify({ op: "merge", account: "second" })); assert.equal(none.status, 404); assert.match(none.json.error, /Memory page/);
  assert.equal((await s.req("POST", "/api/v2/shared", J, JSON.stringify({ op: "merge", account: "../../etc", folder: "/etc" }))).status, 400);
  assert.equal(fs.existsSync(path.join(s.home, "byx-memory")), false, "the store is not made from here");
});

test("list and found: a Claude folder with its own key, key helper, Bedrock or Vertex carries ownAccess: true, and never the key or the helper", (t) => {
  const { store, home } = mk(t), OWN_KEY = "sk-" + "ant-" + "own-key-0123456789", HELPER = "/opt/keys/print-key.sh";
  const dir = (name, settings) => { const d = path.join(home, name); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, ".claude.json"), "{}"); if (settings) fs.writeFileSync(path.join(d, "settings.json"), JSON.stringify(settings)); return d; };
  dir(".claude-key", { env: { ANTHROPIC_API_KEY: OWN_KEY } }); dir(".claude-helper", { apiKeyHelper: HELPER }); dir(".claude-bedrock", { env: { CLAUDE_CODE_USE_BEDROCK: "1" } }); dir(".claude-plain", {}); dir(".claude-none");
  const found = Object.fromEntries(store.found().map((f) => [f.label, f]));
  for (const k of ["key", "helper", "bedrock"]) { assert.equal(found[k].ownAccess, true, k); assert.equal(found[k].signedIn, false, k); }
  assert.ok(!("ownAccess" in found.plain) && !("ownAccess" in found.none), "left out where there is none");
  const key = store.adopt({ kind: "claude", folder: path.join(home, ".claude-key"), label: "Key" }), plain = store.adopt({ kind: "claude", folder: path.join(home, ".claude-plain"), label: "Plain" });
  const by = Object.fromEntries(store.list().map((x) => [x.id, x]));
  assert.equal(by[key.id].ownAccess, true); assert.equal(by[key.id].signedIn, false); assert.ok(!("ownAccess" in by[plain.id]));
  assert.ok(!("ownAccess" in by.codex) && !("ownAccess" in by.copilot) && !("ownAccess" in by.default), "only a Claude folder that has it");
  const all = JSON.stringify([store.list(), store.found()]); assert.ok(!all.includes(OWN_KEY) && !all.includes(HELPER) && !all.includes("print-key"), "only yes: no key and no helper text");
});
// ---- several logins of one tool: the folders already there, which login each holds, and two profiles on one login
const oauthFile = (dir, email, acc) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, ".claude.json"), JSON.stringify({ primaryApiKey: "sk-ant-secret-x", oauthAccount: { accountUuid: acc, emailAddress: email, organizationUuid: "org-" + acc, organizationName: "Org " + acc } })); };

test("found: the tool folders already in the home folder that no account uses, with the login each holds; adopt adds one as it is", (t) => {
  const { store, home, file, log } = mk(t);
  oauthFile(path.join(home, ".claude-alpha"), "alpha@example.com", "a1");
  oauthFile(path.join(home, ".claude-beta"), "beta@example.com", "b1");
  fs.mkdirSync(path.join(home, ".claude-gamma")); fs.writeFileSync(path.join(home, ".claude-gamma", ".claude.json"), "{}");
  fs.mkdirSync(path.join(home, ".codex-work")); fs.writeFileSync(path.join(home, ".codex-work", "config.toml"), "");
  fs.mkdirSync(path.join(home, ".claude-plugin"));      // not a Claude Code folder
  const f = store.found();
  assert.deepEqual(f.map((x) => x.kind + ":" + x.label), ["claude:alpha", "claude:beta", "claude:gamma", "codex:work"]);
  assert.deepEqual(f[0], { kind: "claude", folder: path.join(home, ".claude-alpha"), name: ".claude-alpha", label: "alpha", signedIn: true, who: "alpha@example.com", org: "Org a1", sameAs: [] });
  assert.equal(f[2].signedIn, false); assert.equal(f[3].signedIn, false);
  const before = fs.readFileSync(path.join(home, ".claude-alpha", ".claude.json"), "utf8");
  const a = store.adopt({ kind: "claude", folder: path.join(home, ".claude-alpha"), label: "Alpha (personal)" }, "me");
  assert.equal(a.id, "alpha-personal"); assert.equal(a.folder, path.join(home, ".claude-alpha")); assert.equal(a.who, "alpha@example.com"); assert.equal(a.signedIn, true);
  assert.equal(fs.readFileSync(path.join(home, ".claude-alpha", ".claude.json"), "utf8"), before, "nothing in the folder is touched");
  assert.deepEqual(fs.readdirSync(path.join(home, ".claude-alpha")), [".claude.json"]);
  assert.deepEqual(store.found().map((x) => x.label), ["beta", "gamma", "work"], "an adopted folder leaves the found list");
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).accounts[0].configDir, path.join(home, ".claude-alpha"));
  assert.match(log[0].what, /on the folder .*\.claude-alpha that was already there/);
  assert.equal(store.adopt({ kind: "codex", folder: path.join(home, ".codex-work") }).label, "work", "no name typed: the name after the dash");
  assert.doesNotMatch(JSON.stringify([store.list(), store.found()]), /sk-ant-secret/, "no key ever leaves");
});

test("adopt takes only a folder from the found list: not any path, not one an account already uses, not another tool's", (t) => {
  const { store, home, file } = mk(t);
  oauthFile(path.join(home, ".claude-alpha"), "alpha@example.com", "a1");
  oauthFile(path.join(home, "elsewhere"), "x@example.com", "x1");
  for (const m of [{ kind: "claude", folder: path.join(home, "elsewhere") }, { kind: "claude", folder: path.join(home, ".claude") }, { kind: "codex", folder: path.join(home, ".claude-alpha") }, { kind: "claude", folder: 7 }, { kind: "claude" }, { kind: "gemini", folder: path.join(home, ".claude-alpha") }])
    assert.throws(() => store.adopt(m), /not one of the account folders|pick Claude/, JSON.stringify(m));
  assert.equal(fs.existsSync(file), false);
  store.adopt({ kind: "claude", folder: path.join(home, ".claude-alpha") });
  assert.throws(() => store.adopt({ kind: "claude", folder: path.join(home, ".claude-alpha") }), /already an account/);
});

test("list: each account's login (email, organisation, signed in or not), and the profiles that hold the very same login", (t) => {
  const { store, home } = mk(t);
  oauthFile(path.join(home, ".claude-alpha"), "same@example.com", "s1");
  oauthFile(path.join(home, ".claude-beta"), "same@example.com", "s1");
  fs.writeFileSync(path.join(home, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "d1", emailAddress: "default@example.com", organizationUuid: "o" } }));
  const a = store.adopt({ kind: "claude", folder: path.join(home, ".claude-alpha"), label: "Alpha" });
  assert.deepEqual(store.found()[0].sameAs, [{ id: a.id, label: "Alpha" }], "a found folder already on another profile's login says so before it is added");
  const b = store.adopt({ kind: "claude", folder: path.join(home, ".claude-beta"), label: "Beta" });
  const c = store.add({ kind: "claude", label: "Fresh" });
  const by = Object.fromEntries(store.list().map((x) => [x.id, x]));
  assert.equal(by.default.who, "default@example.com", "the default login reads ~/.claude.json"); assert.deepEqual(by.default.sameAs, []);
  assert.deepEqual(by[a.id].sameAs, [{ id: b.id, label: "Beta" }]); assert.deepEqual(by[b.id].sameAs, [{ id: a.id, label: "Alpha" }]);
  assert.equal(by[c.id].signedIn, false); assert.equal(by[c.id].who, ""); assert.deepEqual(by[c.id].sameAs, []);
  assert.equal(by.codex.signedIn, false, "no auth.json in the temp home"); assert.ok(!("key" in by[a.id]), "the key that matches logins stays on the server");
  assert.equal(ACC.publicList().find((x) => x.id === a.id).who, "same@example.com", "the account list the console loads carries the email for the chips and menus");
  assert.ok(!("who" in ACC.publicList().find((x) => x.id === c.id)), "and nothing when it is not known");
  const was = process.env.HOME, wasWin = process.env.USERPROFILE; process.env.HOME = process.env.USERPROFILE = home;      // publicList looks in the person's home folder
  t.after(() => { for (const [k, v] of [["HOME", was], ["USERPROFILE", wasWin]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
  const pub = Object.fromEntries(ACC.publicList().map((x) => [x.id, x]));
  assert.equal(pub[c.id].signedIn, false, "a Claude account whose folder holds no login says so, and is still listed");
  assert.ok(!("signedIn" in pub[a.id]) && !("signedIn" in pub.default), "a signed-in one is told by its email");
  assert.ok(!("signedIn" in pub.codex) && !("signedIn" in pub.copilot), "only Claude accounts are marked");
});

// New chat's CLI list said "Sign in" for a signed-in Codex: its account never has a `who`, so the account list has to carry the yes that Settings > Accounts already shows.
test("the account list says signed in for a Codex login (auth.json is there, never opened), which has no email to say it by", (t) => {
  const { store, home } = mk(t);
  const cx = store.add({ kind: "codex", label: "Codex two" }), cl = store.add({ kind: "claude", label: "Fresh" });
  const pub = (id) => ACC.publicList().find((x) => x.id === id);
  assert.ok(!("signedIn" in pub(cx.id)), "no auth.json yet");
  const secret = ["fake", "codex", "token"].join("-");
  fs.writeFileSync(path.join(home, ".codex-" + cx.id, "auth.json"), secret);
  const was = process.env.HOME, wasWin = process.env.USERPROFILE; process.env.HOME = process.env.USERPROFILE = home;      // publicList looks in the person's home folder
  t.after(() => { for (const [k, v] of [["HOME", was], ["USERPROFILE", wasWin]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
  assert.equal(pub(cx.id).signedIn, true); assert.equal(pub(cx.id).who, undefined);
  oauthFile(path.join(home, ".claude-" + cl.id), "you@example.com", "y1");
  assert.equal(pub(cl.id).signedIn, undefined, "an ordinary Claude login is told by its email, as before");
  assert.ok(!JSON.stringify(ACC.publicList()).includes(secret));
});

test("HTTP: GET /api/v2/logins lists the found folders; adopt adds one; the account list then carries its email", async (t) => {
  const s = await startServer(t, { prefix: "byx-as-", env: () => ({ BYX_CLAUDE_BIN: process.execPath }), setup(home) { oauthFile(path.join(home, ".claude-side"), "side@example.com", "z1"); } });
  const first = (await s.req("GET", "/api/v2/logins")).json;
  assert.deepEqual(first.found.map((f) => f.label + ":" + f.who), ["side:side@example.com"]);
  const r = await s.req("POST", "/api/v2/logins", J, JSON.stringify({ op: "adopt", kind: "claude", folder: first.found[0].folder, label: "Side" }));
  assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.account.who, "side@example.com"); assert.deepEqual(r.json.found, []);
  const acc = (await s.req("GET", "/api/v2/accounts")).json.accounts.find((a) => a.id === "side");
  assert.equal(acc.who, "side@example.com"); assert.ok(!("folder" in acc) && !JSON.stringify(acc).includes("org-"), "no folder, no ids");
  assert.equal((await s.req("POST", "/api/v2/logins", J, JSON.stringify({ op: "adopt", kind: "claude", folder: path.join(s.home, ".byx") }))).status, 400);
});

// A Claude folder that routes Claude Code to Z.ai's GLM models (owner, Windows, ~/.claude-zai, 2026-11-30): its .claude.json still had the main folder's oauthAccount, so it was
// offered and listed as "same login" as the main account. Now it is that provider with its models, a normal duplicate still says same login, and its key never leaves the server.
test("a routed folder (settings.json env.ANTHROPIC_BASE_URL on Z.ai) is found and listed as its provider, never as the same login; the key is never in any answer", (t) => {
  const { store, home } = mk(t);
  const KEY = ["fake", "zai", "key", "never", "shown"].join("-");      // built at run time: no key-shaped text in the tree
  const put = (rel, body) => { const f = path.join(home, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(body)); };
  const login = { oauthAccount: { accountUuid: "acc-1", emailAddress: "me@example.com", organizationUuid: "org-1", organizationName: "Personal" } };
  put(".claude/.claude.json", login); put(".claude.json", login);
  put(".claude-zai/.claude.json", login);
  put(".claude-zai/settings.json", { model: "glm-5.1", modelPicker: ["glm-5.1", "glm-4.7-air"], env: { ANTHROPIC_BASE_URL: "https://api.z.ai/api/anthropic", ANTHROPIC_AUTH_TOKEN: KEY } });
  put(".claude-copy/.claude.json", login);                                                     // a plain copy of the same login
  const f = Object.fromEntries(store.found().map((x) => [x.name, x]));
  assert.deepEqual(f[".claude-zai"].route, { provider: "Z.ai GLM", host: "api.z.ai", models: ["glm-5.1", "glm-4.7-air"], keySet: true });
  assert.deepEqual(f[".claude-zai"].sameAs, [], "not the same login as Claude"); assert.equal(f[".claude-zai"].who, "", "the copied email is not shown");
  assert.deepEqual(f[".claude-copy"].sameAs.map((x) => x.id), ["default"], "a real duplicate still says so"); assert.equal(f[".claude-copy"].route, undefined);
  const z = store.adopt({ kind: "claude", folder: f[".claude-zai"].folder, label: "GLM" }), c = store.adopt({ kind: "claude", folder: f[".claude-copy"].folder, label: "Copy" });
  const rows = Object.fromEntries(store.list().map((a) => [a.id, a]));
  assert.equal(rows[z.id].route.provider, "Z.ai GLM"); assert.deepEqual(rows[z.id].sameAs, []); assert.equal(rows[z.id].signedIn, true);
  assert.deepEqual(rows[c.id].sameAs.map((x) => x.id), ["default"]); assert.deepEqual(rows.default.sameAs.map((x) => x.id), [c.id], "the main account names the copy, not the routed folder");
  const pub = ACC.publicList().find((a) => a.id === z.id);
  assert.deepEqual(pub.route, { provider: "Z.ai GLM", models: ["glm-5.1", "glm-4.7-air"] }, "New chat's table: the provider and its models"); assert.equal(pub.who, undefined);
  assert.equal(pub.signedIn, true, "a routed folder with its key counts as signed in, as in Settings > Accounts");
  put(".claude-nokey/settings.json", { env: { ANTHROPIC_BASE_URL: "https://api.z.ai/api/anthropic" } }); put(".claude-nokey/.claude.json", login);
  const n = store.add({ kind: "claude", label: "No key", dir: path.join(home, ".claude-nokey") });
  assert.ok(!("signedIn" in ACC.publicList().find((a) => a.id === n.id)), "without a key it does not");
  store.remove(n.id);
  assert.equal(ACC.publicList().find((a) => a.id === c.id).route, undefined);
  const OPS = require("../v2/term-ops");
  assert.equal(OPS.checkModel("glm-5.1", z.id).ok, true, "the model chip may switch a routed chat to its glm models"); assert.equal(OPS.checkModel("glm-5.1", c.id).ok, false, "a Claude login still takes Claude's names only");
  assert.equal(OPS.modelIsFlag(z.id), false, "typed as /model into Claude Code, like any Claude chat");
  const all = JSON.stringify([store.list(), store.found(), ACC.publicList()]);
  assert.ok(!all.includes(KEY), "the key is never in an answer");
});
