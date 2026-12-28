// terminals.js with a fake PTY: no real claude is started. Events are appended to the events file exactly as terminal-hook.js would.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path"), { spawnSync } = require("child_process");
const { createTerminals, cleanEnv, cleanInput, transcriptStats } = require("../server/terminals");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Waits for something the poll has to pick up from a file. A late file event (seen on macOS) may cost up to SLOW_MS (src/lib/file-changes.ts), so no fixed short sleep. The assert after it reports a time-out.
const until = async (fn, ms = 5000) => { for (const end = Date.now() + ms; !fn() && Date.now() < end;) await sleep(15); };
// The host's own Claude config folder in the launch test: an absolute path on this OS (terminals.js resolves it, and a C:\ path is not absolute on Linux).
const OTHER_CFG = path.join(os.tmpdir(), "byx-other-claude-config");
// pidDelayMs: like node-pty on Windows, pid is 0 right after spawn and the real pid shows up later.
// echo: { ms, fn(text) } = the TUI shows fn(pasted text) ms after a bracketed paste arrives (Claude Code absorbs a paste asynchronously); h.times holds when each write came in.
function fakePty({ pidDelayMs = 0, echo = null } = {}) {
  const spawned = [];
  return { spawned, spawn(file, args, opts) {
    const h = { file, args, opts, written: [], times: [], dataCb: null, exitCb: null, killed: false }, real = 4000 + spawned.length;
    h.p = { pid: pidDelayMs ? 0 : real, onData: (cb) => (h.dataCb = cb), onExit: (cb) => (h.exitCb = cb), resize: () => {}, kill: () => { h.killed = true; if (h.exitCb) h.exitCb({ exitCode: 0 }); },
      write: (d) => { h.written.push(d); h.times.push(Date.now());
        if (echo && d.startsWith("\x1b[200~")) setTimeout(() => { if (h.dataCb && !h.killed) { h.echoedAt = Date.now(); h.dataCb(echo.fn(d.slice(6, -6))); } }, echo.ms); } };
    if (pidDelayMs) setTimeout(() => { h.p.pid = real; }, pidDelayMs);
    spawned.push(h); return h.p;
  } };
}
function setup(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "term-t-")), cwd = fs.mkdtempSync(path.join(os.tmpdir(), "term-cwd-"));
  const pty = fakePty({ pidDelayMs: extra.pidDelayMs, echo: extra.echo });
  const mk = () => createTerminals({ pty, claudeBin: "C:\\fake\\claude.exe", dataDir: dir, pollMs: 15, quietMs: 40, idleGoMs: 120, submitMs: 150, pasteWaitMs: 100, pasteQuietMs: 30, hookScript: "C:\\x\\terminal-hook.js", nodeBin: "C:\\node\\node.exe",
    env: { PATH: "x", USERPROFILE: dir, CLAUDE_CODE_CHILD_SESSION: "1", CLAUDECODE: "1", ANTHROPIC_API_KEY: "sk-secret", CLAUDE_CONFIG_DIR: OTHER_CFG }, ...extra });
  const m = mk();
  const ev = (t, e) => fs.appendFileSync(t.eventsFile, JSON.stringify({ t: Date.now(), session_id: t.sid, transcript_path: path.join(dir, "tr.jsonl"), ...e }) + "\n");
  return { dir, cwd, pty, m, mk, ev, stubScreen: !!extra.screen, h: (i = 0) => pty.spawned[i] };
}
const RULE = "\u2500".repeat(40), inBox = (x) => "\x1b[2J\x1b[H" + RULE + "\r\n\u276f " + x + "\r\n" + RULE;      // Claude Code's input box, holding x
// idle, and its empty input box is on the screen (the emulator draws a moment after the bytes came; a test with a screen of its own has no such box)
const ready = async (S, t) => { S.h().dataCb(inBox("")); S.ev(t, { hook_event_name: "SessionStart", source: "startup" }); const box = () => S.stubScreen || S.m.boxText(t.id) === ""; await until(() => S.m.info(t).status === "idle" && box()); assert.equal(S.m.info(t).status, "idle"); assert.ok(box(), "the input box is drawn"); };

test("launch: claude args, hooks overlay and a cleaned environment", () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd, name: "x", model: "sonnet", permissionMode: "acceptEdits", allowedTools: ["Bash(git:*)", "Read"], account: "default" });
  const h = S.h(), a = h.args;
  assert.equal(h.file, "C:\\fake\\claude.exe");
  assert.equal(a[0], "--session-id"); assert.match(a[1], /^[0-9a-f-]{36}$/); assert.equal(a[1], t.sid);
  const s = JSON.parse(a[a.indexOf("--settings") + 1]);
  for (const e of ["SessionStart", "UserPromptSubmit", "Stop", "StopFailure", "Notification"]) assert.ok(s.hooks[e], e);
  assert.match(s.hooks.Stop[0].hooks[0].command, /^"C:\/node\/node.exe" "C:\/x\/terminal-hook.js" ".*\.events\.jsonl"$/, "forward slashes, quoted");
  assert.equal(a[a.indexOf("--model") + 1], "sonnet"); assert.equal(a[a.indexOf("--permission-mode") + 1], "acceptEdits"); assert.equal(a[a.indexOf("--allowedTools") + 1], "Bash(git:*),Read");
  const env = h.opts.env; assert.equal(env.CLAUDE_CODE_CHILD_SESSION, undefined); assert.equal(env.CLAUDECODE, undefined); assert.equal(env.ANTHROPIC_API_KEY, undefined, "an API key would silently move billing off the subscription");
  assert.equal(env.CLAUDE_CONFIG_DIR, OTHER_CFG, "the default account follows the host's own CLAUDE_CONFIG_DIR, and the account setting is the only other place it comes from"); assert.equal(h.opts.cwd, path.resolve(S.cwd));
  assert.ok(!a.includes("--allow-dangerously-skip-permissions"), "no bypass flag unless BYX_ALLOW_BYPASS=1");
  S.m.stop();
});
test("launch: validation", () => {
  const S = setup();
  assert.throws(() => S.m.create({ cwd: S.cwd, permissionMode: "yolo" }), /permission mode/);
  assert.throws(() => S.m.create({ cwd: S.cwd, model: "x; rm -rf" }), /bad model/);
  assert.throws(() => S.m.create({ cwd: path.join(S.cwd, "nope") }), /does not exist/);
  assert.throws(() => S.m.create({ cwd: S.cwd, account: "stranger" }), /unknown account/);
  assert.throws(() => S.m.create({}), /folder is required/);
  assert.equal(S.pty.spawned.length, 0); assert.equal(S.m.list().length, 0, "failed launches leave nothing behind");
  S.m.stop();
});
test("stopping a terminal: node-pty's kill(), then the platform's group kill on the same pid (kill, remove and stop); a test pty alone never gets a real one", async () => {
  const seen = [], S = setup({ killPtyGroup: (pid) => { seen.push(pid); return Promise.resolve(true); } });
  const a = S.m.create({ cwd: S.cwd }), b = S.m.create({ cwd: S.cwd }), c = S.m.create({ cwd: S.cwd });
  const pids = [0, 1, 2].map((i) => S.h(i).p.pid);
  S.m.kill(a.id); S.m.remove(b.id); S.m.stop(); await sleep(20);
  assert.ok([0, 1, 2].every((i) => S.h(i).killed), "node-pty's own kill() first"); assert.deepEqual(seen.sort(), pids.sort(), "then the group of each pid");
  assert.ok(c);
  const plain = setup(); plain.m.create({ cwd: plain.cwd }); plain.m.stop(); assert.equal(plain.h().killed, true, "(no killPtyGroup given with a fake pty: only the fake's kill)");
});
test("Byx exiting without tmux (detach): each terminal is stopped and its group signalled synchronously, since no promise runs after process.exit", () => {
  const sync = [], S = setup({ killPtyGroup: () => Promise.resolve(true), killPtyGroupSync: (pid) => { sync.push(pid); return true; } });
  S.m.create({ cwd: S.cwd }); S.m.create({ cwd: S.cwd });
  const pids = [0, 1].map((i) => S.h(i).p.pid);
  S.m.detach();
  assert.deepEqual(sync.sort(), pids.sort(), "signalled before detach() returned");
  assert.ok([0, 1].every((i) => S.h(i).killed), "node-pty's own kill() too");
  const quiet = []; const Q = setup({ killPtyGroupSync: (pid) => { quiet.push(pid); } }); Q.m.create({ cwd: Q.cwd }); Q.m.stop();
  assert.deepEqual(quiet, [], "an ordinary stop() keeps the asynchronous group kill only");
});
test("cleanEnv drops NO_COLOR and FORCE_COLOR: they stop Claude Code's folder-trust dialog taking the arrow key", () => {
  assert.deepEqual(cleanEnv({ A: "1", NO_COLOR: "1", no_color: "1", FORCE_COLOR: "0" }), { A: "1" });
});
test("cleanEnv / cleanInput", () => {
  assert.deepEqual(cleanEnv({ A: "1", ANTHROPIC_API_KEY: "k", anthropic_base_url: "u", CLAUDE_CODE_X: "1", CLAUDE_CONFIG_DIR: "d" }), { A: "1" });
  assert.equal(cleanInput("hi\x1b[201~ there\x00\r\nline\ttab"), "hi[201~ there\nline\ttab", "escape sequences and NULs can't leave the paste");
});

test("permission prompts surface as needsInput until answered", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd });
  await ready(S, t);
  S.ev(t, { hook_event_name: "UserPromptSubmit", prompt_id: "1" }); S.ev(t, { hook_event_name: "Notification", notification_type: "permission_prompt", message: "Claude needs your permission to use Bash" }); await until(() => S.m.info(t).needsInput);
  assert.ok(S.m.info(t).needsInput && /permission/.test(S.m.info(t).needsInput.message));
  S.m.write(t.id, "1"); assert.equal(S.m.info(t).needsInput, null, "answering clears it");
  S.ev(t, { hook_event_name: "Stop", prompt_id: "1", last_assistant_message: "ok" }); S.m.stop();
});
test("BYX_AUTO_TRUST is off by default: the folder-trust dialog is never answered for the person, and the env var turns it on", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd }); const h = S.h(); assert.equal(S.m.get(t.id) && true, true);
  h.dataCb("\x1b[2J Do you trust the files in this folder?\r\n 1. Yes, proceed\r\n");
  // the wait is held while the question is up (it no longer times out and drops the message): the person answers it, then it goes on
  let done = false; const r1 = S.m.waitReady(S.m.get(t.id), { timeoutMs: 800 }).then(() => { done = true; }); r1.catch(() => {});
  await sleep(1800); assert.equal(done, false, "still waiting for the person");
  assert.equal(h.written.length, 0, "nothing was typed: the dialog is left for the person (Terminal tab)");
  h.dataCb("\x1b[2J\x1b[H> "); S.ev(t, { hook_event_name: "SessionStart" }); await r1; S.m.stop();
  const E = setup({ env: { PATH: "x", USERPROFILE: "C:\\x", BYX_AUTO_TRUST: "1" } });      // the env var, not the option
  const t2 = E.m.create({ cwd: E.cwd }), h2 = E.h(); h2.dataCb("\x1b[2J Do you trust the files in this folder?\r\n 1. Yes, proceed\r\n");
  const r2 = E.m.waitReady(E.m.get(t2.id), { timeoutMs: 3000 }); r2.catch(() => {}); await sleep(1800); assert.ok(h2.written.includes("\r"), "BYX_AUTO_TRUST=1 presses Enter");
  E.ev(t2, { hook_event_name: "SessionStart" }); await r2; E.m.stop();
});
test("BYX_AUTO_TRUST on: the folder-trust dialog is accepted once, only before the session starts", async () => {
  const S = setup({ autoTrust: true }); const t = S.m.create({ cwd: S.cwd }); const h = S.h();
  h.dataCb("\x1b[2J Do you trust the files in this folder?\r\n 1. Yes, proceed\r\n");
  const ready1 = S.m.waitReady(S.m.get(t.id), { timeoutMs: 3000 }); ready1.catch(() => {});
  await sleep(1800); assert.ok(h.written.includes("\r"), "pressed Enter on the dialog");
  S.ev(t, { hook_event_name: "SessionStart" }); await ready1; S.m.stop();
});
test("BYX_AUTO_TRUST on: the folder-trust dialog is recognised when the TUI draws spaces as cursor moves (no space characters)", async () => {
  const S = setup({ autoTrust: true }); const t = S.m.create({ cwd: S.cwd }); const h = S.h();
  h.dataCb("\x1b[2J\x1b[1CIs\x1b[1Cthis\x1b[1Ca\x1b[1Cproject\x1b[1Cyou\x1b[1Ctrust?\x1b[2B\x1b[3C1.\x1b[1CYes,\x1b[1CI\x1b[1Ctrust\x1b[1Cthis\x1b[1Cfolder\r\n");
  const ready1 = S.m.waitReady(S.m.get(t.id), { timeoutMs: 3000 }); ready1.catch(() => {});
  await sleep(1800); assert.ok(h.written.includes("\r"), "pressed Enter on the dialog");
  S.ev(t, { hook_event_name: "SessionStart" }); await ready1; S.m.stop();
});
test("BYX_AUTO_TRUST on: trust dialog with 'No, exit' highlighted moves to Yes first and never presses Enter on No", async () => {
  const S = setup({ autoTrust: true }); const t = S.m.create({ cwd: S.cwd }); const h = S.h();
  h.dataCb("\x1b[2J Is\x1b[1Cthis\x1b[1Ca\x1b[1Cproject\x1b[1Cyou\x1b[1Ctrust?\r\n\x1b[32m❯\x1b[0m No,\x1b[1Cexit\r\n  Yes,\x1b[1CI\x1b[1Ctrust\x1b[1Cthis\x1b[1Cfolder\r\n");
  const ready1 = S.m.waitReady(S.m.get(t.id), { timeoutMs: 6000 }); ready1.catch(() => {});
  await sleep(1500); assert.ok(h.written.includes("\x1b[B"), "pressed Down"); assert.ok(!h.written.includes("\r"), "no Enter while No is highlighted");
  h.dataCb("\x1b[2A  No, exit\r\n\x1b[32m❯\x1b[0m Yes, I trust this folder\r\n");   // the TUI redraws with Yes highlighted
  await sleep(1800); assert.ok(h.written.includes("\r"), "Enter once Yes is highlighted");
  S.ev(t, { hook_event_name: "SessionStart" }); await ready1; S.m.stop();
});
test("BYX_AUTO_TRUST on: the 'Adding a new directory' dialog (--add-dir) is accepted for a folder Byx passed, never for another one", async () => {
  const dlg = (dir) => "\x1b[2J Adding a new directory:\r\n " + dir + "\r\n This session hasn't worked here before. Is this a directory you created or one you trust?\r\n\x1b[32m❯\x1b[0m No, exit\r\n   Yes, add it\r\n";
  const S = setup({ autoTrust: true }); const own = path.join(S.cwd, "byx-step-img-abc"); fs.mkdirSync(own); const t = S.m.create({ cwd: S.cwd, addDirs: [own] }); const h = S.h();
  h.dataCb(dlg(own));
  const ready1 = S.m.waitReady(S.m.get(t.id), { timeoutMs: 6000 }); ready1.catch(() => {});
  await sleep(1500); assert.ok(h.written.includes("\x1b[B"), "moved to Yes, add it"); assert.ok(!h.written.includes("\r"));
  h.dataCb("\x1b[2A   No, exit\r\n\x1b[32m❯\x1b[0m Yes, add it\r\n");
  await sleep(1800); assert.ok(h.written.includes("\r"), "Enter once Yes is highlighted");
  S.ev(t, { hook_event_name: "SessionStart" }); await ready1; S.m.stop();
  const S2 = setup({ autoTrust: true }); fs.mkdirSync(path.join(S2.cwd, "mine")); const t2 = S2.m.create({ cwd: S2.cwd, addDirs: [path.join(S2.cwd, "mine")] }); const h2 = S2.h();
  h2.dataCb(dlg("C:\\somewhere\\else"));
  const r2 = S2.m.waitReady(S2.m.get(t2.id), { timeoutMs: 3000 }); r2.catch(() => {});
  await sleep(1800); assert.equal(h2.written.length, 0, "a folder Byx did not add is left alone"); S2.m.stop();
});
test("not ready -> clear error with the last screen text", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd }); S.h().dataCb("Please run /login first");
  await assert.rejects(S.m.waitReady(S.m.get(t.id), { timeoutMs: 300 }), /did not become ready.*\/login/); S.m.stop();
});

test("viewers get a snapshot then live output; exit is announced", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd }); S.h().dataCb("first");
  const got = []; const off = S.m.attach(t.id, (x) => got.push(x)); S.h().dataCb(" second");
  assert.equal(got[0].type, "hello"); assert.equal(got[1].data, "first"); assert.equal(got[2].data, " second");
  S.h().p.kill(); assert.ok(got.some((x) => x.type === "exit")); off(); S.m.stop();
});
test("persistence: a restarted Byx lists terminals as stopped and resumes them with --resume", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd, name: "keep", model: "opus" }); const sid = t.sid;
  const saved = () => { try { return fs.readFileSync(path.join(S.dir, "terminals.json"), "utf8").includes('"keep"'); } catch { return false; } };
  for (let i = 0; i < 100 && !saved(); i++) await sleep(50); await sleep(100); S.m.stop();      // wait for the save itself, not a fixed time (a busy Windows runner took longer than 450 ms)
  const m2 = S.mk(); const l = m2.list(); assert.equal(l.length, 1); assert.equal(l[0].status, "stopped"); assert.equal(l[0].name, "keep");
  m2.resume(l[0].id); const a = S.pty.spawned[1].args; assert.equal(a[0], "--resume"); assert.equal(a[1], sid); assert.equal(a[a.indexOf("--model") + 1], "opus");
  assert.equal(m2.create({ cwd: S.cwd }).id, "t2", "ids don't collide with restored terminals"); m2.stop();
});
test("limits and removal", () => {
  const S = setup({ maxLive: 2 }); S.m.create({ cwd: S.cwd }); const b = S.m.create({ cwd: S.cwd });
  assert.throws(() => S.m.create({ cwd: S.cwd }), /too many running/);
  assert.ok(S.m.remove(b.id)); assert.ok(S.h(1).killed); assert.equal(S.m.list().length, 1); S.m.stop();
});

test("launch: the permission mode is always passed explicitly, 'default' included", () => {
  const S = setup(); S.m.create({ cwd: S.cwd }); const a = S.h().args; assert.equal(a[a.indexOf("--permission-mode") + 1], "default"); S.m.stop();
});
const AGENTS = { copilotBin: "C:\\fake\\copilot.cmd", codexBin: "C:\\fake\\codex.cmd" };
test("create: a real mode the account cannot have (Auto, Edits allowed on Copilot or Codex) is recorded and launched as default, whichever door asked; a Claude account keeps Auto", () => {
  const S = setup(); const a = S.m.create({ cwd: S.cwd, permissionMode: "auto" }), args = S.h().args;
  assert.equal(a.permissionMode, "auto"); assert.equal(args[args.indexOf("--permission-mode") + 1], "auto"); S.m.stop();
  for (const account of ["copilot", "codex"]) for (const asked of ["auto", "acceptEdits"]) {
    const E = setup(AGENTS); const t = E.m.create({ cwd: E.cwd, permissionMode: asked, account });
    assert.equal(t.permissionMode, "default", account + " " + asked); assert.equal(E.m.get(t.id).permissionMode, "default", "the stored record, which the chip shows"); E.m.stop();
  }
  const P = setup(AGENTS); assert.equal(P.m.create({ cwd: P.cwd, permissionMode: "plan", account: "copilot" }).permissionMode, "plan", "a mode that account has is kept"); P.m.stop();
  const Y = setup(AGENTS); assert.throws(() => Y.m.create({ cwd: Y.cwd, permissionMode: "yolo", account: "copilot" }), /permission mode/, "a name that is no mode is still refused");
});
test("BYX_ALLOW_BYPASS is off by default: no flag, no bypass mode offered, and asking for it is refused; the env var or option turns it on", () => {
  const S = setup(); assert.equal(S.m.allowBypass, false); assert.ok(!S.m.modes().includes("bypassPermissions")); assert.ok(S.m.modes().includes("plan"));
  assert.throws(() => S.m.create({ cwd: S.cwd, permissionMode: "bypassPermissions" }), /permission mode must be one of/); assert.equal(S.pty.spawned.length, 0, "nothing was started");
  S.m.create({ cwd: S.cwd }); assert.ok(!S.h().args.includes("--allow-dangerously-skip-permissions")); S.m.stop();
  for (const [label, extra] of [["option", { allowBypass: true }], ["env var", { env: { PATH: "x", USERPROFILE: "C:\\x", BYX_ALLOW_BYPASS: "1" } }]]) {
    const E = setup(extra); assert.equal(E.m.allowBypass, true, label); assert.ok(E.m.modes().includes("bypassPermissions"), label);
    E.m.create({ cwd: E.cwd }); const b = E.h().args; assert.ok(b.includes("--allow-dangerously-skip-permissions"), label + ": Shift+Tab can reach bypass mode"); assert.equal(b[b.indexOf("--permission-mode") + 1], "default", "but it does not start in it");
    E.m.create({ cwd: E.cwd, permissionMode: "bypassPermissions" }); const c = E.h(1).args; assert.equal(c[c.indexOf("--permission-mode") + 1], "bypassPermissions", label); E.m.stop();
  }
  assert.throws(() => setup().m.create({ cwd: setup().cwd, permissionMode: "yolo" }), /permission mode/);
});
test("allowBypassFn (Byx Desktop's switch) is read at each use: modes and the launch flag follow it without a new manager; BYX_ALLOW_BYPASS=1 still wins", () => {
  let allow = false;
  const S = setup({ allowBypassFn: () => allow }), flag = "--allow-dangerously-skip-permissions";
  assert.equal(S.m.allowBypass, false); assert.ok(!S.m.modes().includes("bypassPermissions"));
  assert.throws(() => S.m.create({ cwd: S.cwd, permissionMode: "bypassPermissions" }), /permission mode must be one of/); assert.equal(S.pty.spawned.length, 0);
  allow = true;
  assert.equal(S.m.allowBypass, true); assert.ok(S.m.modes().includes("bypassPermissions"));
  const t = S.m.create({ cwd: S.cwd, permissionMode: "bypassPermissions" }); const a = S.h().args; assert.ok(a.includes(flag)); assert.equal(a[a.indexOf("--permission-mode") + 1], "bypassPermissions");
  allow = false;
  assert.equal(S.m.allowBypass, false); assert.ok(!S.m.modes().includes("bypassPermissions"));
  assert.equal(S.h().killed, false, "a running chat is left as it is");
  S.m.kill(t.id); S.m.resume(t.id); const b = S.h(1).args; assert.ok(!b.includes(flag), "its next launch has no flag"); assert.equal(b[b.indexOf("--permission-mode") + 1], "default"); S.m.stop();
  const E = setup({ allowBypassFn: () => false, env: { PATH: "x", USERPROFILE: "C:\\x", BYX_ALLOW_BYPASS: "1" } }); assert.equal(E.m.allowBypass, true); assert.ok(E.m.modes().includes("bypassPermissions")); E.m.stop();
});
test("transcriptStats: tokens per turn, deduped by message id, reply text as fallback", () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tr-")), "s.jsonl");
  const line = (id, ts, usage, text) => JSON.stringify({ type: "assistant", timestamp: ts, message: { id, role: "assistant", usage, content: [{ type: "text", text }] } });
  fs.writeFileSync(f, [
    line("old", "2020-01-01T00:00:00Z", { input_tokens: 999, output_tokens: 999 }, "before"),
    line("m1", "2030-01-01T00:00:01Z", { input_tokens: 10, output_tokens: 1, cache_creation_input_tokens: 100, cache_read_input_tokens: 5000 }, "partial"),
    line("m1", "2030-01-01T00:00:02Z", { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 100, cache_read_input_tokens: 5000 }, "final answer"),
    "not json", JSON.stringify({ type: "user", message: { role: "user", content: "hi" } }),
  ].join("\n"));
  const s = transcriptStats(f, Date.parse("2029-01-01"));
  assert.deepEqual([s.input, s.output, s.cacheWrite, s.cacheRead, s.tokens, s.text], [10, 20, 100, 5000, 130, "final answer"]);
  assert.equal(transcriptStats(path.join(os.tmpdir(), "missing-file.jsonl")).tokens, 0);
});
test("terminal-hook.js appends the stdin JSON as one line", () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "hk-")), "e.jsonl");
  const r = spawnSync(process.execPath, [path.join(__dirname, "..", "server", "terminal-hook.js"), f], { input: JSON.stringify({ hook_event_name: "Stop", last_assistant_message: "x\ny" }) });
  assert.equal(r.status, 0); const j = JSON.parse(fs.readFileSync(f, "utf8").trim()); assert.equal(j.hook_event_name, "Stop"); assert.equal(j.last_assistant_message, "x\ny"); assert.ok(j.t);
  const r2 = spawnSync(process.execPath, [path.join(__dirname, "..", "server", "terminal-hook.js"), f], { input: "garbage" }); assert.equal(r2.status, 0);
  assert.match(fs.readFileSync(f, "utf8").trim().split("\n")[1], /Unparsed/);
});

test("typeLine types keystrokes then Enter (so /compact is a command, not pasted text); interrupt sends Esc and frees a terminal that never fires Stop", async () => {
  const S = setup({ idleGoMs: 60000 }); const t = S.m.create({ cwd: S.cwd }); await ready(S, t);      // (a slow machine must not reach the idle fallback of its own before the interrupt)
  setTimeout(() => S.h().dataCb(inBox("/compact keep the plan")), 100); await S.m.typeLine(t.id, "/compact keep the\nplan"); const w = S.h().written; assert.deepEqual(w.slice(-2), ["/compact keep the plan", "\r"]);
  S.ev(t, { hook_event_name: "UserPromptSubmit", prompt_id: "p", prompt: "x" }); for (let i = 0; i < 100 && S.m.info(t).status !== "busy"; i++) await sleep(20); assert.equal(S.m.info(t).status, "busy");      // the event is picked up on the next poll: a loaded machine may take a while
  assert.equal(S.m.interrupt(t.id), true); assert.equal(S.h().written.at(-1), "\x1b"); for (let i = 0; i < 200 && S.m.info(t).status !== "idle"; i++) await sleep(50); assert.equal(S.m.info(t).status, "idle");
  assert.equal(S.m.interrupt("t99"), false); S.m.stop();
});
test("disallowedTools: passed to claude as --disallowedTools, validated, and kept across a restart", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd, allowedTools: ["Bash(git:*)"], disallowedTools: ["Bash(git push:*)", "Bash(gh:*)", "bad,comma", "line\nbreak"] });
  const a = S.h().args; assert.equal(a[a.indexOf("--disallowedTools") + 1], "Bash(git push:*),Bash(gh:*)", "entries with commas or line breaks are dropped");
  assert.equal(a[a.indexOf("--allowedTools") + 1], "Bash(git:*)");
  await sleep(1500); S.m.stop(); const m2 = S.mk(); const back = m2.get(t.id); assert.deepEqual(back.disallowedTools, ["Bash(git push:*)", "Bash(gh:*)"]);
  const S2 = setup(); S2.m.create({ cwd: S2.cwd }); assert.ok(!S2.h().args.includes("--disallowedTools"), "no flag when there is nothing to deny"); S2.m.stop();
});

// ---- Enter only after the TUI has absorbed the paste (a fixed 450 ms delay lost long prompts on a busy host)
const PLACEHOLDER = (t) => inBox("[Pasted text #1 +" + (t.split("\n").length - 1) + " lines]");      // (30 lines read "+29 lines": Claude Code 2.1.357)
test("a long prompt: Enter is pressed only after the paste placeholder is on screen", async () => {
  const S = setup({ echo: { ms: 500, fn: PLACEHOLDER }, pasteWaitMs: 5000 }); const t = S.m.create({ cwd: S.cwd, name: "long" }); await ready(S, t);
  const text = "Context line about the ticket.\n".repeat(60) + "Reply with exactly: ok";
  const p = S.m.submit(t.id, text), h = S.h(); p.catch(() => {});
  await until(() => h.written.length > 1);              // it must not press Enter while the paste is still being absorbed: the times below show that
  await sleep(100);                                     // no second Enter right behind it
  assert.equal(h.written.length, 2, "paste then ONE Enter: " + JSON.stringify(h.written.map((x) => x.slice(0, 12))));
  assert.ok(h.written[0].startsWith("\x1b[200~") && h.written[0].endsWith("\x1b[201~") && h.written[0].length > 1800, "the whole prompt goes in one bracketed paste");
  assert.equal(h.written[1], "\r"); assert.ok(h.echoedAt, "the fake TUI showed the placeholder");
  assert.ok(h.times[1] >= h.echoedAt, "Enter came after the placeholder, not on a timer: " + (h.times[1] - h.echoedAt) + " ms after it"); assert.ok(h.times[1] - h.times[0] >= 500, "not the old 450 ms");
  await p; S.m.stop();
});
test("a short prompt is recognised by its own text on screen, so Enter is not held up", async () => {
  const S = setup({ echo: { ms: 30, fn: inBox }, pasteWaitMs: 5000 }); const t = S.m.create({ cwd: S.cwd }); await ready(S, t);
  const p = S.m.submit(t.id, "Reply with exactly: ok"); p.catch(() => {}); const h = S.h(); await until(() => h.written.length > 1);
  assert.equal(h.written[1], "\r"); assert.ok(h.times[1] - h.times[0] < 400, "Enter " + (h.times[1] - h.times[0]) + " ms after the paste");
  S.m.stop();
});
test("a paste that never shows up in the input box: no Enter after pasteWaitMs, the message is handed back as busy", async () => {
  const S = setup({ pasteWaitMs: 300 }); const t = S.m.create({ cwd: S.cwd }); await ready(S, t);
  await assert.rejects(S.m.submit(t.id, "hello"), (e) => e.code === "busy");
  const h = S.h(); assert.ok(Date.now() - h.times[0] >= 280, "waited for the paste first"); assert.equal(h.written.length, 1, "the paste, no Enter"); S.m.stop();
});

// ---- pid tracking: node-pty on Windows reports pid 0 right after spawn
test("pid: resolved once node-pty reports it, kept on the terminal, in list/info/attach, the log and the saved state; cleared on exit", async () => {
  const logs = []; const S = setup({ pidDelayMs: 150, log: (s) => logs.push(s) }); const t = S.m.create({ cwd: S.cwd, name: "pid" });
  assert.equal(S.m.info(t).pid, null, "0 is not a pid"); assert.equal(S.m.get(t.id).pid, null);
  assert.match(logs.join("\n"), /terminal t1 started \(pid follows\)/);
  const onDisk = () => { try { return JSON.parse(fs.readFileSync(path.join(S.dir, "terminals.json"), "utf8")).terminals[0].pid; } catch { return undefined; } };      // (the save follows a moment later, longer on a slow machine)
  await until(() => onDisk() === 4000);
  assert.equal(S.m.get(t.id).pid, 4000, "t.pid follows the live process"); assert.equal(S.m.info(t).pid, 4000); assert.equal(S.m.list()[0].pid, 4000);
  assert.match(logs.join("\n"), /terminal t1 pid=4000/);
  let hello = null; const off = S.m.attach(t.id, (m) => { if (m.type === "hello") hello = m; }); off(); assert.equal(hello.info.pid, 4000, "a reattached viewer sees the right pid");
  assert.equal(onDisk(), 4000, "persisted while alive");
  S.m.kill(t.id); await until(() => onDisk() === null);
  assert.equal(S.m.get(t.id).pid, null, "cleared on exit"); assert.equal(S.m.info(t).pid, null); assert.equal(S.m.list()[0].live, false);
  assert.equal(onDisk(), null, "no stale pid on disk");
  S.m.resume(t.id); assert.equal(S.m.get(t.id).pid, null); await until(() => S.m.get(t.id).pid); assert.equal(S.m.get(t.id).pid, 4001, "a resume gets its own pid"); S.m.stop();
});
test("pid: a node-pty that reports the pid straight away is recorded at once", () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd }); assert.equal(S.m.get(t.id).pid, 4000); assert.equal(S.m.info(t).pid, 4000); S.m.stop();
});

// ---- what other modules may do to a terminal's state (the bridge, the guard and server.js never assign to the record themselves)
test("needs flag verbs: flagNeeds only sets an empty flag, clearNeeds({screenOnly}) leaves a hook's flag alone, a keepNeeds write keeps it, a plain write clears it", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd }); await ready(S, t);
  assert.equal(S.m.flagNeeds(t.id, { type: "screen_question", message: "Which?", at: 1 }), true); assert.equal(t.needsInput.type, "screen_question");
  assert.equal(S.m.flagNeeds(t.id, { type: "screen_plan", message: "x", at: 2 }), false, "a second flag does not replace the first"); assert.equal(t.needsInput.at, 1);
  S.m.write(t.id, "\x1b[B", { keepNeeds: true }); assert.ok(t.needsInput, "keys pressed inside a form keep the flag");
  assert.equal(S.m.clearNeeds(t.id, { screenOnly: true }), true); assert.equal(t.needsInput, null);
  t.needsInput = { type: "permission_prompt", message: "m", at: 3 };
  assert.equal(S.m.clearNeeds(t.id, { screenOnly: true }), false, "a flag the hooks set is not the screen's to clear"); assert.ok(t.needsInput);
  S.m.write(t.id, "1"); assert.equal(t.needsInput, null, "a plain write is an answer");
  assert.equal(S.m.flagNeeds("t99", { type: "x" }), false); assert.equal(S.m.clearNeeds("t99"), false);
  S.m.stop();
});
test("what a terminal view sends by itself (focus, cursor and device reports, colours, mouse moves) is not an answer: the flag stays; a person's key, click or wheel clears it", () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd }), flag = { type: "permission_prompt", message: "m", at: 3 };
  for (const s of ["\x1b[I", "\x1b[O", "\x1b[12;40R", "\x1b[?1;2c", "\x1b[0n", "\x1b[<35;10;5M", "\x1b[<32;10;5M", "\x1b[<51;10;5M\x1b[<51;11;5M", "\x1b]11;rgb:0000/0000/0000\x07"]) { t.needsInput = flag; S.m.write(t.id, s); assert.equal(t.needsInput, flag, JSON.stringify(s)); }
  for (const s of ["1", "\r", "\x1b", "\x1b[A", "\x1b[I1", "\x1b[<0;10;5M", "\x1b[<0;10;5m", "\x1b[<2;10;5M", "\x1b[<64;10;5M", "\x1b[<65;10;5M", "\x1b[<35;10;5M\x1b[<0;10;5M"]) { t.needsInput = flag; S.m.write(t.id, s); assert.equal(t.needsInput, null, JSON.stringify(s)); }
  S.m.stop();
});
test("settleInterrupted: an interrupt later than the turn's start ends it; an older one, or a chat that is not working, changes nothing", async () => {
  const S = setup({ idleGoMs: 60000 }); const t = S.m.create({ cwd: S.cwd }); await ready(S, t);
  assert.equal(S.m.settleInterrupted(t.id, Date.now() + 1000), false, "no turn is running");
  S.ev(t, { hook_event_name: "UserPromptSubmit", prompt_id: "1" }); await until(() => S.m.info(t).status === "busy"); assert.ok(t.turnStart > 0);
  t.needsInput = { type: "permission_prompt", message: "m", at: 1 };
  for (const at of [0, t.turnStart - 1, t.turnStart]) { assert.equal(S.m.settleInterrupted(t.id, at), false); assert.equal(S.m.info(t).status, "busy"); assert.ok(t.needsInput); }
  assert.equal(S.m.settleInterrupted(t.id, t.turnStart + 1), true); assert.equal(S.m.info(t).status, "idle"); assert.equal(t.needsInput, null);
  S.m.stop();
});
test("write({ person }) stamps lastInputAt; a bridge write does not", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd });
  S.m.write(t.id, "a"); assert.ok(!t.lastInputAt); const before = Date.now(); S.m.write(t.id, "b", { person: true }); assert.ok(t.lastInputAt >= before);
  S.m.stop();
});
test("interrupt({ person }): Esc clears the open prompt, is remembered once (takeInterrupted), and onSettled is called after the idle fallback", async () => {
  const S = setup({ idleGoMs: 60000 }); const t = S.m.create({ cwd: S.cwd }); await ready(S, t);      // (a slow machine must not reach the idle fallback of its own before the interrupt)
  S.ev(t, { hook_event_name: "UserPromptSubmit", prompt_id: "1" }); for (let i = 0; i < 100 && S.m.info(t).status !== "busy"; i++) await sleep(20); assert.equal(S.m.info(t).status, "busy");      // the event is picked up on the next poll: a loaded machine may take a while
  t.needsInput = { type: "permission_prompt", message: "m", at: 1 }; let settled = 0;
  assert.equal(S.m.interrupt(t.id, { person: true, settleMs: 40, onSettled: () => settled++ }), true);
  assert.equal(S.h().written.at(-1), "\x1b"); assert.equal(t.needsInput, null); assert.equal(S.m.takeInterrupted(t.id), true); assert.equal(S.m.takeInterrupted(t.id), false, "once per interrupt");
  for (let i = 0; i < 100 && S.m.info(t).status !== "idle"; i++) await sleep(50);
  assert.equal(S.m.info(t).status, "idle", "no Stop hook for Esc: freed after settleMs"); assert.equal(settled, 1);
  S.m.stop();
});
test("interrupt without options (the guard, runTurn) does not mark the terminal as interrupted", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd }); await ready(S, t);
  assert.equal(S.m.interrupt(t.id), true); assert.equal(S.m.takeInterrupted(t.id), false); S.m.stop();
});
test("setChanging flags the terminal for the usage guard and back", () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd });
  S.m.setChanging(t.id, true); assert.equal(t.changing, true); S.m.setChanging(t.id, false); assert.equal(t.changing, false); S.m.setChanging("t99", true); S.m.stop();
});

test("permission hook: the overlay registers it with a long timeout; a held request becomes needsInput and answerPermission writes the answer back", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd, name: "perm" });
  const s = JSON.parse(S.h().args[S.h().args.indexOf("--settings") + 1]);
  assert.match(s.hooks.PermissionRequest[0].hooks[0].command, /terminal-perm-hook\.js" ".*\.perm"$/); assert.equal(s.hooks.PermissionRequest[0].hooks[0].timeout, 330);
  await ready(S, t);
  const dir = path.join(S.dir, t.id + ".perm"); assert.ok(fs.existsSync(path.join(dir, "alive")), "heartbeat folder exists from launch");
  fs.writeFileSync(path.join(dir, "aaaaaa.req.json"), JSON.stringify({ rid: "aaaaaa", pid: process.pid, at: Date.now(), tool: "Bash", label: "npm test", preview: "{}", canAlways: true }));
  await until(() => S.m.permRequest(t.id)?.rid === "aaaaaa");
  const live = S.m.get(t.id); assert.equal(live.needsInput.type, "permission_hook"); assert.match(live.needsInput.message, /Allow Bash: npm test\?/); assert.equal(S.m.permRequest(t.id).rid, "aaaaaa");
  assert.equal(S.m.answerPermission(t.id, { via: "bogus" }), false); assert.equal(S.m.answerPermission("nope", { via: "allow" }), false);
  assert.equal(S.m.answerPermission(t.id, { via: "always" }), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "aaaaaa.res.json"), "utf8")), { behavior: "allow", always: true });
  assert.equal(S.m.get(t.id).needsInput, null, "answered: no longer waiting"); assert.equal(S.m.permRequest(t.id), null);
  fs.unlinkSync(path.join(dir, "aaaaaa.req.json")); fs.unlinkSync(path.join(dir, "aaaaaa.res.json"));
  // a request whose hook is gone (Esc in the terminal) clears itself; 'always' is refused when Claude offered nothing to remember
  fs.writeFileSync(path.join(dir, "bbbbbb.req.json"), JSON.stringify({ rid: "bbbbbb", pid: process.pid, at: Date.now(), tool: "Write", label: "a.txt", preview: "{}", canAlways: false })); await until(() => S.m.permRequest(t.id)?.rid === "bbbbbb");
  assert.equal(S.m.permRequest(t.id)?.rid, "bbbbbb");
  assert.equal(S.m.answerPermission(t.id, { via: "always" }), false, "nothing to remember"); assert.equal(S.m.answerPermission(t.id, { via: "deny", message: "no" }), true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "bbbbbb.res.json"), "utf8")).message, "no");
  S.m.stop();
});
test("permission hook: stopping or a process exit hands every waiting hook back to Claude Code; permHook:false registers nothing", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd, name: "perm2" }); await ready(S, t);
  const dir = path.join(S.dir, t.id + ".perm");
  fs.writeFileSync(path.join(dir, "cccccc.req.json"), JSON.stringify({ rid: "cccccc", pid: process.pid, at: Date.now(), tool: "Bash", label: "x", preview: "", canAlways: false })); await until(() => S.m.permRequest(t.id)?.rid === "cccccc"); assert.equal(S.m.permRequest(t.id)?.rid, "cccccc");
  S.m.stop();
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "cccccc.res.json"), "utf8")).behavior, "defer");
  const S2 = setup({ permHook: false }); S2.m.create({ cwd: S2.cwd, name: "off" });
  const s2 = JSON.parse(S2.h().args[S2.h().args.indexOf("--settings") + 1]); assert.equal(s2.hooks.PermissionRequest, undefined); S2.m.stop();
});

test("permission hook: an answered request is not shown again while the hook is still picking it up; typing in the raw tab does not lose the card", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd, name: "perm3" }); await ready(S, t);
  const dir = path.join(S.dir, t.id + ".perm");
  fs.writeFileSync(path.join(dir, "dddddd.req.json"), JSON.stringify({ rid: "dddddd", pid: process.pid, at: Date.now(), tool: "Bash", label: "x", preview: "", canAlways: false })); await until(() => S.m.permRequest(t.id)?.rid === "dddddd"); assert.equal(S.m.get(t.id).needsInput.type, "permission_hook");
  S.m.write(t.id, "x"); assert.equal(S.m.get(t.id).needsInput, null, "typing clears the flag"); await until(() => S.m.get(t.id).needsInput);
  assert.equal(S.m.get(t.id).needsInput.type, "permission_hook", "the hook is still holding, so the card comes back");
  assert.equal(S.m.answerPermission(t.id, { via: "allow" }), true); await sleep(100);      // the request file is still there (the hook has not run in this test)
  assert.equal(S.m.get(t.id).needsInput, null, "the answered request does not come back"); assert.equal(S.m.permRequest(t.id), null);
  S.m.stop();
});

test("permission hook: the screen's own Notification does not replace a held request's card; an answer clears whatever flagged the wait", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd, name: "perm4" }); await ready(S, t);
  const dir = path.join(S.dir, t.id + ".perm");
  S.ev(t, { hook_event_name: "Notification", notification_type: "permission_prompt", message: "Claude needs your permission to use Write" }); await until(() => S.m.get(t.id).needsInput);
  assert.equal(S.m.get(t.id).needsInput.type, "permission_prompt", "no hook request yet: the screen path as before");
  fs.writeFileSync(path.join(dir, "eeeeee.req.json"), JSON.stringify({ rid: "eeeeee", pid: process.pid, at: Date.now(), tool: "Write", label: "a.txt", preview: "", canAlways: false })); await until(() => S.m.permRequest(t.id)?.rid === "eeeeee" && S.m.get(t.id).needsInput?.type === "permission_hook");
  assert.equal(S.m.get(t.id).needsInput.type, "permission_hook", "the held request takes over the flag, so the card and the answer agree");
  S.ev(t, { hook_event_name: "Notification", notification_type: "permission_prompt", message: "again" }); await sleep(80);
  assert.equal(S.m.get(t.id).needsInput.type, "permission_hook", "a late Notification does not put the screen's flag back");
  assert.equal(S.m.answerPermission(t.id, { via: "deny", message: "no" }), true); assert.equal(S.m.get(t.id).needsInput, null);
  S.m.stop();
});

test("permission hook: a question answered in the raw Terminal tab (the dialog was seen, then is gone) releases the hook and drops the card", async () => {
  let rows = ["", "", " Do you want to create a.txt?", " ❯ 1. Yes", "   2. No", " Esc to cancel · Tab to amend"];
  const screen = () => ({ write() {}, lines: () => rows, resize() {}, dispose() {} });
  const S = setup({ screen }); const t = S.m.create({ cwd: S.cwd, name: "perm5" }); await ready(S, t);
  const dir = path.join(S.dir, t.id + ".perm");
  fs.writeFileSync(path.join(dir, "ffffff.req.json"), JSON.stringify({ rid: "ffffff", pid: process.pid, at: Date.now(), tool: "Write", label: "a.txt", preview: "", canAlways: false })); await until(() => S.m.permRequest(t.id)?.rid === "ffffff" && S.m.permRequest(t.id).seen);
  assert.equal(S.m.get(t.id).needsInput.type, "permission_hook"); assert.equal(S.m.permRequest(t.id).seen, true, "the dialog was seen beside the hook");
  rows = ["", "", " ● Wrote a.txt", "", ""]; await sleep(150);
  assert.ok(S.m.get(t.id).needsInput, "a screen that only misses the dialog proves nothing");
  rows = [" ● Wrote a.txt", "─".repeat(40), "❯ ", "─".repeat(40), "  ? for shortcuts"]; await until(() => !S.m.get(t.id).needsInput && fs.existsSync(path.join(dir, "ffffff.res.json")));
  assert.equal(S.m.get(t.id).needsInput, null, "answered in the terminal: the input box is back, the card is gone"); assert.equal(S.m.permRequest(t.id), null);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "ffffff.res.json"), "utf8")).behavior, "defer", "the hook was handed back, not left waiting");
  S.m.stop();
});
test("permission hook: a request whose dialog never shows on the screen is kept (the screen may simply not be drawn yet or readable)", async () => {
  const screen = () => ({ write() {}, lines: () => ["", "", " working...", ""], resize() {}, dispose() {} });
  const S = setup({ screen }); const t = S.m.create({ cwd: S.cwd, name: "perm6" }); await ready(S, t);
  const dir = path.join(S.dir, t.id + ".perm");
  fs.writeFileSync(path.join(dir, "gggggg.req.json"), JSON.stringify({ rid: "gggggg", pid: process.pid, at: Date.now(), tool: "Write", label: "a.txt", preview: "", canAlways: false })); await until(() => S.m.permRequest(t.id)?.rid === "gggggg"); await sleep(300);
  assert.equal(S.m.get(t.id).needsInput.type, "permission_hook"); assert.ok(S.m.permRequest(t.id));
  S.m.stop();
});

test("permission hook: the turn moving on (Stop, StopFailure, a new prompt, Esc) ends a request held from before it: the hook is handed back and the card does not come back", async () => {
  for (const k of ["Stop", "StopFailure", "UserPromptSubmit", "Abort"]) {
    const S = setup(); const t = S.m.create({ cwd: S.cwd, name: "perm-" + k }); await ready(S, t);
    const dir = path.join(S.dir, t.id + ".perm"), at = Date.now() - 50;
    fs.writeFileSync(path.join(dir, "hhhhhh.req.json"), JSON.stringify({ rid: "hhhhhh", pid: process.pid, at, tool: "Bash", label: "git checkout --theirs a.txt", preview: "", canAlways: false })); await until(() => S.m.permRequest(t.id)?.rid === "hhhhhh");
    assert.equal(S.m.get(t.id).needsInput.type, "permission_hook", k + ": held");
    S.ev(t, { hook_event_name: k }); await until(() => !S.m.get(t.id).needsInput && fs.existsSync(path.join(dir, "hhhhhh.res.json")));
    assert.equal(S.m.get(t.id).needsInput, null, k + ": the card is gone"); assert.equal(S.m.permRequest(t.id), null, k);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "hhhhhh.res.json"), "utf8")).behavior, "defer", k + ": the hook prints nothing (Claude Code's own dialog, if it were still asking)");
    await sleep(120); assert.equal(S.m.get(t.id).needsInput, null, k + ": the still-running hook does not bring the card back");
    // a request made after that is a new question, shown as usual
    fs.writeFileSync(path.join(dir, "iiiiii.req.json"), JSON.stringify({ rid: "iiiiii", pid: process.pid, at: Date.now() + 1000, tool: "Write", label: "b.txt", preview: "", canAlways: false })); await until(() => S.m.permRequest(t.id)?.rid === "iiiiii");
    assert.equal(S.m.get(t.id).needsInput.type, "permission_hook", k + ": a later request shows"); assert.equal(S.m.permRequest(t.id).rid, "iiiiii");
    S.m.stop();
  }
});
test("permission hook: a subagent's request (agent_id) is kept when the main thread's turn ends: a background agent may still be waiting on it", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd, name: "perm-agent" }); await ready(S, t);
  const dir = path.join(S.dir, t.id + ".perm");
  fs.writeFileSync(path.join(dir, "jjjjjj.req.json"), JSON.stringify({ rid: "jjjjjj", pid: process.pid, at: Date.now() - 50, tool: "Bash", label: "x", preview: "", canAlways: false, agent: "agent-1" })); await until(() => S.m.permRequest(t.id)?.rid === "jjjjjj"); assert.equal(S.m.permRequest(t.id)?.rid, "jjjjjj");
  S.ev(t, { hook_event_name: "Stop" }); await sleep(150);
  assert.equal(S.m.get(t.id).needsInput.type, "permission_hook", "still held for the chat"); assert.equal(S.m.permRequest(t.id).agent, "agent-1");
  assert.equal(S.m.settleNeeds(t.id, Date.now() + 5000), false, "nor does a later transcript entry settle it");
  assert.equal(fs.existsSync(path.join(dir, "jjjjjj.res.json")), false);
  S.m.stop();
});
test("settleNeeds: a transcript entry newer than the request hands a held request back and drops the card; a hook's Notification flag goes too; the screen's own flags and older entries are left", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd, name: "perm-settle" }); await ready(S, t);
  const dir = path.join(S.dir, t.id + ".perm"), at = Date.now();
  fs.writeFileSync(path.join(dir, "kkkkkk.req.json"), JSON.stringify({ rid: "kkkkkk", pid: process.pid, at, tool: "Bash", label: "x", preview: "", canAlways: false })); await until(() => S.m.permRequest(t.id));
  assert.equal(S.m.settleNeeds(t.id, at - 1000), false, "an entry from before the request: nothing"); assert.ok(S.m.permRequest(t.id));
  assert.equal(S.m.settleNeeds(t.id, at + 1000), true);
  assert.equal(S.m.get(t.id).needsInput, null); assert.equal(S.m.permRequest(t.id), null);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "kkkkkk.res.json"), "utf8")).behavior, "defer");
  await sleep(120); assert.equal(S.m.get(t.id).needsInput, null, "not raised again while the hook winds down");
  S.ev(t, { hook_event_name: "Notification", notification_type: "permission_prompt", message: "Claude needs your permission to use Bash" }); await until(() => S.m.get(t.id).needsInput);
  const nAt = S.m.get(t.id).needsInput.at; assert.equal(S.m.settleNeeds(t.id, nAt + 1), true); assert.equal(S.m.get(t.id).needsInput, null, "the hook's flag is over");
  assert.equal(S.m.flagNeeds(t.id, { type: "screen_question", message: "Pick one", at: 1 }), true);
  assert.equal(S.m.settleNeeds(t.id, Date.now() + 1000), false, "a question on the screen is the screen's to end"); assert.equal(S.m.get(t.id).needsInput.type, "screen_question");
  assert.equal(S.m.settleNeeds("nope", 5), false);
  S.m.stop();
});

test("noteMode: records the mode a running terminal is really in, no restart; bypass is recorded as true but never launched unless allowed; a stopped terminal takes nothing", () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd, permissionMode: "plan" }), seen = []; t.subs.add((m) => { if (m.type === "state") seen.push(m.info.permissionMode); });
  assert.equal(S.m.noteMode(t.id, "acceptEdits"), true); assert.equal(t.permissionMode, "acceptEdits"); assert.deepEqual(seen, ["acceptEdits"], "state is pushed"); assert.equal(S.pty.spawned.length, 1, "no restart"); assert.equal(S.h().killed, false);
  assert.equal(S.m.noteMode(t.id, "acceptEdits"), false, "no change, no notify"); assert.equal(S.m.noteMode(t.id, "yolo"), false); assert.equal(t.permissionMode, "acceptEdits");
  assert.equal(S.m.noteMode(t.id, "bypassPermissions"), true, "the true mode is recorded even though bypass is not allowed here"); assert.ok(!S.m.modes().includes("bypassPermissions"), "and it is still not offered");
  S.h().p.kill(); const stopped = S.m.noteMode(t.id, "plan"); assert.equal(stopped, false, "a stopped terminal has no real mode to note");
  S.m.resume(t.id); assert.equal(S.h(1).args[S.h(1).args.indexOf("--permission-mode") + 1], "default", "a launch never starts in bypass unless BYX_ALLOW_BYPASS");
});

test("a failed turn (StopFailure: a usage limit, an API error) ends the turn like Stop: the idle clock starts there, so its last session-file writes do not hold it from being recycled", async () => {
  const CAP = require("../src/terminals/capacity.ts");
  const S = setup(); const t = S.m.create({ cwd: S.cwd, name: "fail-turn" }); await ready(S, t);
  const tr = path.join(S.dir, "fail-turn.jsonl"); fs.writeFileSync(tr, "{}\n");
  const T = S.m._T.get(t.id); T.idleSince = Date.now() - 40 * 60000; T.transcript = tr;      // a long turn: idle clock from 40 minutes ago
  S.ev(t, { hook_event_name: "UserPromptSubmit" }); await sleep(100);
  S.ev(t, { hook_event_name: "StopFailure", error_details: "usage limit" }); await sleep(150);
  assert.equal(T.status, "idle"); assert.ok(Date.now() - T.idleSince < 5000, "the failed turn's end is when the idle clock starts");
  CAP.noteTranscript(T, fs);      // its last write landed as the turn failed
  assert.equal(CAP.keepReason(T, () => false), null, "a chat whose turn just failed can give way at once");
  S.m.stop();
});
