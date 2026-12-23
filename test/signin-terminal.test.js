// Settings › Accounts › Sign in: a sign-in terminal runs the account's CLI's own sign-in command in that account's folder (not a blank chat), per provider, with the device-code
// flow on a Server (the browser is on another machine); nothing is read from it; the bridge starts it from v2_term_create { signIn: true } in the home folder.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const ACC = require("../server/accounts");
const { createTerminals } = require("../server/terminals");
const { createCreate } = require("../src/terminals/bridge/create.ts");
const { checkClient } = require("../src/protocol.ts");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "byx-signin-"));
function mk(t, env = {}, extra = {}) {
  const dir = tmp(), cwd = tmp(), spawned = [];
  const pty = { spawn(file, args, opts) { const h = { file, args, opts, written: [] }; h.p = { pid: 9000 + spawned.length, onData: (cb) => (h.data = cb), onExit: (cb) => (h.exit = cb), resize() {}, kill() { if (h.exit) h.exit({ exitCode: 0 }); }, write: (d) => h.written.push(d) }; spawned.push(h); return h.p; } };
  const m = createTerminals({ pty, screen: () => ({ write() {}, resize() {}, dispose() {}, lines: () => ["Paste code here if prompted >"] }), claudeBin: "C:\\fake\\claude.exe", codexBin: "C:\\fake\\codex.cmd", copilotBin: "C:\\fake\\copilot.cmd",
    dataDir: path.join(dir, "terms"), hookScript: "C:\\x\\terminal-hook.js", nodeBin: "C:\\node\\node.exe", pollMs: 1000000, env: { PATH: "x", USERPROFILE: dir, HOME: dir, ...env }, log() {}, sharedArgs: () => ["--shared-flag"], refreshModels() {}, ...extra });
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

// ---- after the sign-in: a clean login turns the same chat into a normal chat on that account; anything else leaves the sign-in terminal as it is
const tick = () => new Promise((r) => setTimeout(r, 20));

test("after a clean login the same chat goes on as a normal chat: the CLI in that account's folder, named after the account, signedInAt kept", async (t) => {
  const own = path.join(tmp(), "claude-side");
  ACC.configure("side:Side:" + own); t.after(() => ACC.configure(""));
  const asked = [];
  const { m, cwd, spawned, dir } = mk(t, { BYX_PROFILE: "desktop" }, { loginReady: (a) => { asked.push(a); return true; } });
  const term = m.create({ cwd, name: "Sign in: Side", account: "side", login: true });
  const seen = []; term.subs.add((msg) => seen.push(msg.type));
  spawned[0].exit({ exitCode: 0 }); await tick();
  assert.deepEqual(asked, ["side"]);
  assert.equal(spawned.length, 2, "started again as a chat");
  assert.notDeepEqual(spawned[1].args.slice(0, 2), ["auth", "login"]); assert.ok(spawned[1].args.includes("--settings"), "a normal chat launch");
  assert.equal(spawned[1].opts.env.CLAUDE_CONFIG_DIR, path.resolve(own), "in that account's folder");
  const i = m.info(term);
  assert.equal(i.source, "ui"); assert.equal(i.name, "Side"); assert.equal(i.live, true); assert.equal(typeof i.signedInAt, "number");
  assert.ok(seen.includes("exit") && seen.includes("state"), "the open views hear it");
  let row = null;      // the state file is written a moment later (session-store.ts)
  for (let k = 0; k < 100 && !(row && row.signedInAt); k++) { await tick(); try { row = JSON.parse(fs.readFileSync(path.join(dir, "terms", "terminals.json"), "utf8")).terminals.find((r) => r.id === term.id); } catch { row = null; } }
  assert.ok(row && row.signedInAt && row.source === "ui" && row.name === "Side", "kept across a restart");
  spawned[1].exit({ exitCode: 0 }); await tick();
  assert.equal(spawned.length, 2, "a normal chat that ends is not started again");
});

test("a sign-in that did not finish, the same login as another account, or a stopped sign-in: no chat is started", async (t) => {
  ACC.configure("");
  const no = mk(t, {}, { loginReady: () => false });
  const a = no.m.create({ cwd: no.cwd, name: "s", account: "default", login: true });
  no.spawned[0].exit({ exitCode: 1 }); await tick();
  assert.equal(no.spawned.length, 1); assert.equal(no.m.info(a).source, "login"); assert.equal(no.m.info(a).signedInAt, undefined);
  let asked = 0; const st = mk(t, {}, { loginReady: () => { asked++; return true; } });
  const b = st.m.create({ cwd: st.cwd, name: "s", account: "default", login: true });
  st.m.kill(b.id); await tick();
  assert.equal(asked, 0, "stopped by the person: left alone"); assert.equal(st.spawned.length, 1);
  const thr = mk(t, {}, { loginReady: () => { throw new Error("unreadable"); } });
  const c = thr.m.create({ cwd: thr.cwd, name: "s", account: "default", login: true });
  thr.spawned[0].exit({ exitCode: 0 }); await tick();
  assert.equal(thr.spawned.length, 1); assert.equal(thr.m.info(c).source, "login");
});

test("a clean login reads the account's model list again and tells the host; a failed or stopped sign-in leaves one log line and no more", async (t) => {
  ACC.configure(""); t.after(() => ACC.configure(""));
  const lists = [], told = [], lines = [];
  const ok = mk(t, {}, { loginReady: () => true, refreshModels: (a) => lists.push(a), log: (s) => lines.push(s) });
  ok.m.setSignedIn((a) => told.push(a));
  ok.m.create({ cwd: ok.cwd, name: "s", account: "default", login: true });
  ok.spawned[0].exit({ exitCode: 0 }); await tick();
  assert.deepEqual(lists, ["default"]); assert.deepEqual(told, ["default"]);
  assert.equal(lines.filter((l) => /sign-in for default/.test(l)).length, 0, "a sign-in that worked is not reported as failed");
  const noLines = [], noLists = [];
  const no = mk(t, {}, { loginReady: () => false, refreshModels: (a) => noLists.push(a), log: (s) => noLines.push(s) });
  const a = no.m.create({ cwd: no.cwd, name: "s", account: "default", login: true });
  no.spawned[0].exit({ exitCode: 1 }); await tick();
  assert.deepEqual(noLines.filter((l) => /sign-in/.test(l)), ["terminal " + a.id + ": the sign-in for default ended without a login it can use (not signed in, or the same login as another account)"]);
  assert.deepEqual(noLists, [], "no login: nothing is read");
  const stLines = [];
  const st = mk(t, {}, { loginReady: () => true, log: (s) => stLines.push(s) });
  const b = st.m.create({ cwd: st.cwd, name: "s", account: "default", login: true });
  st.m.kill(b.id); await tick();
  assert.deepEqual(stLines.filter((l) => /sign-in/.test(l)), ["terminal " + b.id + ": the sign-in for default was stopped before it finished"]);
});

test("Resume on an ended sign-in chat whose account has no usable login runs the sign-in again in the same chat", async (t) => {
  ACC.configure(""); t.after(() => ACC.configure(""));
  const { m, cwd, spawned } = mk(t, {}, { loginReady: () => false });
  const a = m.create({ cwd, name: "Sign in: Claude", account: "default", login: true });
  spawned[0].exit({ exitCode: 1 }); await tick();
  m.resume(a.id);
  assert.equal(spawned.length, 2); assert.deepEqual(spawned[1].args, ["auth", "login"]); assert.equal(m.list().length, 1, "the same chat, not another");
  assert.equal(m.info(a).source, "login"); assert.equal(m.info(a).live, true);
});

test("a chat's first session start reads its account's model list again, once", (t) => {
  ACC.configure(""); t.after(() => ACC.configure(""));
  const lists = [];
  const { m, cwd } = mk(t, {}, { refreshModels: (a) => lists.push(a) });
  const a = m.create({ cwd, name: "chat", account: "default" });
  const ev = (o) => fs.appendFileSync(a.eventsFile, JSON.stringify(o) + "\n");
  ev({ hook_event_name: "SessionStart", t: Date.now() }); m._poll();
  assert.deepEqual(lists, ["default"]);
  ev({ hook_event_name: "SessionStart", t: Date.now() }); m._poll();
  assert.deepEqual(lists, ["default"], "once per start");
});

test("the default check reads only which login each folder holds: a new login starts the chat, the same login as another account does not", async (t) => {
  const fa = tmp(), fb = tmp(), oauth = (acc, email) => JSON.stringify({ oauthAccount: { accountUuid: acc, emailAddress: email, organizationUuid: "org-1" } });
  ACC.configure("work:Work:" + fa + ",play:Play:" + fb); t.after(() => { ACC.configure(""); fs.rmSync(fa, { recursive: true, force: true }); fs.rmSync(fb, { recursive: true, force: true }); });
  fs.writeFileSync(path.join(fa, ".claude.json"), oauth("acc-1", "a@example.com"));
  fs.writeFileSync(path.join(fb, ".claude.json"), oauth("acc-1", "a@example.com"));
  const dup = mk(t, { BYX_PROFILE: "desktop" });
  const x = dup.m.create({ cwd: dup.cwd, name: "Sign in: Play", account: "play", login: true });
  dup.spawned[0].exit({ exitCode: 0 }); await tick();
  assert.equal(dup.spawned.length, 1, "the same login as Work: the warning stays, no chat"); assert.equal(dup.m.info(x).source, "login");
  fs.writeFileSync(path.join(fb, ".claude.json"), oauth("acc-2222", "b@example.com"));
  const ok = mk(t, { BYX_PROFILE: "desktop" });
  const y = ok.m.create({ cwd: ok.cwd, name: "Sign in: Play", account: "play", login: true });
  ok.spawned[0].exit({ exitCode: 0 }); await tick();
  assert.equal(ok.spawned.length, 2); assert.equal(ok.m.info(y).name, "Play");
  fs.rmSync(path.join(fb, ".claude.json"));
  const off = mk(t, { BYX_PROFILE: "desktop" });
  const z = off.m.create({ cwd: off.cwd, name: "Sign in: Play", account: "play", login: true });
  off.spawned[0].exit({ exitCode: 0 }); await tick();
  assert.equal(off.spawned.length, 1, "not signed in: no chat"); assert.equal(off.m.info(z).source, "login");
});

// ---- sign-in chats that ended under an older build (no signedInAt, source "login", nothing running) on a folder that does hold a login
function oldRow(dataDir, cwd, extra = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  const row = { id: "t7", name: "Sign in: Side", cwd, sid: "11111111-2222-4333-8444-555555555555", model: "", permissionMode: "default", account: "side", source: "login", createdAt: Date.now() - 3600000, turns: 0, lastActiveAt: null, pid: null, ...extra };
  fs.writeFileSync(path.join(dataDir, "terminals.json"), JSON.stringify({ v: 1, terminals: [row] }));
}

test("an old ended sign-in chat on a good login is turned into a chat at engine start (not started), and Resume / Start chat starts it fresh in that folder", async (t) => {
  const side = tmp(), base = tmp(), cwd = tmp();
  fs.writeFileSync(path.join(side, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "acc-side", emailAddress: "side@example.com", organizationUuid: "org-1" } }));
  ACC.configure("side:Side:" + side); t.after(() => { ACC.configure(""); for (const d of [side, base, cwd]) fs.rmSync(d, { recursive: true, force: true }); });
  oldRow(path.join(base, "terms"), cwd);
  const { m, spawned } = mk(t, { BYX_PROFILE: "desktop" }, { dataDir: path.join(base, "terms") });
  const i = m.info(m.get("t7"));
  assert.equal(i.source, "ui", "no longer a sign-in chat: nothing asks to sign in again"); assert.equal(i.name, "Side"); assert.equal(typeof i.signedInAt, "number");
  assert.equal(i.live, false); assert.equal(spawned.length, 0, "a restart starts nothing by itself");
  m.resume("t7");
  assert.equal(spawned.length, 1); assert.notDeepEqual(spawned[0].args.slice(0, 2), ["auth", "login"]);
  assert.ok(!spawned[0].args.includes("--resume"), "no turn yet: a new conversation, not a resume of one that does not exist");
  assert.equal(spawned[0].opts.env.CLAUDE_CONFIG_DIR, path.resolve(side));
});

test("an old ended sign-in chat whose folder holds no login stays a sign-in chat; Resume runs the sign-in again", async (t) => {
  const side = tmp(), base = tmp(), cwd = tmp();
  ACC.configure("side:Side:" + side); t.after(() => { ACC.configure(""); for (const d of [side, base, cwd]) fs.rmSync(d, { recursive: true, force: true }); });
  oldRow(path.join(base, "terms"), cwd);
  const { m, spawned } = mk(t, { BYX_PROFILE: "desktop" }, { dataDir: path.join(base, "terms") });
  assert.equal(m.info(m.get("t7")).source, "login");
  m.resume("t7"); assert.deepEqual(spawned[0].args, ["auth", "login"]);
});

test("a sign-in chat that ended on a good login but was missed is turned into a chat by Resume (the page's Start chat), and started", async (t) => {
  const side = tmp(), base = tmp(), cwd = tmp();
  ACC.configure("side:Side:" + side); t.after(() => { ACC.configure(""); for (const d of [side, base, cwd]) fs.rmSync(d, { recursive: true, force: true }); });
  oldRow(path.join(base, "terms"), cwd);
  const { m, spawned } = mk(t, { BYX_PROFILE: "desktop" }, { dataDir: path.join(base, "terms") });
  assert.equal(m.info(m.get("t7")).source, "login");
  fs.writeFileSync(path.join(side, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "acc-side", emailAddress: "side@example.com", organizationUuid: "org-1" } }));      // signed in since
  m.resume("t7");
  const i = m.info(m.get("t7"));
  assert.equal(i.source, "ui"); assert.equal(i.name, "Side"); assert.equal(i.live, true); assert.notDeepEqual(spawned[0].args.slice(0, 2), ["auth", "login"]);
});

test("\"not signed in\" is not shown on a chat whose account folder holds a login (a stale screen or failed turn); it is when the folder has none", (t) => {
  const side = tmp(), empty = tmp(), cwd = tmp();
  fs.writeFileSync(path.join(side, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "acc-side", emailAddress: "side@example.com", organizationUuid: "org-1" } }));
  ACC.configure("side:Side:" + side + ",bare:Bare:" + empty); t.after(() => { ACC.configure(""); for (const d of [side, empty, cwd]) fs.rmSync(d, { recursive: true, force: true }); });
  const { m } = mk(t, { BYX_PROFILE: "desktop" });
  const a = m.create({ cwd, name: "a", account: "side" }), b = m.create({ cwd, name: "b", account: "bare" });
  a.needsLogin = true; b.needsLogin = true;
  assert.equal(m.info(a).needsLogin, false, "the folder holds a login"); assert.equal(m.info(b).needsLogin, true, "no login in the folder: still shown");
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

test("bridge: Sign in on an account whose sign-in terminal is still running opens that one; a chat on the account is not a sign-in", async (t) => {
  ACC.configure("work:Work:" + path.join(os.tmpdir(), "byx-signin-work")); t.after(() => ACC.configure(""));
  const made = [], rows = [];
  const terms = { create: (c) => { made.push(c); const r = { id: "t" + made.length, source: "login", live: true, account: c.account }; rows.push(r); return r; }, list: () => rows, remove() {} };
  const { c } = bridge(t, { terms });
  const first = await c.opCreate({ signIn: true, account: "work" }), again = await c.opCreate({ signIn: true, account: "work" });
  assert.equal(made.length, 1, "one terminal"); assert.equal(again.type, "v2_term_created"); assert.equal(again.terminal.id, first.terminal.id);
  await c.opCreate({ signIn: true });
  assert.equal(made.length, 2, "another account has its own");
  rows[0].live = false;
  assert.equal((await c.opCreate({ signIn: true, account: "work" })).terminal.id, "t3", "the old one ended: a new sign-in");
  rows[2].source = "ui";      // signed in and going on as a chat
  assert.equal((await c.opCreate({ signIn: true, account: "work" })).terminal.id, "t4", "a chat on the account is not a sign-in");
});

test("bridge: Sign in on an account whose sign-in chat has ended runs the sign-in again in that chat (the latest one), and makes no other", async (t) => {
  ACC.configure("work:Work:" + path.join(os.tmpdir(), "byx-signin-work")); t.after(() => ACC.configure(""));
  const made = [], resumed = [];
  const rows = [{ id: "old", source: "login", live: false, account: "work", lastActiveAt: 10 }, { id: "new", source: "login", live: false, account: "work", lastActiveAt: 20 }, { id: "chat", source: "ui", live: false, account: "work", lastActiveAt: 30 }, { id: "other", source: "login", live: false, account: "default", lastActiveAt: 40 }];
  const terms = { create: (c) => { made.push(c); const r = { id: "t" + made.length, source: "login", live: true, account: c.account }; rows.push(r); return r; }, resume: (id, o) => { resumed.push([id, o]); const r = rows.find((x) => x.id === id); r.live = true; return r; }, list: () => rows, remove() {} };
  const { c } = bridge(t, { terms });
  const r = await c.opCreate({ signIn: true, account: "work" });
  assert.equal(r.type, "v2_term_created"); assert.equal(r.terminal.id, "new");
  assert.deepEqual(resumed, [["new", { signIn: true }]]); assert.equal(made.length, 0, "no new chat");
  assert.equal((await c.opCreate({ signIn: true, account: "work" })).terminal.id, "new", "and while it runs, that one is opened"); assert.equal(resumed.length, 1);
  ACC.configure("work:Work:" + path.join(os.tmpdir(), "byx-signin-work") + ",side:Side:" + path.join(os.tmpdir(), "byx-signin-side"));
  assert.equal((await c.opCreate({ signIn: true, account: "side" })).terminal.id, "t1", "an account with no sign-in chat gets one"); assert.equal(made.length, 1);
});

test("one sign-in terminal per account: Resume on an ended one while another runs gives the running one back and starts nothing", async (t) => {
  ACC.configure(""); t.after(() => ACC.configure(""));
  const { m, cwd, spawned } = mk(t, {}, { loginReady: () => false });
  const a = m.create({ cwd, name: "Sign in: Claude", account: "default", login: true });
  spawned[0].exit({ exitCode: 1 }); await tick();
  const b = m.create({ cwd, name: "Sign in: Claude", account: "default", login: true });
  assert.equal(spawned.length, 2);
  assert.equal(m.resume(a.id).id, b.id, "the one that runs"); assert.equal(spawned.length, 2, "no second sign-in"); assert.equal(m.info(a).live, false);
  assert.equal(m.list().filter((x) => x.source === "login" && x.live).length, 1);
  spawned[1].exit({ exitCode: 1 }); await tick();
  assert.equal(m.resume(a.id).id, a.id); assert.equal(spawned.length, 3, "none runs any more: its own sign-in again"); assert.deepEqual(spawned[2].args, ["auth", "login"]);
});

test("Sign in pressed for an account (resume with signIn) runs the sign-in again even when the folder holds a login by now; a plain Resume starts the chat", async (t) => {
  ACC.configure(""); t.after(() => ACC.configure(""));
  let ready = false;
  const { m, cwd, spawned } = mk(t, {}, { loginReady: () => ready });
  const a = m.create({ cwd, name: "Sign in: Claude", account: "default", login: true });
  spawned[0].exit({ exitCode: 1 }); await tick();
  ready = true;      // signed in somewhere else since
  m.resume(a.id, { signIn: true });
  assert.deepEqual(spawned[1].args, ["auth", "login"]); assert.equal(m.info(a).source, "login");
});

test("the open pages are told of every sign-in that ended: one that came to nothing and one stopped by hand too", async (t) => {
  ACC.configure(""); t.after(() => ACC.configure(""));
  const told = [];
  const no = mk(t, {}, { loginReady: () => false }); no.m.setSignedIn((a) => told.push("no:" + a));
  no.m.create({ cwd: no.cwd, name: "s", account: "default", login: true });
  no.spawned[0].exit({ exitCode: 1 }); await tick();
  assert.deepEqual(told, ["no:default"], "not signed in, or the same login as another account: the rows and warnings follow");
  const st = mk(t, {}, { loginReady: () => true }); st.m.setSignedIn((a) => told.push("stop:" + a));
  const b = st.m.create({ cwd: st.cwd, name: "s", account: "default", login: true });
  st.m.kill(b.id); await tick();
  assert.deepEqual(told, ["no:default", "stop:default"]);
  const chat = mk(t, {}, {}); chat.m.setSignedIn((a) => told.push("chat:" + a));
  chat.m.create({ cwd: chat.cwd, name: "c", account: "default" }); chat.spawned[0].exit({ exitCode: 0 }); await tick();
  assert.equal(told.length, 2, "a normal chat that ends is no news about a login");
});

test("the model list at a chat start and at a sign-in, by default: a start goes through the list's own check, a sign-in reads at once, a bundled list counts as none", async (t) => {
  ACC.configure(""); t.after(() => ACC.configure(""));
  const LISTS = require("../v2/model-lists");
  const calls = []; let now = { source: "builtin" };
  LISTS.use({ peek: () => now, start: (a) => { calls.push(["start", a]); }, refresh: (a, v) => { calls.push(["refresh", a, v]); return Promise.resolve(now); }, get: (a) => { calls.push(["get", a]); return now; }, forResume: () => now });
  t.after(() => LISTS.use(null));
  const start = (extra = {}) => {
    const x = mk(t, {}, { refreshModels: undefined, ...extra }), a = x.m.create({ cwd: x.cwd, name: "chat", account: "default" });
    fs.appendFileSync(a.eventsFile, JSON.stringify({ hook_event_name: "SessionStart", t: Date.now() }) + "\n"); x.m._poll();
  };
  start(); assert.deepEqual(calls, [["start", "default"]], "never a direct read: a list that cannot be read is not read at every chat start");
  calls.length = 0; now = { source: "tool", bundled: true }; start(); assert.deepEqual(calls, [["start", "default"]], "a bundled list is asked for again");
  calls.length = 0; now = { source: "tool" }; start(); assert.deepEqual(calls, [], "a full list is left alone");
  now = { source: "settings" }; start(); assert.deepEqual(calls, []);
  now = { source: "tool", bundled: true };      // Codex after its sign-in: the bundled list it had before
  const s = mk(t, {}, { refreshModels: undefined, loginReady: () => true });
  const term = s.m.create({ cwd: s.cwd, name: "s", account: "default", login: true });
  s.spawned[0].exit({ exitCode: 0 }); await tick();
  assert.deepEqual(calls, [["refresh", "default", null]], "read at once, and the CLI is not run for its version");
  calls.length = 0; fs.appendFileSync(term.eventsFile, JSON.stringify({ hook_event_name: "SessionStart", t: Date.now() }) + "\n"); s.m._poll();
  assert.deepEqual(calls, [["refresh", "default", null]], "the first session of the chat it turned into reads once more: Claude Code has written its catalogue by then");
});

test("protocol: signIn is a known boolean field of v2_term_create", () => {
  assert.equal(checkClient({ type: "v2_term_create", signIn: true, account: "work" }, "ws").ok, true);
  assert.equal(checkClient({ type: "v2_term_create", signIn: "yes" }, "ws").ok, false);
});
