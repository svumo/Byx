// OpenAI Codex CLI in a terminal: launch flags, environment, per-account CODEX_HOME, finding the session file Codex creates, resume, readiness, sign-in detection, usage totals.
// No Codex login was available: the launch flags were checked against \`codex --help\` of codex-cli 0.171, the rest against hand-made rollout lines (see test/codex-transcript.test.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { createTerminals, codexReady, codexStats, codexEnv, findCodex } = require("../server/terminals");
const CS = require("../server/codex-session");
const ACC = require("../server/accounts");
const OPS = require("../v2/term-ops");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "cdx-t-"));
const rm = (...d) => { for (const x of d) fs.rmSync(x, { recursive: true, force: true }); };
function fakePty() { const spawned = []; return { spawned, spawn(file, args, opts) { const h = { file, args, opts, wrote: [] }; h.p = { pid: 6000 + spawned.length, onData() {}, onExit() {}, resize() {}, kill() {}, write(d) { h.wrote.push(d); } }; spawned.push(h); return h.p; } }; }
const rows = { v: [] };
const fakeScreen = () => ({ write() {}, resize() {}, dispose() {}, lines: () => rows.v });
const mk = (dir, env, pty) => createTerminals({ allowBypass: true, pty, screen: fakeScreen, claudeBin: "C:\\fake\\claude.exe", codexBin: "C:\\fake\\codex.cmd", dataDir: path.join(dir, "terms"), hookScript: "C:\\x\\terminal-hook.js", nodeBin: "C:\\node\\node.exe", pollMs: 1000000, env: { PATH: "x", USERPROFILE: dir, ...env } });
const fixture = (n) => fs.readFileSync(path.join(__dirname, "fixtures", "codex-term", n), "utf8").split(/\r?\n/);
const UUID = "5973b6c0-94b8-487b-a530-2aeb6098ae0e", UUID2 = "0a1b2c3d-1111-4222-8333-444455556666";
const L = (type, payload) => JSON.stringify({ timestamp: new Date().toISOString(), type, payload }) + "\n";
const rollout = (home, sid, cwd, lines = "") => {
  const d = path.join(home, "sessions", "2026", "11", "22"); fs.mkdirSync(d, { recursive: true });
  const f = path.join(d, "rollout-2026-11-22T10-00-00-" + sid + ".jsonl");
  fs.writeFileSync(f, L("session_meta", { id: sid, cwd, cli_version: "0.171.0" }) + lines); return f;
};

test("codex launch: its own binary, no session id flag, update prompt off, workspace-write + ask on request, the images folder, CODEX_HOME, host OpenAI/Codex variables not passed on", () => {
  const dir = tmp(), cwd = tmp(), pty = fakePty();
  const m = mk(dir, { OPENAI_API_KEY: "sk-x", OPENAI_BASE_URL: "http://x", CODEX_API_KEY: "k", KEEP_ME: "1" }, pty);
  const t = m.create({ cwd, name: "c", account: "codex", model: "auto" });
  const h = pty.spawned[0], a = h.args, at = (f) => a.slice(a.indexOf(f), a.indexOf(f) + 2);
  assert.equal(h.file, "C:\\fake\\codex.cmd"); assert.notEqual(a[0], "resume");
  assert.deepEqual(at("-c"), ["-c", "check_for_update_on_startup=false"]); assert.ok(a.includes("--no-daemon"));
  assert.deepEqual(at("--sandbox"), ["--sandbox", "workspace-write"]); assert.deepEqual(at("--ask-for-approval"), ["--ask-for-approval", "on-request"]);
  assert.ok(!a.includes("--model"), "auto = whatever the person's own Codex config says"); assert.ok(!a.includes("--add-dir"), "no extra folder: Codex refuses to start with --add-dir when its sandbox ends up read-only (an untrusted folder)");
  assert.ok(!a.includes("--settings") && !a.includes("--permission-mode") && !a.includes("--session-id") && !a.includes("--mcp-config"), "no Claude flags, no live browser");
  assert.equal(h.opts.env.CODEX_HOME, path.join(dir, ".codex")); assert.equal(h.opts.env.OPENAI_API_KEY, undefined); assert.equal(h.opts.env.OPENAI_BASE_URL, undefined); assert.equal(h.opts.env.CODEX_API_KEY, undefined); assert.equal(h.opts.env.KEEP_ME, "1");
  assert.equal(h.opts.env.CLAUDE_CONFIG_DIR, undefined); assert.equal(h.opts.cwd, cwd);
  assert.equal(t.status, "starting"); assert.equal(t.account, "codex");
  rm(dir, cwd);
});

test("codex launch: model is a flag; plan = read-only, bypass = no sandbox and no questions; acceptEdits is not a Codex mode", () => {
  const dir = tmp(), cwd = tmp(), pty = fakePty(), m = mk(dir, {}, pty);
  m.create({ cwd, name: "p", account: "codex", model: "gpt-5-codex", permissionMode: "plan" });
  let a = pty.spawned[0].args;
  assert.deepEqual(a.slice(a.indexOf("--model"), a.indexOf("--model") + 2), ["--model", "gpt-5-codex"]);
  assert.deepEqual(a.slice(a.indexOf("--sandbox"), a.indexOf("--sandbox") + 4), ["--sandbox", "read-only", "--ask-for-approval", "on-request"]); assert.ok(!a.includes("--add-dir"));
  m.create({ cwd, name: "b", account: "codex", permissionMode: "bypassPermissions" });
  a = pty.spawned[1].args; assert.ok(a.includes("--dangerously-bypass-approvals-and-sandbox")); assert.ok(!a.includes("--sandbox") && !a.includes("--ask-for-approval"));
  const off = mk(dir, {}, pty); off.create({ cwd, name: "n", account: "codex", permissionMode: "default" });
  assert.equal(OPS.checkMode("acceptEdits", true, "codex").ok, false);
  rm(dir, cwd);
});

test("codex launch: a CODEX_HOME already set for the Byx process is the built-in Codex login's folder (the person's own choice), still the only place Codex reads from", () => {
  const dir = tmp(), cwd = tmp(), pty = fakePty(), m = mk(dir, { CODEX_HOME: path.join(dir, "mine"), OPENAI_API_KEY: "sk-x" }, pty);
  m.create({ cwd, name: "c", account: "codex" });
  assert.equal(pty.spawned[0].opts.env.CODEX_HOME, path.join(dir, "mine")); assert.equal(pty.spawned[0].opts.env.OPENAI_API_KEY, undefined);
  rm(dir, cwd);
});

test("codex accounts: a login of their own listed with a folder gets that CODEX_HOME; an unlisted account is refused", () => {
  const dir = tmp(), cwd = tmp(), pty = fakePty(), home2 = path.join(dir, "cx-second");
  ACC.configure("codex=cx2:Codex two:" + home2); try {
    const m = mk(dir, {}, pty); m.create({ cwd, name: "two", account: "cx2" });
    assert.equal(pty.spawned[0].opts.env.CODEX_HOME, path.resolve(home2));
    assert.throws(() => m.create({ cwd, account: "cx3" }), /unknown account/);
  } finally { ACC.configure(""); rm(dir, cwd); }
});

test("codex: the program is not found -> a plain error; findCodex honours BYX_CODEX_BIN and PATH", () => {
  const dir = tmp(), cwd = tmp(), bin = path.join(dir, process.platform === "win32" ? "codex.exe" : "codex"); fs.writeFileSync(bin, "");
  const m = createTerminals({ pty: fakePty(), claudeBin: "C:\\fake\\claude.exe", dataDir: path.join(dir, "terms"), env: { PATH: "nowhere", USERPROFILE: dir } });
  assert.deepEqual(m.available("codex"), { ok: false, error: "codex executable not found (npm i -g @openai/codex, or set BYX_CODEX_BIN)" });
  assert.equal(findCodex({ BYX_CODEX_BIN: bin, PATH: "" }), bin); assert.equal(findCodex({ PATH: dir }), bin); assert.equal(findCodex({ PATH: "nowhere" }), null);
  rm(dir, cwd);
});

test("codex: the session file is found after the first message (right folder, not another terminal's), its events drive the terminal, the session id is kept", () => {
  const dir = tmp(), cwd = tmp(), other = tmp(), pty = fakePty(), m = mk(dir, {}, pty), home = path.join(dir, ".codex");
  const t = m.create({ cwd, name: "c", account: "codex" }), first = t.sid;
  m._poll(); assert.equal(t.transcript, null, "nothing written yet");
  rollout(home, UUID2, other, L("event_msg", { type: "task_started", turn_id: "x" }));       // another folder's conversation: not ours
  t._cdxNext = 0; t.cdx.nextLook = 0; m._poll(); assert.equal(t.transcript, null); assert.equal(t.sid, first);
  const f = rollout(home, UUID, cwd, L("turn_context", { model: "gpt-5-codex", approval_policy: "on-request", sandbox_policy: { type: "workspace-write" } }) + L("event_msg", { type: "task_started", turn_id: "t1" }));
  t.cdx.nextLook = 0; m._poll();
  assert.equal(t.transcript, f); assert.equal(t.sid, UUID, "Codex picks the id: the terminal keeps the real one"); assert.equal(t.status, "busy");
  const ev = fs.readFileSync(t.eventsFile, "utf8").trim().split("\n").map((l) => JSON.parse(l).hook_event_name); assert.deepEqual(ev, ["SessionStart", "ModeChange", "ModelRunning", "UserPromptSubmit"]);
  fs.appendFileSync(f, L("event_msg", { type: "task_complete", turn_id: "t1", last_agent_message: "done" })); m._poll();
  assert.equal(t.status, "idle"); assert.equal(t.lastText, "done"); assert.equal(t.turns, 1);
  const t2 = m.create({ cwd, name: "d", account: "codex" }); t2.cdx.nextLook = 0; m._poll(); assert.equal(t2.transcript, null, "a file another terminal owns is not taken");
  rm(dir, cwd, other);
});

test("codex resume: a conversation whose file exists is resumed by id; one that never got a message starts fresh", () => {
  const dir = tmp(), cwd = tmp(), pty = fakePty(), m = mk(dir, {}, pty), home = path.join(dir, ".codex");
  const t = m.create({ cwd, name: "c", account: "codex", model: "gpt-5-codex" });
  m.kill(t.id); t.p = null; const ghost = t.sid; m.resume(t.id);
  let a = pty.spawned[1].args; assert.notEqual(a[0], "resume", "no file: nothing to resume"); assert.notEqual(t.sid, ghost);
  const f = rollout(home, UUID, cwd); t.sid = UUID; m.kill(t.id); t.p = null; m.resume(t.id);
  a = pty.spawned[2].args; assert.equal(a[0], "resume"); assert.equal(a.at(-1), UUID); assert.deepEqual(a.slice(a.indexOf("--model"), a.indexOf("--model") + 2), ["--model", "gpt-5-codex"]);
  assert.equal(t.transcript, f); assert.equal(CS.findBySid(home, UUID.toUpperCase()), f); assert.equal(CS.findBySid(home, "not-a-uuid"), null);
  assert.equal(pty.spawned[2].opts.env.CODEX_HOME, home);
  rm(dir, cwd);
});

test("codex: Esc stops a turn (Ctrl+C is Copilot's key); bypass mode, model and mode changes restart rather than typing /model", () => {
  const dir = tmp(), cwd = tmp(), pty = fakePty(), m = mk(dir, {}, pty), t = m.create({ cwd, name: "c", account: "codex" });
  m.interrupt(t.id); assert.deepEqual(pty.spawned[0].wrote, ["\x1b"]);
  assert.equal(OPS.modelIsFlag("codex"), true); assert.equal(OPS.modelIsFlag("copilot"), true); assert.equal(OPS.modelIsFlag("default"), false);
  assert.equal(OPS.changeBlocked("model", "stopped", "codex"), ""); assert.match(OPS.changeBlocked("model", "running", "codex"), /Codex is working/); assert.match(OPS.changeBlocked("mode", "needs_you", "codex"), /Codex is waiting/);
  assert.equal(OPS.checkModel("auto", "codex").ok, true); assert.equal(OPS.checkModel("gpt-5-codex", "codex").ok, true); assert.equal(OPS.checkModel("bad model!", "codex").ok, false); assert.equal(OPS.checkModel("sonnet", "codex").ok, true, "Codex decides what it accepts, Byx only checks the shape");
  rm(dir, cwd);
});

test("codexReady: the footer with no running task; not the sign-in screen, not a task in progress; codexEnv strips every OPENAI_* and CODEX_* variable", () => {
  assert.equal(codexReady(fixture("idle.txt")), true); assert.equal(codexReady(fixture("working.txt")), false); assert.equal(codexReady(fixture("signin.txt")), false); assert.equal(codexReady(fixture("approval-exec.txt")), false);
  assert.deepEqual(codexEnv({ OPENAI_API_KEY: "a", openai_org_id: "b", CODEX_HOME: "c", CODEX_API_KEY: "d", PATH: "p", Path: "q", NODE_OPTIONS: "o" }), { PATH: "p", Path: "q", NODE_OPTIONS: "o" });
});

test("codex: the sign-in screen sets needsLogin (and a waiting start fails with the plain sentence); it clears when the screen moves on", async () => {
  const dir = tmp(), cwd = tmp(), pty = fakePty(), m = mk(dir, {}, pty), t = m.create({ cwd, name: "c", account: "codex" });
  rows.v = fixture("signin.txt"); t.lastOutAt = 1; m._poll(); assert.equal(m.info(t).needsLogin, true);
  await assert.rejects(m.waitReady(t, { timeoutMs: 2000 }), (e) => e.code === "not_logged_in" && /codex login/.test(e.message));
  rows.v = fixture("idle.txt"); t.lastOutAt = 2; m._poll(); assert.equal(m.info(t).needsLogin, false); assert.equal(t.status, "idle", "the footer means it is ready for a first message");
  rows.v = []; rm(dir, cwd);
});

test("codexStats: running totals -> what a range of the file used; the last finished reply is the text", () => {
  const dir = tmp(), f = path.join(dir, "r.jsonl"), tc = (i, c, o) => L("event_msg", { type: "token_count", info: { total_token_usage: { input_tokens: i, cached_input_tokens: c, output_tokens: o, total_tokens: i + o } } });
  const a = tc(1000, 600, 50) + L("event_msg", { type: "task_complete", last_agent_message: "one" }), b = tc(2500, 1800, 120) + L("event_msg", { type: "task_complete", last_agent_message: "two" });
  fs.writeFileSync(f, a + b);
  let s = codexStats(f); assert.deepEqual([s.input, s.output, s.cacheRead, s.tokens, s.text], [700, 120, 1800, 820, "two"]);
  s = codexStats(f, Buffer.byteLength(a)); assert.deepEqual([s.input, s.output, s.cacheRead, s.text], [1500 - 1200, 70, 1200, "two"].map((x, i) => (i === 0 ? 300 : x)), "only the second turn");
  assert.deepEqual(codexStats(path.join(dir, "nope.jsonl")), { input: 0, output: 0, cacheWrite: 0, cacheRead: 0, tokens: 0, text: "" });
  rm(dir);
});

test("codex session files: names with a rollout suffix, days newest first, a first line that is not session_meta is no match, a verbatim-path cwd matches", () => {
  const home = tmp(), cwd = "C:\\work\\demo";
  const f = rollout(home, UUID, "\\\\?\\C:\\work\\demo\\");
  assert.deepEqual(CS.readMeta(f), { id: UUID, cwd: "\\\\?\\C:\\work\\demo\\" }); assert.equal(CS.sameDir("\\\\?\\C:\\work\\demo\\", cwd), true); assert.equal(CS.sameDir("C:\\work", cwd), false);
  assert.equal(CS.sameDir("C:\\work\\Demo", cwd), require("../src/platform/index.ts").foldsCase, "letter case is ignored only where the file system ignores it (Windows, macOS)");
  const d = path.join(home, "sessions", "2026", "11", "23"); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, "rollout-2026-11-23T01-00-00-" + UUID2 + "_x1.jsonl"), "{not json}\n");
  assert.deepEqual(CS.recentDays(home, 5).map((x) => path.basename(x)), ["23", "22"]); assert.equal(CS.readMeta(path.join(d, "rollout-2026-11-23T01-00-00-" + UUID2 + "_x1.jsonl")), null);
  assert.equal(CS.discover(home, { since: 0, cwd }).sid, UUID); assert.equal(CS.discover(home, { since: Date.now() + 60000, cwd }), null, "older than the terminal");
  assert.equal(CS.discover(home, { since: 0, cwd, claimed: new Set([f]) }), null);
  rm(home);
});

test("launch: each tool gets its own shared-setup flags, and a failing hook never stops a chat from starting", () => {
  const { createTerminals } = require("../server/terminals");
  const dir = tmp(), cwd = tmp(); const spawned = [];
  const pty = { spawn(file, args, opts) { const h = { file, args, opts }; h.p = { pid: 7000 + spawned.length, onData() {}, onExit() {}, resize() {}, kill() {}, write() {} }; spawned.push(h); return h.p; } };
  const calls = []; let boom = false;
  const m = createTerminals({ allowBypass: true, pty, screen: () => ({ write() {}, resize() {}, dispose() {}, lines: () => [] }), claudeBin: "C:\\fake\\claude.exe", codexBin: "C:\\fake\\codex.cmd", copilotBin: "C:\\fake\\copilot.cmd", dataDir: path.join(dir, "terms"), hookScript: "C:\\x\\terminal-hook.js", nodeBin: "C:\\node\\node.exe", pollMs: 1000000,
    env: { PATH: "x", USERPROFILE: dir }, log() {}, sharedArgs: (c) => { calls.push(c.kind); assert.equal(c.cwd, cwd, "the chat's folder goes along (Project memory links that project)"); if (boom) throw new Error("boom"); return ["--shared-flag", c.kind]; } });
  for (const account of ["codex", "copilot"]) m.create({ cwd, name: account, account });
  assert.deepEqual(calls.slice(0, 2), ["codex", "copilot"]);
  assert.ok(spawned[0].args.join(" ").includes("--shared-flag codex")); assert.ok(spawned[1].args.join(" ").includes("--shared-flag copilot"));
  boom = true; m.create({ cwd, name: "x", account: "codex" });
  assert.equal(spawned.length, 3, "a failing hook still starts the chat");
  rm(dir, cwd);
});

test("a Claude-only model alias is not passed to Copilot or Codex; their own model names still are", () => {
  const { createTerminals } = require("../server/terminals");
  const dir = tmp(), cwd = tmp(); const spawned = [];
  const pty = { spawn(file, args, opts) { const h = { file, args, opts }; h.p = { pid: 8000 + spawned.length, onData() {}, onExit() {}, resize() {}, kill() {}, write() {} }; spawned.push(h); return h.p; } };
  const m = createTerminals({ pty, screen: () => ({ write() {}, resize() {}, dispose() {}, lines: () => [] }), claudeBin: "C:\\fake\\claude.exe", codexBin: "C:\\fake\\codex.cmd", copilotBin: "C:\\fake\\copilot.cmd", dataDir: path.join(dir, "terms"), hookScript: "C:\\x\\terminal-hook.js", nodeBin: "C:\\node\\node.exe", pollMs: 1000000, env: { PATH: "x", USERPROFILE: dir }, log() {} });
  const has = (h) => h.args.includes("--model");
  m.create({ cwd, name: "a", account: "copilot", model: "sonnet" }); assert.equal(has(spawned[0]), false, "copilot: sonnet is Claude's alias");
  m.create({ cwd, name: "b", account: "codex", model: "opus" }); assert.equal(has(spawned[1]), false);
  m.create({ cwd, name: "c", account: "copilot", model: "claude-sonnet-5.5" }); assert.equal(spawned[2].args[spawned[2].args.indexOf("--model") + 1], "claude-sonnet-5.5");
  m.create({ cwd, name: "d", account: "codex", model: "gpt-5-codex" }); assert.equal(spawned[3].args[spawned[3].args.indexOf("--model") + 1], "gpt-5-codex");
  rm(dir, cwd);
});

test("codex: a /model typed before the first message of a run is a pick (the run was started with another --model); the same model, and an Auto chat, are not", () => {
  const names = (model, first) => {
    const dir = tmp(), cwd = tmp(), pty = fakePty(), m = mk(dir, {}, pty), home = path.join(dir, ".codex"), f = rollout(home, UUID, cwd), t = m.create({ cwd, name: "c", account: "codex", model });
    t.sid = UUID; m.kill(t.id); t.p = null; m.resume(t.id); assert.equal(t.transcript, f); m._poll();
    fs.appendFileSync(f, L("turn_context", { model: first, approval_policy: "on-request", sandbox_policy: { type: "workspace-write" } })); m._poll();
    const got = fs.readFileSync(t.eventsFile, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((e) => /^Model/.test(e.hook_event_name)).map((e) => e.hook_event_name + " " + e.model);
    m.stop(); rm(dir, cwd); return got;
  };
  assert.deepEqual(names("gpt-a", "gpt-b"), ["ModelChange gpt-b", "ModelRunning gpt-b"]);
  assert.deepEqual(names("gpt-a", "gpt-a"), ["ModelRunning gpt-a"]);
  assert.deepEqual(names("auto", "gpt-b"), ["ModelRunning gpt-b"]); assert.deepEqual(names("", "gpt-b"), ["ModelRunning gpt-b"]);
  assert.equal(OPS.checkModel("g".repeat(100), "codex").ok, true); assert.equal(OPS.checkModel("g".repeat(101), "codex").ok, false);
});

test("each CLI's adapter answers what is true of that CLI only, and an account becomes a CLI in one place (cliFor)", () => {
  const { cliFor, createAgents } = require("../src/terminals/agents/index.ts");
  const { CLAUDE } = require("../src/terminals/agents/claude.ts"), { CODEX } = require("../src/terminals/agents/codex.ts"), { COPILOT } = require("../src/terminals/agents/copilot.ts");
  assert.equal(cliFor("codex"), CODEX); assert.equal(cliFor("copilot"), COPILOT);
  for (const a of ["", undefined, null, "default", "nobody"]) assert.equal(cliFor(a), CLAUDE, "no account, the default one or an unknown one: Claude Code (" + a + ")");
  const dir = tmp(); ACC.configure("codex=cx2:Codex two:" + path.join(dir, "cx2"));
  try { assert.equal(cliFor("cx2"), CODEX, "a second Codex login"); assert.equal(OPS.kindOf("cx2"), "codex"); } finally { ACC.configure(""); }
  // the tmux lock: Codex picks its session id itself, so its terminal's own id is not what a lock is compared with
  assert.equal(CODEX.lockSid({ sid: UUID }), null); assert.equal(COPILOT.lockSid({ sid: UUID }), UUID); assert.equal(CLAUDE.lockSid({ sid: UUID }), UUID);
  // only Claude Code's input box is read off the screen
  assert.deepEqual([CLAUDE.readsBox, COPILOT.readsBox, CODEX.readsBox], [true, false, false]);
  // modes and models: the chips' rules (v2/term-ops.js) are these
  assert.equal(CLAUDE.modes, null, "every mode"); assert.deepEqual([...CODEX.modes], ["plan", "default", "bypassPermissions"]); assert.deepEqual([...COPILOT.modes], [...OPS.COPILOT_MODES]);
  assert.deepEqual([CLAUDE.modelIsFlag, COPILOT.modelIsFlag, CODEX.modelIsFlag], [false, true, true]);
  for (const m of ["sonnet", "opus[1m]", "default"]) { assert.equal(CODEX.ignoresModel(m), true, m); assert.equal(COPILOT.ignoresModel(m), true, m); assert.equal(CLAUDE.ignoresModel(m), false, m); }
  assert.equal(CODEX.ignoresModel("gpt-5-codex"), false); assert.equal(COPILOT.ignoresModel("claude-sonnet-5.5"), false);
  assert.equal(CLAUDE.modelId("opus[1m]"), "opus"); assert.equal(CODEX.modelId("gpt[1m]"), "gpt[1m]");
  assert.equal(CODEX.refusesModel("gpt-5-codex", false, true), "", "a list that can lack models: only the shape is checked"); assert.equal(CODEX.refusesModel("auto", false, true), "");
  assert.match(CODEX.refusesModel("bad model!", false, true), /is not a model name a Codex terminal accepts/); assert.match(CODEX.refusesModel("gpt-0", false, false), /is not a model a Codex terminal accepts/); assert.equal(CODEX.refusesModel("gpt-0", true, false), "");
  assert.equal(COPILOT.refusesModel("gpt-6", true, true), ""); assert.match(COPILOT.refusesModel("gpt-6", false, true), /is not a model a Copilot terminal offers/);
  assert.equal(CLAUDE.refusesModel("haiku", false, false), "", "an alias is always taken"); assert.equal(CLAUDE.refusesModel("claude-x-1", false, true), ""); assert.match(CLAUDE.refusesModel("claude-x-1", false, false), /is not a model a Claude terminal accepts/); assert.match(CLAUDE.refusesModel("gpt-5", true, true), /Claude terminal/);
  assert.deepEqual([CLAUDE.name, COPILOT.name, CODEX.name], ["Claude", "Copilot", "Codex"]); assert.deepEqual([CLAUDE.product, COPILOT.product, CODEX.product], ["Claude", "GitHub Copilot", "OpenAI Codex"]);
  // each has the reader of its own session file
  const r = CODEX.reader({}); const said = L("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "hello there" }] }); r.push(L("session_meta", { id: UUID, cwd: "/w" }) + said);
  assert.ok(JSON.stringify(r.items()).includes("hello there"), "Codex's rollout lines are read by Codex's reader");
  assert.equal(JSON.stringify(CLAUDE.reader({}).push(said)).includes("hello there"), false, "and not by Claude Code's");
  // a core's adapters carry the same answers, and only Claude Code's knows where a session file is without its events
  const A = createAgents({ nodeBin: "node", hookScript: "h", permScript: "p", permHook: false, permDir: () => "d", modes: () => [], allowBypass: () => false, accountEnv: () => ({}), browser: null, home: () => dir, log() {}, fail: (m) => new Error(m), imagesDir: path.join(dir, "img"), bin: () => "codex" });
  assert.equal(A.of("codex").kind, "codex"); assert.equal(A.of("codex").lockSid({ sid: UUID }), null); assert.equal(A.of("copilot").interruptKey, "\x03"); assert.equal(A.of("").readsBox, true);
  assert.equal(A.of("codex").sessionFile, undefined); assert.equal(A.of("copilot").sessionFile, undefined);
  const cwd = path.join(dir, "my proj"), t = { sid: UUID, cwd }, slug = cwd.replace(/[^A-Za-z0-9]/g, "-"), own = path.join(dir, "acct");
  assert.equal(A.of("").sessionFile(t, null), null, "no file yet");
  for (const base of [path.join(dir, ".claude"), own]) { fs.mkdirSync(path.join(base, "projects", slug), { recursive: true }); fs.writeFileSync(path.join(base, "projects", slug, UUID + ".jsonl"), ""); }
  assert.equal(A.of("").sessionFile(t, null), path.join(dir, ".claude", "projects", slug, UUID + ".jsonl"), "the default login: the home folder's .claude");
  assert.equal(A.of("").sessionFile(t, own), path.join(own, "projects", slug, UUID + ".jsonl"), "an account's own folder");
  assert.equal(A.of("").sessionFile({ sid: "not-a-uuid", cwd }, own), null);
  rm(dir);
});

test("codex: ready only once the screen has been still, and a sign-in screen that follows un-starts the terminal; each change is told once", () => {
  const dir = tmp(), cwd = tmp(), pty = fakePty(), m = mk(dir, {}, pty), t = m.create({ cwd, name: "c", account: "codex" }), told = [];
  m.attach(t.id, (msg) => { if (msg.type === "state") told.push([msg.info.status, msg.info.needsLogin]); });
  rows.v = fixture("idle.txt"); t.lastOutAt = Date.now(); m._poll(); assert.equal(t.status, "starting", "the footer is up but output just came: the sign-in screen may follow the splash");
  t.lastOutAt = Date.now() - 2000; m._poll(); assert.equal(t.status, "idle"); assert.equal(t.sessionStarted, true);
  m._poll(); assert.deepEqual(told, [["idle", false]], "told once");
  rows.v = fixture("signin.txt"); t.lastOutAt = Date.now() - 1900; m._poll();
  assert.deepEqual([t.status, t.sessionStarted, t.needsLogin], ["starting", false, true], "no session file yet: it had not started after all");
  m._poll(); assert.equal(told.length, 2, "told once"); assert.equal(told[1][0], "starting");
  rows.v = []; m.stop(); rm(dir, cwd);
});

test("codex: a chat that has its session file stays started when the sign-in screen shows (only a chat with none had not started after all)", () => {
  const dir = tmp(), cwd = tmp(), pty = fakePty(), m = mk(dir, {}, pty), home = path.join(dir, ".codex"), t = m.create({ cwd, name: "c", account: "codex" });
  rollout(home, UUID, cwd); t.cdx.nextLook = 0; m._poll(); assert.equal(t.sid, UUID, "the session file is found");
  rows.v = fixture("idle.txt"); t.lastOutAt = Date.now() - 2000; m._poll(); assert.equal(t.status, "idle");
  rows.v = fixture("signin.txt"); t.lastOutAt = Date.now() - 1900; m._poll();
  assert.deepEqual([t.status, t.sessionStarted, t.needsLogin], ["idle", true, true]);
  rows.v = []; m.stop(); rm(dir, cwd);
});

test("status machine: what an adapter read off the screen changes only what it should (ready never ends a turn, a sign-in screen never un-starts a working chat)", () => {
  const { createStatus } = require("../src/terminals/status.ts");
  const told = [], S = createStatus({ get: () => null, agentOf: () => null, notify: (t, m) => told.push(m.type), info: () => ({}), persist() {}, log() {} });
  const T = (o) => ({ status: "starting", sessionStarted: false, needsLogin: false, ...o });
  let t = T(); S.screenReady(t); assert.deepEqual([t.status, t.sessionStarted, told.length], ["idle", true, 1], "a starting terminal is ready");
  t = T({ status: "busy" }); S.screenReady(t); assert.deepEqual([t.status, t.sessionStarted, told.length], ["busy", true, 1], "a turn already runs (its events came first): it stays busy, nothing is told");
  for (const status of ["stopped", "exited"]) { t = T({ status }); S.screenReady(t); assert.equal(t.status, status); }
  t = T({ status: "idle", sessionStarted: true }); S.signedOut(t, true, { unstarted: true }); assert.deepEqual([t.status, t.sessionStarted, t.needsLogin, told.length], ["starting", false, true, 2]);
  S.signedOut(t, true, { unstarted: true }); assert.equal(told.length, 2, "no change: nothing told");
  t = T({ status: "busy", sessionStarted: true }); S.signedOut(t, true, { unstarted: true }); assert.deepEqual([t.status, t.sessionStarted, t.needsLogin], ["busy", false, true], "a busy terminal is not set back to starting");
  t = T({ status: "idle", sessionStarted: true }); S.signedOut(t, true); assert.deepEqual([t.status, t.sessionStarted, t.needsLogin], ["idle", true, true], "not unstarted: only the mark");
  S.signedOut(t, false); assert.equal(t.needsLogin, false); assert.equal(told.length, 5);
});
