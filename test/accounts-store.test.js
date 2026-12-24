// src/accounts/store.ts: the account table as one immutable snapshot. replace() checks the whole list before it swaps, a bad list leaves the old table
// and tells nobody, and every subscriber hears about each swap. Also the accounts.js facade on top of it, and that nothing patches account lists in place any more.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { createStore, problemWith } = require("../src/accounts/store.ts");
const ACC = require("../server/accounts");
const { createAccountStore } = require("../v2/account-store");
const { createChatStarter } = require("../server/chat-start");
const { createBridge } = require("../v2/terminal-bridge");
const { routesOf } = require("./helpers/routes");

const claude = (id, o = {}) => ({ id, kind: "claude", label: id, color: "#112233", default: false, dir: id === "default" ? null : "/x/" + id, ...o });
const cli = (id, kind) => ({ id, kind, label: id, color: "#445566", default: false, dir: null, terminal: { cli: kind, dir: "." + kind } });
const api = (id) => ({ id, kind: "api", label: id, color: "#778899", default: false, terminal: { baseUrl: "https://x.example", getKey: () => "k", models: {} } });
const BASE = [claude("default", { default: true }), claude("work"), cli("copilot", "copilot"), cli("codex", "codex")];

test("a snapshot is frozen all the way down to its rows, and its lists follow the table order", () => {
  const s = createStore([...BASE, api("prov")]), a = s.get();
  assert.equal(a.version, 1);
  for (const x of [a, a.rows, a.ids, a.claudeIds, a.terminalIds, ...a.rows]) assert.ok(Object.isFrozen(x));
  assert.deepEqual(a.ids, ["default", "work", "copilot", "codex", "prov"]); assert.deepEqual(a.claudeIds, ["default", "work"]);
  assert.deepEqual(a.terminalIds, ["default", "work", "prov"]); assert.equal(a.defaultId, "default"); assert.equal(a.byId.get("prov").kind, "api");
  assert.equal(Reflect.set(a.rows[0], "label", "x"), false); assert.throws(() => { a.ids.push("x"); }, TypeError); assert.equal(a.rows[0].label, "default");
});

test("replace swaps the whole table at once: the old snapshot is untouched, and the new one is the only thing get() returns", () => {
  const s = createStore(BASE), before = s.get(), beforeIds = [...before.ids];
  const next = s.replace([...BASE.slice(0, 1), claude("play"), ...BASE.slice(2)]);
  assert.equal(s.get(), next); assert.notEqual(next, before); assert.equal(next.version, 2);
  assert.deepEqual(next.claudeIds, ["default", "play"]); assert.equal(next.byId.get("work"), undefined);
  assert.deepEqual([...before.ids], beforeIds, "a reader still holding the old snapshot sees the old table, whole"); assert.equal(before.byId.get("work").id, "work");
  const given = claude("solo", { default: true }); s.replace([given]); given.label = "changed later";
  assert.equal(s.get().byId.get("solo").label, "solo", "a row is copied before it is frozen: changing the caller's object later does not reach the table");
  const frozen = Object.freeze(claude("kept", { default: true })); s.replace([frozen]); assert.equal(s.get().byId.get("kept"), frozen, "an already frozen row is kept as it is");
});

test("subscribers hear every replace once, with the new and the old snapshot; unsubscribe stops it; one that throws does not stop the swap or the others", () => {
  const logs = [], s = createStore(BASE, { log: (l) => logs.push(l) }), heard = [], second = [];
  const off = s.subscribe((next, prev) => heard.push([next.version, prev.version, s.get() === next]));
  s.subscribe(() => { throw new Error("boom"); });
  s.subscribe((next) => second.push(next.ids.length));
  s.replace([...BASE, api("p1")]); s.replace(BASE);
  assert.deepEqual(heard, [[2, 1, true], [3, 2, true]], "told after the swap: get() already returns the new table");
  assert.deepEqual(second, [5, 4], "the subscriber after the one that threw still ran");
  assert.equal(logs.length, 2); assert.match(logs[0], /a subscriber failed: boom/);
  off(); s.replace([...BASE, api("p2")]); assert.equal(heard.length, 2, "unsubscribed"); assert.deepEqual(second, [5, 4, 5]);
  assert.throws(() => s.subscribe("nope"), TypeError);
});

test("invalid input is refused with a reason; the old snapshot stays and no subscriber is told", () => {
  const s = createStore(BASE), before = s.get(), heard = [];
  s.subscribe((n) => heard.push(n.version));
  const BAD = [
    [null, /must be a list/], ["default:Claude:/x", /must be a list/], [{ rows: BASE }, /must be a list/], [[], /no Claude login/],
    [[...BASE, null], /row 4 is not an object/], [[...BASE, claude("work")], /repeats an id/], [[...BASE, claude("bad id!")], /no valid id/], [[...BASE, claude("x".repeat(25))], /no valid id/],
    [[...BASE, { ...claude("g"), kind: "gemini" }], /unknown kind/], [[...BASE, claude("c", { color: "red" })], /#rrggbb/], [[...BASE, claude("l", { label: 5 })], /label must be text/],
    [[...BASE, claude("d", { default: "yes" })], /true or false/], [[...BASE, claude("f", { dir: 7 })], /dir must be/],
    [[...BASE, { ...api("p"), terminal: undefined }], /has no terminal/], [[...BASE, { ...cli("cx", "codex"), terminal: "x" }], /has no terminal/],
    [[claude("default"), ...BASE.slice(1)], /exactly one default/], [[...BASE, claude("two", { default: true })], /exactly one default/],
    [[{ ...api("default") }, claude("w", { default: true })], /only a Claude login may be the default/], [[claude("w", { default: true }), { ...api("p"), default: true }], /only a Claude login may be the default/],
    [new Array(501).fill(0).map((_, i) => claude("a" + i, { default: i === 0 })), /more than 500/],
  ];
  for (const [rows, re] of BAD) {
    assert.match(problemWith(rows), re, JSON.stringify(rows && rows.length > 10 ? rows.length : rows));
    assert.throws(() => s.replace(rows), (e) => e.code === "bad_accounts" && re.test(e.message));
    assert.equal(s.get(), before, "the table did not change");
  }
  assert.deepEqual(heard, []); assert.equal(problemWith(BASE), "");
  assert.throws(() => createStore([]), /no Claude login/, "a store cannot start from a bad table either");
});

test("accounts.js: configure and setExtra each swap one new snapshot in and tell subscribers; the lists it hands out are copies", (t) => {
  ACC.configure(""); const heard = [], off = ACC.subscribe((next, prev) => heard.push([prev.ids.join(","), next.ids.join(",")]));
  t.after(() => { off(); ACC.setExtra([]); ACC.configure(""); });
  ACC.configure("work:Work:" + path.join(os.tmpdir(), "w"));
  ACC.setExtra([{ id: "prov", kind: "api", label: "Prov", color: "#123456", terminal: { baseUrl: "https://x.example", getKey: () => "k", models: {} } }]);
  ACC.configure("play::" + path.join(os.tmpdir(), "p"));
  assert.deepEqual(heard, [["default,copilot,codex", "default,work,copilot,codex"], ["default,work,copilot,codex", "default,work,copilot,codex,prov"], ["default,work,copilot,codex,prov", "default,play,copilot,codex,prov"]],
    "a provider stays when the logins are read again");
  ACC.setExtra([]); ACC.configure("prov:Now a login:" + path.join(os.tmpdir(), "pl"));
  ACC.setExtra([{ id: "prov", kind: "api", terminal: {} }]); assert.equal(ACC.kindOf("prov"), "claude", "a provider still cannot take a login's id");
  const snap = ACC.snapshot(); assert.ok(Object.isFrozen(snap.rows));
  const mine = ACC.chatIds(); mine.push("intruder"); assert.equal(ACC.isKnown("intruder"), false); assert.deepEqual(ACC.chatIds(), [...snap.ids], "a caller's copy is its own");
  assert.equal(ACC.snapshot(), snap, "reading does not make a new snapshot");
});

test("a chat starter reads the table when asked, so an account added in Settings can be used at once and one removed is refused", (t) => {
  ACC.configure(""); t.after(() => ACC.configure(""));
  const made = [], terms = { create: (o) => { made.push(o.account); return { id: "t" + made.length }; }, waitReady: async () => {}, submit: () => {} };
  const CHAT = createChatStarter({ terms, creatable: () => ACC.chatIds(), defaultAccount: () => ACC.defaultId() });
  assert.throws(() => CHAT.start({ account: "late" }), (e) => e.code === "unknown_account");
  ACC.configure("late:Late:" + path.join(os.tmpdir(), "late")); CHAT.start({ account: "late" }); assert.deepEqual(made, ["late"]);
  ACC.configure(""); assert.throws(() => CHAT.start({ account: "late" }), (e) => e.code === "unknown_account");
  const fixed = createChatStarter({ terms, creatable: ["default"] }); fixed.start({ account: "default" }); assert.deepEqual(made, ["late", "default"], "a plain list still works");
});

test("the terminal bridge lists the accounts as they are now when it is handed accounts.js's functions (and a fixed list as before)", async (t) => {
  ACC.configure(""); t.after(() => ACC.configure(""));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-acb-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const terms = { list: () => [], get: () => null, subscribe: () => () => {} };
  const names = async (b) => { let j; await routesOf(b.routes, { send: (res, code, body) => { j = body; } })({ method: "GET" }, {}, new URL("http://x/api/v2/term")); return j.accounts.map((a) => a.name); };
  const live = createBridge({ terms, dataDir: dir, accounts: () => ACC.claudeIds(), createAccounts: () => ACC.chatIds(), log: () => {} });
  assert.deepEqual(await names(live), ["default"]);
  ACC.configure("work:Work:" + path.join(dir, "w")); assert.deepEqual(await names(live), ["default", "work"], "seen without rebuilding the bridge");
  const fixed = createBridge({ terms, dataDir: dir, accounts: ["default", "spare"], log: () => {} }); ACC.configure(""); assert.deepEqual(await names(fixed), ["default", "spare"]);
});

test("server.js holds no copy of the account lists to patch: the starters, the bridge and the outside detector read accounts.js each time", () => {
  const code = fs.readFileSync(path.join(__dirname, "..", "server", "server.js"), "utf8").replace(/\/\/[^\n]*/g, "");
  assert.doesNotMatch(code, /\.splice\(/, "nothing is spliced in place");
  assert.doesNotMatch(code, /TERM_CREATE|TERM_ACCOUNTS|refreshAccounts/);
  assert.match(code, /creatable: \(\) => ACC\.chatIds\(\)/); assert.match(code, /termAccounts: \(\) => ACC\.claudeIds\(\), createAccounts: \(\) => ACC\.chatIds\(\)/);
  assert.match(code, /profiles: \(\) => ACC\.claudeIds\(\)\.map/); assert.match(code, /accounts: ACC\.chatIds\(\), account: ACC\.defaultId\(\)/);
  const acc = fs.readFileSync(path.join(__dirname, "..", "server", "accounts.js"), "utf8");
  assert.doesNotMatch(acc, /\blet (ROWS|BY_ID|EXTRA|CLIS)\b/, "accounts.js keeps no module-level arrays of its own");
});

test("data/accounts.json is written in the same bytes as before (one-space indent, id, label, kind, configDir, a newline at the end)", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "byx-acs-")), file = path.join(home, "data", "accounts.json"), env = { ...process.env };
  delete env.CLAUDE_CONFIG_DIR; delete env.CODEX_HOME; delete env.COPILOT_HOME;
  const before = [process.env.BYX_ACCOUNTS, process.env.BYX_ACCOUNTS_FILE]; delete process.env.BYX_ACCOUNTS; process.env.BYX_ACCOUNTS_FILE = file; ACC.configure();
  t.after(() => { for (const [k, v] of [["BYX_ACCOUNTS", before[0]], ["BYX_ACCOUNTS_FILE", before[1]]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } ACC.configure(""); fs.rmSync(home, { recursive: true, force: true }); });
  const store = createAccountStore({ file, home, env });
  const a = store.add({ kind: "claude", label: "Work" }), b = store.add({ kind: "codex", label: "Cx" });
  const q = (s) => JSON.stringify(s);
  assert.equal(fs.readFileSync(file, "utf8"), '{\n "accounts": [\n  {\n   "id": "work",\n   "label": "Work",\n   "kind": "claude",\n   "configDir": ' + q(a.folder) + '\n  },\n  {\n   "id": "cx",\n   "label": "Cx",\n   "kind": "codex",\n   "configDir": ' + q(b.folder) + "\n  }\n ]\n}\n");
  assert.equal(b.id, "cx"); assert.deepEqual(ACC.claudeIds(), ["default", "work"]);
  fs.writeFileSync(file, "\uFEFF" + JSON.stringify([{ id: "old", label: "Old", configDir: path.join(home, "old") }]));
  ACC.configure(); assert.equal(ACC.label("old"), "Old", "a bare array with a BOM, as older files may be, is still read");
});
