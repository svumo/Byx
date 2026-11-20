// terminals.js with a fake PTY: no real claude is started. Events are appended to the events file exactly as terminal-hook.js would.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path"), { spawnSync } = require("child_process");
const { createTerminals, cleanEnv, cleanInput, transcriptStats } = require("../terminals");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
    env: { PATH: "x", USERPROFILE: dir, CLAUDE_CODE_CHILD_SESSION: "1", CLAUDECODE: "1", ANTHROPIC_API_KEY: "sk-secret", CLAUDE_CONFIG_DIR: "C:\\other" }, ...extra });
  const m = mk();
  const ev = (t, e) => fs.appendFileSync(t.eventsFile, JSON.stringify({ t: Date.now(), session_id: t.sid, transcript_path: path.join(dir, "tr.jsonl"), ...e }) + "\n");
  return { dir, cwd, pty, m, mk, ev, h: (i = 0) => pty.spawned[i] };
}
const ready = async (S, t) => { S.ev(t, { hook_event_name: "SessionStart", source: "startup" }); await sleep(120); };

test("launch: claude args, hooks overlay and a cleaned environment", () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd, name: "x", model: "sonnet", permissionMode: "acceptEdits", allowedTools: ["Bash(git:*)", "Read"], account: "work" });
  const h = S.h(), a = h.args;
  assert.equal(h.file, "C:\\fake\\claude.exe");
  assert.equal(a[0], "--session-id"); assert.match(a[1], /^[0-9a-f-]{36}$/); assert.equal(a[1], t.sid);
  const s = JSON.parse(a[a.indexOf("--settings") + 1]);
  for (const e of ["SessionStart", "UserPromptSubmit", "Stop", "StopFailure", "Notification"]) assert.ok(s.hooks[e], e);
  assert.match(s.hooks.Stop[0].hooks[0].command, /^"C:\/node\/node.exe" "C:\/x\/terminal-hook.js" ".*\.events\.jsonl"$/, "forward slashes, quoted");
  assert.equal(a[a.indexOf("--model") + 1], "sonnet"); assert.equal(a[a.indexOf("--permission-mode") + 1], "acceptEdits"); assert.equal(a[a.indexOf("--allowedTools") + 1], "Bash(git:*),Read");
  const env = h.opts.env; assert.equal(env.CLAUDE_CODE_CHILD_SESSION, undefined); assert.equal(env.CLAUDECODE, undefined); assert.equal(env.ANTHROPIC_API_KEY, undefined, "an API key would silently move billing off the subscription");
  assert.equal(env.CLAUDE_CONFIG_DIR, path.join(S.dir, ".claude-work"), "account picks the claude config dir"); assert.equal(h.opts.cwd, path.resolve(S.cwd));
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
test("cleanEnv drops NO_COLOR and FORCE_COLOR: they stop Claude Code's folder-trust dialog taking the arrow key", () => {
  assert.deepEqual(cleanEnv({ A: "1", NO_COLOR: "1", no_color: "1", FORCE_COLOR: "0" }), { A: "1" });
});
test("cleanEnv / cleanInput", () => {
  assert.deepEqual(cleanEnv({ A: "1", ANTHROPIC_API_KEY: "k", anthropic_base_url: "u", CLAUDE_CODE_X: "1", CLAUDE_CONFIG_DIR: "d" }), { A: "1" });
  assert.equal(cleanInput("hi\x1b[201~ there\x00\r\nline\ttab"), "hi[201~ there\nline\ttab", "escape sequences and NULs can't leave the paste");
});

test("a turn: prompt is pasted, Stop hook ends it, reply comes from the hook", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd, name: "turn" }); await ready(S, t);
  const p = S.m.runTurn(t.id, "Say hi\nsecond line \x1b[201~evil", { timeoutMs: 5000 });
  await sleep(700);
  const w = S.h().written; assert.ok(w[0].startsWith("\x1b[200~Say hi\nsecond line [201~evil") && w[0].endsWith("\x1b[201~"), "bracketed paste, escapes removed: " + JSON.stringify(w[0])); assert.equal(w[1], "\r");
  S.ev(t, { hook_event_name: "UserPromptSubmit", prompt_id: "p1", prompt: "Say hi" }); await sleep(60);
  assert.equal(S.m.info(t).status, "busy");
  S.ev(t, { hook_event_name: "Stop", prompt_id: "p1", last_assistant_message: "Hello there" });
  const r = await p; assert.equal(r.text, "Hello there"); assert.equal(S.m.info(t).status, "idle"); assert.equal(S.m.info(t).turns, 1);
  S.m.stop();
});
test("a Stop for some other prompt does not end the turn", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd }); await ready(S, t);
  const p = S.m.runTurn(t.id, "go", { timeoutMs: 5000 }); let done = false; p.then(() => (done = true), () => (done = true)); await sleep(700);
  S.ev(t, { hook_event_name: "UserPromptSubmit", prompt_id: "mine" }); await sleep(50);
  S.ev(t, { hook_event_name: "Stop", prompt_id: "someone-elses", last_assistant_message: "stale" }); await sleep(120);
  assert.equal(done, false, "stale Stop ignored");
  S.ev(t, { hook_event_name: "Stop", prompt_id: "mine", last_assistant_message: "real" }); assert.equal((await p).text, "real");
  S.m.stop();
});
test("done: StopFailure, exit, timeout, stall and abort all end the turn with an error", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd }); await ready(S, t);
  let p = S.m.runTurn(t.id, "a", { timeoutMs: 5000 }); p.catch(() => {}); await sleep(700);
  S.ev(t, { hook_event_name: "UserPromptSubmit", prompt_id: "1" }); await sleep(50);
  S.ev(t, { hook_event_name: "StopFailure", error: "rate_limit", error_details: "You hit your usage limit" });
  await assert.rejects(p, /usage limit/); assert.equal(S.m.info(t).status, "idle");

  p = S.m.runTurn(t.id, "b", { timeoutMs: 5000 }); p.catch(() => {}); await sleep(700); S.ev(t, { hook_event_name: "UserPromptSubmit", prompt_id: "2" }); await sleep(50);
  S.h().p.kill(); await assert.rejects(p, /closed|exited/); assert.equal(S.m.info(t).live, false);

  const t2 = S.m.create({ cwd: S.cwd }); await ready(S, t2);
  p = S.m.runTurn(t2.id, "c", { timeoutMs: 400 }); p.catch(() => {}); await sleep(700); S.ev(t2, { hook_event_name: "UserPromptSubmit", prompt_id: "3" });
  await assert.rejects(p, /timed out/); assert.ok(S.h(1).written.includes("\x1b"), "timeout presses Esc to stop Claude");

  const t3 = S.m.create({ cwd: S.cwd }); await ready(S, t3);
  p = S.m.runTurn(t3.id, "d", { timeoutMs: 60000, stallMs: 600 }); p.catch(() => {}); await sleep(700); S.ev(t3, { hook_event_name: "UserPromptSubmit", prompt_id: "4" });
  await assert.rejects(p, /stalled/);

  const t4 = S.m.create({ cwd: S.cwd }); await ready(S, t4); const ac = new AbortController();
  p = S.m.runTurn(t4.id, "e", { timeoutMs: 60000, signal: ac.signal }); p.catch(() => {}); await sleep(700); ac.abort(new Error("run cancelled"));
  await assert.rejects(p, /run cancelled/);
  S.m.stop();
});
test("a prompt that never registers is retried with Enter, then fails clearly", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd }); await ready(S, t);
  const p = S.m.runTurn(t.id, "hello", { timeoutMs: 20000 }); p.catch(() => {});
  await assert.rejects(p, /did not accept the prompt/);
  assert.ok(S.h().written.filter((x) => x === "\r").length >= 3, "initial Enter plus two retries");
  S.m.stop();
});
test("permission prompts surface as needsInput and call back", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd }); await ready(S, t); let seen = null;
  const p = S.m.runTurn(t.id, "x", { timeoutMs: 5000, onNeedsInput: (n) => (seen = n) }); p.catch(() => {}); await sleep(700);
  S.ev(t, { hook_event_name: "UserPromptSubmit", prompt_id: "1" }); S.ev(t, { hook_event_name: "Notification", notification_type: "permission_prompt", message: "Claude needs your permission to use Bash" }); await sleep(120);
  assert.ok(seen && /permission/.test(seen.message)); assert.ok(S.m.info(t).needsInput);
  S.m.write(t.id, "1"); assert.equal(S.m.info(t).needsInput, null, "answering clears it");
  S.ev(t, { hook_event_name: "Stop", prompt_id: "1", last_assistant_message: "ok" }); await p; S.m.stop();
});
test("the folder-trust dialog is accepted once, only before the session starts", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd }); const h = S.h();
  h.dataCb("\x1b[2J Do you trust the files in this folder?\r\n 1. Yes, proceed\r\n");
  const ready1 = S.m.waitReady(S.m.get(t.id), { timeoutMs: 3000 }); ready1.catch(() => {});
  await sleep(1800); assert.ok(h.written.includes("\r"), "pressed Enter on the dialog");
  S.ev(t, { hook_event_name: "SessionStart" }); await ready1; S.m.stop();
});
test("the folder-trust dialog is recognised when the TUI draws spaces as cursor moves (no space characters)", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd }); const h = S.h();
  h.dataCb("\x1b[2J\x1b[1CIs\x1b[1Cthis\x1b[1Ca\x1b[1Cproject\x1b[1Cyou\x1b[1Ctrust?\x1b[2B\x1b[3C1.\x1b[1CYes,\x1b[1CI\x1b[1Ctrust\x1b[1Cthis\x1b[1Cfolder\r\n");
  const ready1 = S.m.waitReady(S.m.get(t.id), { timeoutMs: 3000 }); ready1.catch(() => {});
  await sleep(1800); assert.ok(h.written.includes("\r"), "pressed Enter on the dialog");
  S.ev(t, { hook_event_name: "SessionStart" }); await ready1; S.m.stop();
});
test("trust dialog with 'No, exit' highlighted: moves to Yes first and never presses Enter on No", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd }); const h = S.h();
  h.dataCb("\x1b[2J Is\x1b[1Cthis\x1b[1Ca\x1b[1Cproject\x1b[1Cyou\x1b[1Ctrust?\r\n\x1b[32m❯\x1b[0m No,\x1b[1Cexit\r\n  Yes,\x1b[1CI\x1b[1Ctrust\x1b[1Cthis\x1b[1Cfolder\r\n");
  const ready1 = S.m.waitReady(S.m.get(t.id), { timeoutMs: 6000 }); ready1.catch(() => {});
  await sleep(1500); assert.ok(h.written.includes("\x1b[B"), "pressed Down"); assert.ok(!h.written.includes("\r"), "no Enter while No is highlighted");
  h.dataCb("\x1b[2A  No, exit\r\n\x1b[32m❯\x1b[0m Yes, I trust this folder\r\n");   // the TUI redraws with Yes highlighted
  await sleep(1800); assert.ok(h.written.includes("\r"), "Enter once Yes is highlighted");
  S.ev(t, { hook_event_name: "SessionStart" }); await ready1; S.m.stop();
});
test("the 'Adding a new directory' dialog (--add-dir) is accepted for a folder pi-web passed, never for another one", async () => {
  const dlg = (dir) => "\x1b[2J Adding a new directory:\r\n " + dir + "\r\n This session hasn't worked here before. Is this a directory you created or one you trust?\r\n\x1b[32m❯\x1b[0m No, exit\r\n   Yes, add it\r\n";
  const S = setup(); const own = path.join(S.cwd, "pi-step-img-abc"); fs.mkdirSync(own); const t = S.m.create({ cwd: S.cwd, addDirs: [own] }); const h = S.h();
  h.dataCb(dlg(own));
  const ready1 = S.m.waitReady(S.m.get(t.id), { timeoutMs: 6000 }); ready1.catch(() => {});
  await sleep(1500); assert.ok(h.written.includes("\x1b[B"), "moved to Yes, add it"); assert.ok(!h.written.includes("\r"));
  h.dataCb("\x1b[2A   No, exit\r\n\x1b[32m❯\x1b[0m Yes, add it\r\n");
  await sleep(1800); assert.ok(h.written.includes("\r"), "Enter once Yes is highlighted");
  S.ev(t, { hook_event_name: "SessionStart" }); await ready1; S.m.stop();
  const S2 = setup(); fs.mkdirSync(path.join(S2.cwd, "mine")); const t2 = S2.m.create({ cwd: S2.cwd, addDirs: [path.join(S2.cwd, "mine")] }); const h2 = S2.h();
  h2.dataCb(dlg("C:\\somewhere\\else"));
  const r2 = S2.m.waitReady(S2.m.get(t2.id), { timeoutMs: 3000 }); r2.catch(() => {});
  await sleep(1800); assert.equal(h2.written.length, 0, "a folder pi-web did not add is left alone"); S2.m.stop();
});
const URL_OK = "https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=user%3Ainference&code_challenge=2asqL_MXaC5YRiWU72G2aCaegFpzE7Ec0a_Eo9OLSF4&code_challenge_method=S256&state=yyUJ1x_yjCXtNr-zfqA7ZvAl8yOedyDh8BA9Hg_9CNQ";
const MENU = "\x1b[2J Select login method:\r\n\r\n \x1b[36m❯ 1. Claude account with subscription\x1b[0m · Individual, Team, or Enterprise\r\n   2. Anthropic Console account · API usage billing\r\n   3. 3rd-party platform\r\n";
const osc = (u, text) => "\x1b]8;id=u-1;" + u + "\x07" + text + "\x1b]8;;\x07";
test("login URL: taken from the OSC 8 hyperlink; hosts and paths are allow-listed; wrapped plain text is the fallback", () => {
  const { oauthUrlFrom, okLoginUrl } = require("../terminals");
  assert.equal(oauthUrlFrom("blah " + osc(URL_OK, URL_OK.slice(0, 60) + "\r\n" + URL_OK.slice(60))), URL_OK, "OSC 8 beats the wrapped visible text");
  assert.equal(oauthUrlFrom("x" + osc("https://evil.example/oauth/authorize?x=1", "click")), null, "foreign host refused");
  assert.equal(oauthUrlFrom("x" + osc("http://claude.com/cai/oauth/authorize?x=1", "click")), null, "plain http refused");
  assert.equal(oauthUrlFrom("x" + osc("https://claude.com.evil.example/oauth/authorize", "click")), null, "look-alike host refused");
  assert.equal(oauthUrlFrom("x" + osc("https://claude.com/some/other/page", "click")), null, "only the authorize endpoint");
  const wrapped = URL_OK.replace(/(.{110})/g, "$1\r\n") + "\r\nHold Shift while selecting";
  assert.equal(oauthUrlFrom(wrapped), URL_OK, "fallback: hard-wrapped text without OSC 8");
  assert.equal(okLoginUrl("https://claude.ai/oauth/authorize?x"), true); assert.equal(okLoginUrl("javascript:alert(1)"), false);
});
test("login: opens /login, picks the subscription option, surfaces the link, takes the code, notices success", async () => {
  const S = setup(); const t = S.m.startLogin({ account: "personal" }); const h = S.h();
  assert.equal(S.m.info(t).login.phase, "starting"); assert.equal(h.opts.env.CLAUDE_CONFIG_DIR, path.join(S.dir, ".claude-personal"));
  h.dataCb("\x1b[2J  Not logged in · Run /login\r\n"); await sleep(1900);
  assert.ok(h.written.includes("/login"), "typed /login"); await sleep(900); assert.ok(h.written.includes("\r"), "pressed Enter on the slash command");
  const before = h.written.length; h.dataCb(MENU); await sleep(700);
  assert.ok(h.written.slice(before).includes("\r"), "Enter on 'Claude account with subscription'"); assert.equal(S.m.info(t).login.phase, "url");
  assert.equal(S.m.info(t).login.url, null, "no link yet");
  h.dataCb("\x1b[2J Opening browser to sign in…\r\n Browser didn't open? Use the url below\r\n" + osc(URL_OK, URL_OK.slice(0, 100) + "\r\n" + URL_OK.slice(100)) + "\r\nPaste code here if prompted >"); await sleep(400);
  let i = S.m.info(t); assert.equal(i.login.phase, "code"); assert.equal(i.login.url, URL_OK);
  await assert.rejects(S.m.loginCode(t.id, "x"), /does not look like the code/); await assert.rejects(S.m.loginCode(t.id, "abc def\r\nrm -rf"), /does not look like the code/);
  const w0 = h.written.length; await S.m.loginCode(t.id, "AbCdEf123456#stateXYZ-_"); await sleep(50);
  assert.deepEqual(h.written.slice(w0), ["AbCdEf123456#stateXYZ-_", "\r"], "the code is typed, then Enter"); assert.equal(S.m.info(t).login.phase, "verifying");
  await assert.rejects(S.m.loginCode(t.id, "AbCdEf123456#again"), /not waiting for a code/);
  fs.mkdirSync(path.join(S.dir, ".claude-personal"), { recursive: true }); fs.writeFileSync(path.join(S.dir, ".claude-personal", ".credentials.json"), "{}");   // what a successful login writes
  await sleep(500); i = S.m.info(t); assert.equal(i.login.phase, "done"); assert.equal(i.login.url, null, "the link is dropped once done"); assert.ok(!h.written.join("").includes("rm -rf"));
  await sleep(4300); assert.ok(h.killed, "a login-only terminal closes itself afterwards");
  await sleep(8200); assert.equal(S.m.get(t.id), null, "...and is then removed, so no stopped terminal with a useless Resume is left"); assert.equal(S.m.list().length, 0); S.m.stop();
});
test("login: first-run theme screen is accepted; a highlighted wrong option is moved to option 1 first", async () => {
  const S = setup(); const t = S.m.startLogin({ account: "work" }); const h = S.h();
  h.dataCb("\x1b[2J Choose the text style that looks best with your terminal\r\n ❯ ✔ Dark mode\r\n"); await sleep(1200);
  assert.ok(h.written.includes("\r"), "accepted the theme default"); assert.ok(!h.written.includes("/login"));
  const b = h.written.length; h.dataCb("\x1b[2J Select login method:\r\n   1. Claude account with subscription\r\n ❯ 2. Anthropic Console account\r\n   3. 3rd-party\r\n"); await sleep(1200);
  const sent = h.written.slice(b); assert.ok(sent.length >= 1 && sent.length <= 2 && sent.every((k) => k === "\x1b[A"), "only paced Up keys (no Enter on the Console option, no spam while the screen has not redrawn): " + JSON.stringify(sent));
  h.dataCb("\x1b[2J Select login method:\r\n ❯ 1. Claude account with subscription\r\n   2. Anthropic Console account\r\n"); await sleep(900);
  assert.equal(S.m.info(t).login.phase, "url"); S.m.stop();
});
test("login: a rejected code returns to the code step with a message; no link -> a clear failure", async () => {
  const S = setup(); const t = S.m.startLogin({ account: "spare" }); const h = S.h();
  h.dataCb(MENU); await sleep(900); h.dataCb(osc(URL_OK, "link") + "\r\nPaste code here if prompted >"); await sleep(400); assert.equal(S.m.info(t).login.phase, "code");
  const w0 = h.written.length; await S.m.loginCode(t.id, "wrongcode1234567"); h.dataCb("\r\nOAuth error: That code wasn't accepted.\r\n Press Enter to retry. (Esc to continue without logging in)\r\n"); await sleep(400);
  assert.equal(h.written[h.written.length - 1], "\r", "pressed Enter to retry so Claude prints a fresh link"); assert.ok(h.written.length > w0 + 2);
  let i = S.m.info(t); assert.equal(i.login.phase, "url", "waiting for the NEW link"); assert.equal(i.login.url, null, "the old single-use link is not offered again");
  const URL2 = URL_OK.replace("state=yyUJ1x", "state=zzUJ1x"); h.dataCb(MENU); await sleep(900);   // Claude goes back to the method menu; the driver picks option 1 again
  h.dataCb(osc(URL2, "link") + "\r\nPaste code here if prompted >"); await sleep(400);
  i = S.m.info(t); assert.equal(i.login.phase, "code"); assert.equal(i.login.url, URL2); assert.match(i.login.error, /not accepted/); S.m.stop();
  const S2 = setup(); const t2 = S2.m.startLogin({ account: "spare" }); S2.h().dataCb("\x1b[2J weird screen\r\n"); await sleep(1700);
  assert.ok(S2.h().written.includes("/login")); S2.m.stop();
});
test("login: only on a live terminal, never while a turn is running; unknown account refused", async () => {
  const S = setup(); assert.throws(() => S.m.startLogin({ account: "stranger" }), /unknown account/);
  const t = S.m.create({ cwd: S.cwd, account: "personal" }); await ready(S, t);
  const p = S.m.runTurn(t.id, "hi", { timeoutMs: 3000 }); p.catch(() => {}); await sleep(700);
  S.ev(t, { hook_event_name: "UserPromptSubmit", prompt_id: "1" }); await sleep(80);
  assert.throws(() => S.m.startLoginIn(t.id), /busy/); S.ev(t, { hook_event_name: "Stop", prompt_id: "1", last_assistant_message: "ok" }); await p;
  const L = S.m.startLoginIn(t.id); assert.equal(L.login.phase, "starting"); S.m.kill(t.id); await sleep(50);
  assert.throws(() => S.m.startLoginIn(t.id), /not running/); S.m.stop();
});
test("not logged in: the status line marks the terminal, runTurn fails fast and a StopFailure(authentication) says which account to log in", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd, account: "personal" }); const h = S.h(); await ready(S, t);
  h.dataCb("\x1b[2J \x1b[2mNot logged in · Run /login\x1b[0m"); await sleep(60); assert.equal(S.m.info(t).needsLogin, true);
  await assert.rejects(S.m.runTurn(t.id, "hi", { timeoutMs: 2000 }), (e) => e.code === "not_logged_in" && e.noRetry && /account personal is not logged in/.test(e.message));
  const S2 = setup(); const t2 = S2.m.create({ cwd: S2.cwd, account: "work" }); await ready(S2, t2);
  const p = S2.m.runTurn(t2.id, "hi", { timeoutMs: 3000 }); p.catch(() => {}); await sleep(700);
  S2.ev(t2, { hook_event_name: "UserPromptSubmit", prompt_id: "1" }); S2.ev(t2, { hook_event_name: "StopFailure", error: "authentication_failed" });
  await assert.rejects(p, (e) => e.code === "not_logged_in" && /account work is not logged in/.test(e.message)); assert.equal(S2.m.info(t2).needsLogin, true);
  S.m.stop(); S2.m.stop();
});
test("login terminals are not persisted; auth status falls back to null when claude cannot be run", async () => {
  const S = setup(); S.m.startLogin({ account: "personal" }); await sleep(450); S.m.stop(); await sleep(50);
  const j = JSON.parse(fs.readFileSync(path.join(S.dir, "terminals.json"), "utf8")); assert.equal(j.terminals.length, 0);
  const rows = await S.mk().accounts(true); assert.deepEqual(rows.map((r) => r.name), ["spare", "work", "personal"]); assert.ok(rows.every((r) => r.loggedIn === null));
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
test("persistence: a restarted pi-web lists terminals as stopped and resumes them with --resume", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd, name: "keep", model: "opus" }); const sid = t.sid; await sleep(450); S.m.stop();
  const m2 = S.mk(); const l = m2.list(); assert.equal(l.length, 1); assert.equal(l[0].status, "stopped"); assert.equal(l[0].name, "keep");
  m2.resume(l[0].id); const a = S.pty.spawned[1].args; assert.equal(a[0], "--resume"); assert.equal(a[1], sid); assert.equal(a[a.indexOf("--model") + 1], "opus");
  assert.equal(m2.create({ cwd: S.cwd }).id, "t2", "ids don't collide with restored terminals"); m2.stop();
});
test("limits and removal", () => {
  const S = setup({ maxLive: 2 }); S.m.create({ cwd: S.cwd }); const b = S.m.create({ cwd: S.cwd });
  assert.throws(() => S.m.create({ cwd: S.cwd }), /too many running/);
  assert.ok(S.m.remove(b.id)); assert.ok(S.h(1).killed); assert.equal(S.m.list().length, 1); S.m.stop();
});

test("abort: Esc is sent and the terminal goes back to idle even though Claude fires no Stop hook, so it can be reused", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd }); const h = S.h(); await ready(S, t);
  const ac = new AbortController(); const p = S.m.runTurn(t.id, "long", { timeoutMs: 8000, signal: ac.signal }); p.catch(() => {}); await sleep(700);
  S.ev(t, { hook_event_name: "UserPromptSubmit", prompt_id: "1" }); await sleep(80); assert.equal(S.m.info(t).status, "busy");
  ac.abort(); await assert.rejects(p, /abort/i); assert.ok(h.written.includes("\x1b"), "Esc sent");
  await sleep(2300); assert.equal(S.m.info(t).status, "idle", "no longer busy"); await S.m.waitReady(S.m.get(t.id), { timeoutMs: 1500 }); S.m.stop();
});
test("launch: the permission mode is always passed explicitly, 'default' included", () => {
  const S = setup(); S.m.create({ cwd: S.cwd }); const a = S.h().args; assert.equal(a[a.indexOf("--permission-mode") + 1], "default"); S.m.stop();
});
test("launch: bypass mode is reachable in every terminal (flag) and can be the start mode; a login terminal gets neither", () => {
  const S = setup(); S.m.create({ cwd: S.cwd }); const a = S.h().args;
  assert.ok(a.includes("--allow-dangerously-skip-permissions"), "Shift+Tab can reach bypass mode"); assert.equal(a[a.indexOf("--permission-mode") + 1], "default", "but it does not start in it");
  S.m.create({ cwd: S.cwd, permissionMode: "bypassPermissions" }); const b = S.h(1).args; assert.equal(b[b.indexOf("--permission-mode") + 1], "bypassPermissions");
  S.m.create({ cwd: S.cwd, source: "login" }); assert.ok(!S.h(2).args.includes("--allow-dangerously-skip-permissions")); S.m.stop();
});
test("usage: the Stop hook can fire before the transcript has the usage block; the turn still reports its tokens", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd }); await ready(S, t); const tr = path.join(S.dir, "tr.jsonl"); fs.writeFileSync(tr, "");
  const p = S.m.runTurn(t.id, "hi", { timeoutMs: 8000 }); await sleep(700);
  S.ev(t, { hook_event_name: "UserPromptSubmit", prompt_id: "1" }); await sleep(60);
  S.ev(t, { hook_event_name: "Stop", prompt_id: "1", last_assistant_message: "ok" });
  setTimeout(() => fs.appendFileSync(tr, JSON.stringify({ timestamp: new Date().toISOString(), message: { role: "assistant", id: "m9", usage: { input_tokens: 7, output_tokens: 9, cache_creation_input_tokens: 100 }, content: [{ type: "text", text: "ok" }] } }) + "\n"), 700);   // written late
  const r = await p; assert.equal(r.tokens, 116, "tokens found after the late write"); assert.equal(r.text, "ok"); S.m.stop();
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
  const r = spawnSync(process.execPath, [path.join(__dirname, "..", "terminal-hook.js"), f], { input: JSON.stringify({ hook_event_name: "Stop", last_assistant_message: "x\ny" }) });
  assert.equal(r.status, 0); const j = JSON.parse(fs.readFileSync(f, "utf8").trim()); assert.equal(j.hook_event_name, "Stop"); assert.equal(j.last_assistant_message, "x\ny"); assert.ok(j.t);
  const r2 = spawnSync(process.execPath, [path.join(__dirname, "..", "terminal-hook.js"), f], { input: "garbage" }); assert.equal(r2.status, 0);
  assert.match(fs.readFileSync(f, "utf8").trim().split("\n")[1], /Unparsed/);
});

test("usage limit: StopFailure and an on-screen message both end the turn as rate_limit; old output on screen does not count", async () => {
  const { limitHit } = require("../terminals");
  assert.ok(limitHit("\x1b[2J You've  hit your  limit \xb7 resets 3pm"), "screen message found even with cursor-move spaces removed");
  assert.ok(limitHit("5-hour limit reached ∙ resets 8pm")); assert.equal(limitHit("Settled in 1s. 5% 5h 1% 7d"), null); assert.equal(limitHit("the limit is 5 items"), null);
  const S = setup(); const t = S.m.create({ cwd: S.cwd, account: "work" }); await ready(S, t);
  let p = S.m.runTurn(t.id, "a", { timeoutMs: 5000 }); p.catch(() => {}); await sleep(700);
  S.ev(t, { hook_event_name: "UserPromptSubmit", prompt_id: "1" }); await sleep(50);
  S.ev(t, { hook_event_name: "StopFailure", error: "rate_limit", error_details: "You hit your usage limit" });
  await assert.rejects(p, (e) => e.code === "rate_limit" && e.noRetry && e.account === "work");
  // on screen only: no hook fires
  S.h().dataCb("\x1b[2J You've hit your limit \xb7 resets 3pm\r\n"); await sleep(50);   // old output, before this turn: must not count
  p = S.m.runTurn(t.id, "b", { timeoutMs: 5000 }); p.catch(() => {}); await sleep(700);
  S.ev(t, { hook_event_name: "UserPromptSubmit", prompt_id: "2" }); await sleep(120);
  let settled = false; p.then(() => (settled = true), () => (settled = true)); await sleep(150); assert.equal(settled, false, "the stale message from before the turn is ignored");
  S.h().dataCb("\x1b[2J  5-hour limit reached ∙ resets 8pm\r\n"); await sleep(700);
  await assert.rejects(p, (e) => e.code === "rate_limit"); S.m.stop();
});
test("account swap support: create with resumeSid continues that conversation; copyTranscript moves it to another account's folder", async () => {
  const S = setup(); const sid = "11111111-2222-3333-4444-555555555555";
  const t = S.m.create({ cwd: S.cwd, account: "spare", resumeSid: sid });
  const a = S.h().args; assert.equal(a[0], "--resume"); assert.equal(a[1], sid); assert.equal(t.sid, sid);
  const bad = S.m.create({ cwd: S.cwd, resumeSid: "../../x" }); assert.notEqual(bad.sid, "../../x"); assert.equal(bad.sid.length, 36, "a malformed id is ignored, a fresh session starts"); assert.equal(S.h(1).args[0], "--session-id");
  const from = path.join(S.dir, ".claude", "projects", "C--w"); fs.mkdirSync(from, { recursive: true }); const file = path.join(from, sid + ".jsonl"); fs.writeFileSync(file, '{"a":1}\n');
  t.transcript = file;
  const r = S.m.copyTranscript(t.id, "personal"); assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.file, path.join(S.dir, ".claude-personal", "projects", "C--w", sid + ".jsonl")); assert.equal(fs.readFileSync(r.file, "utf8"), '{"a":1}\n');
  assert.equal(S.m.copyTranscript(t.id, "stranger").ok, false); t.transcript = path.join(S.dir, "elsewhere", "x.jsonl"); assert.equal(S.m.copyTranscript(t.id, "personal").ok, false, "no transcript yet");
  t.transcript = path.join(os.tmpdir(), "outside.jsonl"); fs.writeFileSync(t.transcript, "x"); assert.equal(S.m.copyTranscript(t.id, "personal").ok, false, "a file outside the account folder is never copied"); S.m.stop();
});

test("needsInputMs: an unattended turn fails fast, with advice, when Claude waits on a permission prompt; interactive turns are unaffected", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd }); await ready(S, t);
  let p = S.m.runTurn(t.id, "a", { timeoutMs: 8000, needsInputMs: 300 }); p.catch(() => {}); await sleep(700);
  S.ev(t, { hook_event_name: "UserPromptSubmit", prompt_id: "1" }); await sleep(50);
  S.ev(t, { hook_event_name: "Notification", notification_type: "permission_prompt", message: "Claude needs your permission to use Bash" });
  await assert.rejects(p, (e) => e.code === "needs_permission" && e.noRetry && /allowed tools/.test(e.message) && /Bash/.test(e.message));
  const t2 = S.m.create({ cwd: S.cwd }); await ready(S, t2);
  p = S.m.runTurn(t2.id, "b", { timeoutMs: 8000 }); p.catch(() => {}); await sleep(700);
  S.ev(t2, { hook_event_name: "UserPromptSubmit", prompt_id: "2" }); await sleep(50);
  S.ev(t2, { hook_event_name: "Notification", notification_type: "permission_prompt", message: "needs you" }); await sleep(700);
  let done = false; p.then(() => (done = true), () => (done = true)); await sleep(100); assert.equal(done, false, "without needsInputMs the turn keeps waiting for a human");
  S.ev(t2, { hook_event_name: "Stop", prompt_id: "2", last_assistant_message: "ok" }); assert.equal((await p).text, "ok"); S.m.stop();
});

test("usage guard hooks: Crosstalk's own stop is switched off for real terminals (not for sign-in ones); guard outcome is saved, half-done states are not", async () => {
  const S = setup({ usageStopEnv: "off" }); const t = S.m.create({ cwd: S.cwd, account: "spare" }); await ready(S, t);
  assert.equal(S.h().opts.env.CLAUDE_CROSSTALK_USAGE_STOP, "off", "pi-web's guard handles the usage stop, not a second session opened in another window");
  const lg = S.m.create({ cwd: S.cwd, source: "login" }); assert.equal(S.h(1).opts.env.CLAUDE_CROSSTALK_USAGE_STOP, undefined);
  const plain = setup(); plain.m.create({ cwd: plain.cwd }); assert.equal(plain.h().opts.env.CLAUDE_CROSSTALK_USAGE_STOP, undefined, "off unless the guard is on"); plain.m.stop();
  S.m.setGuard(t.id, { phase: "compacting", percent: 94 }); assert.equal(S.m.info(t).guard.phase, "compacting");
  S.m.setGuard(t.id, { phase: "moved", to: "work", key: "five_hour@x", percent: 94 }); await sleep(450);
  S.m.stop(); const again = S.mk(); const back = again.get(t.id);
  assert.equal(back.guard.phase, "moved"); assert.equal(back.guard.to, "work"); assert.equal(again.info(back).live, false);
  again.setGuard(t.id, { phase: "arrived", from: "t1" }); await sleep(450); again.stop(); const old = S.mk(); assert.equal(old.get(t.id).guard, null, "the retired `arrived` phase is not carried across a restart"); old.stop();
  again.setGuard(t.id, { phase: "choose", percent: 95 }); await sleep(450); S.m.stop(); const third = S.mk(); assert.equal(third.get(t.id).guard, null, "a question that was never answered is not carried across a restart");
  third.stop(); void lg;
});
test("typeLine types keystrokes then Enter (so /compact is a command, not pasted text); interrupt sends Esc and frees a terminal that never fires Stop", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd }); await ready(S, t);
  await S.m.typeLine(t.id, "/compact keep the\nplan"); const w = S.h().written; assert.deepEqual(w.slice(-2), ["/compact keep the plan", "\r"]);
  S.ev(t, { hook_event_name: "UserPromptSubmit", prompt_id: "p", prompt: "x" }); await sleep(60); assert.equal(S.m.info(t).status, "busy");
  assert.equal(S.m.interrupt(t.id), true); assert.equal(S.h().written.at(-1), "\x1b"); await sleep(2200); assert.equal(S.m.info(t).status, "idle");
  assert.equal(S.m.interrupt("t99"), false); S.m.stop();
});
test("disallowedTools: passed to claude as --disallowedTools, validated, and kept across a restart", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd, allowedTools: ["Bash(git:*)"], disallowedTools: ["Bash(git push:*)", "Bash(gh:*)", "bad,comma", "line\nbreak"] });
  const a = S.h().args; assert.equal(a[a.indexOf("--disallowedTools") + 1], "Bash(git push:*),Bash(gh:*)", "entries with commas or line breaks are dropped");
  assert.equal(a[a.indexOf("--allowedTools") + 1], "Bash(git:*)");
  await sleep(450); S.m.stop(); const m2 = S.mk(); const back = m2.get(t.id); assert.deepEqual(back.disallowedTools, ["Bash(git push:*)", "Bash(gh:*)"]);
  const S2 = setup(); S2.m.create({ cwd: S2.cwd }); assert.ok(!S2.h().args.includes("--disallowedTools"), "no flag when there is nothing to deny"); S2.m.stop();
});

// ---- Enter only after the TUI has absorbed the paste (a fixed 450 ms delay lost long prompts on a busy host)
const PLACEHOLDER = (t) => "\x1b[2K\x1b[1G[Pasted text #1 +" + (t.split("\n").length) + " lines]";
test("a long prompt: Enter is pressed only after the paste placeholder is on screen, and the submit clock starts after Enter", async () => {
  const S = setup({ echo: { ms: 500, fn: PLACEHOLDER }, pasteWaitMs: 5000 }); const t = S.m.create({ cwd: S.cwd, name: "long" }); await ready(S, t);
  const text = "Context line about the ticket.\n".repeat(60) + "Reply with exactly: ok";
  const p = S.m.runTurn(t.id, text, { timeoutMs: 8000 }); p.catch(() => {});
  await sleep(1000);                                    // the guard's submitMs is 150 ms here: it must not press Enter while the paste is still being absorbed
  const h = S.h(); assert.equal(h.written.length, 2, "paste then ONE Enter: " + JSON.stringify(h.written.map((x) => x.slice(0, 12))));
  assert.ok(h.written[0].startsWith("\x1b[200~") && h.written[0].endsWith("\x1b[201~") && h.written[0].length > 1800, "the whole prompt goes in one bracketed paste");
  assert.equal(h.written[1], "\r"); assert.ok(h.echoedAt, "the fake TUI showed the placeholder");
  assert.ok(h.times[1] >= h.echoedAt, "Enter came after the placeholder, not on a timer: " + (h.times[1] - h.echoedAt) + " ms after it"); assert.ok(h.times[1] - h.times[0] >= 500, "not the old 450 ms");
  S.ev(t, { hook_event_name: "UserPromptSubmit", prompt_id: "p1", prompt: "x" }); await sleep(50); S.ev(t, { hook_event_name: "Stop", prompt_id: "p1", last_assistant_message: "ok" });
  assert.equal((await p).text, "ok"); S.m.stop();
});
test("a short prompt is recognised by its own text on screen, so Enter is not held up", async () => {
  const S = setup({ echo: { ms: 30, fn: (x) => "\x1b[1G> " + x }, pasteWaitMs: 5000 }); const t = S.m.create({ cwd: S.cwd }); await ready(S, t);
  const p = S.m.runTurn(t.id, "Reply with exactly: ok", { timeoutMs: 8000 }); p.catch(() => {}); await sleep(500);
  const h = S.h(); assert.equal(h.written[1], "\r"); assert.ok(h.times[1] - h.times[0] < 400, "Enter " + (h.times[1] - h.times[0]) + " ms after the paste");
  S.m.stop();
});
test("a paste that never shows up: Enter goes anyway after pasteWaitMs, then the guard still gives up with not_submitted", async () => {
  const S = setup({ pasteWaitMs: 300 }); const t = S.m.create({ cwd: S.cwd }); await ready(S, t);
  const p = S.m.runTurn(t.id, "hello", { timeoutMs: 8000 }); const err = await p.then(() => null, (e) => e);
  const h = S.h(); assert.ok(h.times[1] - h.times[0] >= 280, "waited for the paste first: " + (h.times[1] - h.times[0]));
  assert.equal(err && err.code, "not_submitted"); assert.equal(h.written.filter((x) => x === "\r").length, 3, "the first Enter plus two retries, as before"); S.m.stop();
});

// ---- pid tracking: node-pty on Windows reports pid 0 right after spawn
test("pid: resolved once node-pty reports it, kept on the terminal, in list/info/attach, the log and the saved state; cleared on exit", async () => {
  const logs = []; const S = setup({ pidDelayMs: 150, log: (s) => logs.push(s) }); const t = S.m.create({ cwd: S.cwd, name: "pid" });
  assert.equal(S.m.info(t).pid, null, "0 is not a pid"); assert.equal(S.m.get(t.id).pid, null);
  assert.match(logs.join("\n"), /terminal t1 started \(pid follows\)/);
  await sleep(450);
  assert.equal(S.m.get(t.id).pid, 4000, "t.pid follows the live process"); assert.equal(S.m.info(t).pid, 4000); assert.equal(S.m.list()[0].pid, 4000);
  assert.match(logs.join("\n"), /terminal t1 pid=4000/);
  let hello = null; const off = S.m.attach(t.id, (m) => { if (m.type === "hello") hello = m; }); off(); assert.equal(hello.info.pid, 4000, "a reattached viewer sees the right pid");
  const saved = JSON.parse(fs.readFileSync(path.join(S.dir, "terminals.json"), "utf8")); assert.equal(saved.terminals[0].pid, 4000, "persisted while alive");
  S.m.kill(t.id); await sleep(450);
  assert.equal(S.m.get(t.id).pid, null, "cleared on exit"); assert.equal(S.m.info(t).pid, null); assert.equal(S.m.list()[0].live, false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(S.dir, "terminals.json"), "utf8")).terminals[0].pid, null, "no stale pid on disk");
  S.m.resume(t.id); assert.equal(S.m.get(t.id).pid, null); await sleep(450); assert.equal(S.m.get(t.id).pid, 4001, "a resume gets its own pid"); S.m.stop();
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
test("write({ person }) stamps lastInputAt; a bridge write does not", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd });
  S.m.write(t.id, "a"); assert.ok(!t.lastInputAt); const before = Date.now(); S.m.write(t.id, "b", { person: true }); assert.ok(t.lastInputAt >= before);
  S.m.stop();
});
test("interrupt({ person }): Esc clears the open prompt, is remembered once (takeInterrupted), and onSettled is called after the idle fallback", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd }); await ready(S, t);
  S.ev(t, { hook_event_name: "UserPromptSubmit", prompt_id: "1" }); await sleep(60); assert.equal(S.m.info(t).status, "busy");
  t.needsInput = { type: "permission_prompt", message: "m", at: 1 }; let settled = 0;
  assert.equal(S.m.interrupt(t.id, { person: true, settleMs: 40, onSettled: () => settled++ }), true);
  assert.equal(S.h().written.at(-1), "\x1b"); assert.equal(t.needsInput, null); assert.equal(S.m.takeInterrupted(t.id), true); assert.equal(S.m.takeInterrupted(t.id), false, "once per interrupt");
  await sleep(120); assert.equal(S.m.info(t).status, "idle", "no Stop hook for Esc: freed after settleMs"); assert.equal(settled, 1);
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

test("onBlocked: a prompt that stays open is handed to a person instead of failing the turn; carry on keeps waiting, stop fails it, answering clears it", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd }); await ready(S, t);
  const asked = []; let answer;
  const p = S.m.runTurn(t.id, "a", { timeoutMs: 20000, needsInputMs: 300, onBlocked: (b) => { asked.push(b); return new Promise((res) => { answer = res; }); } }); p.catch(() => {}); await sleep(700);
  S.ev(t, { hook_event_name: "UserPromptSubmit", prompt_id: "1" }); await sleep(50);
  S.ev(t, { hook_event_name: "Notification", notification_type: "permission_prompt", message: "Claude needs your permission to use Bash(rm -rf build)" });
  await sleep(1300);
  assert.equal(asked.length, 1, "asked once while the person decides, not every half second"); assert.match(asked[0].message, /rm -rf build/); assert.equal(asked[0].terminal, t.id);
  assert.equal(asked[0].cleared(), false);
  answer({ stop: false }); await sleep(1300);                                    // "carry on": the prompt is still open, so after a fresh wait it is asked about again
  assert.equal(asked.length, 2, "a prompt that is still open is asked about again after carry on");
  assert.equal(asked[1].cleared(), false);
  S.ev(t, { hook_event_name: "Stop", prompt_id: "1", last_assistant_message: "done" });
  assert.equal((await p).text, "done", "a turn that finishes after being asked about is a normal success"); S.m.stop();
});

test("onBlocked: a stop answer fails the turn as needs_permission", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd }); await ready(S, t);
  const p = S.m.runTurn(t.id, "a", { timeoutMs: 20000, needsInputMs: 300, onBlocked: async () => ({ stop: true }) }); p.catch(() => {}); await sleep(700);
  S.ev(t, { hook_event_name: "UserPromptSubmit", prompt_id: "1" }); await sleep(50);
  S.ev(t, { hook_event_name: "Notification", notification_type: "permission_prompt", message: "needs you for Bash(rm x)" });
  await assert.rejects(p, (e) => e.code === "needs_permission" && e.noRetry && /not answered/.test(e.message)); S.m.stop();
});

test("workflow link: a terminal made by a workflow step remembers its run and step (shown on the session's right panel); a bad link or a non-workflow terminal gets none", () => {
  const S = setup();
  const link = { runId: "r_mwl9p6tpe6eac5", workflowId: "ccf-issue-to-ship-quick", workflowName: "CC consent forms: issue → PR (quick)", nodeId: "build", step: "Investigate & build (Sonnet)" };
  const a = S.m.create({ cwd: S.cwd, source: "workflow", link });
  assert.deepEqual(S.m.info(a).wf, link);
  assert.equal(S.m.info(S.m.create({ cwd: S.cwd, source: "workflow", link: { runId: "../../etc", step: "x" } })).wf, null, "a run id that is not a run id is dropped");
  assert.equal(S.m.info(S.m.create({ cwd: S.cwd, link })).wf, null, "only workflow terminals carry a link");
  S.m.stop();
});

test("permission hook: the overlay registers it with a long timeout; a held request becomes needsInput and answerPermission writes the answer back", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd, name: "perm" });
  const s = JSON.parse(S.h().args[S.h().args.indexOf("--settings") + 1]);
  assert.match(s.hooks.PermissionRequest[0].hooks[0].command, /terminal-perm-hook\.js" ".*\.perm"$/); assert.equal(s.hooks.PermissionRequest[0].hooks[0].timeout, 330);
  await ready(S, t);
  const dir = path.join(S.dir, t.id + ".perm"); assert.ok(fs.existsSync(path.join(dir, "alive")), "heartbeat folder exists from launch");
  fs.writeFileSync(path.join(dir, "aaaaaa.req.json"), JSON.stringify({ rid: "aaaaaa", pid: process.pid, at: Date.now(), tool: "Bash", label: "npm test", preview: "{}", canAlways: true }));
  await sleep(120);
  const live = S.m.get(t.id); assert.equal(live.needsInput.type, "permission_hook"); assert.match(live.needsInput.message, /Allow Bash: npm test\?/); assert.equal(S.m.permRequest(t.id).rid, "aaaaaa");
  assert.equal(S.m.answerPermission(t.id, { via: "bogus" }), false); assert.equal(S.m.answerPermission("nope", { via: "allow" }), false);
  assert.equal(S.m.answerPermission(t.id, { via: "always" }), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "aaaaaa.res.json"), "utf8")), { behavior: "allow", always: true });
  assert.equal(S.m.get(t.id).needsInput, null, "answered: no longer waiting"); assert.equal(S.m.permRequest(t.id), null);
  fs.unlinkSync(path.join(dir, "aaaaaa.req.json")); fs.unlinkSync(path.join(dir, "aaaaaa.res.json"));
  // a request whose hook is gone (Esc in the terminal) clears itself; 'always' is refused when Claude offered nothing to remember
  fs.writeFileSync(path.join(dir, "bbbbbb.req.json"), JSON.stringify({ rid: "bbbbbb", pid: process.pid, at: Date.now(), tool: "Write", label: "a.txt", preview: "{}", canAlways: false })); await sleep(120);
  assert.equal(S.m.answerPermission(t.id, { via: "always" }), false, "nothing to remember"); assert.equal(S.m.answerPermission(t.id, { via: "deny", message: "no" }), true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "bbbbbb.res.json"), "utf8")).message, "no");
  S.m.stop();
});
test("permission hook: stopping or a process exit hands every waiting hook back to Claude Code; permHook:false registers nothing", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd, name: "perm2" }); await ready(S, t);
  const dir = path.join(S.dir, t.id + ".perm");
  fs.writeFileSync(path.join(dir, "cccccc.req.json"), JSON.stringify({ rid: "cccccc", pid: process.pid, at: Date.now(), tool: "Bash", label: "x", preview: "", canAlways: false })); await sleep(100);
  S.m.stop();
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "cccccc.res.json"), "utf8")).behavior, "defer");
  const S2 = setup({ permHook: false }); S2.m.create({ cwd: S2.cwd, name: "off" });
  const s2 = JSON.parse(S2.h().args[S2.h().args.indexOf("--settings") + 1]); assert.equal(s2.hooks.PermissionRequest, undefined); S2.m.stop();
});

test("permission hook: an answered request is not shown again while the hook is still picking it up; typing in the raw tab does not lose the card", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd, name: "perm3" }); await ready(S, t);
  const dir = path.join(S.dir, t.id + ".perm");
  fs.writeFileSync(path.join(dir, "dddddd.req.json"), JSON.stringify({ rid: "dddddd", pid: process.pid, at: Date.now(), tool: "Bash", label: "x", preview: "", canAlways: false })); await sleep(100);
  S.m.write(t.id, "x"); assert.equal(S.m.get(t.id).needsInput, null, "typing clears the flag"); await sleep(100);
  assert.equal(S.m.get(t.id).needsInput.type, "permission_hook", "the hook is still holding, so the card comes back");
  assert.equal(S.m.answerPermission(t.id, { via: "allow" }), true); await sleep(100);      // the request file is still there (the hook has not run in this test)
  assert.equal(S.m.get(t.id).needsInput, null, "the answered request does not come back"); assert.equal(S.m.permRequest(t.id), null);
  S.m.stop();
});

test("permission hook: the screen's own Notification does not replace a held request's card; an answer clears whatever flagged the wait", async () => {
  const S = setup(); const t = S.m.create({ cwd: S.cwd, name: "perm4" }); await ready(S, t);
  const dir = path.join(S.dir, t.id + ".perm");
  S.ev(t, { hook_event_name: "Notification", notification_type: "permission_prompt", message: "Claude needs your permission to use Write" }); await sleep(80);
  assert.equal(S.m.get(t.id).needsInput.type, "permission_prompt", "no hook request yet: the screen path as before");
  fs.writeFileSync(path.join(dir, "eeeeee.req.json"), JSON.stringify({ rid: "eeeeee", pid: process.pid, at: Date.now(), tool: "Write", label: "a.txt", preview: "", canAlways: false })); await sleep(100);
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
  fs.writeFileSync(path.join(dir, "ffffff.req.json"), JSON.stringify({ rid: "ffffff", pid: process.pid, at: Date.now(), tool: "Write", label: "a.txt", preview: "", canAlways: false })); await sleep(120);
  assert.equal(S.m.get(t.id).needsInput.type, "permission_hook"); assert.equal(S.m.permRequest(t.id).seen, true, "the dialog was seen beside the hook");
  rows = ["", "", " ● Wrote a.txt", "", ""]; await sleep(150);
  assert.equal(S.m.get(t.id).needsInput, null, "answered in the terminal: the card is gone"); assert.equal(S.m.permRequest(t.id), null);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "ffffff.res.json"), "utf8")).behavior, "defer", "the hook was handed back, not left waiting");
  S.m.stop();
});
test("permission hook: a request whose dialog never shows on the screen is kept (the screen may simply not be drawn yet or readable)", async () => {
  const screen = () => ({ write() {}, lines: () => ["", "", " working...", ""], resize() {}, dispose() {} });
  const S = setup({ screen }); const t = S.m.create({ cwd: S.cwd, name: "perm6" }); await ready(S, t);
  const dir = path.join(S.dir, t.id + ".perm");
  fs.writeFileSync(path.join(dir, "gggggg.req.json"), JSON.stringify({ rid: "gggggg", pid: process.pid, at: Date.now(), tool: "Write", label: "a.txt", preview: "", canAlways: false })); await sleep(300);
  assert.equal(S.m.get(t.id).needsInput.type, "permission_hook"); assert.ok(S.m.permRequest(t.id));
  S.m.stop();
});
