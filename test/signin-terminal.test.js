// Settings › Accounts › Sign in: a sign-in terminal runs the account's CLI's own sign-in command in that account's folder (not a blank chat), per provider, with the device-code
// flow on a Server (the browser is on another machine); nothing is read from it; the bridge starts it from v2_term_create { signIn: true } in the home folder.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const ACC = require("../accounts");
const { createTerminals } = require("../terminals");
const { createCreate } = require("../src/terminals/bridge/create.ts");
const { checkClient } = require("../src/protocol.ts");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "byx-signin-"));
function mk(t, env = {}, extra = {}) {
  const dir = tmp(), cwd = tmp(), spawned = [];
  const pty = { spawn(file, args, opts) { const h = { file, args, opts, written: [] }; h.p = { pid: 9000 + spawned.length, onData: (cb) => (h.data = cb), onExit: (cb) => (h.exit = cb), resize() {}, kill() { if (h.exit) h.exit({ exitCode: 0 }); }, write: (d) => h.written.push(d) }; spawned.push(h); return h.p; } };
  const m = createTerminals({ pty, screen: () => ({ write() {}, resize() {}, dispose() {}, lines: () => ["Paste code here if prompted >"] }), claudeBin: "C:\\fake\\claude.exe", codexBin: "C:\\fake\\codex.cmd", copilotBin: "C:\\fake\\copilot.cmd",
    dataDir: path.join(dir, "terms"), hookScript: "C:\\x\\terminal-hook.js", nodeBin: "C:\\node\\node.exe", pollMs: 1000000, env: { PATH: "x", USERPROFILE: dir, HOME: dir, ...env }, log() {}, sharedArgs: () => ["--shared-flag"], ...extra });
  t.after(() => { m.stop(); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(cwd, { recursive: true, force: true }); });
  return { m, dir, cwd, spawned };
}

test("sign-in terminal, Claude: claude auth login in the account's own folder; no chat flags, hooks, session id or shared setup", (t) => {
  const own = path.join(tmp(), "claude-work");
  ACC.configure("work:Work:" + own); t.after(() => ACC.configure(""));
  const { m, cwd, spawned } = mk(t, { BYX_PROFILE: "desktop" });
  const term = m.create({ cwd, name: "Sign in: Work", account: "work", login: true });
  const h = spawned[0];
  assert.equal(h.file, "C:\\fake\\claude.exe"); assert.deepEqual(h.args, ["auth", "login"]);
  assert.equal(h.opts.env.CLAUDE_CONFIG_DIR, path.resolve(own), "that account's folder and no other");
  assert.equal(term.source, "login"); assert.equal(m.info(term).source, "login");
  m.create({ cwd, name: "chat", account: "work" });
  assert.notDeepEqual(spawned[1].args.slice(0, 2), ["auth", "login"], "a normal chat on the account is unchanged"); assert.ok(spawned[1].args.includes("--settings") && spawned[1].args.includes("--shared-flag"));
});

test("sign-in terminal, the default Claude login: claude auth login with Claude Code's own default folder (no CLAUDE_CONFIG_DIR forced on it)", (t) => {
  ACC.configure(""); const { m, cwd, spawned } = mk(t);
  m.create({ cwd, name: "Sign in: Claude", account: "default", login: true });
  assert.deepEqual(spawned[0].args, ["auth", "login"]); assert.equal(spawned[0].opts.env.CLAUDE_CONFIG_DIR, undefined);
});

test("sign-in terminal, Codex and Copilot: their own login commands in CODEX_HOME / COPILOT_HOME; the device-code flow on a Server", (t) => {
  ACC.configure(""); 
  const desk = mk(t, { BYX_PROFILE: "desktop" });
  desk.m.create({ cwd: desk.cwd, name: "a", account: "codex", login: true }); desk.m.create({ cwd: desk.cwd, name: "b", account: "copilot", login: true });
  assert.equal(desk.spawned[0].file, "C:\\fake\\codex.cmd"); assert.deepEqual(desk.spawned[0].args, ["login"]); assert.equal(desk.spawned[0].opts.env.CODEX_HOME, path.join(desk.dir, ".codex"));
  assert.equal(desk.spawned[1].file, "C:\\fake\\copilot.cmd"); assert.deepEqual(desk.spawned[1].args, ["login"]); assert.equal(desk.spawned[1].opts.env.COPILOT_HOME, path.join(desk.dir, ".copilot"));
  const srv = mk(t, {});      // no desktop profile: a Server, reached from another machine
  srv.m.create({ cwd: srv.cwd, name: "a", account: "codex", login: true }); srv.m.create({ cwd: srv.cwd, name: "b", account: "copilot", login: true }); srv.m.create({ cwd: srv.cwd, name: "c", account: "default", login: true });
  assert.deepEqual(srv.spawned[0].args, ["login", "--device-auth"]); assert.deepEqual(srv.spawned[1].args, ["login", "--device-code"]);
  assert.deepEqual(srv.spawned[2].args, ["auth", "login"], "Claude's sign-in prints a link and takes the code pasted back: the same everywhere");
});

test("sign-in terminal: nothing types into it, it raises no card, and its exit is an ordinary exit; a provider account has no sign-in", async (t) => {
  ACC.configure(""); const { m, cwd, spawned } = mk(t);
  const term = m.create({ cwd, name: "s", account: "default", login: true });
  m._poll(); await new Promise((r) => setTimeout(r, 30)); m._poll();
  assert.deepEqual(spawned[0].written, [], "no key is pressed for the person");
  assert.equal(m.info(term).needsLogin, false);
  spawned[0].exit({ exitCode: 0 });
  assert.equal(m.info(term).live, false); assert.equal(m.info(term).exitCode, 0);
  ACC.setExtra([{ id: "prov", kind: "api", label: "Prov", terminal: { dir: ".byx/providers/prov", baseUrl: "https://x", getKey: () => "k", models: {} } }]); t.after(() => ACC.setExtra([]));
  assert.throws(() => m.create({ cwd, name: "p", account: "prov", login: true }), /no sign-in of its own/);
});

function bridge(t, over = {}) {
  const made = [];
  const terms = { create: (c) => { made.push(c); return { id: "t" + made.length }; }, remove() {}, waitReady: () => Promise.resolve(), submit() {} };
  const c = createCreate({ terms, home: "/home/me", projScan: () => [], projectOf: () => null, attachments: { replaceScope() {} }, notes: { forNewChat: () => ({ pre: "", failed() {} }) }, earlierHistory: null, log() {}, now: Date.now,
    bad: (msg, code) => Object.assign(new Error(msg), { code }), git: async () => "", wtRoot: "/wt", dirExists: () => true, creatable: () => ACC.chatIds(), defaultAccount: () => "default", accountRows: () => [],
    images: { checkedImages: () => [], saveImages: () => [], withImages: (f, x) => x }, serial: (id, fn) => fn(), watcherFor: (id) => ({ id, last: JSON.stringify({ id, source: "login" }) }), update() {}, need() {}, snapshotOf: () => ({ items: [] }), ...over });
  return { c, made };
}

test("bridge: v2_term_create { signIn: true } starts a sign-in terminal on that account in the home folder, with no first message, worktree or attachments", async (t) => {
  ACC.configure("work:Work:" + path.join(os.tmpdir(), "byx-signin-work")); t.after(() => ACC.configure(""));
  const { c, made } = bridge(t);
  const r = await c.opCreate({ signIn: true, account: "work", name: "Sign in: Work", project: "elsewhere", text: "do things", worktree: true, attach: [{ type: "skill", id: "x" }] });
  assert.equal(r.type, "v2_term_created"); assert.equal(r.terminal.source, "login"); assert.equal(r.worktree, null);
  assert.deepEqual(made, [{ cwd: "/home/me", name: "Sign in: Work", account: "work", permissionMode: "default", login: true }]);
  await assert.rejects(c.opCreate({ signIn: true, account: "nope" }), (e) => e.code === "unknown_account");
  ACC.setExtra([{ id: "prov", kind: "api", label: "Prov", terminal: { dir: ".byx/providers/prov", baseUrl: "https://x", getKey: () => "k", models: {} } }]); t.after(() => ACC.setExtra([]));
  await assert.rejects(c.opCreate({ signIn: true, account: "prov" }), /no sign-in of its own/);
  assert.equal((await c.opCreate({ signIn: true })).type, "v2_term_created", "no account: the default one");
  assert.equal(made[made.length - 1].name, "Sign in: Claude");
});

test("protocol: signIn is a known boolean field of v2_term_create", () => {
  assert.equal(checkClient({ type: "v2_term_create", signIn: true, account: "work" }, "ws").ok, true);
  assert.equal(checkClient({ type: "v2_term_create", signIn: "yes" }, "ws").ok, false);
});
