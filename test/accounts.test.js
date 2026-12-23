// accounts.js: the account table (the user's own Claude config folders plus "default") and every place that reads it. An id that is not in the table is refused, never guessed.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { pathToFileURL } = require("url");
const ACC = require("../server/accounts");
const { createTerminals } = require("../server/terminals");
// publicList says which email a login is signed in as (the tool's own settings file in the home folder): a home of its own, so this machine's real logins never show up here
const OWN_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "acc-own-home-"));
process.env.HOME = OWN_HOME; process.env.USERPROFILE = OWN_HOME; delete process.env.CLAUDE_CONFIG_DIR; delete process.env.CODEX_HOME; delete process.env.COPILOT_HOME;
test.after(() => fs.rmSync(OWN_HOME, { recursive: true, force: true }));

const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "acc-t-")); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const HOME = path.join(os.tmpdir(), "acc-home");
const withTable = (t, text) => { ACC.configure(text); t.after(() => ACC.configure("")); };

test("the table: only 'default' (labelled Claude) unless BYX_ACCOUNTS lists more; default is the default account", (t) => {
  withTable(t, "");
  assert.deepEqual(ACC.ids(), ["default", "copilot", "codex"]); assert.equal(ACC.defaultId(), "default"); assert.deepEqual(ACC.claudeIds(), ["default"]);
  assert.equal(ACC.label("default"), "Claude"); assert.equal(ACC.get("default").dir, null, "the normal Claude folder");
  ACC.configure("work:Work:" + path.join(HOME, "w") + ", play::" + path.join(HOME, "p"));
  assert.deepEqual(ACC.claudeIds(), ["default", "work", "play"]); assert.equal(ACC.defaultId(), "default");
  assert.equal(ACC.get("work").kind, "claude"); assert.notEqual(ACC.color("work"), ACC.color("play"));
  assert.equal(ACC.label("work"), "Work"); assert.equal(ACC.label("play"), "play", "an empty label falls back to the id");
});

test("parseAccounts: id:Label:configDir entries; a bad id, a missing folder or a duplicate is skipped, never guessed at", () => {
  assert.deepEqual(ACC.parseAccounts("a:A:/x, b: B b :/y ,c"), [{ id: "a", kind: "claude", label: "A", dir: "/x" }, { id: "b", kind: "claude", label: "B b", dir: "/y" }]);
  assert.deepEqual(ACC.parseAccounts("bad name:X:/y,ok:Ok:,:L:/z,a:One:/1,a:Two:/2,toolongname_toolongname_x:L:/q,copilot:C:/c,constructor:L:/c"), [{ id: "a", kind: "claude", label: "One", dir: "/1" }]);
  assert.deepEqual(ACC.parseAccounts("w:Work:C:\\Users\\you\\cfg-w"), [{ id: "w", kind: "claude", label: "Work", dir: "C:\\Users\\you\\cfg-w" }], "a Windows folder keeps its colon");
  assert.deepEqual(ACC.parseAccounts(""), []); assert.deepEqual(ACC.parseAccounts(undefined), []);
});

test("an entry named default only relabels (and may re-point) the built-in account", (t) => {
  withTable(t, "default:Main:" + path.join(HOME, "m"));
  assert.deepEqual(ACC.claudeIds(), ["default"]); assert.equal(ACC.label("default"), "Main"); assert.equal(ACC.terminalDir("default", HOME, {}), path.resolve(path.join(HOME, "m")));
});

test("the data file: accounts.json is read when BYX_ACCOUNTS is not set; a bad file gives the default", (t) => {
  const d = tmp(t), f = path.join(d, "accounts.json");
  assert.deepEqual(ACC.parseFile(JSON.stringify({ accounts: [{ id: "w", label: "Work", configDir: "/w" }, { id: "bad id", configDir: "/x" }, { id: "nodir" }] })), [{ id: "w", kind: "claude", label: "Work", dir: "/w" }]);
  assert.deepEqual(ACC.parseFile(JSON.stringify([{ id: "v", configDir: "/v" }])), [{ id: "v", kind: "claude", label: "v", dir: "/v" }], "a bare array works too");
  assert.deepEqual(ACC.parseFile("{not json"), []); assert.deepEqual(ACC.parseFile(""), []);
  fs.writeFileSync(f, JSON.stringify({ accounts: [{ id: "w", label: "Work", configDir: "/w" }] }));
  const env = process.env, before = [env.BYX_ACCOUNTS, env.BYX_ACCOUNTS_FILE];
  delete env.BYX_ACCOUNTS; env.BYX_ACCOUNTS_FILE = f;
  t.after(() => { for (const [k, v] of [["BYX_ACCOUNTS", before[0]], ["BYX_ACCOUNTS_FILE", before[1]]]) { if (v === undefined) delete env[k]; else env[k] = v; } ACC.configure(""); });
  ACC.configure(); assert.deepEqual(ACC.claudeIds(), ["default", "w"]);
  env.BYX_ACCOUNTS = "e:Env:/e"; ACC.configure(); assert.deepEqual(ACC.claudeIds(), ["default", "e", "w"], "both are read: the environment variable's accounts first, then the file's");
  env.BYX_ACCOUNTS = "w:Env work:/ew"; ACC.configure(); assert.equal(ACC.label("w"), "Env work", "an id in both is the environment variable's"); assert.equal(ACC.terminalDir("w", HOME), path.resolve("/ew"));
  delete env.BYX_ACCOUNTS; fs.writeFileSync(f, "garbage"); ACC.configure(); assert.deepEqual(ACC.claudeIds(), ["default"]);
});

test("lookups: null for an id that is not in the table, whatever it looks like", (t) => {
  withTable(t, "work:Work:" + path.join(HOME, "w"));
  for (const bad of ["nobody", "", "constructor", "__proto__", "toString", null, undefined, 5, {}, ["work"]]) { assert.equal(ACC.get(bad), null, String(bad)); assert.equal(ACC.isKnown(bad), false); assert.equal(ACC.terminalDir(bad, HOME), null); assert.equal(ACC.configDir(bad, HOME), null); }
  assert.equal(ACC.color("nobody"), ACC.FALLBACK_COLOR);
  assert.equal(ACC.isKnown("work"), true); assert.equal(ACC.isClaude("work"), true); assert.equal(ACC.isCopilot("copilot"), true); assert.equal(ACC.isClaude("copilot"), false);
});

test("Codex and Copilot logins: built in on their own folders; more of them can be listed with a kind (prefix or data file); Claude ids stay Claude", (t) => {
  withTable(t, "");
  assert.equal(ACC.isCodex("codex"), true); assert.equal(ACC.isCopilot("codex"), false); assert.equal(ACC.isClaude("codex"), false); assert.equal(ACC.kindOf("codex"), "codex"); assert.equal(ACC.kindOf("nobody"), "");
  assert.equal(ACC.terminalDir("codex", HOME, {}), path.join(HOME, ".codex")); assert.equal(ACC.terminalDir("codex", HOME, { CODEX_HOME: path.join(HOME, "cx-env") }), path.resolve(path.join(HOME, "cx-env")), "the folder codex itself would use");
  assert.equal(ACC.terminalDir("copilot", HOME, { COPILOT_HOME: path.join(HOME, "ignored") }), path.join(HOME, ".copilot"));
  assert.equal(ACC.configDir("codex", HOME, {}), null, "not a Claude folder: Claude's session scan never looks there");
  ACC.configure("codex=cx2:Codex two:" + path.join(HOME, "cx2") + ",copilot=cp2::" + path.join(HOME, "cp2") + ",work:Work:" + path.join(HOME, "w") + ",wat=zz:Z:/z,codex=default:No:/d");
  assert.deepEqual(ACC.ids(), ["default", "work", "copilot", "codex", "cx2", "cp2"], "an unknown kind and a codex login named default are skipped");
  assert.deepEqual(ACC.claudeIds(), ["default", "work"]); assert.deepEqual(ACC.terminalIds(), ["default", "work"], "Claude Code terminals only");
  assert.equal(ACC.kindOf("cx2"), "codex"); assert.equal(ACC.isCodex("cx2"), true); assert.equal(ACC.label("cx2"), "Codex two"); assert.equal(ACC.label("cp2"), "cp2");
  assert.equal(ACC.terminalDir("cx2", HOME, {}), path.resolve(path.join(HOME, "cx2"))); assert.equal(ACC.terminalDir("cp2", HOME, {}), path.resolve(path.join(HOME, "cp2")));
  assert.deepEqual(ACC.parseFile(JSON.stringify({ accounts: [{ id: "c3", kind: "codex", label: "C3", configDir: "/c3" }, { id: "nodir", kind: "codex" }, { id: "k", kind: "gemini", configDir: "/k" }] })), [{ id: "c3", kind: "codex", label: "C3", dir: "/c3" }]);
  for (const r of ACC.publicList()) assert.deepEqual(Object.keys(r).sort(), ["color", "default", "id", "kind", "label", ...(r.kind === "claude" ? ["signedIn"] : [])]);      // signedIn: false, a Claude folder with no login in it (the temp home)
  for (const r of ACC.publicList()) if (r.kind === "claude") assert.equal(r.signedIn, false, r.id);
  assert.equal(JSON.stringify(ACC.publicList()).includes("cx2\\"), false, "no folder leaks");
  ACC.setExtra([{ id: "cx2", kind: "api", terminal: {} }]); assert.equal(ACC.get("cx2").kind, "codex", "a provider cannot take a listed id"); ACC.setExtra([]);
  assert.equal(ACC.isTaken("codex"), true);
});

test("colours come from the id (a hash), the same on every run, and differ between ids", () => {
  assert.match(ACC.colorFor("work"), /^#[0-9a-f]{6}$/); assert.equal(ACC.colorFor("work"), ACC.colorFor("work")); assert.notEqual(ACC.colorFor("work"), ACC.colorFor("play"));
});

test("config folders: 'default' leaves claude on its own folder; a listed account exports its own; configDir is always absolute, and null without a home", (t) => {
  withTable(t, "work:Work:" + path.join(HOME, "w"));
  assert.equal(ACC.terminalDir("default", HOME, {}), null, "no override for the normal login");
  assert.equal(ACC.terminalDir("default", HOME, { CLAUDE_CONFIG_DIR: path.join(HOME, "env") }), path.resolve(path.join(HOME, "env")));
  assert.equal(ACC.terminalDir("work", HOME, {}), path.resolve(path.join(HOME, "w")));
  assert.equal(ACC.configDir("default", HOME, {}), path.join(HOME, ".claude"));
  assert.equal(ACC.configDir("work", HOME, {}), path.resolve(path.join(HOME, "w")));
  for (const home of ["", undefined, null]) assert.equal(ACC.configDir("default", home, {}), null, String(home));
  assert.ok(path.isAbsolute(ACC.configDir("work", HOME, {})));
});

test("publicList: id, kind, label, colour and default only (nothing about folders); sentence words a list for validation messages", (t) => {
  withTable(t, "work:Work:" + path.join(HOME, "w"));
  for (const r of ACC.publicList()) assert.deepEqual(Object.keys(r).sort(), ["color", "default", "id", "kind", "label", ...(r.kind === "claude" ? ["signedIn"] : [])]);      // signedIn: false, a Claude folder with no login in it (the temp home)
  for (const r of ACC.publicList()) if (r.kind === "claude") assert.equal(r.signedIn, false, r.id);
  assert.equal(JSON.stringify(ACC.publicList()).includes(HOME.replace(/\\/g, "\\\\")), false, "no folder text leaks");
  assert.deepEqual(ACC.publicList().map((r) => r.id), ["default", "work", "copilot", "codex"]);
  assert.equal(ACC.sentence(["a"]), "a"); assert.equal(ACC.sentence(["a", "b"]), "a or b"); assert.equal(ACC.sentence(["a", "b", "c"]), "a, b or c"); assert.equal(ACC.sentence([]), "");
});

test("providers added in Settings: setExtra adds kind 'api' rows; a taken id is ignored; the key is read only when a terminal starts", (t) => {
  withTable(t, "");
  ACC.setExtra([{ id: "prov", kind: "api", label: "Prov", color: "#123456", terminal: { baseUrl: "https://x.test", getKey: () => "k1", models: { haiku: "h", sonnet: "s", opus: "o", fable: "f" }, dir: "providers/prov" } }, { id: "default", kind: "api", terminal: {} }]);
  t.after(() => ACC.setExtra([]));
  assert.deepEqual(ACC.terminalIds(), ["default", "prov"]); assert.deepEqual(ACC.chatIds(), ["default", "copilot", "codex", "prov"]);
  const e = ACC.terminalEnv("prov"); assert.equal(e.env.ANTHROPIC_BASE_URL, "https://x.test"); assert.equal(e.env.ANTHROPIC_AUTH_TOKEN, "k1");
  assert.deepEqual(ACC.terminalEnv("default"), { env: {} });
  assert.equal(JSON.stringify(ACC.publicList()).includes("k1"), false, "the key is never in the public list");
});

test("terminals: a terminal on an account outside the table is refused; a listed one gets its config folder", async (t) => {
  withTable(t, "work:Work:" + path.join(HOME, "w"));
  const dir = tmp(t);
  const T = createTerminals({ dataDir: dir, env: { USERPROFILE: HOME, PATH: "x" }, claudeBin: "C:\\fake\\claude.exe", pty: { spawn() { throw new Error("no pty in this test"); } } });
  assert.throws(() => T.create({ cwd: dir, account: "nobody" }), /unknown account/);
  assert.throws(() => T.create({ cwd: dir, account: "work" }), /no pty in this test/, "a listed account gets as far as starting claude");
  assert.ok(T.modes().includes("plan") && !T.modes().includes("bypassPermissions"), "bypass is not offered unless the host opted in");
});

test("web client: the registry holds what the server sent; colours, default and kind come from it; stale choices fall back to the default", async () => {
  const W = await webAccounts();
  W.setAccounts([]);
  assert.equal(W.accountColor("work"), W.FALLBACK_COLOR, "nothing loaded: grey");
  assert.equal(W.defaultAccountId(), "");
  const rows = [{ id: "default", kind: "claude", label: "Claude", color: "#8b7bff", default: true }, { id: "work", kind: "claude", label: "Work", color: "#5db8ff", default: false }, { id: "copilot", kind: "copilot", color: "#445566" }, { id: "p1", kind: "api", color: "#665544", models: { sonnet: "m-s" }, modelList: ["m-x", "m-s"] }];
  W.setAccounts(rows);
  assert.deepEqual(W.accountIds(), ["default", "work", "copilot", "p1"]); assert.equal(W.accountLabel("work"), "Work"); assert.equal(W.accountLabel("copilot"), "copilot", "no label: the id"); assert.equal(W.accountLabel("nobody"), "nobody");
  W.setAccounts([...rows, { id: "codex", kind: "codex", label: "OpenAI Codex", color: "#112233" }]); assert.equal(W.accountKind("codex"), "codex"); assert.equal(W.modelKind("codex"), "codex"); W.setAccounts(rows);
  assert.equal(W.modelKind("copilot"), "copilot"); assert.equal(W.modelKind("p1"), "api:p1"); assert.equal(W.modelKind("work"), "claude"); assert.equal(W.modelKind("nobody"), "claude");
  assert.deepEqual(W.accountModelList("p1"), [["m-s", "m-s"], ["m-x", "m-x"]]); assert.deepEqual(W.accountModelList("work"), []);
  assert.equal(W.accountColor("work"), "#5db8ff"); assert.equal(W.accountColor("nobody"), "#8a8e9c");
  assert.equal(W.defaultAccountId(), "default");
  assert.equal(W.accountOrDefault("work"), "work"); assert.equal(W.accountOrDefault("old-account"), "default"); assert.equal(W.accountOrDefault(""), "default");
  assert.equal(W.accountKind("default"), "claude"); assert.equal(W.accountKind("nobody", ""), "");
  W.setAccounts([{ id: "x", kind: "claude", color: "red", default: false }, { id: "y", color: "#112233", default: true }, { nope: 1 }, null]);
  assert.deepEqual(W.accountList(), [{ id: "x", kind: "claude", label: "x", color: W.FALLBACK_COLOR, default: false }, { id: "y", kind: "claude", label: "y", color: "#112233", default: true }], "bad rows are dropped, bad colours fall back");
  assert.equal(W.defaultAccountId(), "y");
});

// ---- the web client's boot: the server's list is used and saved; any failure falls back so the app always starts
const webAccounts = () => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "accounts.js")).href);
const memStore = (init) => { const m = new Map(init ? [["byx.v2.accountTable", init]] : []); return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };
const okFetch = (accounts, calls) => async (url, opts) => { calls.push([url, !!(opts && opts.signal)]); return { ok: true, status: 200, json: async () => ({ ok: true, accounts }) }; };
const LIST = [{ id: "default", kind: "claude", label: "Claude", color: "#8b7bff", default: true }, { id: "work", kind: "claude", label: "Work", color: "#5db8ff", default: false }];

test("web boot: the server's list is used and saved for next time", async () => {
  const W = await webAccounts(), calls = [], store = memStore();
  const r = await W.loadAccounts({ fetchFn: okFetch(LIST, calls), storage: store });
  assert.equal(r.source, "server"); assert.equal(calls.length, 1); assert.equal(calls[0][0], "/api/v2/accounts"); assert.equal(calls[0][1], true, "the request carries a timeout signal");
  assert.deepEqual(JSON.parse(store.m.get("byx.v2.accountTable")), LIST);
});

test("web boot: a hanging request times out, is retried once, then the saved list is used", async () => {
  const W = await webAccounts(); let n = 0;
  const hang = (url, { signal }) => { n++; return new Promise((_, rej) => signal.addEventListener("abort", () => rej(signal.reason))); };
  const saved = [{ id: "default", kind: "claude", label: "Claude", color: "#010203", default: true }, { id: "x", kind: "claude", label: "x", color: "#040506", default: false }];
  const t0 = Date.now();
  const r = await W.loadAccounts({ fetchFn: hang, storage: memStore(JSON.stringify(saved)), timeoutMs: 40, wait: async () => {} });
  assert.equal(n, 2, "one try and one retry"); assert.ok(Date.now() - t0 < 2000);
  assert.equal(r.source, "saved"); assert.deepEqual(W.accountList(), saved); assert.equal(W.accountColor("x"), "#040506");
});

test("web boot: 401, 5xx, bad JSON and an empty answer all fall back; the retry can succeed", async () => {
  const W = await webAccounts();
  const status = (code) => async () => ({ ok: false, status: code, json: async () => ({}) });
  for (const f of [status(401), status(503), async () => ({ ok: true, status: 200, json: async () => { throw new Error("bad json"); } }), async () => ({ ok: true, status: 200, json: async () => ({ ok: true, accounts: [] }) }), async () => { throw new TypeError("network down"); }]) {
    const r = await W.loadAccounts({ fetchFn: f, storage: memStore(), wait: async () => {} });
    assert.equal(r.source, "builtin"); assert.deepEqual(W.accountList(), W.BUILTIN);
  }
  let n = 0;
  const flaky = async (u, o) => (++n === 1 ? { ok: false, status: 502, json: async () => ({}) } : okFetch(LIST, [])(u, o));
  assert.equal((await W.loadAccounts({ fetchFn: flaky, storage: memStore(), wait: async () => {} })).source, "server", "the retry worked");
});

test("web boot: with no saved list the built-in one is the server's default row; broken or unavailable storage is survived", async () => {
  const W = await webAccounts();
  ACC.configure("");
  assert.deepEqual(W.BUILTIN, ACC.publicList().filter((r) => r.kind === "claude").map(({ signedIn, ...r }) => r), "the built-in copy has not drifted from accounts.js");
  for (const id of ["default", "copilot", "work", "x1", "Zed_9"]) assert.equal(W.colorFor(id), ACC.colorFor(id), "the server and the web client hash the same way: " + id);
  const down = async () => { throw new Error("down"); };
  for (const storage of [memStore("{not json"), memStore("[]"), memStore(JSON.stringify([{ nope: 1 }])), { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } }, null]) {
    const r = await W.loadAccounts({ fetchFn: down, storage, wait: async () => {} });
    assert.equal(r.source, "builtin"); assert.equal(W.defaultAccountId(), "default"); assert.equal(W.accountKind("default"), "claude");
  }
  const w = await W.loadAccounts({ fetchFn: async (u, o) => okFetch(LIST, [])(u, o), storage: { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } } });
  assert.equal(w.source, "server", "a storage that throws on write does not fail the load");
});

test("publicList: a Claude folder that works without a Claude login (a key helper, a key, Bedrock in its settings.json) is not sent as not signed in, and its key never leaves", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "acc-own-")), secret = ["never", "sent", "anywhere"].join("-");
  t.after(() => { fs.rmSync(root, { recursive: true, force: true }); require("../src/accounts/detect.ts")._forget(); });
  const dir = (name, settings) => { const d = path.join(root, name); fs.mkdirSync(d, { recursive: true }); if (settings) fs.writeFileSync(path.join(d, "settings.json"), JSON.stringify(settings)); return d; };
  withTable(t, ["helper:Helper:" + dir("helper", { apiKeyHelper: secret }), "key:Key:" + dir("key", { env: { ANTHROPIC_API_KEY: secret } }), "bed:Bedrock:" + dir("bed", { env: { CLAUDE_CODE_USE_BEDROCK: "1" } }), "bare:Bare:" + dir("bare", { model: "opus" }), "none:None:" + dir("none")].join(","));
  const rows = Object.fromEntries(ACC.publicList().map((r) => [r.id, r]));
  for (const id of ["helper", "key", "bed"]) assert.equal("signedIn" in rows[id], false, id + ": not marked as not signed in");
  assert.equal(rows.bare.signedIn, false); assert.equal(rows.none.signedIn, false, "a folder with no way in still says so");
  assert.equal(JSON.stringify(ACC.publicList()).includes(secret), false);
});
